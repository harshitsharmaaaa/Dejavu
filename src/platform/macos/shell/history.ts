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
 * - Multi-line commands are encoded with a trailing backslash before the
 *   physical newline (with or without EXTENDED_HISTORY). Exactly the final
 *   encoding backslash is removed; a literal backslash the user typed before
 *   it is preserved.
 * - Records are delimited by their native markers (extended header, or the
 *   absence of a continuation backslash), never by "the file contains any
 *   extended header". A plain record following an extended one therefore
 *   starts a new entry instead of being appended to it.
 * - Plain format has no timestamps: entries are labelled inferred and mapped
 *   to the file mtime.
 */
export function parseZshHistory(content: string, fallbackTimestamp: string): ParsedHistoryEntry[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const entries: ParsedHistoryEntry[] = [];
  let current: ParsedHistoryEntry | null = null;

  const flush = (): void => {
    if (!current) return;
    pushEntry(entries, current.command, current.executedAt, current.timestampKind);
    current = null;
  };

  for (const line of lines) {
    // An active continuation owns the next physical line even when that
    // line looks like an extended header (e.g. a quoted multiline argument
    // containing a `: <epoch>:<elapsed>;…` line): join it into the current
    // command instead of splitting the record with a false timestamp.
    if (current && current.command.endsWith('\\')) {
      current.command = current.command.slice(0, -1) + '\n' + line;
      continue;
    }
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
    // No continuation marker: this is a separate (plain) record. Zsh escapes
    // a leading colon in plain records as `\:` (so the line is not mistaken
    // for an extended header); decode exactly that leading escape when
    // starting a plain record. Extended payloads and continuation text are
    // left unchanged.
    flush();
    const command = line.startsWith('\\:') ? `:${line.slice(2)}` : line;
    current = { command, executedAt: fallbackTimestamp, timestampKind: 'inferred' };
  }
  flush();
  return entries;
}

const BASH_TIMESTAMP_LINE = /^#(\d{9,})$/;

/**
 * Bash history:
 * - `#<epoch-seconds>` lines are written before a command when HISTTIMEFORMAT
 *   is configured. Those commands are labelled observed.
 * - With `lithist` enabled a multi-line command is stored under one timestamp
 *   as raw continuation lines (no trailing backslashes). A timestamp boundary
 *   therefore ends a record; everything until the next timestamp belongs to
 *   the same command.
 * - Files without any timestamp retain line-by-line handling; a trailing
 *   backslash joins the next physical line into the same command.
 * - Untimestamped lines in an otherwise timestamped file are still separate
 *   commands and are labelled inferred using the file mtime.
 */
export function parseBashHistory(content: string, fallbackTimestamp: string): ParsedHistoryEntry[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const entries: ParsedHistoryEntry[] = [];
  const hasTimestamps = lines.some((line) => BASH_TIMESTAMP_LINE.test(line));

  if (!hasTimestamps) {
    let pending: string | null = null;
    const flush = (): void => {
      if (pending === null) return;
      pushEntry(entries, pending, fallbackTimestamp, 'inferred');
      pending = null;
    };
    const trailingBackslashes = (value: string): number => {
      let count = 0;
      while (value.endsWith('\\'.repeat(count + 1))) count++;
      return count;
    };
    for (const line of lines) {
      if (line.trim() === '') {
        flush();
        continue;
      }
      // Bash history stores command text verbatim: only an odd number of
      // trailing backslashes is a line continuation (the final backslash
      // escapes the newline). An even count — e.g. a literal `\\` at the
      // end of `echo a\\` — ends the record and is preserved intact.
      if (pending !== null && trailingBackslashes(pending) % 2 === 1) {
        pending = pending.slice(0, -1) + '\n' + line;
        continue;
      }
      flush();
      pending = line;
    }
    flush();
    return entries;
  }

  let pendingTime: { executedAt: string; timestampKind: 'observed' | 'inferred' } | null = null;
  let commandLines: string[] = [];
  const flush = (): void => {
    if (commandLines.length > 0) {
      const command = commandLines.join('\n');
      if (pendingTime) pushEntry(entries, command, pendingTime.executedAt, pendingTime.timestampKind);
      else pushEntry(entries, command, fallbackTimestamp, 'inferred');
    }
    pendingTime = null;
    commandLines = [];
  };

  for (const line of lines) {
    const timestamp = BASH_TIMESTAMP_LINE.exec(line);
    if (timestamp) {
      flush();
      const time = epochSecondsToIso(timestamp[1], fallbackTimestamp);
      pendingTime = { executedAt: time.executedAt, timestampKind: time.observed ? 'observed' : 'inferred' };
      continue;
    }
    if (line.trim() === '') {
      // Once a timestamped record's content has started, blank physical
      // lines are part of the command (e.g. inside a quoted argument under
      // lithist) and must be preserved until the next timestamp. A blank
      // line before any content still ends/flushes the pending state so a
      // timestamp never leaks across it into an unrelated record.
      if (commandLines.length > 0) {
        commandLines.push(line);
      } else {
        flush();
      }
      continue;
    }
    if (!pendingTime) {
      // No timestamp introduced this line, so it cannot be part of a
      // timestamped record.
      pushEntry(entries, line, fallbackTimestamp, 'inferred');
      continue;
    }
    // Same record as the preceding timestamp. With `lithist`, Bash stores a
    // multiline command as raw physical lines with no continuation marker, so
    // lines are preserved verbatim; the timestamp boundary is the record
    // boundary.
    commandLines.push(line);
  }
  flush();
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

/** zsh's internal Meta marker for escaped high/invalid bytes in history. */
const ZSH_META = 0x83;

/**
 * Reverse zsh's native Meta-byte encoding before UTF-8 decoding.
 *
 * zsh stores bytes it cannot represent literally as `0x83` followed by
 * `byte ^ 0x20`. Decoding the raw file as UTF-8 first corrupts non-ASCII
 * commands (for example `echo 文`) before parsing, redaction or command-ID
 * generation can see them. Bash and Fish histories remain plain UTF-8.
 */
export function decodeZshMetaBytes(buffer: Buffer): Buffer {
  const output = Buffer.allocUnsafe(buffer.length);
  let out = 0;
  for (let index = 0; index < buffer.length; index++) {
    const byte = buffer[index];
    if (byte === ZSH_META && index + 1 < buffer.length) {
      output[out++] = buffer[index + 1] ^ 0x20;
      index++;
    } else {
      output[out++] = byte;
    }
  }
  return output.subarray(0, out);
}

function readHistoryFile(filePath: string, decodeZshMeta = false): string | null {
  try {
    if (!existsSync(filePath)) return null;
    const buffer = readFileSync(filePath);
    return (decodeZshMeta ? decodeZshMetaBytes(buffer) : buffer).toString('utf-8');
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
  decodeZshMeta = false,
): HistoryImportResult {
  const content = readHistoryFile(filePath, decodeZshMeta);
  if (content === null) return { commands: [], source: `${shell}_history` };
  const entries = parse(content, inferTimestamp(filePath));
  return { commands: toRawEvents(shell, entries), source: `${shell}_history` };
}

function appendImported(commands: RawCommandEvent[], imported: HistoryImportResult): void {
  // Append iteratively: spreading a large history array into a function call
  // can exceed the runtime argument limit and abort all later collectors.
  for (const command of imported.commands) commands.push(command);
}

export class ZshHistoryCollector implements HistoryCollector {
  constructor(private readonly customPath?: string) {}

  getHistoryPaths(): string[] {
    return this.customPath ? [this.customPath] : resolveDefaultHistoryPaths().zsh;
  }

  async import(): Promise<HistoryImportResult> {
    const commands: RawCommandEvent[] = [];
    for (const filePath of this.getHistoryPaths()) {
      appendImported(commands, importOne('zsh', filePath, parseZshHistory, true));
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
      appendImported(commands, importOne('bash', filePath, parseBashHistory));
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
      appendImported(commands, importOne('fish', filePath, parseFishHistory));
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
      appendImported(commands, result);
      if (result.commands.length > 0) sources.push(result.source);
    }
    return { commands, source: sources.length > 0 ? sources.join('+') : 'macos_shell_history' };
  }
}
