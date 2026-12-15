/**
 * Native macOS shell history collectors.
 *
 * Pure text parsing only: recorded commands are never executed, and no shell
 * process is spawned to read history. Timestamps are labelled "observed" only
 * when the native history format actually recorded them; otherwise the file
 * mtime is used and labelled "inferred".
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, statSync } from 'fs';
import { homedir } from 'os';
import { basename, isAbsolute, join, resolve } from 'path';
import { redactSecrets } from '../../../core/secrets/redaction.js';
import type { HistoryImportResult, RawCommandEvent } from '../../../sources/types.js';
import type { HistoryCollector } from '../../types.js';

export type MacShellName = 'zsh' | 'bash' | 'fish';

export interface ParsedHistoryEntry {
  command: string;
  executedAt: string;
  timestampKind: 'observed' | 'inferred';
}

export interface DefaultHistoryPaths {
  zsh: string[];
  bash: string[];
  fish: string[];
}

function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  // HOME is read explicitly so tests and isolated runs can redirect history
  // discovery without touching the real user's files.
  return env.HOME && env.HOME.trim().length > 0 ? env.HOME : homedir();
}

function safeHomePath(base: string, value: string): string {
  if (value === '~') return base;
  if (value.startsWith('~/')) return join(base, value.slice(2));
  if (isAbsolute(value)) return value;
  return resolve(base, value);
}

/**
 * Resolve native history files for zsh, bash and fish.
 *
 * HISTFILE is honoured for the active login shell only, because it is a
 * shell-local variable: a zsh HISTFILE must not be parsed as bash history.
 */
export function resolveDefaultHistoryPaths(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homeDir(env),
): DefaultHistoryPaths {
  const active = basename(env.SHELL || '').replace(/^-/, '');
  const histfile = env.HISTFILE && env.HISTFILE.trim().length > 0
    ? safeHomePath(home, env.HISTFILE.trim())
    : null;
  const zdotdir = env.ZDOTDIR && env.ZDOTDIR.trim().length > 0 ? safeHomePath(home, env.ZDOTDIR.trim()) : home;

  const zshDefault = [join(zdotdir, '.zsh_history')];
  const bashDefault = [join(home, '.bash_history')];
  const fishData = env.XDG_DATA_HOME && env.XDG_DATA_HOME.trim().length > 0
    ? safeHomePath(home, env.XDG_DATA_HOME.trim())
    : join(home, '.local', 'share');
  const fishDefault = [join(fishData, 'fish', 'fish_history')];

  return {
    zsh: active === 'zsh' && histfile ? [histfile] : zshDefault,
    bash: active === 'bash' && histfile ? [histfile] : bashDefault,
    fish: fishDefault,
  };
}

export function describeDefaultHistoryPaths(paths: DefaultHistoryPaths = resolveDefaultHistoryPaths()): Array<{ shell: MacShellName; path: string }> {
  const result: Array<{ shell: MacShellName; path: string }> = [];
  for (const shell of ['zsh', 'bash', 'fish'] as const) {
    for (const path of paths[shell]) result.push({ shell, path });
  }
  return result;
}

function inferTimestamp(filePath: string): string {
  try {
    return statSync(filePath).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function epochSecondsToIso(value: string | number, fallback: string): { executedAt: string; observed: boolean } {
  const seconds = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return { executedAt: fallback, observed: false };
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return { executedAt: fallback, observed: false };
  return { executedAt: date.toISOString(), observed: true };
}

function pushEntry(entries: ParsedHistoryEntry[], command: string, executedAt: string, timestampKind: 'observed' | 'inferred'): void {
  const trimmed = command.trim();
  if (!trimmed) return;
  entries.push({ command: trimmed, executedAt, timestampKind });
}

const ZSH_EXTENDED_HEADER = /^:\s*(\d+):(\d+);([\s\S]*)$/;

/**
 * Zsh history:
 * - Extended format: `: <begin-epoch>:<elapsed>;<command>` per entry.
 * - Multi-line commands are stored with a trailing backslash continuation or
 *   as raw continuation lines; both are re-joined into one command.
 * - Plain format (no extended header) has no timestamps: all entries are
 *   labelled inferred and mapped to the file mtime.
 */
export function parseZshHistory(content: string, fallbackTimestamp: string): ParsedHistoryEntry[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const hasExtended = lines.some((line) => ZSH_EXTENDED_HEADER.test(line));
  const entries: ParsedHistoryEntry[] = [];

  if (!hasExtended) {
    for (const line of lines) {
      const command = line.trim();
      if (!command) continue;
      pushEntry(entries, command, fallbackTimestamp, 'inferred');
    }
    return entries;
  }

  let current: { command: string; executedAt: string; timestampKind: 'observed' | 'inferred' } | null = null;
  const flush = (): void => {
    if (!current) return;
    pushEntry(entries, current.command, current.executedAt, current.timestampKind);
    current = null;
  };

  for (const line of lines) {
    const header = ZSH_EXTENDED_HEADER.exec(line);
    if (header) {
      flush();
      const time = epochSecondsToIso(header[1], fallbackTimestamp);
      current = {
        command: header[3],
        executedAt: time.executedAt,
        timestampKind: time.observed ? 'observed' : 'inferred',
      };
      continue;
    }
    if (!current) {
      // Plain entries before the first extended header are still preserved.
      const command = line.trim();
      if (command) pushEntry(entries, command, fallbackTimestamp, 'inferred');
      continue;
    }
    // Continuation of a multi-line command. A trailing single backslash is
    // zsh's escaped-newline marker; drop it and keep the newline.
    const existing = current.command;
    const trailingBackslashes = /\\+$/.exec(existing)?.[0].length ?? 0;
    if (trailingBackslashes % 2 === 1) {
      current.command = existing.slice(0, -1) + '\n' + line;
    } else {
      current.command = existing + '\n' + line;
    }
  }
  flush();
  return entries;
}

const BASH_TIMESTAMP_LINE = /^#(\d{9,})$/;

/**
 * Bash history:
 * - `#<epoch-seconds>` lines are written before a command when HISTTIMEFORMAT
 *   is configured. Those commands are labelled observed.
 * - Commands without a preceding timestamp line cannot be dated precisely and
 *   are labelled inferred using the file mtime.
 * - Multi-line entries joined with a trailing backslash are re-joined.
 */
export function parseBashHistory(content: string, fallbackTimestamp: string): ParsedHistoryEntry[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const entries: ParsedHistoryEntry[] = [];
  let pending: { executedAt: string; timestampKind: 'observed' | 'inferred' } | null = null;
  let pendingCommand: string | null = null;

  const flushPendingCommand = (): void => {
    if (pendingCommand === null) return;
    if (pending) {
      pushEntry(entries, pendingCommand, pending.executedAt, pending.timestampKind);
    } else {
      pushEntry(entries, pendingCommand, fallbackTimestamp, 'inferred');
    }
    pending = null;
    pendingCommand = null;
  };

  for (const line of lines) {
    const timestamp = BASH_TIMESTAMP_LINE.exec(line);
    if (timestamp) {
      flushPendingCommand();
      const time = epochSecondsToIso(timestamp[1], fallbackTimestamp);
      pending = { executedAt: time.executedAt, timestampKind: time.observed ? 'observed' : 'inferred' };
      continue;
    }
    if (line.trim() === '') {
      flushPendingCommand();
      // A timestamp line must immediately precede its command; do not carry
      // it across a blank line in a malformed or hand-edited history file.
      pending = null;
      continue;
    }
    if (pendingCommand === null) {
      pendingCommand = line;
      continue;
    }
    // Trailing backslash continuation (lithist / multi-line edits).
    const trailingBackslashes = /\\+$/.exec(pendingCommand)?.[0].length ?? 0;
    if (trailingBackslashes % 2 === 1) {
      pendingCommand = pendingCommand.slice(0, -1) + '\n' + line;
    } else {
      // No continuation marker: treat this as a separate command without a
      // fresh timestamp (cannot safely attribute the previous timestamp twice).
      flushPendingCommand();
      pendingCommand = line;
    }
  }
  flushPendingCommand();
  return entries;
}

function decodeFishEscapes(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (char !== '\\' || index + 1 >= value.length) {
      result += char;
      continue;
    }
    const next = value[index + 1];
    if (next === 'n') { result += '\n'; index++; continue; }
    if (next === '\\') { result += '\\'; index++; continue; }
    result += char;
  }
  return result;
}

/**
 * Fish history (`fish_history`), YAML-like blocks:
 *
 *     - cmd: git status
 *       when: 1700000000
 *       paths:
 *         - src
 *
 * `when` is epoch seconds; entries without it fall back to file mtime.
 */
export function parseFishHistory(content: string, fallbackTimestamp: string): ParsedHistoryEntry[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const entries: ParsedHistoryEntry[] = [];
  let command: string | null = null;
  let when: string | null = null;
  let collectingCmd = false;

  const flush = (): void => {
    if (command === null) return;
    const decoded = decodeFishEscapes(command);
    if (when !== null) {
      const time = epochSecondsToIso(when, fallbackTimestamp);
      pushEntry(entries, decoded, time.executedAt, time.observed ? 'observed' : 'inferred');
    } else {
      pushEntry(entries, decoded, fallbackTimestamp, 'inferred');
    }
    command = null;
    when = null;
    collectingCmd = false;
  };

  for (const line of lines) {
    if (line.startsWith('- cmd: ')) {
      flush();
      command = line.slice('- cmd: '.length);
      collectingCmd = true;
      continue;
    }
    if (line === '- cmd:') {
      flush();
      command = '';
      collectingCmd = true;
      continue;
    }
    if (collectingCmd) {
      // An indented line that is not a known key is a folded continuation of
      // the command text in hand-written/legacy history files.
      if (/^\s+when:\s*/.test(line)) {
        collectingCmd = false;
        when = line.trim().slice('when:'.length).trim();
        continue;
      }
      if (/^\s+[a-z_]+:/.test(line) || /^\s+- /.test(line) || line.startsWith('- ')) {
        collectingCmd = false;
      } else if (line.startsWith('  ')) {
        command = (command ?? '') + '\n' + line.slice(2);
        continue;
      } else {
        collectingCmd = false;
      }
    }
    const whenMatch = /^\s+when:\s*(\d+)\s*$/.exec(line);
    if (whenMatch) when = whenMatch[1];
  }
  flush();
  return entries;
}

function readHistoryFile(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf-8');
  } catch {
    // Permission errors / unreadable files are skipped gracefully.
    return null;
  }
}

/** Stable import ID derived from the full redacted command (matches Windows). */
export function shellHistoryCommandId(command: string): string {
  return 'cmd:hist:' + createHash('sha256').update(command).digest('hex');
}

function toRawEvents(
  shell: MacShellName,
  entries: ParsedHistoryEntry[],
): RawCommandEvent[] {
  const seen = new Set<string>();
  const commands: RawCommandEvent[] = [];
  for (const entry of entries) {
    const command = redactSecrets(entry.command);
    if (!command.trim() || seen.has(command)) continue;
    seen.add(command);
    commands.push({
      command,
      cwd: null,
      executedAt: entry.executedAt,
      timestampKind: entry.timestampKind,
      exitStatus: null,
      sessionId: `historical:${shell}`,
      source: 'historical',
      shell,
    });

  }
  return commands;
}

function importOne(
  shell: MacShellName,
  filePath: string,
  parse: (content: string, fallbackTimestamp: string) => ParsedHistoryEntry[],
): HistoryImportResult {
  const content = readHistoryFile(filePath);
  if (content === null) return { commands: [], source: `${shell}_history` };
  const entries = parse(content, inferTimestamp(filePath));
  return { commands: toRawEvents(shell, entries), source: `${shell}_history` };
}

export class ZshHistoryCollector implements HistoryCollector {
  constructor(private readonly customPath?: string) {}

  getHistoryPaths(): string[] {
    return this.customPath ? [this.customPath] : resolveDefaultHistoryPaths().zsh;
  }

  async import(): Promise<HistoryImportResult> {
    const commands: RawCommandEvent[] = [];
    for (const filePath of this.getHistoryPaths()) {
      commands.push(...importOne('zsh', filePath, parseZshHistory).commands);
    }
    return { commands, source: 'zsh_history' };
  }
}

export class BashHistoryCollector implements HistoryCollector {
  constructor(private readonly customPath?: string) {}

  getHistoryPaths(): string[] {
    return this.customPath ? [this.customPath] : resolveDefaultHistoryPaths().bash;
  }

  async import(): Promise<HistoryImportResult> {
    const commands: RawCommandEvent[] = [];
    for (const filePath of this.getHistoryPaths()) {
      commands.push(...importOne('bash', filePath, parseBashHistory).commands);
    }
    return { commands, source: 'bash_history' };
  }
}

export class FishHistoryCollector implements HistoryCollector {
  constructor(private readonly customPath?: string) {}

  getHistoryPaths(): string[] {
    return this.customPath ? [this.customPath] : resolveDefaultHistoryPaths().fish;
  }

  async import(): Promise<HistoryImportResult> {
    const commands: RawCommandEvent[] = [];
    for (const filePath of this.getHistoryPaths()) {
      commands.push(...importOne('fish', filePath, parseFishHistory).commands);
    }
    return { commands, source: 'fish_history' };
  }
}

/** Aggregate collector used when a single combined import result is desired. */
export class MacOsShellHistoryCollector implements HistoryCollector {
  private readonly collectors: HistoryCollector[];

  constructor(collectors: HistoryCollector[] = [
    new ZshHistoryCollector(),
    new BashHistoryCollector(),
    new FishHistoryCollector(),
  ]) {
    this.collectors = collectors;
  }

  async import(): Promise<HistoryImportResult> {
    const commands: RawCommandEvent[] = [];
    const sources: string[] = [];
    for (const collector of this.collectors) {
      const result = await collector.import();
      commands.push(...result.commands);
      if (result.commands.length > 0) sources.push(result.source);
    }
    return { commands, source: sources.length > 0 ? sources.join('+') : 'macos_shell_history' };
  }
}
