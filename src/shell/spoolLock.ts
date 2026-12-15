import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'fs';

const lockWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const RECOVERY_LOCK_GRACE_MS = 2000;
const MALFORMED_LOCK_GRACE_MS = 2000;
const LOCK_TIMEOUT_MS = 30_000;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String(error.code) : undefined;
}

function recoverAbandonedLockWindows(lockPath: string): boolean {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
$stream = $null
try {
  $stream = [System.IO.FileStream]::new($env:DEJAVU_SPOOL_LOCK, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Delete)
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

function lockOwnerIsAlive(lockPath: string): boolean {
  try {
    const pid = Number.parseInt(readFileSync(lockPath, 'utf-8').trim(), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    return pidIsAlive(pid);
  } catch {
    return false;
  }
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

/** Acquire the Windows spool lock using the existing open('wx') contract. */
function acquireSpoolLockWindows(lockPath: string): number {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let nextRecoveryAttempt = 0;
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
      if (existsSync(lockPath) && (!lockOwnerIsAlive(lockPath) || Date.now() >= nextRecoveryAttempt)) {
        nextRecoveryAttempt = Date.now() + 1000;
        if (recoverAbandonedLockWindows(lockPath)) continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
      Atomics.wait(lockWait, 0, 0, 10);
    }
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

/** Remove a lock only when it still contains exactly our ownership token. */
function releaseLockFile(lockPath: string, token: string): void {
  try {
    if (readFileSync(lockPath, 'utf-8') === token) unlinkSync(lockPath);
  } catch {
    // Already removed, replaced, or unreadable: never delete another owner's lock.
  }
}

/**
 * Acquire the recovery mutex. Recovery of an abandoned recovery mutex uses an
 * atomic rename-replace, never a pathname unlink after a stale check, so a
 * live replacement can never be removed by a delayed recoverer.
 */
function tryAcquireRecoveryLock(recoveryPath: string): string | null {
  const token = newLockToken();
  if (createLockAtomically(recoveryPath, token)) return token;

  const snapshot = lockSnapshot(recoveryPath);
  if (!isPosixLockStale(snapshot, RECOVERY_LOCK_GRACE_MS)) return null;

  // Re-read immediately before replacing: only abandon a mutex whose owner is
  // still gone and whose token has not changed under us.
  const confirmed = lockSnapshot(recoveryPath);
  if (!confirmed || confirmed.token !== snapshot!.token || !isPosixLockStale(confirmed, RECOVERY_LOCK_GRACE_MS)) {
    return null;
  }
  replaceLockAtomically(recoveryPath, token);
  const published = lockSnapshot(recoveryPath);
  return published && published.token === token ? token : null;
}

/**
 * Reclaim a stale main lock while holding the recovery mutex.
 *
 * The replacement is an atomic rename over the old lock: the pathname is never
 * absent, so a concurrent first-writer-wins acquisition cannot observe a gap.
 * After publishing we verify both the main lock token and that we still own the
 * recovery mutex. Only the process that observes both can enter the protected
 * callback; a recoverer that lost the race releases its own token and retries.
 */
function tryReplaceStalePosixLock(lockPath: string, token: string, driver: string | null): boolean {
  if (!driver) return false;
  try {
    const snapshot = lockSnapshot(lockPath);
    if (!snapshot) return false;
    if (!isPosixLockStale(snapshot, MALFORMED_LOCK_GRACE_MS)) return false;

    // Re-check identity immediately before the atomic replace. The rename
    // keeps the pathname occupied, so only recovery holders can change it.
    const confirmed = lockSnapshot(lockPath);
    if (!confirmed || confirmed.token !== snapshot.token) return false;
    if (!isPosixLockStale(confirmed, MALFORMED_LOCK_GRACE_MS)) return false;

    replaceLockAtomically(lockPath, token);
    const publishedMain = lockSnapshot(lockPath);
    const publishedDriver = lockSnapshot(`${lockPath}.recover`);
    if (publishedMain?.token !== token || publishedDriver?.token !== driver) {
      releaseLockFile(lockPath, token);
      return false;
    }
    return true;
  } finally {
    releaseLockFile(`${lockPath}.recover`, driver);
  }
}

function acquireSpoolLockPosix(lockPath: string): string {
  const token = newLockToken();
  const recoveryPath = `${lockPath}.recover`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    if (createLockAtomically(lockPath, token)) return token;

    const snapshot = lockSnapshot(lockPath);
    if (isPosixLockStale(snapshot, MALFORMED_LOCK_GRACE_MS)) {
      const driver = tryAcquireRecoveryLock(recoveryPath);
      if (tryReplaceStalePosixLock(lockPath, token, driver)) return token;
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
    Atomics.wait(lockWait, 0, 0, 10);
  }
}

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
  try {
    return operation();
  } finally {
    releaseLockFile(lockPath, token);
  }
}
