import { spawnSync } from 'child_process';
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeSync } from 'fs';

const lockWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

function recoverAbandonedLock(lockPath: string): boolean {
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
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      return code !== 'ESRCH';
    }
  } catch {
    return false;
  }
}

function acquireSpoolLock(lockPath: string): number {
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
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code !== 'EEXIST') throw error;
      if (existsSync(lockPath) && (!lockOwnerIsAlive(lockPath) || Date.now() >= nextRecoveryAttempt)) {
        nextRecoveryAttempt = Date.now() + 1000;
        if (recoverAbandonedLock(lockPath)) continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for spool lock ${lockPath}.`);
      Atomics.wait(lockWait, 0, 0, 10);
    }
  }
}

export function withSpoolLockSync<T>(spoolPath: string, operation: () => T): T {
  const lockPath = `${spoolPath}.lock`;
  const lockFd = acquireSpoolLock(lockPath);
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
