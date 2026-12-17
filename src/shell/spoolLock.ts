import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from 'fs';
import { join } from 'path';

const lockWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const RECOVERY_LOCK_GRACE_MS = 2000;
const MALFORMED_LOCK_GRACE_MS = 2000;
const LOCK_TIMEOUT_MS = 30_000;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

/**
 * Delete an abandoned Windows lock file only if no process holds it open.
 * The probe opens with FileShare.None: it succeeds only when no handle is
 * open (an abandoned file, including one naming a since-reused live PID),
 * and fails on any active writer. The probe is disposed before Delete so
 * the delete itself is not blocked by our own handle; the caller holds
 * recovery election across this sequence, and no other contender can
 * create the lock file while the stale file still exists.
 */
function recoverAbandonedLockWindows(lockPath: string): boolean {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
$stream = $null
try {
  $stream = [System.IO.FileStream]::new($env:DEJAVU_SPOOL_LOCK, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::None)
  $stream.Dispose()
  $stream = $null
  [System.IO.File]::Delete($env:DEJAVU_SPOOL_LOCK)
  exit 0
} catch {
} finally {
  if ($stream) { $stream.Dispose() }
}
exit 1
`], {
    env: { ...process.env, DEJAVU_SPOOL_LOCK: lockPath },
    timeout: 5000,
    windowsHide: true,
    stdio: 'ignore',
  });
  return !result.error && result.status === 0;
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = errorCode(error);
    return code !== 'ESRCH';
  }
}

function writeAllSync(fd: number, value: string): void {
  const buffer = Buffer.from(value, 'utf-8');
  let offset = 0;
  while (offset < buffer.length) {
    offset += writeSync(fd, buffer, offset, buffer.length - offset);
  }
}

/**
 * Whether the elected Windows contender should run the handle-based
 * abandonment check on this lock file. A recorded PID alone cannot decide:
 * it may be dead (abandoned), alive and holding the lock (active), or alive
 * because the PID was reused by an unrelated process while the file sits
 * abandoned. The exclusive-open probe in recoverAbandonedLockWindows makes
 * that distinction. Malformed files are only candidates after the grace
 * period, so a live holder that crashed between create and PID write is
 * abandoned while a holder still writing is never preempted.
 */
function windowsLockMayBeAbandoned(lockPath: string): boolean {
  try {
    const firstLine = readFileSync(lockPath, 'utf-8').split('\n', 1)[0]?.trim() ?? '';
    const pid = /^\d+$/.test(firstLine) ? Number(firstLine) : NaN;
    if (Number.isInteger(pid) && pid > 0) return true;
    return Date.now() - statSync(lockPath).mtimeMs > MALFORMED_LOCK_GRACE_MS;
  } catch {
    return false;
  }
}

/** Acquire the Windows spool lock using the existing open('wx') contract. */
function acquireSpoolLockWindows(lockPath: string): number {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let nextRecoveryAttempt = 0;
  let recovery: RecoverySession | null = null;
  try {
    while (true) {
      try {
        const fd = openSync(lockPath, 'wx', 0o600);
        try {
          writeAllSync(fd, `${process.pid}\n`);
          fsyncSync(fd);
          return fd;
        } catch (error) {
          closeSync(fd);
          try { unlinkSync(lockPath); } catch { /* ignore */ }
          throw error;
        }
      } catch (error) {
        const code = errorCode(error);
        if (code !== 'EEXIST') throw error;
        // Reclaiming an abandoned Windows lock is gated by the same candidate
        // election as POSIX recovery (see below): only the elected contender
        // may delete the stale file, and only while it is still reclaimable.
        // Deleting on a timer or on a stale PID read alone could remove a live
        // successor's lock file.
        if (existsSync(lockPath) && windowsLockMayBeAbandoned(lockPath) && Date.now() >= nextRecoveryAttempt) {
          nextRecoveryAttempt = Date.now() + 1000;
          recovery ??= publishRecoveryCandidate(lockPath);
          if (!recovery.barrierDone) {
            testBarrierAfterPublish(recovery);
            recovery.barrierDone = true;
          }
          if (isRecoveryWinner(recovery) && windowsLockMayBeAbandoned(lockPath)) {
            // Hold the election across the delete: releasing first would let
            // a successor win election and create a live lock that this
            // process's delayed delete could then remove. The session is
            // released only after the delete attempt completes.
            const deleted = recoverAbandonedLockWindows(lockPath);
            releaseRecoverySession(recovery);
            recovery = null;
            if (deleted) continue;
          }
        }
        if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
        Atomics.wait(lockWait, 0, 0, 10);
      }
    }
  } finally {
    releaseRecoverySession(recovery);
  }
}

function newLockToken(): string {
  return `${process.pid}\n${randomBytes(8).toString('hex')}\n`;
}

interface LockSnapshot {
  token: string;
  pid: number | null;
  mtimeMs: number | null;
}

/**
 * Create a private temporary file containing the complete ownership token.
 * The temporary file is only published after every token byte has been
 * written and flushed, so a reader can never observe a truncated token that
 * would later defeat token-checked release.
 */
function createTokenFile(lockPath: string, token: string): string {
  const tempPath = `${lockPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(tempPath, 'wx', 0o600);
  try {
    writeAllSync(fd, token);
    fsyncSync(fd);
  } catch (error) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(tempPath); } catch { /* ignore */ }
    throw error;
  }
  closeSync(fd);
  return tempPath;
}

/**
 * Publish a lock without ever exposing an empty or partial file. A hard link
 * fails with EEXIST when another owner already published, so creation is an
 * atomic first-writer-wins operation.
 */
function createLockAtomically(lockPath: string, token: string): boolean {
  const tempPath = createTokenFile(lockPath, token);
  // Test-only hook: pause with the temp token complete but not yet linked,
  // so tests can assert the public lock path is absent until publication.
  const preLinkBarrierDir = process.env[TEST_PRE_LINK_BARRIER_ENV];
  if (preLinkBarrierDir) signalTestBarrier(preLinkBarrierDir);
  try {
    linkSync(tempPath, lockPath);
    return true;
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return false;
    throw error;
  } finally {
    try { unlinkSync(tempPath); } catch { /* ignore */ }
  }
}

/**
 * Atomically replace an existing lock with one containing our complete token.
 * `rename` never leaves the lock pathname absent, so a concurrent acquirer
 * cannot slip into the gap and create a second lock.
 */
function replaceLockAtomically(lockPath: string, token: string): void {
  const tempPath = createTokenFile(lockPath, token);
  try {
    renameSync(tempPath, lockPath);
  } finally {
    try { unlinkSync(tempPath); } catch { /* ignore */ }
  }
}

function lockSnapshot(lockPath: string): LockSnapshot | null {
  try {
    const token = readFileSync(lockPath, 'utf-8');
    const firstLine = token.split('\n', 1)[0]?.trim() ?? '';
    const pid = /^\d+$/.test(firstLine) ? Number(firstLine) : NaN;
    let mtimeMs: number | null = null;
    try {
      mtimeMs = statSync(lockPath).mtimeMs;
    } catch {
      // File disappeared between read and stat.
    }
    return {
      token,
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      mtimeMs,
    };
  } catch {
    return null;
  }
}

/**
 * A POSIX lock is stale when its owner PID has exited. Empty or malformed
 * lock files are only considered stale after a short grace period so an
 * old-version process mid-write is not preempted.
 */
function isPosixLockStale(snapshot: LockSnapshot | null, malformedGraceMs: number): boolean {
  if (!snapshot) return false;
  if (snapshot.pid !== null) return !pidIsAlive(snapshot.pid);
  if (snapshot.mtimeMs === null) return false;
  return Date.now() - snapshot.mtimeMs > malformedGraceMs;
}

/**
 * Remove a lock only when it still contains exactly our ownership token.
 * A missing file or a different token is a no-op (already released, or a
 * successor owns it). Other failures are retried briefly while the token
 * still matches, then thrown: silently leaking our token would leave a
 * live-PID lock file that blocks every later acquisition until timeout,
 * and reporting success would hide that. Read errors other than ENOENT
 * are thrown without deleting, since ownership cannot be verified.
 */
function releaseLockFile(lockPath: string, token: string): void {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    let content: string;
    try {
      content = readFileSync(lockPath, 'utf-8');
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw error;
    }
    if (content !== token) return;
    try {
      unlinkSync(lockPath);
      return;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      lastError = error;
      Atomics.wait(lockWait, 0, 0, 10);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Unable to release spool lock ${lockPath}.`);
}

/**
 * Stale-recovery mutual exclusion: candidate election.
 *
 * Why not a lock *file* stolen by rename? The previous protocol observed a
 * stale recovery file, revalidated it, and then renamed a prepared temp file
 * over it. Revalidation and rename are not atomic together: two contenders
 * can both validate the same dead lock, the first publishes its live mutex,
 * and the second's rename then overwrites that live mutex. Both believe they
 * own recovery and both can replace the main lock and enter the protected
 * callback. Token-checked release cannot repair this: the damage is the
 * second contender's *acquisition* of a mutex that was already owned. Any
 * protocol whose loser performs an unconditional rename/unlink on the shared
 * pathname can move or delete a live successor's lock, so pathname stealing
 * is unfixable in principle with link/unlink/rename alone.
 *
 * Election protocol instead (no contender ever touches another contender's
 * file):
 * - Each contender publishes exactly one uniquely named candidate file in
 *   `${lock}.recover.d/`: the complete `pid\nstartMs\nrandom\n` record is
 *   written and fsynced in a private temp file, renamed onto the unique
 *   candidate name, and stamped with utimes at visibility time — so nobody
 *   can observe or remove a partial candidate, and the ordering mtime is
 *   valid when the candidate becomes visible.
 * - The recovery winner is the unique minimum by candidate mtime among
 *   candidates whose PID is alive. mtime is kernel-assigned at
 *   write/close time, so a candidate that completed publication earlier can
 *   never sort after one that completed later. A later publisher therefore
 *   can never win an election that an earlier, still-live publisher already
 *   won or will win — this publish-order property is what makes agreement
 *   safe: if X is inside recovery, X's candidate is visible and live in
 *   every concurrent listing, and any later publisher sorts after X.
 * - A candidate whose PID is dead is ignored (crash recovery) and may be
 *   unlinked by anyone; unlinking it cannot affect its dead owner.
 * - A partial/malformed candidate blocks election (conservative maybe-live)
 *   until its mtime is older than the grace period, after which it is
 *   abandoned. A stalled publisher that later completes its write gets a
 *   fresh mtime, so it sorts after anyone who legitimately won meanwhile.
 * - An exact mtime tie for the minimum yields no winner: readers observe
 *   identical metadata for the same inode, so a tie is detected everywhere
 *   and fails safe (timeout) instead of electing two winners.
 * - Ordering assumption (explicit contract): candidate mtimes are assigned
 *   by the same host kernel clock, and assignment must be monotonic
 *   non-decreasing in publication-completion order for candidates published
 *   while contention is active. Ordinary slewed clock adjustments preserve
 *   this; a stepped backward adjustment (admin action, VM snapshot restore)
 *   landing inside an active contention window could assign a later
 *   publication an earlier mtime and is outside the supported contract.
 *   POSIX pathname operations offer no compare-and-swap, so this assumption
 *   is what the election ordering rests on; the deterministic tests force
 *   every other interleaving. Independent backstops narrow the residual
 *   risk: the reclaimer re-reads and re-confirms the stale main token
 *   immediately before renaming (after election), re-verifies token and
 *   election after renaming, and never replaces a main lock whose recorded
 *   owner PID is alive. The spool and recovery directories are assumed to
 *   be on a local filesystem with coherent same-host metadata visibility.
 * - Releasing recovery unlinks only the releaser's own unique candidate
 *   file, so delayed cleanup can never remove a successor's claim.
 *
 * Only the elected reclaimer replaces a stale main lock (by rename, which
 * keeps the main pathname occupied), and it re-verifies election both before
 * and after the rename. Everyone else waits for the main lock to change.
 */
const RECOVERY_DIR_SUFFIX = '.recover.d';
const CANDIDATE_PREFIX = 'c-';
const TEST_BARRIER_ENV = 'DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR';
const TEST_PRE_PUBLISH_BARRIER_ENV = 'DEJAVU_SPOOL_LOCK_TEST_PRE_PUBLISH_BARRIER_DIR';
const TEST_PRE_LINK_BARRIER_ENV = 'DEJAVU_SPOOL_LOCK_TEST_PRE_LINK_BARRIER_DIR';

interface RecoveryCandidate {
  path: string;
  name: string;
  pid: number;
  startMs: number;
  token: string;
  mtimeMs: number;
}

interface RecoverySession {
  dir: string;
  path: string;
  token: string;
  barrierDone: boolean;
}

export interface RecoveryElection {
  winner: RecoveryCandidate | null;
  contenders: RecoveryCandidate[];
  blocked: boolean;
}

function recoveryDirFor(lockPath: string): string {
  return `${lockPath}${RECOVERY_DIR_SUFFIX}`;
}

function ensureRecoveryDir(lockPath: string): string {
  const dir = recoveryDirFor(lockPath);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch (error) {
    if (errorCode(error) !== 'EEXIST' && errorCode(error) !== 'ENOTDIR') throw error;
  }
  // Something non-directory occupies the path (e.g. a foreign file). Only an
  // aged file may be removed; a young one means another actor is mid-setup,
  // so surface EEXIST and let the caller's retry loop wait.
  const stat = statSync(dir);
  if (stat.isDirectory()) return dir;
  if (Date.now() - stat.mtimeMs > RECOVERY_LOCK_GRACE_MS) {
    unlinkSync(dir);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }
  throw new Error(`Recovery path ${dir} is occupied by a non-directory file.`);
}

function parseRecoveryCandidate(content: string): { pid: number; startMs: number; token: string } | null {
  const match = /^(\d+)\n(\d+)\n([0-9a-f]{16})\n?$/.exec(content);
  if (!match) return null;
  const pid = Number(match[1]);
  const startMs = Number(match[2]);
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(startMs) || startMs <= 0) return null;
  return { pid, startMs, token: match[3] };
}

/**
 * Publish this process's single recovery candidate. Publication completion
 * time (the file mtime after write/close) is the election ordering key.
 */
function publishRecoveryCandidate(lockPath: string): RecoverySession {
  const dir = ensureRecoveryDir(lockPath);
  // Test-only hook (no-op unless the pre-publish barrier env var is set):
  // pause after obtaining the directory path but before creating the
  // candidate, reproducing the publisher-vs-last-releaser lifecycle race.
  const prePublishBarrierDir = process.env[TEST_PRE_PUBLISH_BARRIER_ENV];
  if (prePublishBarrierDir) signalTestBarrier(prePublishBarrierDir);
  const random = randomBytes(8).toString('hex');
  const token = `${process.pid}\n${Date.now()}\n${random}\n`;
  const path = join(dir, `${CANDIDATE_PREFIX}${process.pid}-${random}`);
  // Publish atomically: write the complete record to a private temp file,
  // fsync, then rename onto the unique candidate name. Election readers
  // therefore only ever observe complete candidates (or blockers for
  // foreign partial files), and a stalled publisher's temp file (prefix
  // 't-', ignored by election) can neither be observed partially nor be
  // cleaned up from under it. The ordering mtime is stamped with utimes
  // after the rename, so it is valid at the moment the candidate becomes
  // visible; readers racing the utimes see the earlier temp mtime, which
  // only makes this candidate sort earlier and block others conservatively.
  const tempPath = join(dir, `t-${process.pid}-${random}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tempPath, 'wx', 0o600);
    writeAllSync(fd, token);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tempPath, path);
    // Numeric seconds retain sub-millisecond precision through utimes
    // (Date truncates to whole milliseconds), so distinct publications do not
    // collapse into false exact-mtime ties that fail closed forever.
    const publishedAt = (performance.timeOrigin + performance.now()) / 1000;
    utimesSync(path, publishedAt, publishedAt);
  } catch (error) {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tempPath); } catch { /* ignore */ }
    try { unlinkSync(path); } catch { /* ignore */ }
    throw error;
  }
  return { dir, path, token, barrierDone: false };
}

/**
 * Evaluate one listing of the recovery directory. Deterministic given the
 * directory contents and PID liveness: the winner is the unique
 * minimum-mtime live candidate, or null when blocked/tied/empty.
 */
function evaluateRecoveryCandidates(dir: string): RecoveryElection {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return { winner: null, contenders: [], blocked: false };
  }
  const contenders: RecoveryCandidate[] = [];
  let blocked = false;
  for (const name of names) {
    if (!name.startsWith(CANDIDATE_PREFIX)) continue;
    const path = join(dir, name);
    // Read before stat: for a candidate whose write has completed, the
    // subsequent stat observes the final write mtime that orders the
    // election, never a pre-write timestamp from an open-but-unwritten file.
    let content: string;
    try {
      content = readFileSync(path, 'utf-8');
    } catch (error) {
      // Only ENOENT means the owner released the candidate. Any other error
      // leaves this contender's liveness inconclusive: block the election
      // rather than omitting a possibly-live candidate and electing another.
      if (errorCode(error) !== 'ENOENT') blocked = true;
      continue;
    }
    let stat;
    try {
      stat = statSync(path);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') blocked = true;
      continue;
    }
    if (!stat.isFile()) continue;
    const parsed = parseRecoveryCandidate(content);
    if (parsed && pidIsAlive(parsed.pid)) {
      contenders.push({ path, name, pid: parsed.pid, startMs: parsed.startMs, token: parsed.token, mtimeMs: stat.mtimeMs });
    } else if (parsed) {
      // Dead owner's straggler: ignored for election, safe to unlink.
      try { unlinkSync(path); } catch { /* ignore */ }
    } else if (Date.now() - stat.mtimeMs <= RECOVERY_LOCK_GRACE_MS) {
      blocked = true; // Partial write by a possibly-live publisher.
    } else {
      // Abandoned partial candidate (publisher crashed mid-write).
      try { unlinkSync(path); } catch { /* ignore */ }
    }
  }
  contenders.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
  const tied = contenders.length > 1 && contenders[0].mtimeMs === contenders[1].mtimeMs;
  return { winner: blocked || tied || contenders.length === 0 ? null : contenders[0], contenders, blocked };
}

function isRecoveryWinner(session: RecoverySession): boolean {
  return evaluateRecoveryCandidates(session.dir).winner?.path === session.path;
}

/**
 * Release only our own candidate; delayed cleanup cannot harm a successor.
 * The recovery directory itself is intentionally never removed here: a
 * publisher may already hold the directory path from ensureRecoveryDir()
 * and be about to create its candidate inside it, so rmdir-ing an empty
 * directory would race that creation and fail it with ENOENT. An empty
 * retained directory is harmless.
 */
function releaseRecoverySession(session: RecoverySession | null): void {
  if (!session) return;
  try { unlinkSync(session.path); } catch { /* ignore */ }
}

/**
 * Test-only synchronization hook (isolated from production behavior): when
 * DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR is set, a contender that has published
 * its candidate signals readiness and waits for a `go` file. This lets tests
 * deterministically pause every contender after stale observation and
 * candidate publication, before the election decision. No-op otherwise.
 */
function testBarrierAfterPublish(session: RecoverySession): void {
  void session;
  const barrierDir = process.env[TEST_BARRIER_ENV];
  if (!barrierDir) return;
  signalTestBarrier(barrierDir);
}

/** Signal readiness in a test barrier directory and wait for `go`. */
function signalTestBarrier(barrierDir: string): void {
  try {
    mkdirSync(barrierDir, { recursive: true, mode: 0o700 });
    const stamp = `${process.pid}-${randomBytes(4).toString('hex')}`;
    writeFileSyncForBarrier(join(barrierDir, `ready-${stamp}`));
    const deadline = Date.now() + 15000;
    while (!existsSync(join(barrierDir, 'go')) && Date.now() < deadline) {
      Atomics.wait(lockWait, 0, 0, 5);
    }
  } catch {
    // A broken test barrier must never break locking.
  }
}

function writeFileSyncForBarrier(path: string): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeAllSync(fd, 'ready\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Reclaim a stale main lock while holding recovery election. Election is
 * checked first, then the stale main token is read and immediately
 * re-confirmed, so a contender that stalls after winning election re-reads
 * the main lock before renaming and aborts if a successor's live token has
 * replaced the stale one in the meantime. After the rename (which keeps the
 * main pathname occupied, so the link-create fast path can never slip into
 * a gap), both the published token and election are re-verified.
 */
function tryReplaceStalePosixLock(lockPath: string, token: string, session: RecoverySession | null): boolean {
  if (!session) return false;
  if (!isRecoveryWinner(session)) return false;

  const snapshot = lockSnapshot(lockPath);
  if (!snapshot) return false;
  if (!isPosixLockStale(snapshot, MALFORMED_LOCK_GRACE_MS)) return false;

  const confirmed = lockSnapshot(lockPath);
  if (!confirmed || confirmed.token !== snapshot.token) return false;
  if (!isPosixLockStale(confirmed, MALFORMED_LOCK_GRACE_MS)) return false;

  replaceLockAtomically(lockPath, token);
  const publishedMain = lockSnapshot(lockPath);
  if (publishedMain?.token !== token || !isRecoveryWinner(session)) {
    releaseLockFile(lockPath, token);
    return false;
  }
  return true;
}

function acquireSpoolLockPosix(lockPath: string): string {
  const token = newLockToken();
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let recovery: RecoverySession | null = null;
  try {
    while (true) {
      if (createLockAtomically(lockPath, token)) return token;

      const snapshot = lockSnapshot(lockPath);
      if (isPosixLockStale(snapshot, MALFORMED_LOCK_GRACE_MS)) {
        recovery ??= publishRecoveryCandidate(lockPath);
        if (!recovery.barrierDone) {
          testBarrierAfterPublish(recovery);
          recovery.barrierDone = true;
        }
        if (tryReplaceStalePosixLock(lockPath, token, recovery)) return token;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
      Atomics.wait(lockWait, 0, 0, 10);
    }
  } finally {
    releaseRecoverySession(recovery);
  }
}

/**
 * Test-only surface (see testBarrierAfterPublish): lets deterministic
 * concurrency tests exercise token-checked release and election evaluation
 * directly. Not part of the production locking path.
 */
export const spoolLockTestHooks = {
  releaseLockFile,
  evaluateRecoveryCandidates: (lockPath: string): RecoveryElection =>
    evaluateRecoveryCandidates(recoveryDirFor(lockPath)),
  recoveryDirFor,
};

export function withSpoolLockSync<T>(spoolPath: string, operation: () => T): T {
  const lockPath = `${spoolPath}.lock`;
  if (process.platform === 'win32') {
    const lockFd = acquireSpoolLockWindows(lockPath);
    try {
      return operation();
    } finally {
      try {
        unlinkSync(lockPath);
      } finally {
        closeSync(lockFd);
      }
    }
  }
  const token = acquireSpoolLockPosix(lockPath);
  // Preserve a callback error over a release failure, but never report
  // success when the callback succeeded and lock release failed.
  let result!: T;
  let callbackError: unknown;
  let hasCallbackError = false;
  try {
    result = operation();
  } catch (error) {
    callbackError = error;
    hasCallbackError = true;
  }
  try {
    releaseLockFile(lockPath, token);
  } catch (releaseError) {
    if (!hasCallbackError) throw releaseError;
  }
  if (hasCallbackError) throw callbackError;
  return result;
}
