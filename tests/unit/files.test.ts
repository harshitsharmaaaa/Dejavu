import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, rmSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { ProjectFileWatcher, shouldExcludeFile } from '../../src/sources/files.js';

describe('ProjectFileWatcher and File Tracking', () => {
  let db: InstanceType<typeof Database>;
  let store: Store;
  let tempDir: string;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    store = new Store(db);
    tempDir = join(tmpdir(), 'dejavu-file-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    db.close();
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('correctly identifies excluded paths and sensitive files', () => {
    expect(shouldExcludeFile('node_modules/pkg/index.js')).toBe(true);
    expect(shouldExcludeFile('.git/HEAD')).toBe(true);
    expect(shouldExcludeFile('.env.local')).toBe(true);
    expect(shouldExcludeFile('config/secrets.json')).toBe(true);
    expect(shouldExcludeFile('dist/bundle.js')).toBe(true);
    expect(shouldExcludeFile('src/index.ts')).toBe(false);
  });

  it('records file events into file_events and activity_events tables', async () => {
    const projectId = store.upsertProject(tempDir, 'test-project');
    const watcher = new ProjectFileWatcher(store);

    watcher.flushEvent({
      projectId,
      path: join(tempDir, 'src', 'app.ts'),
      eventType: 'file_created',
      occurredAt: new Date().toISOString(),
    });

    const fileEvents = store.listFileEvents(projectId);
    expect(fileEvents.length).toBe(1);
    expect(fileEvents[0].event_type).toBe('file_created');
    expect(fileEvents[0].path).toContain('app.ts');

    const activityEvents = store.listEvents({ type: 'file_created' });
    expect(activityEvents.length).toBe(1);
    expect(activityEvents[0].source).toBe('file_system');
  });

  it('coalesces rapid burst events for the same file path', async () => {
    const projectId = store.upsertProject(tempDir, 'test-project');
    const watcher = new ProjectFileWatcher(store);
    const filePath = join(tempDir, 'rapid.ts');

    // Queue 3 rapid modification events
    watcher.queueEvent({
      projectId,
      path: filePath,
      eventType: 'file_modified',
      occurredAt: new Date().toISOString(),
    });
    watcher.queueEvent({
      projectId,
      path: filePath,
      eventType: 'file_modified',
      occurredAt: new Date().toISOString(),
    });
    watcher.queueEvent({
      projectId,
      path: filePath,
      eventType: 'file_modified',
      occurredAt: new Date().toISOString(),
    });

    // Wait for debounce period (250ms + margin)
    await new Promise((resolve) => setTimeout(resolve, 350));

    const events = store.listFileEvents(projectId);
    // Coalesced into 1 event
    expect(events.length).toBe(1);
    watcher.stop();
  });
});
