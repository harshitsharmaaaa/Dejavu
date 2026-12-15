/** Actionable diagnostics with explicit, honest status vocabulary. */

import { accessSync, constants, existsSync } from 'fs';
import { dirname } from 'path';
import type { ServiceContext } from './context.js';
import { detectEnvironment } from '../core/env/detect.js';
import { getPlatformAdapter } from '../platform/index.js';
import { checkPlatform } from '../core/platform.js';
import { loadConfig } from '../core/config/config.js';
import { classifyFreshness } from './time.js';
import { checkIntegrity } from './database.js';
import { getConfigPath, getDatabasePath } from '../core/paths/paths.js';
import { containsSuspectedSecret } from '../core/secrets/redaction.js';

export type DiagnosticStatus = 'healthy' | 'warning' | 'error' | 'not-configured' | 'unknown';

export interface DiagnosticCheck {
  name: string;
  status: DiagnosticStatus;
  detail: string;
  suggestion: string | null;
}

export interface DiagnosticsReport {
  generatedAt: string;
  checks: DiagnosticCheck[];
  summary: Record<DiagnosticStatus, number>;
  secretLeakCheck: 'passed' | 'failed';
}

export function buildDiagnostics(context: ServiceContext | null = null, openError?: string): DiagnosticsReport {
  const checks: DiagnosticCheck[] = [];
  const env = detectEnvironment();
  const adapter = getPlatformAdapter();
  const capabilities = adapter.capabilities;
  const config = loadConfig();
  const shellStatus = adapter.shellIntegration.getStatus();
  const add = (name: string, status: DiagnosticStatus, detail: string, suggestion: string | null = null): void => {
    checks.push({ name, status, detail, suggestion });
  };
  const now = context?.now || new Date();
  const isWindows = capabilities.family === 'windows';

  const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
  add('Node.js runtime', nodeMajor >= 22 ? 'healthy' : 'error',
    `v${process.versions.node} (requires >= 22)`, nodeMajor >= 22 ? null : 'Install Node.js 22 or newer.');

  const guard = checkPlatform();
  add('Operating system', guard.supported ? 'healthy' : 'error',
    `${capabilities.displayName} ${env.osRelease} (${process.arch})`,
    guard.supported ? null : guard.reason || 'Install DEJAVU on Windows x64 or macOS arm64/x64.');

  if (isWindows) {
    add('PowerShell', env.powershell.pwshAvailable || env.powershell.powershell5Available ? 'healthy' : 'warning',
      env.powershell.pwshAvailable ? 'PowerShell 7 available' : env.powershell.powershell5Available ? 'Windows PowerShell 5.1 available' : 'Not detected',
      env.powershell.pwshAvailable || env.powershell.powershell5Available ? null : 'Install PowerShell 7 for full shell tracking support.');
  } else {
    const shells = env.shells || [];
    const active = shells.find((shell) => shell.active)?.name || env.shell;
    const available = shells.filter((shell) => shell.available).map((shell) => shell.name);
    const selected = shells.find((shell) => shell.active);
    const status: DiagnosticStatus = available.length > 0 ? 'healthy' : 'warning';
    const historyCount = shells.reduce((total, shell) => total + shell.historyFiles.length, 0);
    add('Shell', status,
      `${active}${selected?.version ? ` (${selected.version})` : ''}; available: ${available.join(', ') || 'none'}; history files: ${historyCount}`,
      status === 'healthy' ? null : 'Install zsh, bash or fish or ensure it is on PATH.');
  }

  add('Git CLI', env.gitAvailable ? 'healthy' : 'error', env.gitAvailable ? `Available (${env.gitVersion})` : 'Git not found in PATH',
    env.gitAvailable ? null : isWindows
      ? 'Install Git for Windows and restart your terminal.'
      : 'Install Git (for example with Xcode Command Line Tools or Homebrew) and restart your terminal.');
  add('GitHub CLI', env.ghAvailable ? 'healthy' : 'not-configured',
    env.ghAvailable ? 'Installed' : 'gh CLI not installed',
    env.ghAvailable ? null : 'Install gh from https://cli.github.com.');
  add('GitHub authentication', !env.ghAvailable ? 'not-configured' : env.ghAuthenticated ? 'healthy' : 'not-configured',
    env.ghAuthenticated
      ? (env.ghUser ? `Authenticated as @${env.ghUser}` : 'Authenticated via gh (account name not reported)')
      : 'Not authenticated',
    env.ghAuthenticated ? null : 'Run `gh auth login`, then `dejavu sync --github`.');
  add('Shell integration', shellStatus.isEnabled ? shellStatus.isPaused ? 'warning' : 'healthy' : 'not-configured',
    shellStatus.isEnabled
      ? `${capabilities.shellLabel}: ${shellStatus.enabledProfiles.length} profile(s) patched; paused=${shellStatus.isPaused}`
      : `Not installed (${capabilities.shellLabel})`,
    shellStatus.isEnabled
      ? (shellStatus.isPaused ? 'Run `dejavu shell resume`.' : null)
      : 'Run `dejavu shell enable` to opt in explicitly.');

  add('Permissions', 'healthy',
    isWindows
      ? 'Runs as the current user; no Administrator elevation required.'
      : 'Runs as the current user; no root/sudo, Full Disk Access, Accessibility or Automation permission required.',
    null);

  if (capabilities.supportsBackgroundAgent) {
    const background = adapter.background.status();
    add('Background agent', background.installed ? (background.loaded ? 'healthy' : 'warning') : 'not-configured',
      background.detail,
      background.installed ? (background.loaded ? null : 'Run `dejavu background disable`, then `dejavu background enable`.') : 'Optional: run `dejavu background enable` to schedule local sync (disabled by default).');
  }

  if (context) {
    if (existsSync(getDatabasePath())) {
      try {
        accessSync(getDatabasePath(), constants.R_OK | constants.W_OK);
        const integrity = checkIntegrity(context);
        add('Database integrity', integrity.ok ? 'healthy' : 'error', integrity.full,
          integrity.ok ? null : 'Run `dejavu restore` with a validated backup, or investigate disk errors.');
        add('Database permissions', 'healthy', 'Database file is readable and writable.', null);
      } catch (error) {
        add('Database permissions', 'error', String(error), `Check the permissions of the ${dirname(getDatabasePath())} directory.`);
        add('Database integrity', 'unknown', 'Not checked because the database could not be opened.', null);
      }
    } else {
      add('Database integrity', 'not-configured', 'No database found.', 'Run `dejavu init`.');
      add('Database permissions', 'not-configured', 'No database found.', 'Run `dejavu init`.');
    }
  } else {
    add('Database integrity', 'error', openError || 'Database could not be opened; integrity check was not performed.',
      'Fix the database access error, then re-run `dejavu doctor`.');
    add('Database permissions', 'error', openError || 'Database connection unavailable.',
      `Check the permissions of the ${dirname(getDatabasePath())} directory.`);
  }

  try {
    accessSync(getConfigPath(), constants.R_OK);
    add('Configuration', 'healthy', 'Configuration file is readable.', null);
  } catch {
    add('Configuration', 'not-configured', 'No configuration file found.', 'Run `dejavu init`.');
  }
  add('Exclusions', config.exclusions.length > 0 ? 'healthy' : 'warning',
    `${config.exclusions.length} exclusion pattern(s) configured`,
    config.exclusions.length > 0 ? null : 'Configure exclusions to avoid scanning generated directories.');
  add('Tracking status', config.tracking.paused ? 'warning' : config.tracking.enabled ? 'healthy' : 'not-configured',
    config.tracking.paused ? 'Paused' : config.tracking.enabled ? 'Enabled' : 'Disabled',
    config.tracking.enabled ? null : 'Enable tracking explicitly with `dejavu shell enable`.');
  add('File monitoring', config.tracking.fileMonitoring ? 'healthy' : 'not-configured',
    config.tracking.fileMonitoring ? 'Enabled' : 'Disabled',
    config.tracking.fileMonitoring ? null : 'Enable with `dejavu config --set tracking.fileMonitoring true --yes`.');

  const checkpoints = context
    ? context.db.prepare("SELECT source, status, message, updated_at FROM sync_checkpoints WHERE status = 'error' LIMIT 20").all() as Array<Record<string, unknown>>
    : [];
  add('Collector errors', !context ? 'unknown' : checkpoints.length === 0 ? 'healthy' : 'warning',
    !context ? 'Not checked because the database could not be opened.'
      : checkpoints.length === 0 ? 'No recorded collector checkpoints with errors.' : `${checkpoints.length} checkpoint(s) reported errors`,
    !context || checkpoints.length === 0 ? null : 'Run `dejavu attention` for details.');
  const spoolStatus = shellStatus.moduleExists ? 'hooks installed' : 'hooks not installed';
  add('Collector health', !context ? 'unknown' : checkpoints.length === 0 ? 'healthy' : 'warning',
    !context ? 'Not checked because the database could not be opened.'
      : `${capabilities.shellLabel}: ${spoolStatus}; checkpoint source ${shellStatus.checkpointSource}; spool ${existsSync(shellStatus.logPath) ? 'present' : 'not created yet'}.`,
    checkpoints.length === 0 ? null : 'Run `dejavu sync --status` or `dejavu attention` for collector details.');

  const syncMeta = context?.store.getSyncMetadata('github_last_sync');
  const freshness = classifyFreshness(syncMeta?.value ?? null, now, config.github.syncIntervalHours);
  add('GitHub synchronization', !context ? 'unknown' : !syncMeta ? 'not-configured' : freshness.freshness === 'stale' ? 'warning' : 'healthy',
    !context ? 'Not checked because the database could not be opened.' : !syncMeta ? 'Never synchronized' : freshness.label,
    !syncMeta ? 'Run `dejavu sync --github`.' : freshness.freshness === 'stale' ? 'Run `dejavu sync --github` to refresh.' : null);
  const eventStaleness = context?.store.listEvents({ limit: 1 })[0];
  add('Activity freshness', !context ? 'unknown' : !eventStaleness ? 'not-configured' : 'healthy',
    !context ? 'Not checked because the database could not be opened.'
      : !eventStaleness ? 'No activity events recorded.' : `Last observed event ${String(eventStaleness.occurred_at)}`,
    !eventStaleness ? 'Run `dejavu init` and `dejavu sync`.' : null);
  add('Terminal compatibility', process.stdout.isTTY ? 'healthy' : 'unknown',
    process.stdout.isTTY ? 'Interactive TTY detected.' : 'Non-TTY output; dashboard falls back to text.',
    null);

  const summary: Record<DiagnosticStatus, number> = {
    healthy: 0, warning: 0, error: 0, 'not-configured': 0, unknown: 0,
  };
  const secretLeakCheck = checks.some(
    (check) => containsSuspectedSecret(check.detail) || containsSuspectedSecret(check.suggestion ?? ''),
  ) ? 'failed' : 'passed';
  for (const check of checks) summary[check.status]++;
  return { generatedAt: now.toISOString(), checks, summary, secretLeakCheck };
}
