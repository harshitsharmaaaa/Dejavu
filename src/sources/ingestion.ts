import { existsSync, openSync, readSync, closeSync, statSync } from 'fs';
import { createHash } from 'crypto';
import { Store } from '../core/db/store.js';
import { redactSecrets } from '../core/secrets/redaction.js';
import { getPlatformAdapter } from '../platform/index.js';
import { withSpoolLockSync } from '../shell/spoolLock.js';
import { isSuppressed } from '../services/privacyControl.js';

export interface IngestResult {
  filePath: string;
  bytesRead: number;
  linesProcessed: number;
  commandsIngested: number;
  sessionsIngested: number;
  promptsIngested: number;
  errors: number;
}

export interface RawJsonlRecord {
  kind?: string;
  at?: string;
  session?: string;
  shell?: string;
  pid?: number;
  command?: string;
  cwd?: string | null;
  exit?: number | null;
}

function hashString(val: string): string {
  return createHash('sha256').update(val).digest('hex').slice(0, 16);
}

export class JsonlEventIngestion {
  private readonly checkpointSource: string;

  constructor(checkpointSource?: string) {
    this.checkpointSource = checkpointSource ?? getPlatformAdapter().shellPaths.checkpointSource;
  }

  ingest(store: Store, overridePath?: string): IngestResult {
    const filePath = overridePath || getPlatformAdapter().shellPaths.logPath;
    const result: IngestResult = {
      filePath,
      bytesRead: 0,
      linesProcessed: 0,
      commandsIngested: 0,
      sessionsIngested: 0,
      promptsIngested: 0,
      errors: 0,
    };

    if (!existsSync(filePath)) return result;
    return withSpoolLockSync(filePath, () => this.ingestLocked(store, filePath, result));
  }

  private ingestLocked(store: Store, filePath: string, result: IngestResult): IngestResult {
    if (!existsSync(filePath)) return result;
    const stats = statSync(filePath);
    const fileSize = stats.size;
    let checkpoint = store.getIngestionCheckpoint(this.checkpointSource);

    let startOffset = checkpoint?.lastByteOffset || 0;
    let lineCounter = checkpoint?.lastLine || 0;

    // Detect file truncation or rotation
    if (fileSize < startOffset) {
      startOffset = 0;
      lineCounter = 0;
    }

    if (fileSize === startOffset) {
      return result;
    }

    const bytesToRead = fileSize - startOffset;
    const buffer = Buffer.alloc(bytesToRead);
    const fd = openSync(filePath, 'r');

    try {
      readSync(fd, buffer, 0, bytesToRead, startOffset);
    } finally {
      closeSync(fd);
    }

    // Find the last complete line separator (\n)
    let lastNewlineIndex = -1;
    for (let i = buffer.length - 1; i >= 0; i--) {
      if (buffer[i] === 0x0a) { // '\n'
        lastNewlineIndex = i;
        break;
      }
    }

    // If there is no newline, the write is still incomplete (or only partial line exists)
    if (lastNewlineIndex === -1) {
      return result;
    }

    const completeBuffer = buffer.subarray(0, lastNewlineIndex + 1);
    const text = completeBuffer.toString('utf-8');
    const lines = text.split(/\r?\n/);
    // Remove the trailing empty element caused by splitting on the final \n
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    let processedBytes = 0;
    let lastValidEventAt: string | null = checkpoint?.lastEventAt || null;

    const db = store.getDb();
    const runInTransaction = db.transaction(() => {
      for (const line of lines) {
        lineCounter++;
        const trimmed = line.trim();
        if (!trimmed) continue;

        let record: RawJsonlRecord;
        try {
          record = JSON.parse(trimmed) as RawJsonlRecord;
        } catch {
          result.errors++;
          continue;
        }

        if (!record || typeof record !== 'object') {
          result.errors++;
          continue;
        }

        const at = record.at || new Date().toISOString();
        const session = record.session || 'unknown_session';
        lastValidEventAt = at;

        switch (record.kind) {
          case 'session_start': {
            const defaultShell = getPlatformAdapter().capabilities.family === 'windows' ? 'powershell' : 'unknown';
            store.upsertSession(session, record.shell || defaultShell, at);
            result.sessionsIngested++;
            break;
          }

          case 'command': {
            // Apply exclusions and per-project opt-out before any persistence.
            if (isSuppressed(store, record.cwd)) break;
            if (record.command) {
              const redacted = redactSecrets(record.command);
              const cmdId = 'cmd:' + session + ':' + at + ':' + hashString(record.command);
              store.insertCommand({
                command: redacted,
                cwd: record.cwd || null,
                executedAt: at,
                exitStatus: null,
                sessionId: session,
                source: 'prospective',
                shell: record.shell,
              }, cmdId);

              const project = record.cwd ? store.findProjectForPath(record.cwd) : null;
              const repo = record.cwd ? store.findRepositoryForPath(record.cwd) : null;
              const evtId = 'evt:cmd:' + session + ':' + at + ':' + hashString(record.command);

              store.insertEvent({
                id: evtId,
                type: 'command',
                occurredAt: at,
                projectId: project ? project.id : null,
                repositoryId: repo ? repo.id : null,
                branch: null,
                commitId: null,
                prId: null,
                sessionId: session,
                source: 'terminal',
                association: project ? 'verified' : 'none',
                confidence: project ? 1.0 : 0.5,
              });

              result.commandsIngested++;
            }
            break;
          }

          case 'prompt_at': {
            // A suppressed prompt must not overwrite the exit status (or cwd)
            // of an earlier command that was stored from an allowed project.
            if (record.exit !== undefined && record.exit !== null && !isSuppressed(store, record.cwd)) {
              store.updateCommandExitStatus(session, record.exit, record.cwd);
            }
            result.promptsIngested++;
            break;
          }

          case 'session_end': {
            store.endSession(session, at);
            break;
          }

          default: {
            // Unknown record type - ignore gracefully
            break;
          }
        }
      }

      processedBytes = completeBuffer.length;
      const newOffset = startOffset + processedBytes;
      store.setIngestionCheckpoint(this.checkpointSource, filePath, newOffset, lineCounter, lastValidEventAt);
    });

    runInTransaction();

    result.bytesRead = processedBytes;
    result.linesProcessed = lines.length;
    return result;
  }
}
