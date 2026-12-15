import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';

const lockModuleUrl = pathToFileURL(join(process.cwd(), 'src', 'shell', 'spoolLock.ts')).href;

interface ChildResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runLockChild(spoolPath: string, rounds: number): Promise<ChildResult> {
  const script = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { readFileSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const rounds = Number(process.argv[2]);
const wait = new Int32Array(new SharedArrayBuffer(4));
for (let index = 0; index < rounds; index++) {
  withSpoolLockSync(spoolPath, () => {
    let value = 0;
    try { value = Number(readFileSync(spoolPath, 'utf-8')) || 0; } catch {}
    Atomics.wait(wait, 0, 0, 3);
    writeFileSync(spoolPath, String(value + 1));
  });
}
`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--experimental-strip-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      script,
      spoolPath,
      String(rounds),
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf-8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe.runIf(process.platform !== 'win32')('POSIX spool lock concurrency', () => {
  it('serializes concurrent processes while recovering a stale lock exactly once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-spool-lock-'));
    try {
      const spoolPath = join(dir, 'counter.txt');
      writeFileSync(spoolPath, '0', 'utf-8');
      const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
      if (!exited.pid) throw new Error('failed to obtain exited pid');
      const lockPath = `${spoolPath}.lock`;
      writeFileSync(lockPath, `${exited.pid}\n`, 'utf-8');

      const workers = 6;
      const rounds = 5;
      const results = await Promise.all(
        Array.from({ length: workers }, () => runLockChild(spoolPath, rounds)),
      );
      for (const result of results) {
        expect(result.code, result.stderr).toBe(0);
      }
      expect(readFileSync(spoolPath, 'utf-8')).toBe(String(workers * rounds));
      expect(existsSync(lockPath)).toBe(false);
      expect(existsSync(`${lockPath}.recover`)).toBe(false);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it('publishes complete lock contents atomically to concurrent readers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-spool-lock-atomic-'));
    let exitPromise: Promise<ChildResult> | null = null;
    try {
      const spoolPath = join(dir, 'counter.txt');
      writeFileSync(spoolPath, '0', 'utf-8');
      const lockPath = `${spoolPath}.lock`;
      const enteredPath = join(dir, 'entered');
      const releasePath = join(dir, 'release');
      const script = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const enteredPath = process.argv[2];
const releasePath = process.argv[3];
withSpoolLockSync(spoolPath, () => {
  writeFileSync(enteredPath, 'locked');
  // Hold the lock until the parent acknowledges that it sampled the contents.
  const wait = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(releasePath)) Atomics.wait(wait, 0, 0, 5);
});
`;
      const child = spawn(process.execPath, [
        '--experimental-strip-types',
        '--no-warnings',
        '--input-type=module',
        '-e',
        script,
        spoolPath,
        enteredPath,
        releasePath,
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      exitPromise = new Promise<ChildResult>((resolve, reject) => {
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
        child.on('error', reject);
        child.on('close', (code) => resolve({ code, stdout: '', stderr }));
      });

      const deadline = Date.now() + 5000;
      while (!existsSync(enteredPath)) {
        if (Date.now() >= deadline) throw new Error('child never entered the protected section');
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      // The child is still holding the lock, so the read cannot race release.
      const observedContent = readFileSync(lockPath, 'utf-8');
      expect(observedContent).toMatch(/^\d+\n[0-9a-f]{16}\n$/);
      writeFileSync(releasePath, 'release');
      const result = await exitPromise;
      expect(result.code, result.stderr).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      // Always release the child, even if an assertion failed before acknowledgement.
      try { writeFileSync(join(dir, 'release'), 'release'); } catch { /* already released */ }
      if (exitPromise) await exitPromise.catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
