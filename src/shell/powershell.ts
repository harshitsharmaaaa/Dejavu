import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getAppDataDir } from '../core/paths/paths.js';
import { loadConfig, saveConfig } from '../core/config/config.js';

const START_MARKER = '# >>> DEJAVU:START >>>';
const END_MARKER = '# >>> DEJAVU:END <<<';

export interface ShellStatus {
  modulePath: string;
  logPath: string;
  pausePath: string;
  enabledProfiles: string[];
  moduleExists: boolean;
  isPaused: boolean;
  isEnabled: boolean;
}

export function getProfilePaths(): string[] {
  const docs = join(process.env.USERPROFILE || homedir(), 'Documents');
  return [
    join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
    join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
  ];
}

export function getShellPaths(): { modulePath: string; logPath: string; pausePath: string } {
  const dir = join(getAppDataDir(), 'shell');
  return {
    modulePath: join(dir, 'DejavuShell.psm1'),
    logPath: join(dir, 'captured.jsonl'),
    pausePath: join(dir, 'paused'),
  };
}

export function isShellTrackingPaused(): boolean {
  const { pausePath } = getShellPaths();
  if (existsSync(pausePath)) return true;
  const config = loadConfig();
  return config.tracking.paused === true;
}

export function pauseShellTracking(): void {
  const { pausePath } = getShellPaths();
  mkdirSync(join(pausePath, '..'), { recursive: true });
  writeFileSync(pausePath, new Date().toISOString(), 'utf-8');
  const config = loadConfig();
  config.tracking.paused = true;
  saveConfig(config);
}

export function resumeShellTracking(): void {
  const { pausePath } = getShellPaths();
  if (existsSync(pausePath)) {
    try {
      unlinkSync(pausePath);
    } catch {
      // Ignore if cannot delete
    }
  }
  const config = loadConfig();
  config.tracking.paused = false;
  saveConfig(config);
}

export function buildModule(logPath: string, pausePath: string): string {
  return [
    '# DEJAVU PowerShell continuous tracking module',
    '# Generated automatically by DEJAVU. Do not edit manually.',
    '$script:DejavuLogPath = ' + JSON.stringify(logPath),
    '$script:DejavuPauseFile = ' + JSON.stringify(pausePath),
    'if (-not $global:DejavuShellLoaded) {',
    '  $global:DejavuShellLoaded = $true',
    '  $script:DejavuSessionId = "$PID-" + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString() + "-" + [Guid]::NewGuid().ToString("N").Substring(0, 8)',
    '  $djShellName = if ($PSVersionTable.PSEdition -eq "Core") { "pwsh" } else { "powershell" }',
    '  $djStartEntry = [ordered]@{',
    '    kind = "session_start"',
    '    at = [DateTime]::UtcNow.ToString("o")',
    '    session = $script:DejavuSessionId',
    '    shell = $djShellName',
    '    pid = $PID',
    '  } | ConvertTo-Json -Compress',
    '  try {',
    '    $logDir = [System.IO.Path]::GetDirectoryName($script:DejavuLogPath)',
    '    if (-not (Test-Path $logDir)) { [System.IO.Directory]::CreateDirectory($logDir) | Out-Null }',
    '    Add-Content -Path $script:DejavuLogPath -Value $djStartEntry -ErrorAction SilentlyContinue',
    '  } catch {}',
    '  $script:DejavuPreviousPrompt = $function:prompt',
    '  function global:prompt {',
    '    if (-not (Test-Path $script:DejavuPauseFile)) {',
    '      $djSuccess = $?',
    '      $djExit = $LASTEXITCODE',
    '      if (-not $djSuccess -and ($djExit -eq $null -or $djExit -eq 0)) { $djExit = 1 }',
    '      $djCwd = (Get-Location).Path',
    '      $djEntry = [ordered]@{',
    '        kind = "prompt_at"',
    '        at = [DateTime]::UtcNow.ToString("o")',
    '        cwd = $djCwd',
    '        exit = $djExit',
    '        session = $script:DejavuSessionId',
    '      } | ConvertTo-Json -Compress',
    '      try { Add-Content -Path $script:DejavuLogPath -Value $djEntry -ErrorAction SilentlyContinue } catch {}',
    '    }',
    '    if ($script:DejavuPreviousPrompt) {',
    '      & $script:DejavuPreviousPrompt',
    '    } else {',
    '      "PS $($executionContext.SessionState.Path.CurrentLocation)$(\'>\' * ($nestedPromptLevel + 1)) "',
    '    }',
    '  }',
    '  if (Get-Command Set-PSReadLineOption -ErrorAction SilentlyContinue) {',
    '    Set-PSReadLineOption -AddToHistoryHandler {',
    '      param($line)',
    '      if (Test-Path $script:DejavuPauseFile) { return $true }',
    '      $djEntry = [ordered]@{',
    '        kind = "command"',
    '        at = [DateTime]::UtcNow.ToString("o")',
    '        command = $line',
    '        cwd = (Get-Location).Path',
    '        session = $script:DejavuSessionId',
    '      } | ConvertTo-Json -Compress',
    '      try { Add-Content -Path $script:DejavuLogPath -Value $djEntry -ErrorAction SilentlyContinue } catch {}',
    '      return $true',
    '    }',
    '  }',
    '  try {',
    '    Register-EngineEvent -SourceIdentifier PowerShell.Exiting -Action {',
    '      $djEndEntry = [ordered]@{',
    '        kind = "session_end"',
    '        at = [DateTime]::UtcNow.ToString("o")',
    '        session = $script:DejavuSessionId',
    '      } | ConvertTo-Json -Compress',
    '      try { Add-Content -Path $script:DejavuLogPath -Value $djEndEntry -ErrorAction SilentlyContinue } catch {}',
    '    } -ErrorAction SilentlyContinue | Out-Null',
    '  } catch {}',
    '}',
    '',
  ].join('\n');
}

function patchProfile(path: string, modulePath: string): boolean {
  const parent = join(path, '..');
  if (!existsSync(parent)) {
    try {
      mkdirSync(parent, { recursive: true });
    } catch {
      return false;
    }
  }
  const original = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  if (original.includes(START_MARKER)) return false;

  const backupPath = path + '.dejavu-backup';
  if (!existsSync(backupPath)) writeFileSync(backupPath, original, 'utf-8');

  const snippet = [
    '',
    START_MARKER,
    '# Managed by DEJAVU. Remove with `dejavu shell disable`.',
    'if (Test-Path ' + JSON.stringify(modulePath) + ') { Import-Module ' + JSON.stringify(modulePath) + ' -Force -ErrorAction SilentlyContinue }',
    END_MARKER,
    '',
  ].join('\n');
  writeFileSync(path, original.trimEnd() + '\n' + snippet, 'utf-8');
  return true;
}

function unpatchProfile(path: string): boolean {
  if (!existsSync(path)) return false;
  const original = readFileSync(path, 'utf-8');
  const start = original.indexOf(START_MARKER);
  const end = original.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start) return false;
  const updated = original.slice(0, start) + original.slice(end + END_MARKER.length).replace(/^\r?\n/, '');
  writeFileSync(path, updated, 'utf-8');
  return true;
}

export function enableShellIntegration(): { modulePath: string; changed: string[] } {
  const { modulePath, logPath, pausePath } = getShellPaths();
  mkdirSync(join(modulePath, '..'), { recursive: true });
  writeFileSync(modulePath, buildModule(logPath, pausePath), 'utf-8');
  const changed: string[] = [];
  for (const profile of getProfilePaths()) {
    if (patchProfile(profile, modulePath)) changed.push(profile);
  }
  const config = loadConfig();
  config.tracking.enabled = true;
  saveConfig(config);
  return { modulePath, changed };
}

export function disableShellIntegration(): string[] {
  const changed: string[] = [];
  for (const profile of getProfilePaths()) {
    if (unpatchProfile(profile)) changed.push(profile);
  }
  const config = loadConfig();
  config.tracking.enabled = false;
  saveConfig(config);
  return changed;
}

export function getShellStatus(): ShellStatus {
  const { modulePath, logPath, pausePath } = getShellPaths();
  const enabledProfiles = getProfilePaths().filter((path) => existsSync(path) && readFileSync(path, 'utf-8').includes(START_MARKER));
  const isPaused = isShellTrackingPaused();
  const config = loadConfig();
  const isEnabled = enabledProfiles.length > 0 || config.tracking.enabled;
  return {
    modulePath,
    logPath,
    pausePath,
    enabledProfiles,
    moduleExists: existsSync(modulePath),
    isPaused,
    isEnabled,
  };
}
