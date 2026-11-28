import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getAppDataDir } from '../core/paths/paths.js';

const START_MARKER = '# >>> DEJAVU:START >>>';
const END_MARKER = '# >>> DEJAVU:END <<<';

export interface ShellStatus {
  modulePath: string;
  logPath: string;
  enabledProfiles: string[];
  moduleExists: boolean;
}

export function getProfilePaths(): string[] {
  const docs = join(process.env.USERPROFILE || homedir(), 'Documents');
  return [
    join(docs, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
    join(docs, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
  ];
}

export function getShellPaths(): { modulePath: string; logPath: string } {
  const dir = join(getAppDataDir(), 'shell');
  return {
    modulePath: join(dir, 'DejavuShell.psm1'),
    logPath: join(dir, 'captured.jsonl'),
  };
}

function buildModule(logPath: string): string {
  return [
    '# DEJAVU PowerShell integration (prototype)',
    '# Captures submitted commands via PSReadLine AddToHistoryHandler and',
    '# working directory / exit status at the subsequent prompt.',
    '# Existing prompt functions are preserved by delegation.',
    '$script:DejavuLogPath = ' + JSON.stringify(logPath),
    'if (-not $global:DejavuShellLoaded) {',
    '  $global:DejavuShellLoaded = $true',
    '  $script:DejavuPreviousPrompt = $function:prompt',
    '  function global:prompt {',
    '    $djExit = $LASTEXITCODE',
    '    $djCwd = (Get-Location).Path',
    '    $djEntry = [ordered]@{ kind = "prompt_at"; at = (Get-Date).ToUniversalTime().ToString("o"); cwd = $djCwd; exit = $djExit; session = $PID } | ConvertTo-Json -Compress',
    '    try { Add-Content -Path $script:DejavuLogPath -Value $djEntry -ErrorAction SilentlyContinue } catch {}',
    '    if ($script:DejavuPreviousPrompt) { & $script:DejavuPreviousPrompt }',
    '  }',
    '  if (Get-Command Set-PSReadLineOption -ErrorAction SilentlyContinue) {',
    '    Set-PSReadLineOption -AddToHistoryHandler {',
    '      param($line)',
    '      $djEntry = [ordered]@{ kind = "command"; at = (Get-Date).ToUniversalTime().ToString("o"); command = $line; cwd = (Get-Location).Path; session = $PID } | ConvertTo-Json -Compress',
    '      try { Add-Content -Path $script:DejavuLogPath -Value $djEntry -ErrorAction SilentlyContinue } catch {}',
    '      return $true',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
}

function patchProfile(path: string, modulePath: string): boolean {
  const parent = join(path, '..');
  if (!existsSync(parent)) return false;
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
  const { modulePath } = getShellPaths();
  mkdirSync(join(modulePath, '..'), { recursive: true });
  writeFileSync(modulePath, buildModule(getShellPaths().logPath), 'utf-8');
  const changed: string[] = [];
  for (const profile of getProfilePaths()) {
    if (patchProfile(profile, modulePath)) changed.push(profile);
  }
  return { modulePath, changed };
}

export function disableShellIntegration(): string[] {
  const changed: string[] = [];
  for (const profile of getProfilePaths()) {
    if (unpatchProfile(profile)) changed.push(profile);
  }
  return changed;
}

export function getShellStatus(): ShellStatus {
  const { modulePath, logPath } = getShellPaths();
  const enabledProfiles = getProfilePaths().filter((path) => existsSync(path) && readFileSync(path, 'utf-8').includes(START_MARKER));
  return { modulePath, logPath, enabledProfiles, moduleExists: existsSync(modulePath) };
}
