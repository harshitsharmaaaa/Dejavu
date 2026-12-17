/** Privacy audit and configuration inventory. Never exposes secrets. */

import type { ServiceContext } from './context.js';
import { loadConfig, CONFIG_ALLOW_LIST, type AppConfig } from '../core/config/config.js';
import { getConfigPath, getDatabasePath, getLogPath } from '../core/paths/paths.js';
import { getPlatformAdapter } from '../platform/index.js';
import { detectEnvironment, type DetectedEnvironment } from '../core/env/detect.js';
import type { ShellStatus } from '../shell/powershell.js';

export interface PrivacyAudit {
  generatedAt: string;
  storage: { database: string; config: string; log: string; shellSpool: string; localOnly: boolean };
  collected: string[];
  notCollected: string[];
  tracking: { enabled: boolean; paused: boolean; shellIntegration: boolean; fileMonitoring: boolean; commandRedaction: boolean };
  shellIntegration: { installed: boolean; enabledProfiles: number; moduleExists: boolean; reversible: boolean };
  exclusions: string[];
  retention: AppConfig['retention'];
  github: { available: boolean; authenticated: boolean; tokensStored: boolean; lastSyncAt: string | null };
  exportOptions: string[];
  purgeOptions: string[];
  rules: string[];
  configPath: string;
}

export function buildPrivacyAudit(
  context: ServiceContext,
  config: AppConfig = loadConfig(),
  dependencies: { environment?: DetectedEnvironment; shellStatus?: ShellStatus } = {},
): PrivacyAudit {
  // Injectable so tests can assert privacy declarations without spawning
  // shell/Git/GitHub probes.
  const adapter = getPlatformAdapter();
  const shellStatus = dependencies.shellStatus ?? adapter.shellIntegration.getStatus();
  const env = dependencies.environment ?? detectEnvironment();
  const syncMeta = context.store.getSyncMetadata('github_last_sync');
  return {
    generatedAt: context.now.toISOString(),
    storage: {
      database: getDatabasePath(), config: getConfigPath(), log: getLogPath(),
      shellSpool: adapter.shellPaths.logPath, localOnly: true,
    },
    collected: [
      'Terminal command text (redacted) and working directory',
      'Shell session identifiers, start/end observations and shell name',
      'Discovered project paths and names',
      'Read-only Git branch, commit, remote and working-tree observations',
      'File change events (path, event type, timestamp) when monitoring is enabled — never file contents',
      'GitHub PR, review and CI check metadata through the authenticated GitHub CLI',
    ],
    notCollected: [
      'Terminal output streams',
      'File contents',
      'GitHub authentication tokens',
      'Keyboard input outside the shell command line',
      'Cloud telemetry, analytics or AI API requests',
    ],
    tracking: {
      enabled: config.tracking.enabled,
      paused: config.tracking.paused,
      shellIntegration: config.tracking.shellIntegration || shellStatus.isEnabled,
      fileMonitoring: config.tracking.fileMonitoring,
      commandRedaction: config.tracking.commandRedaction,
    },
    shellIntegration: {
      installed: shellStatus.moduleExists,
      enabledProfiles: shellStatus.enabledProfiles.length,
      moduleExists: shellStatus.moduleExists,
      reversible: true,
    },
    exclusions: config.exclusions,
    retention: config.retention,
    github: {
      available: env.ghAvailable,
      authenticated: env.ghAuthenticated,
      tokensStored: false,
      lastSyncAt: syncMeta?.value ?? null,
    },
    exportOptions: ['Markdown report', 'JSON report', 'CSV report', 'WAL-safe encrypted-by-filesystem database backup'],
    purgeOptions: ['Explicit cleanup --dry-run', 'Explicit cleanup with retention window', 'Explicit full purge'],
    rules: [
      'Never collect terminal output.',
      'Never execute imported commands.',
      'Never store GitHub authentication tokens.',
      'Never bypass redaction.',
      'Never silently enable tracking.',
      'Never silently modify shell profiles; edits are marker-guarded and backed up.',
      'Never transmit activity data off-machine except explicitly configured GitHub synchronization.',
      'Never expose secrets in diagnostic output.',
    ],
    configPath: getConfigPath(),
  };
}

export function formatPrivacyAudit(audit: PrivacyAudit): string {
  const lines: string[] = [];
  lines.push('DEJAVU PRIVACY AUDIT');
  lines.push(`Generated: ${audit.generatedAt}`);
  lines.push('');
  lines.push('STORAGE');
  lines.push(`  Database: ${audit.storage.database}`);
  lines.push(`  Config:   ${audit.storage.config}`);
  lines.push(`  Spool:    ${audit.storage.shellSpool}`);
  lines.push(`  Local only: ${audit.storage.localOnly}`);
  lines.push('');
  lines.push('COLLECTED');
  for (const item of audit.collected) lines.push('  + ' + item);
  lines.push('NOT COLLECTED');
  for (const item of audit.notCollected) lines.push('  - ' + item);
  lines.push('');
  lines.push('TRACKING');
  lines.push(`  Enabled: ${audit.tracking.enabled} · Paused: ${audit.tracking.paused} · Shell integration: ${audit.tracking.shellIntegration} · File monitoring: ${audit.tracking.fileMonitoring} · Redaction: ${audit.tracking.commandRedaction}`);
  lines.push(`  Profiles patched: ${audit.shellIntegration.enabledProfiles} · Integration files installed: ${audit.shellIntegration.installed} · Reversible: ${audit.shellIntegration.reversible}`);
  lines.push('');
  lines.push('EXCLUSIONS');
  lines.push('  ' + (audit.exclusions.join(', ') || 'none'));
  lines.push('');
  lines.push('RETENTION');
  for (const [key, value] of Object.entries(audit.retention)) lines.push(`  ${key}: ${value === null ? 'forever' : value + ' days'}`);
  lines.push('');
  lines.push('GITHUB');
  lines.push(`  CLI available: ${audit.github.available} · authenticated: ${audit.github.authenticated} · tokens stored: ${audit.github.tokensStored}`);
  lines.push(`  Last sync: ${audit.github.lastSyncAt || 'never'}`);
  lines.push('');
  lines.push('RULES');
  for (const rule of audit.rules) lines.push('  - ' + rule);
  return lines.join('\n');
}

export function listConfigSettings(config: AppConfig): string[] {
  const lines: string[] = [];
  for (const [key, spec] of Object.entries(CONFIG_ALLOW_LIST)) {
    const parts = key.split('.');
    const value = parts.length === 2
      ? (config as unknown as Record<string, Record<string, unknown>>)[parts[0]][parts[1]]
      : (config as unknown as Record<string, unknown>)[key];
    lines.push(`${key}\t${Array.isArray(value) ? value.join(',') : String(value)}\t${spec.description}`);
  }
  return lines;
}
