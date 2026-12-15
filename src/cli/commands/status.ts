import { Command } from 'commander';
import { existsSync, statSync } from 'fs';
import { withStore } from './storeHelper.js';
import { detectEnvironment } from '../../core/env/detect.js';
import { getPlatformAdapter } from '../../platform/index.js';
import { formatLocalTimestamp } from '../../core/time/time.js';

export function registerStatusCommand(program: Command): void {
  program
    .command('status')
    .description('Show overall DEJAVU system, database, and tracking status.')
    .action(async () => {
      const env = detectEnvironment();
      const adapter = getPlatformAdapter();
      const capabilities = adapter.capabilities;
      const isWindows = capabilities.family === 'windows';
      const shellStatus = adapter.shellIntegration.getStatus();

      console.log('======================================================');
      console.log('  DEJAVU SYSTEM STATUS');
      console.log('======================================================\n');

      console.log('ENVIRONMENT');
      console.log(`  OS:                ${capabilities.displayName} (${env.osRelease})`);
      console.log(`  Architecture:      ${process.arch}`);
      console.log(`  Node.js:           ${env.nodeVersion}`);
      console.log(`  Terminal:          ${env.terminal}`);
      if (isWindows) {
        console.log(`  PowerShell:        ${env.powershell.version || 'none'} (${env.powershell.edition || 'standard'})`);
      } else {
        const shells = env.shells || [];
        console.log(`  Active Shell:      ${env.shell}`);
        console.log(`  Detected Shells:   ${shells.map((shell) => `${shell.name}${shell.available ? '' : ' (missing)'}`).join(', ') || 'unknown'}`);
      }
      console.log(`  Git CLI:           ${env.gitAvailable ? 'available (' + env.gitVersion + ')' : 'missing'}`);
      console.log(`  GitHub CLI:        ${env.ghAvailable ? (env.ghAuthenticated ? (env.ghUser ? 'authenticated as @' + env.ghUser : 'authenticated') : 'unauthenticated') : 'missing'}`);

      console.log('\nCONTINUOUS TRACKING');
      console.log(`  ${capabilities.shellLabel} Hook: ${shellStatus.isEnabled ? 'ENABLED' : 'DISABLED'}`);
      console.log(`  Tracking State:    ${shellStatus.isEnabled ? (shellStatus.isPaused ? 'PAUSED' : 'ACTIVE') : 'DISABLED'}`);
      console.log(`  Files Installed:   ${shellStatus.moduleExists ? 'YES' : 'NO'} (${shellStatus.modulePath})`);
      console.log(`  Profiles Patched:  ${shellStatus.enabledProfiles.length > 0 ? shellStatus.enabledProfiles.join(', ') : 'none'}`);

      let spoolSize = 0;
      if (existsSync(shellStatus.logPath)) {
        try { spoolSize = statSync(shellStatus.logPath).size; } catch {}
      }
      console.log(`  Captured Spool:    ${shellStatus.logPath} (${spoolSize} bytes)`);

      await withStore((store) => {
        const cp = store.getIngestionCheckpoint(shellStatus.checkpointSource);
        console.log(`  Spool Ingested:    ${cp ? cp.lastByteOffset + ' bytes (' + cp.lastLine + ' lines)' : 'no checkpoints recorded'}`);

        const lastGhSync = store.getSyncMetadata('github_last_sync');
        console.log('\nDATABASE & INTELLIGENCE');
        console.log(`  Database Path:     ${env.databasePath}`);
        console.log(`  Projects:          ${store.count('projects')}`);
        console.log(`  Repositories:      ${store.count('repositories')}`);
        console.log(`  Commits:           ${store.count('commits')}`);
        console.log(`  Branches:          ${store.count('branch_observations')}`);
        console.log(`  Terminal Commands: ${store.count('terminal_commands')}`);
        console.log(`  Terminal Sessions: ${store.count('sessions')}`);
        console.log(`  Pull Requests:     ${store.count('pull_requests')}`);
        console.log(`  Reviews:           ${store.count('reviews')}`);
        console.log(`  CI Check Runs:     ${store.count('check_runs')}`);
        console.log(`  File Events:       ${store.count('file_events')}`);
        console.log(`  Total Events:      ${store.count('activity_events')}`);
        console.log(`  Last GitHub Sync:  ${lastGhSync ? formatLocalTimestamp(new Date(lastGhSync.value)) : 'never'}`);
      });
      console.log('');
    });
}
