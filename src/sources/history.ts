import { existsSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { createHash } from 'crypto';
import { RawCommandEvent } from './types.js';

export function getPossibleHistoryPaths(): string[] {
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  const baseDir = join(appData, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine');
  return [
    join(baseDir, 'ConsoleHost_history.txt'),
    join(baseDir, 'history.txt'),
  ];
}

/** Stable import ID derived from the entire command, not a short prefix. */
export function historyCommandId(command: string): string {
  return 'cmd:hist:' + createHash('sha256').update(command).digest('hex');
}

export class PowerShellHistoryCollector {
  constructor(private customHistoryPath?: string) {}

  getHistoryPaths(): string[] {
    if (this.customHistoryPath) return [this.customHistoryPath];
    return getPossibleHistoryPaths();
  }

  async import(): Promise<{ commands: RawCommandEvent[]; source: string }> {
    const paths = this.getHistoryPaths();
    const seenCommands = new Set<string>();
    const commands: RawCommandEvent[] = [];

    for (const filePath of paths) {
      if (!existsSync(filePath)) continue;
      try {
        // PSReadLine history has no per-command timestamps. The file mtime is
        // the best available bound, and is explicitly labelled as inferred so
        // imported activity never claims a fabricated precise time.
        const inferredAt = statSync(filePath).mtime.toISOString();
        const content = readFileSync(filePath, 'utf-8');
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) continue;
          if (seenCommands.has(trimmed)) continue;
          seenCommands.add(trimmed);

          commands.push({
            command: trimmed,
            cwd: null,
            executedAt: inferredAt,
            timestampKind: 'inferred',
            exitStatus: null,
            sessionId: 'historical',
            source: 'historical',
            shell: 'powershell',
          });
        }
      } catch {
        // Skip unreadable files gracefully
      }
    }

    return { commands, source: 'psreadline' };
  }
}
