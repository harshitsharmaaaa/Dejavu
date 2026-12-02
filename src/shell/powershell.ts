import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getAppDataDir, getConfigPath } from '../core/paths/paths.js';
import { loadConfig, saveConfig } from '../core/config/config.js';

const START_MARKER = '# >>> DEJAVU:START >>>';
const END_MARKER = '# >>> DEJAVU:END <<<';

function toPowerShellLiteral(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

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

/** True only when a real PowerShell host exists on a supported Windows host. */
export function isPowerShellAvailable(): boolean {
  if (process.platform !== 'win32') return false;
  for (const command of ['pwsh', 'powershell']) {
    try {
      const result = spawnSync(command, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], {
        encoding: 'utf-8', timeout: 1500, maxBuffer: 256 * 1024, windowsHide: true,
      });
      if (!result.error && result.status === 0) return true;
    } catch {
      // Try the next host.
    }
  }
  return false;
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

export function buildModule(logPath: string, pausePath: string, configPath: string = getConfigPath()): string {
  return [
    '# DEJAVU PowerShell continuous tracking module',
    '# Generated automatically by DEJAVU. Do not edit manually.',
    '$script:DejavuLogPath = ' + toPowerShellLiteral(logPath),
    '$script:DejavuPauseFile = ' + toPowerShellLiteral(pausePath),
    '$script:DejavuConfigPath = ' + toPowerShellLiteral(configPath),
    `function script:DejavuRecoverSpoolLock {`,
    `  param([string]$LockPath)`,
    `  $stream = $null`,
    `  try {`,
    `    $stream = [System.IO.FileStream]::new($LockPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Delete)`,
    `    [System.IO.File]::Delete($LockPath)`,
    `    return $true`,
    `  } catch {`,
    `  } finally {`,
    `    if ($stream) { $stream.Dispose() }`,
    `  }`,
    `  return $false`,
    `}`,
    'function script:DejavuAppend {',
    '  param([string]$Entry, [string]$Kind, [string]$Cwd)',
    '  $logDir = [System.IO.Path]::GetDirectoryName($script:DejavuLogPath)',
    '  if (-not (Test-Path -LiteralPath $logDir)) { [System.IO.Directory]::CreateDirectory($logDir) | Out-Null }',
    '  $lockPath = $script:DejavuLogPath + ".lock"',
    '  $deadline = [DateTime]::UtcNow.AddSeconds(30)',
    '  $lock = $null',
    '  while ($null -eq $lock) {',
    '    try {',
    '      $lock = [System.IO.File]::Open($lockPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read -bor [System.IO.FileShare]::Delete)',
    '      $ownerBytes = [System.Text.Encoding]::ASCII.GetBytes([string]$PID)',
    '      $lock.Write($ownerBytes, 0, $ownerBytes.Length)',
    '      $lock.Flush()',
    '    } catch [System.IO.IOException] {',
    '      if ($lock) { $lock.Dispose(); $lock = $null; Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue }',
    '      if ([DateTime]::UtcNow -ge $deadline) { throw }',
    '      if ((Test-Path -LiteralPath $lockPath) -and -not (& script:DejavuRecoverSpoolLock $lockPath)) { Start-Sleep -Milliseconds 10 }',
    '    }',
    '  }',
    '  try {',
    '    if ($Kind -eq "command" -or $Kind -eq "prompt_at") {',
    '      & script:DejavuPrivacyRefresh',
    '      if ((Test-Path -LiteralPath $script:DejavuPauseFile) -or (& script:DejavuIsSuppressed $Cwd)) { return }',
    '    }',
    '    Add-Content -LiteralPath $script:DejavuLogPath -Value $Entry -ErrorAction Stop',
    '  } finally {',
    '    try { [System.IO.File]::Delete($lockPath) } finally { $lock.Dispose() }',
    '  }',
    '}',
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
    '    if (-not (Test-Path -LiteralPath $logDir)) { [System.IO.Directory]::CreateDirectory($logDir) | Out-Null }',
    '    & script:DejavuAppend $djStartEntry "session_start" $null',
    '  } catch {}',
    // Redact at capture time: secrets must never reach the on-disk spool.
    '$script:DejavuSecretPatterns = @(',
    "  'gh[pousr]_[A-Za-z0-9]{20,}',",
    "  'github_pat_[A-Za-z0-9_]{20,}',",
    "  'sk-ant-[A-Za-z0-9_-]{16,}',",
    "  'sk-[A-Za-z0-9_-]{20,}',",
    "  'xox[baprs]-[A-Za-z0-9-]{10,}',",
    "  'eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}',",
    "  'Bearer\\s+[A-Za-z0-9._~+/=-]{10,}',",
    "  '[A-Za-z][A-Za-z0-9+.-]*://[^\\s:@/]+:[^\\s@/]+@[^\\s/]+',",
    `  '(password|passwd|secret|token|api[_-]?key|apikey|access[_-]?key|access[_-]?token|client[_-]?secret|aws_secret_access_key|secret[_-]?key|private[_-]?key|auth[_-]?token)\\s*[:=]\\s*("[^"]*"|''[^'']*''|[^\\s;&]+)'`,
    ')',
    '$script:DejavuRedact = {',
    '  param([string]$Text)',
    '  if (-not $Text) { return $Text }',
    '  $result = $Text',
    '  foreach ($pattern in $script:DejavuSecretPatterns) {',
    '    $result = [regex]::Replace($result, $pattern, "[REDACTED]", "IgnoreCase")',
    '  }',
    '  return $result',
    '}',
    `function script:DejavuPrivacyRefresh {`,
    `  $script:DejavuExclusions = @()`,
    `  $script:DejavuOptOuts = @()`,
    `  try {`,
    `    if (Test-Path -LiteralPath $script:DejavuConfigPath) {`,
    `      $djConfig = Get-Content -Raw -LiteralPath $script:DejavuConfigPath | ConvertFrom-Json`,
    `      if ($djConfig.exclusions) { $script:DejavuExclusions = @($djConfig.exclusions) }`,
    `      if ($djConfig.optedOutProjects) { $script:DejavuOptOuts = @($djConfig.optedOutProjects) }`,
    `    }`,
    `  } catch {}`,
    `}`,
    `function script:DejavuIsSuppressed {`,
    `  param([string]$Path)`,
    `  if (-not $Path) { return $false }`,
    `  $djNorm = $Path.Replace('\\','/').TrimEnd('/').ToLowerInvariant()`,
    `  $djSegments = $djNorm.Split('/')`,
    `  foreach ($djEx in $script:DejavuExclusions) {`,
    `    if (-not $djEx) { continue }`,
    `    $djPattern = ([string]$djEx).Replace('\\','/').TrimEnd('/').ToLowerInvariant()`,
    `    if ($djPattern.Length -lt 2 -or $djPattern -eq '.' -or $djPattern -eq '..') { continue }`,
    `    if ($djPattern.Contains('/')) {`,
    `      if ($djNorm -eq $djPattern -or $djNorm.StartsWith($djPattern + '/')) { return $true }`,
    `    } elseif ($djSegments -contains $djPattern) { return $true }`,
    `  }`,
    `  foreach ($djOut in $script:DejavuOptOuts) {`,
    `    if (-not $djOut) { continue }`,
    `    $djOpt = ([string]$djOut).Replace('\\','/').TrimEnd('/').ToLowerInvariant()`,
    `    if ($djNorm -eq $djOpt -or $djNorm.StartsWith($djOpt + '/')) { return $true }`,
    `  }`,
    `  return $false`,
    `}`,
    '  $script:DejavuPreviousPrompt = $function:prompt',
    '  function global:prompt {',
    '    if (-not (Test-Path -LiteralPath $script:DejavuPauseFile)) {',
    '      & script:DejavuPrivacyRefresh',
    '      $djSuccess = $?',
    '      $djExit = $LASTEXITCODE',
    '      if (-not $djSuccess -and ($djExit -eq $null -or $djExit -eq 0)) { $djExit = 1 }',
    '      $djCwd = (Get-Location).Path',
    '      if (-not (& script:DejavuIsSuppressed $djCwd)) {',
    '      $djEntry = [ordered]@{',
    '        kind = "prompt_at"',
    '        at = [DateTime]::UtcNow.ToString("o")',
    '        cwd = $djCwd',
    '        exit = $djExit',
    '        session = $script:DejavuSessionId',
    '      } | ConvertTo-Json -Compress',
    '      try { & script:DejavuAppend $djEntry "prompt_at" $djCwd } catch {}',
    '      }',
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
    '      if (Test-Path -LiteralPath $script:DejavuPauseFile) { return $true }',
    '      & script:DejavuPrivacyRefresh',
    '      $djCwd = (Get-Location).Path',
    '      if (-not (& script:DejavuIsSuppressed $djCwd)) {',
    '      $djEntry = [ordered]@{',
    '        kind = "command"',
    '        at = [DateTime]::UtcNow.ToString("o")',
    '        command = & $script:DejavuRedact $line',
    '        cwd = $djCwd',
    '        session = $script:DejavuSessionId',
    '      } | ConvertTo-Json -Compress',
    '      try { & script:DejavuAppend $djEntry "command" $djCwd } catch {}',
    '      }',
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
    '      try { & script:DejavuAppend $djEndEntry "session_end" $null } catch {}',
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
    'if (Test-Path -LiteralPath ' + toPowerShellLiteral(modulePath) + ') { Import-Module -Name ' + toPowerShellLiteral(modulePath) + ' -Force -ErrorAction SilentlyContinue }',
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
