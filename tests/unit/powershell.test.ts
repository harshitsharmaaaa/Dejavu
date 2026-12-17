import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  buildModule,
  isShellTrackingPaused,
  pauseShellTracking,
  resumeShellTracking,
} from '../../src/shell/powershell.js';

describe('PowerShell Integration Module', () => {
  let tempDir: string;
  const originalAppData = process.env.APPDATA;

  beforeEach(() => {
    tempDir = join(tmpdir(), 'dejavu-ps-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    mkdirSync(tempDir, { recursive: true });
    // Never let tests touch the developer's real config or pause file.
    process.env.APPDATA = tempDir;
  });

  afterEach(() => {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
    if (existsSync(tempDir)) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('generates a module script containing session isolation, error handling, and prompt preservation', () => {
    const logPath = join(tempDir, 'captured.jsonl');
    const pausePath = join(tempDir, 'paused');
    const code = buildModule(logPath, pausePath);

    expect(code).toContain("$script:DejavuLogPath = '" + logPath.replace(/'/g, "''") + "'");
    expect(code).toContain("$script:DejavuPauseFile = '" + pausePath.replace(/'/g, "''") + "'");
    expect(code).toContain('Add-Content -LiteralPath $script:DejavuLogPath');
    expect(code).not.toContain('Add-Content -Path $script:DejavuLogPath');
    expect(code).toContain('$script:DejavuSessionId = "$PID-"');
    expect(code).toContain('Set-PSReadLineOption -AddToHistoryHandler');
    expect(code).toContain('$script:DejavuPreviousPrompt');
    expect(code).toContain('PowerShell.Exiting');
    expect(code).toContain(String.raw`$Path.Replace('\','/')`);
    expect(code).not.toContain("$Path.Replace('','/')");
  });

  it('redacts secrets before writing command text to the spool', () => {
    const code = buildModule(join(tempDir, 'captured.jsonl'), join(tempDir, 'paused'));
    expect(code).toContain('$script:DejavuRedact');
    expect(code).toContain('github_pat_');
    expect(code).toContain('command = & $script:DejavuRedact $line');
    expect(code).not.toContain('command = $line');
  });

  it('serializes spool writes against privacy scrubbing', () => {
    const code = buildModule(join(tempDir, 'captured.jsonl'), join(tempDir, 'paused'));
    expect(code).toContain('[System.IO.FileMode]::CreateNew');
    expect(code).toContain('DejavuRecoverSpoolLock');
    expect(code.split('Add-Content -LiteralPath $script:DejavuLogPath').length - 1).toBe(1);
    expect(code).toContain('& script:DejavuAppend $djStartEntry "session_start" $null');
    expect(code).toContain('& script:DejavuAppend $djEndEntry "session_end" $null');
    expect(code).toContain('& script:DejavuAppend $djEntry "command" $djCwd');
    expect(code).toContain('& script:DejavuAppend $djEntry "prompt_at" $djCwd');
  });

  it.runIf(process.platform === 'win32')('refreshes exclusions after acquiring the spool lock', () => {
    const logPath = join(tempDir, 'proj[v1]', 'foo$bar', 'captured.jsonl');
    const configPath = join(tempDir, 'proj[v1]', 'foo$bar', 'config.json');
    const modulePath = join(tempDir, 'proj[v1]', 'foo$bar', 'DejavuShell.psm1');
    const runnerPath = join(tempDir, 'validate.ps1');
    mkdirSync(join(tempDir, 'proj[v1]', 'foo$bar'), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ exclusions: [] }), 'utf-8');
    writeFileSync(modulePath, buildModule(logPath, join(tempDir, 'paused'), configPath), 'utf-8');
    const quote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
    writeFileSync(runnerPath, [
      '$ErrorActionPreference = "Stop"',
      '$global:DejavuShellLoaded = $false',
      `$module = Import-Module -Name ${quote(modulePath)} -Force -PassThru`,
      `[System.IO.File]::WriteAllText(${quote(configPath)}, '{"exclusions":["excluded"]}')`,
      `$entry = '{"kind":"command","cwd":"C:/dev/excluded","command":"must-not-be-recorded"}'`,
      `& $module { param($value) & script:DejavuAppend $value 'command' 'C:/dev/excluded' } $entry`,
      `if ([System.IO.File]::ReadAllText(${quote(logPath)}).Contains('must-not-be-recorded')) { throw 'Excluded activity was appended.' }`,
    ].join('\n'), 'utf-8');

    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', runnerPath,
    ], { encoding: 'utf-8', timeout: 15_000, windowsHide: true });

    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(readFileSync(logPath, 'utf-8')).toContain('"kind":"session_start"');
  });

  it('manages pause and resume state correctly', () => {
    resumeShellTracking();
    expect(isShellTrackingPaused()).toBe(false);

    pauseShellTracking();
    expect(isShellTrackingPaused()).toBe(true);

    resumeShellTracking();
    expect(isShellTrackingPaused()).toBe(false);
  });
});
