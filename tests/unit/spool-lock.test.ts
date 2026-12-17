import { describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { spoolLockTestHooks } from '../../src/shell/spoolLock.js';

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

function deadPid(): number {
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
  if (!exited.pid) throw new Error('failed to obtain exited pid');
  return exited.pid;
}

/** Seed a stale main lock (dead owner) forcing every contender into recovery. */
function seedStaleMainLock(spoolPath: string): void {
  writeFileSync(`${spoolPath}.lock`, `${deadPid()}\n0123456789abcdef\n`, 'utf-8');
}

/** Seed a recovery candidate file with a chosen owner PID and mtime. */
function seedRecoveryCandidate(lockPath: string, pid: number, mtime: Date): string {
  const dir = spoolLockTestHooks.recoveryDirFor(lockPath);
  mkdirSync(dir, { recursive: true });
  const rand = Math.random().toString(16).slice(2, 18).padEnd(16, '0');
  const name = `c-${pid}-${rand}`;
  const path = join(dir, name);
  writeFileSync(path, `${pid}\n${mtime.getTime()}\n${rand}\n`, 'utf-8');
  utimesSync(path, mtime, mtime);
  return path;
}

function listCandidateFiles(lockPath: string): string[] {
  const dir = spoolLockTestHooks.recoveryDirFor(lockPath);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.startsWith('c-'));
}

async function waitForCondition(check: () => boolean, description: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function spawnLockScriptChild(script: string, args: string[], extraEnv: Record<string, string> = {}) {
  const child = spawn(process.execPath, [
    '--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script, ...args,
  ], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...extraEnv } });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf-8'); });
  let exited = false;
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => { exited = true; resolve({ code, signal }); });
  });
  return { child, exit, stderr: () => stderr, hasExited: () => exited };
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
      expect(listCandidateFiles(lockPath)).toEqual([]);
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

  it('elects the unique minimum-mtime live candidate and ignores dead or abandoned ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-election-unit-'));
    try {
      const lockPath = join(dir, 'spool.jsonl.lock');
      const now = Date.now();
      const live = process.pid;
      const early = seedRecoveryCandidate(lockPath, live, new Date(now - 20000));
      const late = seedRecoveryCandidate(lockPath, live, new Date(now - 10000));
      const dead = seedRecoveryCandidate(lockPath, deadPid(), new Date(now - 30000));

      let election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.winner?.path).toBe(early);
      expect(election.blocked).toBe(false);
      // The dead owner's straggler is cleaned up by evaluation.
      expect(existsSync(dead)).toBe(false);
      expect(existsSync(late)).toBe(true);

      rmSync(join(spoolLockTestHooks.recoveryDirFor(lockPath), early.split('/').pop()!), { force: true });
      election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.winner?.path).toBe(late);

      // Exact mtime tie for the minimum: no winner (fail safe, never two).
      const tieA = seedRecoveryCandidate(lockPath, live, new Date(now - 40000));
      const tieB = seedRecoveryCandidate(lockPath, live, new Date(now - 40000));
      election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.winner).toBeNull();
      expect(tieA).not.toBe(tieB);

      // A young partial candidate blocks election; an aged one is abandoned.
      for (const p of [late, tieA, tieB]) rmSync(p, { force: true });
      const winner = seedRecoveryCandidate(lockPath, live, new Date(now - 5000));
      const partial = join(spoolLockTestHooks.recoveryDirFor(lockPath), 'c-partial');
      writeFileSync(partial, 'garbage', 'utf-8');
      election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.blocked).toBe(true);
      expect(election.winner).toBeNull();
      utimesSync(partial, new Date(now - 60000), new Date(now - 60000));
      election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.winner?.path).toBe(winner);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('admits exactly one of two barrier-synchronized stale-recovery contenders', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-recovery-race-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const barrierDir = join(dir, 'barrier');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      seedStaleMainLock(spoolPath);
      // Two stale recovery candidates from dead owners: both contenders must
      // ignore them and race only against each other.
      seedRecoveryCandidate(lockPath, deadPid(), new Date(Date.now() - 60000));
      seedRecoveryCandidate(lockPath, deadPid(), new Date(Date.now() - 60000));

      const script = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
const [spoolPath, id, workDir] = process.argv.slice(1);
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/active-' + id, '1');
  appendFileSync(workDir + '/events', 'enter:' + id + '\\n');
  while (!existsSync(workDir + '/release-' + id)) Atomics.wait(wait, 0, 0, 5);
  appendFileSync(workDir + '/events', 'exit:' + id + '\\n');
  unlinkSync(workDir + '/active-' + id);
});
`;
      for (const id of ['a', 'b']) {
        children.push(spawnLockScriptChild(
          script,
          [spoolPath, id, dir],
          { DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR: barrierDir },
        ));
      }

      // Deterministic interleaving: both contenders have observed the stale
      // main lock and published recovery candidates, and both are paused
      // before the election decision.
      await waitForCondition(
        () => existsSync(barrierDir) && readdirSync(barrierDir).filter((n) => n.startsWith('ready-')).length === 2,
        'both contenders to reach the recovery barrier',
      );
      for (const c of children) expect(c.hasExited()).toBe(false);
      writeFileSync(join(barrierDir, 'go'), 'go');

      const activeIds = () => readdirSync(dir).filter((n) => n.startsWith('active-')).map((n) => n.slice('active-'.length));
      await waitForCondition(() => activeIds().length === 1, 'first contender to enter');
      const winner = activeIds()[0];

      // While the winner holds the section, the loser must not enter.
      let maxConcurrent = 1;
      const sampleUntil = Date.now() + 400;
      while (Date.now() < sampleUntil) {
        maxConcurrent = Math.max(maxConcurrent, activeIds().length);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(maxConcurrent).toBe(1);
      expect(readFileSync(join(dir, 'events'), 'utf-8')).toBe(`enter:${winner}\n`);

      writeFileSync(join(dir, `release-${winner}`), 'release');
      const loser = winner === 'a' ? 'b' : 'a';
      await waitForCondition(() => activeIds().join() === loser, 'second contender to enter after first release');
      writeFileSync(join(dir, `release-${loser}`), 'release');

      for (const c of children) {
        const result = await c.exit;
        expect(result.code, c.stderr()).toBe(0);
      }
      expect(readFileSync(join(dir, 'events'), 'utf-8')).toBe(
        `enter:${winner}\nexit:${winner}\nenter:${loser}\nexit:${loser}\n`,
      );
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { mkdirSync(barrierDir, { recursive: true }); writeFileSync(join(barrierDir, 'go'), 'go'); } catch { /* ignore */ }
      for (const id of ['a', 'b']) {
        try { writeFileSync(join(dir, `release-${id}`), 'release'); } catch { /* ignore */ }
      }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('never overlaps protected sections under multi-process contention (max owners = 1)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-max-owners-'));
    const spoolPath = join(dir, 'counter.txt');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '0', 'utf-8');
      seedStaleMainLock(spoolPath);
      seedRecoveryCandidate(`${spoolPath}.lock`, deadPid(), new Date(Date.now() - 60000));

      const script = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { appendFileSync, existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const rounds = Number(process.argv[3]);
const wait = new Int32Array(new SharedArrayBuffer(4));
for (let round = 0; round < rounds; round++) {
  withSpoolLockSync(spoolPath, () => {
    const marker = workDir + '/active-' + process.pid + '-' + round;
    writeFileSync(marker, '1');
    const concurrent = readdirSync(workDir).filter((n) => n.startsWith('active-')).length;
    appendFileSync(workDir + '/observed', concurrent + '\\n');
    let value = 0;
    try { value = Number(readFileSync(spoolPath, 'utf-8')) || 0; } catch {}
    Atomics.wait(wait, 0, 0, 3);
    writeFileSync(spoolPath, String(value + 1));
    unlinkSync(marker);
  });
}
`;
      const workers = 4;
      const rounds = 6;
      for (let i = 0; i < workers; i++) {
        children.push(spawnLockScriptChild(script, [spoolPath, dir, String(rounds)]));
      }
      for (const c of children) {
        const result = await c.exit;
        expect(result.code, c.stderr()).toBe(0);
      }
      expect(readFileSync(spoolPath, 'utf-8')).toBe(String(workers * rounds));
      const observed = readFileSync(join(dir, 'observed'), 'utf-8').trim().split('\n').map(Number);
      expect(observed).toHaveLength(workers * rounds);
      expect(Math.max(...observed)).toBe(1);
      expect(existsSync(`${spoolPath}.lock`)).toBe(false);
      expect(listCandidateFiles(`${spoolPath}.lock`)).toEqual([]);
    } finally {
      for (const c of children) c.child.kill();
      for (const c of children) await c.exit.catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('recovers after the recovery owner crashes and rejects the dead token release', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-crash-recovery-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      seedStaleMainLock(spoolPath);

      const holdScript = (insideName: string, releaseName: string) => `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/${insideName}', 'inside');
  while (!existsSync(workDir + '/${releaseName}')) Atomics.wait(wait, 0, 0, 5);
});
`;
      const crashed = spawnLockScriptChild(holdScript('a-inside', 'release-a'), [spoolPath, dir]);
      children.push(crashed);
      await waitForCondition(() => existsSync(join(dir, 'a-inside')), 'owner A to enter');
      const tokenA = readFileSync(lockPath, 'utf-8');
      expect(tokenA).toMatch(new RegExp(`^${crashed.child.pid}\\n[0-9a-f]{16}\\n$`));

      // Kill the owner mid-section: its main token and recovery candidate
      // become stragglers owned by a dead PID.
      crashed.child.kill('SIGKILL');
      const crashResult = await crashed.exit;
      expect(crashResult.signal).toBe('SIGKILL');
      expect(readFileSync(lockPath, 'utf-8')).toBe(tokenA);

      const successor = spawnLockScriptChild(holdScript('b-inside', 'release-b'), [spoolPath, dir]);
      children.push(successor);
      await waitForCondition(() => existsSync(join(dir, 'b-inside')), 'successor B to recover and enter');
      const tokenB = readFileSync(lockPath, 'utf-8');
      expect(tokenB).not.toBe(tokenA);

      // Delayed cleanup carrying A's token must not remove B's lock.
      spoolLockTestHooks.releaseLockFile(lockPath, tokenA);
      expect(readFileSync(lockPath, 'utf-8')).toBe(tokenB);

      writeFileSync(join(dir, 'release-b'), 'release');
      const result = await successor.exit;
      expect(result.code, successor.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { writeFileSync(join(dir, 'release-a'), 'release'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release-b'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('preserves successor ownership against delayed cleanup from a released predecessor', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-successor-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      const holdScript = (insideName: string, releaseName: string) => `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/${insideName}', 'inside');
  while (!existsSync(workDir + '/${releaseName}')) Atomics.wait(wait, 0, 0, 5);
});
`;
      const first = spawnLockScriptChild(holdScript('a-inside', 'release-a'), [spoolPath, dir]);
      children.push(first);
      await waitForCondition(() => existsSync(join(dir, 'a-inside')), 'predecessor A to enter');
      const tokenA = readFileSync(lockPath, 'utf-8');
      writeFileSync(join(dir, 'release-a'), 'release');
      expect((await first.exit).code, first.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);

      const second = spawnLockScriptChild(holdScript('b-inside', 'release-b'), [spoolPath, dir]);
      children.push(second);
      await waitForCondition(() => existsSync(join(dir, 'b-inside')), 'successor B to enter');
      const tokenB = readFileSync(lockPath, 'utf-8');
      expect(tokenB).not.toBe(tokenA);

      // A's delayed cleanup (its already-released token) arrives now.
      spoolLockTestHooks.releaseLockFile(lockPath, tokenA);
      expect(readFileSync(lockPath, 'utf-8')).toBe(tokenB);

      writeFileSync(join(dir, 'release-b'), 'release');
      expect((await second.exit).code, second.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { writeFileSync(join(dir, 'release-a'), 'release'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release-b'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('retains the recovery directory when the last candidate is released during another publisher pause', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-recovery-lifecycle-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const recoveryDir = spoolLockTestHooks.recoveryDirFor(lockPath);
    const preBarrierDir = join(dir, 'pre-publish-barrier');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      seedStaleMainLock(spoolPath);
      mkdirSync(recoveryDir, { recursive: true });

      const holdScript = (insideName: string, releaseName: string) => `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/${insideName}', 'inside');
  while (!existsSync(workDir + '/${releaseName}')) Atomics.wait(wait, 0, 0, 5);
});
`;
      // A obtains the recovery directory path, then pauses before creating
      // its candidate (exact publisher side of the lifecycle race).
      const publisher = spawnLockScriptChild(
        holdScript('a-inside', 'release-a'),
        [spoolPath, dir],
        { DEJAVU_SPOOL_LOCK_TEST_PRE_PUBLISH_BARRIER_DIR: preBarrierDir },
      );
      children.push(publisher);
      await waitForCondition(
        () => existsSync(preBarrierDir) && readdirSync(preBarrierDir).some((n) => n.startsWith('ready-')),
        'publisher A to pause after ensureRecoveryDir',
      );
      expect(listCandidateFiles(lockPath)).toEqual([]);

      // B becomes a normal contender: it publishes the only candidate, wins
      // election, replaces the stale main lock, runs, and releases — the
      // last candidate release while A is paused mid-publication.
      const releaser = spawnLockScriptChild(holdScript('b-inside', 'release-b'), [spoolPath, dir]);
      children.push(releaser);
      await waitForCondition(() => existsSync(join(dir, 'b-inside')), 'releaser B to enter');
      writeFileSync(join(dir, 'release-b'), 'release');
      expect((await releaser.exit).code, releaser.stderr()).toBe(0);

      // Regression assertion: normal release must not remove the directory
      // out from under the paused publisher.
      expect(existsSync(recoveryDir)).toBe(true);
      expect(listCandidateFiles(lockPath)).toEqual([]);

      // Resume A: candidate creation must succeed in the retained directory
      // and A must acquire and release the lock normally.
      writeFileSync(join(preBarrierDir, 'go'), 'go');
      await waitForCondition(() => existsSync(join(dir, 'a-inside')), 'publisher A to enter after resume');
      expect(existsSync(recoveryDir)).toBe(true);
      writeFileSync(join(dir, 'release-a'), 'release');
      expect((await publisher.exit).code, publisher.stderr()).toBe(0);
      expect(existsSync(recoveryDir)).toBe(true);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { mkdirSync(preBarrierDir, { recursive: true }); writeFileSync(join(preBarrierDir, 'go'), 'go'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release-a'), 'release'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release-b'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('orders election by candidate mtime, independent of file creation sequence', () => {
    // Simulation of the documented ordering assumption: election sorts by
    // kernel-assigned mtime, not by directory entry or creation order. The
    // supported contract requires mtime assignment to be monotonic in
    // publication-completion order; this test pins the mechanism (mtime is
    // the key, ties fail closed) that the contract relies on. It does not
    // claim to prove clock monotonicity on any given filesystem.
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-election-order-'));
    try {
      const lockPath = join(dir, 'spool.jsonl.lock');
      const now = Date.now();
      // Created first, but with the later mtime.
      const createdFirst = seedRecoveryCandidate(lockPath, process.pid, new Date(now - 1000));
      // Created second, but with the earlier mtime (as a stepped-back clock
      // during contention would assign). Election must pick this file,
      // proving the ordering key is mtime rather than insertion order.
      const createdSecond = seedRecoveryCandidate(lockPath, process.pid, new Date(now - 5000));
      expect(createdSecond).not.toBe(createdFirst);
      const election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.winner?.path).toBe(createdSecond);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never displaces a live main-lock owner even when the contender can win election', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-live-owner-backstop-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const barrierDir = join(dir, 'barrier');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    let sleeper: ReturnType<typeof spawnLockScriptChild> | null = null;
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      // Contender starts against a stale main token, publishes its recovery
      // candidate (so it is the only candidate and would win election), then
      // pauses at the after-publish barrier before the election decision.
      seedStaleMainLock(spoolPath);
      const contender = spawnLockScriptChild(`
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/entered', 'inside');
  while (!existsSync(workDir + '/release')) Atomics.wait(wait, 0, 0, 5);
});
`, [spoolPath, dir], { DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR: barrierDir });
      children.push(contender);
      await waitForCondition(
        () => existsSync(barrierDir) && readdirSync(barrierDir).some((n) => n.startsWith('ready-')),
        'contender to publish its candidate and pause before election',
      );

      // A live owner now holds the main lock. The contender would win
      // election (it is the only candidate) but must not replace the live
      // owner's token: the PID-staleness gate is independent of election.
      sleeper = spawnLockScriptChild('setInterval(() => {}, 1000);', []);
      children.push(sleeper);
      const sleeperPid = sleeper.child.pid;
      if (!sleeperPid) throw new Error('sleeper has no pid');
      const liveToken = `${sleeperPid}\n0123456789abcdef\n`;
      writeFileSync(lockPath, liveToken, 'utf-8');
      writeFileSync(join(barrierDir, 'go'), 'go');

      await new Promise((resolve) => setTimeout(resolve, 800));
      expect(existsSync(join(dir, 'entered'))).toBe(false);
      expect(readFileSync(lockPath, 'utf-8')).toBe(liveToken);

      // Owner crash: the same contender now legitimately recovers.
      sleeper.child.kill('SIGKILL');
      await sleeper.exit;
      await waitForCondition(() => existsSync(join(dir, 'entered')), 'contender to recover after owner crash');
      writeFileSync(join(dir, 'release'), 'release');
      const result = await contender.exit;
      expect(result.code, contender.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { mkdirSync(barrierDir, { recursive: true }); writeFileSync(join(barrierDir, 'go'), 'go'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it('blocks election on non-ENOENT candidate read errors instead of omitting the contender', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-election-blocked-'));
    try {
      const lockPath = join(dir, 'spool.jsonl.lock');
      const live = seedRecoveryCandidate(lockPath, process.pid, new Date(Date.now() - 1000));
      // A directory where a candidate file is expected: reading it fails
      // with a non-ENOENT error, which must block election rather than
      // silently omit a possibly-live contender.
      mkdirSync(join(spoolLockTestHooks.recoveryDirFor(lockPath), 'c-bogus'));
      const election = spoolLockTestHooks.evaluateRecoveryCandidates(lockPath);
      expect(election.blocked).toBe(true);
      expect(election.winner).toBeNull();
      expect(existsSync(live)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('surfaces lock-release failures without masking callback errors', async () => {
    const { withSpoolLockSync } = await import('../../src/shell/spoolLock.js');
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-release-failure-'));
    try {
      const spoolPath = join(dir, 'spool.jsonl');
      const lockPath = `${spoolPath}.lock`;
      const swapLockForDirectory = (): void => {
        rmSync(lockPath, { force: true });
        mkdirSync(lockPath);
      };

      // Callback succeeds but release fails: wrapper must not report success.
      expect(() => withSpoolLockSync(spoolPath, () => {
        swapLockForDirectory();
        return 42;
      })).toThrow();
      rmSync(lockPath, { recursive: true, force: true });

      // Callback error takes precedence over the release failure.
      const sentinel = new Error('callback sentinel');
      let thrown: unknown = null;
      try {
        withSpoolLockSync(spoolPath, () => {
          swapLockForDirectory();
          throw sentinel;
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(sentinel);
      rmSync(lockPath, { recursive: true, force: true });

      // Missing or mismatched tokens are no-ops.
      expect(() => spoolLockTestHooks.releaseLockFile(lockPath, 'anything\n')).not.toThrow();
      writeFileSync(lockPath, 'someone-else\n', 'utf-8');
      expect(() => spoolLockTestHooks.releaseLockFile(lockPath, 'our-token\n')).not.toThrow();
      expect(readFileSync(lockPath, 'utf-8')).toBe('someone-else\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the public lock path absent until the complete token is published', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-publish-atomic-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const barrierDir = join(dir, 'pre-link-barrier');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      const child = spawnLockScriptChild(`
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/entered', 'inside');
  while (!existsSync(workDir + '/release')) Atomics.wait(wait, 0, 0, 5);
});
`, [spoolPath, dir], { DEJAVU_SPOOL_LOCK_TEST_PRE_LINK_BARRIER_DIR: barrierDir });
      children.push(child);
      await waitForCondition(
        () => existsSync(barrierDir) && readdirSync(barrierDir).some((n) => n.startsWith('ready-')),
        'publisher to pause before linking the complete temp token',
      );
      // Publication is paused with the temp token complete but not linked:
      // the public path must still be absent (never empty or partial).
      expect(existsSync(lockPath)).toBe(false);
      writeFileSync(join(barrierDir, 'go'), 'go');
      await waitForCondition(() => existsSync(join(dir, 'entered')), 'publisher to enter after publication');
      // The first visible token is complete.
      expect(readFileSync(lockPath, 'utf-8')).toMatch(/^\d+\n[0-9a-f]{16}\n$/);
      writeFileSync(join(dir, 'release'), 'release');
      const result = await child.exit;
      expect(result.code, child.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      try { mkdirSync(barrierDir, { recursive: true }); writeFileSync(join(barrierDir, 'go'), 'go'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});

describe.runIf(process.platform === 'win32')('Windows abandoned-lock recovery election', () => {
  it('gates deletion behind election and preserves successor ownership', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-windows-recovery-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const barrierDir = join(dir, 'barrier');
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      writeFileSync(lockPath, `${deadPid()}\n`, 'utf-8');

      const raceScript = `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
const [spoolPath, id, workDir] = process.argv.slice(1);
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/active-' + id, '1');
  appendFileSync(workDir + '/events', 'enter:' + id + '\\n');
  while (!existsSync(workDir + '/release-' + id)) Atomics.wait(wait, 0, 0, 5);
  appendFileSync(workDir + '/events', 'exit:' + id + '\\n');
  unlinkSync(workDir + '/active-' + id);
});
`;
      const ids = ['a', 'b'] as const;
      const pidById = new Map<string, number | undefined>();
      for (const id of ids) {
        const c = spawnLockScriptChild(
          raceScript,
          [spoolPath, id, dir],
          { DEJAVU_SPOOL_LOCK_TEST_BARRIER_DIR: barrierDir },
        );
        children.push(c);
        pidById.set(id, c.child.pid);
      }

      // Both contenders published candidates and paused before election; the
      // abandoned lock must still be the seeded dead owner's file.
      await waitForCondition(
        () => existsSync(barrierDir) && readdirSync(barrierDir).filter((n) => n.startsWith('ready-')).length === 2,
        'both Windows contenders to reach the recovery barrier',
      );
      writeFileSync(join(barrierDir, 'go'), 'go');

      const activeIds = () => readdirSync(dir).filter((n) => n.startsWith('active-')).map((n) => n.slice('active-'.length));
      await waitForCondition(() => activeIds().length === 1, 'elected contender to enter');
      const winner = activeIds()[0];
      // Only the elected process deleted the abandoned lock and created its own.
      await waitForCondition(
        () => existsSync(lockPath) && readFileSync(lockPath, 'utf-8') === `${pidById.get(winner)}\n`,
        'winner lock to be published',
      );

      const sampleUntil = Date.now() + 400;
      let maxConcurrent = 1;
      while (Date.now() < sampleUntil) {
        maxConcurrent = Math.max(maxConcurrent, activeIds().length);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(maxConcurrent).toBe(1);
      expect(readFileSync(join(dir, 'events'), 'utf-8')).toBe(`enter:${winner}\n`);

      writeFileSync(join(dir, `release-${winner}`), 'release');
      const loser = winner === 'a' ? 'b' : 'a';
      await waitForCondition(() => activeIds().join() === loser, 'loser to enter after winner release');
      writeFileSync(join(dir, `release-${loser}`), 'release');
      for (const c of children) {
        const result = await c.exit;
        expect(result.code, c.stderr()).toBe(0);
      }
      expect(readFileSync(join(dir, 'events'), 'utf-8')).toBe(
        `enter:${winner}\nexit:${winner}\nenter:${loser}\nexit:${loser}\n`,
      );
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);

      // Successor ownership: delayed cleanup with a predecessor's lock
      // contents must not delete the successor's lock.
      const holdScript = (insideName: string, releaseName: string) => `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/${insideName}', 'inside');
  while (!existsSync(workDir + '/${releaseName}')) Atomics.wait(wait, 0, 0, 5);
});
`;
      const first = spawnLockScriptChild(holdScript('wa-inside', 'release-wa'), [spoolPath, dir]);
      children.push(first);
      await waitForCondition(() => existsSync(join(dir, 'wa-inside')), 'Windows predecessor to enter');
      const tokenA = readFileSync(lockPath, 'utf-8');
      writeFileSync(join(dir, 'release-wa'), 'release');
      expect((await first.exit).code, first.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);

      const second = spawnLockScriptChild(holdScript('wb-inside', 'release-wb'), [spoolPath, dir]);
      children.push(second);
      await waitForCondition(() => existsSync(join(dir, 'wb-inside')), 'Windows successor to enter');
      const tokenB = readFileSync(lockPath, 'utf-8');
      expect(tokenB).not.toBe(tokenA);
      spoolLockTestHooks.releaseLockFile(lockPath, tokenA);
      expect(readFileSync(lockPath, 'utf-8')).toBe(tokenB);
      writeFileSync(join(dir, 'release-wb'), 'release');
      expect((await second.exit).code, second.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { mkdirSync(barrierDir, { recursive: true }); writeFileSync(join(barrierDir, 'go'), 'go'); } catch { /* ignore */ }
      for (const name of ['release-a', 'release-b', 'release-wa', 'release-wb']) {
        try { writeFileSync(join(dir, name), 'release'); } catch { /* ignore */ }
      }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  const holdInsideScript = (insideName: string, releaseName: string) => `
import { withSpoolLockSync } from ${JSON.stringify(lockModuleUrl)};
import { existsSync, writeFileSync } from 'node:fs';
const spoolPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
withSpoolLockSync(spoolPath, () => {
  writeFileSync(workDir + '/${insideName}', 'inside');
  while (!existsSync(workDir + '/${releaseName}')) Atomics.wait(wait, 0, 0, 5);
});
`;

  it('reclaims an abandoned lock file naming a live (reused) PID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-windows-pid-reuse-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    let sleeper: ReturnType<typeof spawnLockScriptChild> | null = null;
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      // The lock file names a live PID, but no process holds it open: the
      // PID was reused after the real owner's exit. Election + the
      // exclusive-handle probe must reclaim it instead of timing out.
      sleeper = spawnLockScriptChild('setInterval(() => {}, 1000);', []);
      children.push(sleeper);
      const sleeperPid = sleeper.child.pid;
      if (!sleeperPid) throw new Error('sleeper has no pid');
      writeFileSync(lockPath, `${sleeperPid}\n`, 'utf-8');

      const contender = spawnLockScriptChild(holdInsideScript('entered', 'release'), [spoolPath, dir]);
      children.push(contender);
      await waitForCondition(() => existsSync(join(dir, 'entered')), 'contender to reclaim reused-PID lock', 15000);
      writeFileSync(join(dir, 'release'), 'release');
      const result = await contender.exit;
      expect(result.code, contender.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
      expect(listCandidateFiles(lockPath)).toEqual([]);
    } finally {
      try { writeFileSync(join(dir, 'release'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('leaves a lock with an active writer handle untouched', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-windows-active-writer-'));
    const spoolPath = join(dir, 'spool.jsonl');
    const lockPath = `${spoolPath}.lock`;
    const children: ReturnType<typeof spawnLockScriptChild>[] = [];
    try {
      writeFileSync(spoolPath, '', 'utf-8');
      // Holder creates the lock file and keeps its handle open, exactly like
      // an active Windows lock owner mid-callback.
      const holder = spawnLockScriptChild(`
import { closeSync, existsSync, fsyncSync, openSync, writeFileSync, writeSync } from 'node:fs';
const lockPath = process.argv[1];
const workDir = process.argv[2];
const wait = new Int32Array(new SharedArrayBuffer(4));
const fd = openSync(lockPath, 'wx', 0o600);
writeSync(fd, process.pid + '\\n');
fsyncSync(fd);
writeFileSync(workDir + '/holding', 'held');
while (!existsSync(workDir + '/release-holder')) Atomics.wait(wait, 0, 0, 5);
closeSync(fd);
`, [lockPath, dir]);
      children.push(holder);
      await waitForCondition(() => existsSync(join(dir, 'holding')), 'holder to open the lock file');
      const heldContent = readFileSync(lockPath, 'utf-8');

      const contender = spawnLockScriptChild(holdInsideScript('entered', 'release'), [spoolPath, dir]);
      children.push(contender);
      // The exclusive-handle probe must fail while the holder's handle is
      // open, so the contender cannot enter or disturb the lock file.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(existsSync(join(dir, 'entered'))).toBe(false);
      expect(readFileSync(lockPath, 'utf-8')).toBe(heldContent);

      // Holder closes and removes... it only closes; the file remains with
      // a now-dead PID, which the contender then reclaims normally.
      writeFileSync(join(dir, 'release-holder'), 'release');
      await holder.exit;
      await waitForCondition(() => existsSync(join(dir, 'entered')), 'contender to enter after holder closes', 15000);
      writeFileSync(join(dir, 'release'), 'release');
      const result = await contender.exit;
      expect(result.code, contender.stderr()).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      try { writeFileSync(join(dir, 'release-holder'), 'release'); } catch { /* ignore */ }
      try { writeFileSync(join(dir, 'release'), 'release'); } catch { /* ignore */ }
      for (const c of children) {
        c.child.kill();
        await c.exit.catch(() => undefined);
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
