import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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

    expect(code).toContain('$script:DejavuLogPath = ' + JSON.stringify(logPath));
    expect(code).toContain('$script:DejavuPauseFile = ' + JSON.stringify(pausePath));
    expect(code).toContain('$script:DejavuSessionId = "$PID-"');
    expect(code).toContain('Set-PSReadLineOption -AddToHistoryHandler');
    expect(code).toContain('$script:DejavuPreviousPrompt');
    expect(code).toContain('PowerShell.Exiting');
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
    expect(code.split('Add-Content -Path $script:DejavuLogPath').length - 1).toBe(1);
    expect(code).toContain('& script:DejavuAppend $djStartEntry');
    expect(code).toContain('& script:DejavuAppend $djEndEntry');
    expect(code.match(/& script:DejavuAppend \$djEntry/g)).toHaveLength(2);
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
