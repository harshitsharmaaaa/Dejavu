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

  beforeEach(() => {
    tempDir = join(tmpdir(), 'dejavu-ps-test-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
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

  it('manages pause and resume state correctly', () => {
    resumeShellTracking();
    expect(isShellTrackingPaused()).toBe(false);

    pauseShellTracking();
    expect(isShellTrackingPaused()).toBe(true);

    resumeShellTracking();
    expect(isShellTrackingPaused()).toBe(false);
  });
});
