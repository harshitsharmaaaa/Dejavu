import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  resolveDefaultHistoryPaths,
  parseZshHistory,
  parseBashHistory,
  parseFishHistory,
  decodeZshMetaBytes,
  ZshHistoryCollector,
  BashHistoryCollector,
  FishHistoryCollector,
  MacOsShellHistoryCollector,
} from '../../src/platform/macos/shell/history.js';

const part = (value: string): string => value;

describe('macOS shell history parsers', () => {
  it('parses zsh extended history including timestamps and multiline continuations', () => {
    const content = [
      ': 1700000000:0;git status',
      ': 1700000005:0;echo one \\',
      'two',
      ': 1700000010:0;npm run build',
    ].join('\n') + '\n';
    const entries = parseZshHistory(content, '2020-01-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      'git status',
      'echo one \ntwo',
      'npm run build',
    ]);
    expect(entries.every((entry) => entry.timestampKind === 'observed')).toBe(true);
    expect(entries[0].executedAt).toBe(new Date(1700000000 * 1000).toISOString());
  });

  it('parses plain zsh history with inferred file-mtime timestamps', () => {
    const entries = parseZshHistory('ls -la\n\n  git status  \n', '2024-05-01T00:00:00.000Z');
    expect(entries).toEqual([
      { command: 'ls -la', executedAt: '2024-05-01T00:00:00.000Z', timestampKind: 'inferred' },
      { command: 'git status', executedAt: '2024-05-01T00:00:00.000Z', timestampKind: 'inferred' },
    ]);
  });

  it('parses bash history timestamps and assembles lithist multiline commands', () => {
    const entries = parseBashHistory([
      '#1700000100',
      'git branch',
      '#1700000200',
      'for i in 1 2 3; do',
      '  echo $i',
      'done',
      '#1700000300',
      'plain command',
    ].join('\n') + '\n', '2024-05-01T00:00:00.000Z');
    expect(entries).toEqual([
      { command: 'git branch', executedAt: new Date(1700000100 * 1000).toISOString(), timestampKind: 'observed' },
      { command: 'for i in 1 2 3; do\n  echo $i\ndone', executedAt: new Date(1700000200 * 1000).toISOString(), timestampKind: 'observed' },
      { command: 'plain command', executedAt: new Date(1700000300 * 1000).toISOString(), timestampKind: 'observed' },
    ]);
  });

  it('keeps untimestamped bash history line-by-line with backslash continuation', () => {
    const entries = parseBashHistory([
      'echo one \\',
      'two',
      'echo three',
    ].join('\n') + '\n', '2024-05-01T00:00:00.000Z');
    expect(entries).toEqual([
      { command: 'echo one \ntwo', executedAt: '2024-05-01T00:00:00.000Z', timestampKind: 'inferred' },
      { command: 'echo three', executedAt: '2024-05-01T00:00:00.000Z', timestampKind: 'inferred' },
    ]);
  });

  it('reverses zsh Meta-byte encoding before UTF-8 decoding', () => {
    // `echo 文` as zsh stores it: 0x83 escapes each continuation byte.
    const encoded = Buffer.from([0x65, 0x63, 0x68, 0x6f, 0x20, 0xe6, 0x83, 0xb6, 0x83, 0xa7]);
    expect(decodeZshMetaBytes(encoded).toString('utf-8')).toBe('echo 文');
    expect(decodeZshMetaBytes(Buffer.from('echo plain', 'utf-8')).toString('utf-8')).toBe('echo plain');
  });

  it('decodes zsh Meta bytes when importing a history file', async () => {
    const local = mkdtempSync(join(tmpdir(), 'dejavu-zsh-meta-'));
    try {
      const file = join(local, '.zsh_history');
      writeFileSync(file, Buffer.from([0x65, 0x63, 0x68, 0x6f, 0x20, 0xe6, 0x83, 0xb6, 0x83, 0xa7, 0x0a]));
      const result = await new ZshHistoryCollector(file).import();
      expect(result.commands.map((entry) => entry.command)).toEqual(['echo 文']);
    } finally {
      rmSync(local, { recursive: true, force: true });
    }
  });

  it('parses fish history blocks, escaped newlines and missing timestamps', () => {
    const content = [
      '- cmd: git status',
      '  when: 1700000300',
      '- cmd: echo\\nhello',
      '  when: 1700000301',
      '  paths:',
      '    - src',
      '- cmd: legacy',
    ].join('\n') + '\n';
    const entries = parseFishHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries).toEqual([
      { command: 'git status', executedAt: new Date(1700000300 * 1000).toISOString(), timestampKind: 'observed' },
      { command: 'echo\nhello', executedAt: new Date(1700000301 * 1000).toISOString(), timestampKind: 'observed' },
      { command: 'legacy', executedAt: '2024-05-01T00:00:00.000Z', timestampKind: 'inferred' },
    ]);
  });

  it('handles malformed timestamps, empty entries and CRLF in zsh history', () => {
    const content = [
      'plain leading entry',
      ': 999999999999999999999:0;huge timestamp',
      ': 0:0;zero timestamp',
      ': 1700000000:0;',
      ': 1700000001:0;echo line one\\',
      'line two',
      '',
      ': 1700000002:0;after blank line',
    ].join('\r\n');
    const entries = parseZshHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      'plain leading entry',
      'huge timestamp',
      'zero timestamp',
      'echo line one\nline two',
      'after blank line',
    ]);
    expect(entries[0].timestampKind).toBe('inferred');
    expect(entries[1].timestampKind).toBe('inferred');
    expect(entries[2].timestampKind).toBe('inferred');
    expect(entries[3].timestampKind).toBe('observed');
    expect(entries[4].timestampKind).toBe('observed');
  });

  it('handles malformed timestamps and blank-line boundaries in bash history', () => {
    const content = [
      '#0',
      'zero timestamp',
      '#999999999999999999999',
      'huge timestamp',
      '#1700000000',
      'first \\',
      'continued',
      'second \\\\',
      'separate',
      '#1700000001',
      '',
      'after blank line',
      '#1700000002',
      'timed',
    ].join('\r\n') + '\r\n';
    const entries = parseBashHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      '#0',
      'zero timestamp',
      'huge timestamp',
      'first \\\ncontinued\nsecond \\\\\nseparate',
      'after blank line',
      'timed',
    ]);
    expect(entries[0].timestampKind).toBe('inferred');
    expect(entries[1].timestampKind).toBe('inferred');
    expect(entries[2].timestampKind).toBe('inferred');
    expect(entries[3].timestampKind).toBe('observed');
    expect(entries[3].executedAt).toBe(new Date(1700000000 * 1000).toISOString());
    // A timestamp line does not leak across a blank line.
    expect(entries[4].timestampKind).toBe('inferred');
    expect(entries[5].timestampKind).toBe('observed');
  });

  it('joins zsh continuations before header detection and decodes plain leading-colon escapes', () => {
    const content = [
      ': 1700000000:0;echo "start\\',
      ': 1700000001:0;literal not a header"',
      '\\: noop',
      'plain next',
    ].join('\n') + '\n';
    const entries = parseZshHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      'echo "start\n: 1700000001:0;literal not a header"',
      ': noop',
      'plain next',
    ]);
    expect(entries[0].timestampKind).toBe('observed');
    expect(entries[0].executedAt).toBe(new Date(1700000000 * 1000).toISOString());
    expect(entries[1].timestampKind).toBe('inferred');
  });

  it('keeps even trailing backslashes as separate untimestamped bash records', () => {
    const content = ['echo a\\\\', 'echo next', 'echo one\\', 'joined'].join('\n') + '\n';
    const entries = parseBashHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      'echo a\\\\',
      'echo next',
      'echo one\njoined',
    ]);
  });

  it('preserves blank lines inside a timestamped lithist command', () => {
    const content = [
      '#1700000002',
      'printf "%s\\n\\nend" \\',
      '',
      'tail"',
      '#1700000003',
      'next command',
    ].join('\n') + '\n';
    const entries = parseBashHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries).toHaveLength(2);
    expect(entries[0].command).toBe('printf "%s\\n\\nend" \\\n\ntail"');
    expect(entries[0].timestampKind).toBe('observed');
    expect(entries[1].command).toBe('next command');
  });

  it('handles fish escapes, empty commands and folded continuation lines', () => {
    const content = [
      '- cmd: echo\\\\nliteral\\nline',
      '  when: 1700000000',
      '- cmd: a \\\\ b \\q',
      '- cmd:',
      '  when: not-a-timestamp',
      '- cmd: folded',
      '  second line',
      '  when: 1700000001',
      '  paths:',
      '    - src',
      '- cmd: final',
      '  when: 999999999999999999999',
    ].join('\n') + '\n';
    const entries = parseFishHistory(content, '2024-05-01T00:00:00.000Z');
    expect(entries.map((entry) => entry.command)).toEqual([
      'echo\\nliteral\nline',
      'a \\ b \\q',
      'folded\nsecond line',
      'final',
    ]);
    expect(entries[0].timestampKind).toBe('observed');
    expect(entries[1].timestampKind).toBe('inferred');
    expect(entries[2].timestampKind).toBe('observed');
    expect(entries[3].timestampKind).toBe('inferred');
  });

  it('resolves HISTFILE, ZDOTDIR and XDG_DATA_HOME without cross-shell leakage', () => {
    const env = {
      SHELL: '/bin/zsh',
      HOME: '/Users/tester',
      HISTFILE: '/tmp/custom/zsh_hist',
      XDG_DATA_HOME: '/tmp/xdg',
    };
    const paths = resolveDefaultHistoryPaths(env, '/Users/tester');
    expect(paths.zsh).toEqual(['/tmp/custom/zsh_hist']);
    expect(paths.bash).toEqual([join('/Users/tester', '.bash_history')]);
    expect(paths.fish).toEqual([join('/tmp/xdg', 'fish', 'fish_history')]);

    const bashEnv = { SHELL: '/bin/bash', HOME: '/Users/tester', HISTFILE: '~/bash_hist', ZDOTDIR: '/tmp/zdot' };
    const bashPaths = resolveDefaultHistoryPaths(bashEnv, '/Users/tester');
    expect(bashPaths.bash).toEqual([join('/Users/tester', 'bash_hist')]);
    expect(bashPaths.zsh).toEqual([join('/tmp/zdot', '.zsh_history')]);
  });
});

describe('macOS shell history collectors', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dejavu-mac-history-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('redacts secrets, deduplicates and never fabricates cwd or exit status', async () => {
    const temp = part('ghp_') + part('abcdefghijklmnopqrstuvwxyz1234567890');
    const file = join(dir, 'history');
    writeFileSync(file, [
      ': 1700000000:0;export GITHUB_TOKEN=' + temp,
      ': 1700000001:0;git status',
      ': 1700000002:0;git status',
    ].join('\n') + '\n', 'utf-8');
    const result = await new ZshHistoryCollector(file).import();
    expect(result.source).toBe('zsh_history');
    expect(result.commands).toHaveLength(2);
    expect(result.commands[0].command).not.toContain(temp);
    expect(result.commands[0].command).toContain('[REDACTED]');
    expect(result.commands[1].command).toBe('git status');
    for (const command of result.commands) {
      expect(command.cwd).toBeNull();
      expect(command.exitStatus).toBeNull();
      expect(command.source).toBe('historical');
      expect(command.shell).toBe('zsh');
      expect(command.sessionId).toBe('historical:zsh');
      expect(command.timestampKind).toBe('observed');
    }
  });

  it('handles large duplicated history input without executing or leaking secrets', async () => {
    const secret = 'gh' + 'p_' + 'abcdefghijklmnopqrstuvwxyz1234567890';
    const file = join(dir, 'large-history');
    const lines: string[] = [];
    for (let index = 0; index < 1000; index++) {
      lines.push(`: ${1700000000 + index}:0;git status`);
      lines.push(`: ${1700000000 + index}:0;export TOKEN=${secret}`);
    }
    lines.push(`: 1700001000:0;echo ${'x'.repeat(20000)}`);
    writeFileSync(file, lines.join('\n') + '\n', 'utf-8');
    const result = await new ZshHistoryCollector(file).import();
    expect(result.commands).toHaveLength(3);
    expect(result.commands.map((command) => command.command)).toEqual([
      'git status',
      'export [REDACTED]',
      `echo ${'x'.repeat(20000)}`,
    ]);
    for (const command of result.commands) {
      expect(command.command).not.toContain(secret);
    }
  });

  it('skips missing/unreadable history files gracefully', async () => {
    const zsh = await new ZshHistoryCollector(join(dir, 'missing-zsh')).import();
    const bash = await new BashHistoryCollector(join(dir, 'missing-bash')).import();
    const fish = await new FishHistoryCollector(join(dir, 'missing-fish')).import();
    expect(zsh.commands).toEqual([]);
    expect(bash.commands).toEqual([]);
    expect(fish.commands).toEqual([]);
  });

  it('aggregates zsh, bash and fish through the macOS collector', async () => {
    const zshFile = join(dir, '.zsh_history');
    const bashFile = join(dir, '.bash_history');
    const fishFile = join(dir, 'fish_history');
    writeFileSync(zshFile, ': 1700000000:0;zsh-command\n', 'utf-8');
    writeFileSync(bashFile, '#1700000001\nbash-command\n', 'utf-8');
    writeFileSync(fishFile, '- cmd: fish-command\n  when: 1700000002\n', 'utf-8');
    const collector = new MacOsShellHistoryCollector([
      new ZshHistoryCollector(zshFile),
      new BashHistoryCollector(bashFile),
      new FishHistoryCollector(fishFile),
    ]);
    const result = await collector.import();
    expect(result.commands.map((command) => command.command).sort()).toEqual(['bash-command', 'fish-command', 'zsh-command']);
    expect(result.source).toBe('zsh_history+bash_history+fish_history');
    const shells = result.commands.map((command) => command.shell).sort();
    expect(shells).toEqual(['bash', 'fish', 'zsh']);
  });

  it('treats a missing HOME history directory as empty during default discovery', async () => {
    const originalHome = process.env.HOME;
    const originalShell = process.env.SHELL;
    mkdirSync(join(dir, 'nohistory'), { recursive: true });
    process.env.HOME = join(dir, 'nohistory');
    process.env.SHELL = '/bin/zsh';
    delete process.env.HISTFILE;
    delete process.env.ZDOTDIR;
    delete process.env.XDG_DATA_HOME;
    try {
      const result = await new MacOsShellHistoryCollector().import();
      expect(result.commands).toEqual([]);
    } finally {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
      if (originalShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = originalShell;
    }
  });
});
