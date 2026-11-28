import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { RawCommandEvent } from './types.js';

export class PowerShellHistoryCollector {
  constructor(private historyPath?: string) {}

  getHistoryPath(): string {
    if (this.historyPath) return this.historyPath;
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine', 'history.txt');
  }

  async import(): Promise<{ commands: RawCommandEvent[]; source: string }> {
    const path = this.getHistoryPath();
    if (!existsSync(path)) {
      return { commands: [], source: 'psreadline' };
    }
    const content = readFileSync(path, 'utf-8');
    const commands: RawCommandEvent[] = [];
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const executedAt = new Date().toISOString();
      commands.push({
        command: trimmed,
        cwd: null,
        executedAt,
        exitStatus: null,
        sessionId: null,
        source: 'historical',
      });
    }
    return { commands, source: 'psreadline' };
  }
}