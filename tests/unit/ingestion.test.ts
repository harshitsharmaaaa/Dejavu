import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { spawnSync } from 'child_process';
import { writeFileSync, unlinkSync, existsSync, mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { JsonlEventIngestion } from '../../src/sources/ingestion.js';

describe('JSONL Event Ingestion', () => {
  let db: InstanceType<typeof Database>;
  let store: Store;
  let tempDir: string;
  let logFile: string;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    store = new Store(db);
    tempDir = join(tmpdir(), 'dejavu-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    mkdirSync(tempDir, { recursive: true });
    logFile = join(tempDir, 'captured.jsonl');
  });

  afterEach(() => {
    db.close();
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('ingests valid session, command and prompt events', () => {
    // Register a project to verify association
    store.upsertProject('C:/projects/myapp', 'myapp');
    store.upsertRepository('C:/projects/myapp', 'owner/myapp');

    const lines = [
      JSON.stringify({ kind: 'session_start', at: '2026-11-28T10:00:00.000Z', session: 's1', shell: 'pwsh' }),
      JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:05.000Z', command: 'git status', cwd: 'C:\\projects\\myapp', session: 's1' }),
      JSON.stringify({ kind: 'prompt_at', at: '2026-11-28T10:00:06.000Z', cwd: 'C:\\projects\\myapp', exit: 0, session: 's1' }),
      JSON.stringify({ kind: 'session_end', at: '2026-11-28T10:05:00.000Z', session: 's1' }),
    ].join('\n') + '\n';

    writeFileSync(logFile, lines, 'utf-8');

    const ingestion = new JsonlEventIngestion('test_source');
    const res = ingestion.ingest(store, logFile);

    expect(res.linesProcessed).toBe(4);
    expect(res.commandsIngested).toBe(1);
    expect(res.sessionsIngested).toBe(1);
    expect(res.promptsIngested).toBe(1);
    expect(res.errors).toBe(0);

    // Verify session
    const session = store.getSession('s1');
    expect(session).toBeDefined();
    expect(session?.shell).toBe('pwsh');
    expect(session?.ended_at).toBe('2026-11-28T10:05:00.000Z');

    // Verify command
    const commands = store.listCommands('s1');
    expect(commands.length).toBe(1);
    expect(commands[0].command).toBe('git status');
    expect(commands[0].exit_status).toBe(0);

    // Verify activity event and association
    const events = store.listEvents({ sessionId: 's1' });
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('command');
    expect(events[0].association).toBe('verified');
    expect(events[0].confidence).toBe(1.0);

    // Checkpoint verified
    const checkpoint = store.getIngestionCheckpoint('test_source');
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.lastLine).toBe(4);
    expect(checkpoint?.lastByteOffset).toBe(Buffer.byteLength(lines, 'utf-8'));
  });

  it('handles partial / incomplete trailing lines gracefully without skipping', () => {
    const completeLine = JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:00.000Z', command: 'npm test', session: 's2' }) + '\n';
    const incompleteLine = '{"kind":"command","at":"2026-11-28T10:00:05.000Z","command":"npm run b';

    writeFileSync(logFile, completeLine + incompleteLine, 'utf-8');

    const ingestion = new JsonlEventIngestion('test_source');
    const res1 = ingestion.ingest(store, logFile);

    expect(res1.commandsIngested).toBe(1);
    expect(res1.linesProcessed).toBe(1);

    // Now finish the line
    const remaining = 'uild","session":"s2"}\n';
    writeFileSync(logFile, completeLine + incompleteLine + remaining, 'utf-8');

    const res2 = ingestion.ingest(store, logFile);
    expect(res2.commandsIngested).toBe(1);
    expect(res2.linesProcessed).toBe(1);

    const commands = store.listCommands('s2');
    expect(commands.length).toBe(2);
  });

  it('skips invalid JSON lines without failing valid records', () => {
    const lines = [
      'NOT A VALID JSON LINE',
      JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:00.000Z', command: 'ls', session: 's3' }),
      '{ broken json: ',
      JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:01.000Z', command: 'dir', session: 's3' }),
    ].join('\n') + '\n';

    writeFileSync(logFile, lines, 'utf-8');

    const ingestion = new JsonlEventIngestion('test_source');
    const res = ingestion.ingest(store, logFile);

    expect(res.linesProcessed).toBe(4);
    expect(res.commandsIngested).toBe(2);
    expect(res.errors).toBe(2);
  });

  it('redacts sensitive tokens in ingested commands', () => {
    const line = JSON.stringify({
      kind: 'command',
      at: '2026-11-28T10:00:00.000Z',
      command: 'docker login -u user -p ghp_123456789012345678901234567890123456',
      session: 's4',
    }) + '\n';

    writeFileSync(logFile, line, 'utf-8');

    const ingestion = new JsonlEventIngestion('test_source');
    ingestion.ingest(store, logFile);

    const commands = store.listCommands('s4');
    expect(commands[0].command).not.toContain('ghp_123456789012345678901234567890123456');
    expect(commands[0].command).toContain('[REDACTED]');
  });

  it('recovers safely if the log file is truncated or rotated', () => {
    const line1 = JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:00.000Z', command: 'cmd1', session: 's5' }) + '\n';
    const line2 = JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:01.000Z', command: 'cmd2', session: 's5' }) + '\n';

    writeFileSync(logFile, line1 + line2, 'utf-8');
    const ingestion = new JsonlEventIngestion('test_source');
    ingestion.ingest(store, logFile);

    // Truncate file with new content that is smaller than previous offset
    const line3 = JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:02.000Z', command: 'cmd3', session: 's5' }) + '\n';
    writeFileSync(logFile, line3, 'utf-8');

    const res = ingestion.ingest(store, logFile);
    expect(res.commandsIngested).toBe(1);
    const cmds = store.listCommands('s5');
    expect(cmds.length).toBe(3);
  });

  it('recovers an abandoned spool lock before ingesting', () => {
    const line = JSON.stringify({ kind: 'command', command: 'after stale lock', session: 'stale-lock' }) + '\n';
    writeFileSync(logFile, line, 'utf-8');
    const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    expect(exited.status).toBe(0);
    if (!exited.pid) throw new Error('Failed to obtain the exited process id for the lock fixture.');
    const lockPath = `${logFile}.lock`;
    writeFileSync(lockPath, `${exited.pid}\n`, 'utf-8');

    const result = new JsonlEventIngestion('stale_lock_source').ingest(store, logFile);

    expect(result.commandsIngested).toBe(1);
    expect(store.listCommands('stale-lock')).toHaveLength(1);
    expect(existsSync(lockPath)).toBe(false);
  });

  it('correctly handles interleaved events from multiple concurrent PowerShell sessions', () => {
    const lines = [
      JSON.stringify({ kind: 'session_start', at: '2026-11-28T10:00:00.000Z', session: 'sess-A', shell: 'pwsh' }),
      JSON.stringify({ kind: 'session_start', at: '2026-11-28T10:00:01.000Z', session: 'sess-B', shell: 'powershell' }),
      JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:02.000Z', command: 'git checkout main', session: 'sess-A' }),
      JSON.stringify({ kind: 'command', at: '2026-11-28T10:00:03.000Z', command: 'cargo test', session: 'sess-B' }),
      JSON.stringify({ kind: 'prompt_at', at: '2026-11-28T10:00:04.000Z', session: 'sess-A', exit: 0 }),
      JSON.stringify({ kind: 'prompt_at', at: '2026-11-28T10:00:05.000Z', session: 'sess-B', exit: 1 }),
      JSON.stringify({ kind: 'session_end', at: '2026-11-28T10:01:00.000Z', session: 'sess-A' }),
    ].join('\n') + '\n';

    writeFileSync(logFile, lines, 'utf-8');
    const ingestion = new JsonlEventIngestion('test_source');
    const res = ingestion.ingest(store, logFile);

    expect(res.sessionsIngested).toBe(2);
    expect(res.commandsIngested).toBe(2);
    expect(res.promptsIngested).toBe(2);

    const cmdsA = store.listCommands('sess-A');
    expect(cmdsA.length).toBe(1);
    expect(cmdsA[0].command).toBe('git checkout main');
    expect(cmdsA[0].exit_status).toBe(0);

    const cmdsB = store.listCommands('sess-B');
    expect(cmdsB.length).toBe(1);
    expect(cmdsB[0].command).toBe('cargo test');
    expect(cmdsB[0].exit_status).toBe(1);

    const sessA = store.getSession('sess-A');
    expect(sessA?.ended_at).toBe('2026-11-28T10:01:00.000Z');

    const sessB = store.getSession('sess-B');
    expect(sessB?.ended_at).toBeNull();
  });
});
