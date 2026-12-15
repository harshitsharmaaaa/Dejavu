import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { closeSync, existsSync, linkSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'fs';

const lockWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const RECOVERY_LOCK_GRACE_MS = 2000;
const MALFORMED_LOCK_GRACE_MS = 2000;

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

/** Acquire the Windows spool lock using the existing open('wx') contract. */
function acquireSpoolLockWindows(lockPath: string): number {
  const deadline = Date.now() + 30_000;
  let nextRecoveryAttempt = 0;
  while (true) {
    try {
      const fd = openSync(lockPath, 'wx', 0o600);
      try {
        writeSync(fd, `${process.pid}\n`, null, 'utf-8');
        return fd;
      } catch (error) {
        closeSync(fd);
        unlinkSync(lockPath);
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

/**
 * Create a lock file whose complete contents are visible atomically.
 *
 * The token is written to a private temporary file in the same directory and
 * then hard-linked into place. `link` fails with EEXIST if the lock already
 * exists, so no process can observe an empty or partially-written PID file.
 */
function createLockAtomically(lockPath: string, token: string): boolean {
  const tempPath = `${lockPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(tempPath, 'wx', 0o600);
    writeSync(fd, token, null, 'utf-8');
    closeSync(fd);
    fd = null;
    try {
      linkSync(tempPath, lockPath);
      return true;
    } catch (error) {
      if (errorCode(error) === 'EEXIST') return false;
      throw error;
    }
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    try { unlinkSync(tempPath); } catch { /* ignore */ }
  }
}

function lockOwnerInfo(lockPath: string): { pid: number | null; mtimeMs: number | null } {
  try {
    const content = readFileSync(lockPath, 'utf-8');
    const firstLine = content.split('\n', 1)[0].trim();
    const pid = /^\d+$/.test(firstLine) ? Number(firstLine) : NaN;
    let mtimeMs: number | null = null;
    try {
      mtimeMs = statSync(lockPath).mtimeMs;
    } catch {
      // File disappeared between read and stat.
    }
    return {
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      mtimeMs,
    };
  } catch {
    return { pid: null, mtimeMs: null };
  }
}

/**
 * A POSIX lock is stale when its owner PID has exited. Empty or malformed
 * lock files are only considered stale after a short grace period so an
 * old-version process mid-write is not preempted.
 */
function isPosixLockStale(lockPath: string, malformedGraceMs: number): boolean {
  const info = lockOwnerInfo(lockPath);
  if (info.pid !== null) return !pidIsAlive(info.pid);
  if (info.mtimeMs === null) return false;
  return Date.now() - info.mtimeMs > malformedGraceMs;
}

function releaseRecoveryLock(recoveryPath: string, token: string): void {
  try {
    if (readFileSync(recoveryPath, 'utf-8') === token) unlinkSync(recoveryPath);
  } catch {
    // Already removed or unreadable.
  }
}

function tryAcquireRecoveryLock(recoveryPath: string): string | null {
  const token = newLockToken();
  if (createLockAtomically(recoveryPath, token)) return token;
  if (isPosixLockStale(recoveryPath, RECOVERY_LOCK_GRACE_MS)) {
    try {
      if (isPosixLockStale(recoveryPath, RECOVERY_LOCK_GRACE_MS)) unlinkSync(recoveryPath);
    } catch {
      // Another process recovered it first.
    }
  }
  return null;
}

/**
 * Serialize stale-lock reclamation with a short-lived recovery mutex. The
 * stale check is repeated while holding the mutex, so two processes racing to
 * recover the same dead lock cannot unlink a freshly-acquired live lock.
 */
function tryRecoverStalePosixLock(lockPath: string): boolean {
  const recoveryPath = `${lockPath}.recover`;
  const token = tryAcquireRecoveryLock(recoveryPath);
  if (!token) return false;
  try {
    if (!existsSync(lockPath)) return true;
    if (!isPosixLockStale(lockPath, MALFORMED_LOCK_GRACE_MS)) return false;
    try {
      unlinkSync(lockPath);
      return true;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return true;
      return false;
    }
  } finally {
    releaseRecoveryLock(recoveryPath, token);
  }
}

function acquireSpoolLockPosix(lockPath: string): string {
  const token = newLockToken();
  const deadline = Date.now() + 30_000;
  while (true) {
    if (createLockAtomically(lockPath, token)) return token;
    if (isPosixLockStale(lockPath, MALFORMED_LOCK_GRACE_MS)) {
      tryRecoverStalePosixLock(lockPath);
    }
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
    Atomics.wait(lockWait, 0, 0, 10);
  }
}

function releaseSpoolLockPosix(lockPath: string, token: string): void {
  try {
    if (readFileSync(lockPath, 'utf-8') === token) unlinkSync(lockPath);
  } catch {
    // Lock was already removed.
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
    releaseSpoolLockPosix(lockPath, token);
  }
}
