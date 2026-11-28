import { existsSync, FSWatcher, watch } from 'fs';
import { join } from 'path';
import { Store } from '../core/db/store.js';
import { isExcludedName } from '../core/discovery.js';

export interface FileChangeRecord {
  projectId: string | null;
  path: string;
  eventType: 'file_created' | 'file_modified' | 'file_deleted' | 'file_renamed';
  occurredAt: string;
  sessionId?: string | null;
}

export function shouldExcludeFile(relativePath: string, exclusions: string[] = []): boolean {
  const normalized = relativePath.replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/');

  // Never watch git or node_modules or env files
  for (const seg of segments) {
    if (seg === '.git' || seg === 'node_modules' || seg === 'dist' || seg === 'build' || seg === 'out') {
      return true;
    }
    if (seg.startsWith('.env') || seg.includes('secret') || seg.includes('credential')) {
      return true;
    }
    if (isExcludedName(seg, exclusions)) {
      return true;
    }
  }
  return false;
}

export class ProjectFileWatcher {
  private watchers = new Map<string, FSWatcher>();
  private debounceQueue = new Map<string, { event: FileChangeRecord; timer: NodeJS.Timeout }>();
  private readonly debounceMs = 250;

  constructor(
    private readonly store: Store,
    private readonly exclusions: string[] = [],
  ) {}

  watchProject(projectPath: string, projectId?: string): boolean {
    if (!existsSync(projectPath)) return false;
    if (this.watchers.has(projectPath)) return true;

    try {
      // Windows supports recursive: true natively in fs.watch
      const watcher = watch(projectPath, { recursive: true }, (eventType, filename) => {
        if (!filename) return;
        if (shouldExcludeFile(filename, this.exclusions)) return;

        const fullPath = join(projectPath, filename);
        const resolvedProject = projectId
          ? { id: projectId }
          : this.store.findProjectForPath(fullPath);

        let detectedType: 'file_created' | 'file_modified' | 'file_deleted' = 'file_modified';
        const fileExists = existsSync(fullPath);

        if (!fileExists) {
          detectedType = 'file_deleted';
        } else if (eventType === 'rename') {
          detectedType = 'file_created';
        }

        this.queueEvent({
          projectId: resolvedProject ? resolvedProject.id : null,
          path: fullPath,
          eventType: detectedType,
          occurredAt: new Date().toISOString(),
        });
      });

      watcher.on('error', () => {
        // Watcher error handled gracefully without crashing
      });

      this.watchers.set(projectPath, watcher);
      return true;
    } catch {
      return false;
    }
  }

  queueEvent(event: FileChangeRecord): void {
    const key = event.path;
    const existing = this.debounceQueue.get(key);
    if (existing) {
      clearTimeout(existing.timer);
    }

    const timer = setTimeout(() => {
      this.debounceQueue.delete(key);
      this.flushEvent(event);
    }, this.debounceMs);

    this.debounceQueue.set(key, { event, timer });
  }

  flushEvent(event: FileChangeRecord): void {
    try {
      this.store.insertFileEvent({
        projectId: event.projectId,
        path: event.path,
        eventType: event.eventType,
        occurredAt: event.occurredAt,
        sessionId: event.sessionId,
      });

      this.store.insertEvent({
        type: event.eventType,
        occurredAt: event.occurredAt,
        projectId: event.projectId,
        repositoryId: null,
        branch: null,
        commitId: null,
        prId: null,
        sessionId: event.sessionId || null,
        source: 'file_system',
        association: event.projectId ? 'verified' : 'none',
        confidence: event.projectId ? 0.9 : 0.4,
      });
    } catch {
      // Ignore database write failures during teardown
    }
  }

  stop(): void {
    for (const [key, { timer }] of this.debounceQueue.entries()) {
      clearTimeout(timer);
    }
    this.debounceQueue.clear();

    for (const watcher of this.watchers.values()) {
      try {
        watcher.close();
      } catch {
        // Ignore
      }
    }
    this.watchers.clear();
  }

  isWatching(projectPath: string): boolean {
    return this.watchers.has(projectPath);
  }

  activeWatchCount(): number {
    return this.watchers.size;
  }
}
