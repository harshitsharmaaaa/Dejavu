import { Command } from 'commander';
import {
  disableShellIntegration,
  enableShellIntegration,
  getShellStatus,
  isPowerShellAvailable,
  pauseShellTracking,
  resumeShellTracking,
} from '../../shell/powershell.js';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { JsonlEventIngestion } from '../../sources/ingestion.js';

export function registerShellCommand(program: Command): void {
  const shell = program.command('shell').description('Manage PowerShell integration and activity capture.');

  shell
    .command('enable')
    .description('Enable PowerShell activity tracking.')
    .action(async () => {
      if (process.platform !== 'win32' || !isPowerShellAvailable()) {
        console.log('PowerShell tracking is unavailable on this machine; no profile was changed.');
        console.log('DEJAVU is Windows-only and requires Windows PowerShell 5.1 or PowerShell 7 for continuous tracking.');
        return;
      }
      const result = enableShellIntegration();
      console.log('PowerShell integration enabled.');
      console.log('Module: ' + result.modulePath);
      if (result.changed.length === 0) {
        console.log('No PowerShell profiles were changed (already enabled or directories absent).');
      }
      for (const path of result.changed) {
        console.log('Updated profile: ' + path);
      }
      console.log('Existing prompt functions and PSReadLine options are preserved by delegation.');
    });

  shell
    .command('disable')
    .description('Disable PowerShell activity tracking.')
    .action(async () => {
      const changed = disableShellIntegration();
      console.log('PowerShell integration removed from ' + changed.length + ' profile(s).');
      console.log('Profile backups (.dejavu-backup) remain available.');
    });

  shell
    .command('pause')
    .description('Pause PowerShell activity tracking without uninstalling the module.')
    .action(async () => {
      pauseShellTracking();
      console.log('PowerShell tracking PAUSED.');
      console.log('New terminal commands will not be collected until resumed.');
    });

  shell
    .command('resume')
    .description('Resume PowerShell activity tracking.')
    .action(async () => {
      resumeShellTracking();
      console.log('PowerShell tracking RESUMED.');
      console.log('Terminal commands will now be collected.');
    });

  shell
    .command('status')
    .description('Show PowerShell tracking and capture status.')
    .action(async () => {
      const status = getShellStatus();
      console.log('PowerShell Tracking Status:');
      console.log('  Integration active: ' + (status.isEnabled ? 'YES' : 'NO'));
      console.log('  Tracking paused:    ' + (status.isPaused ? 'YES (paused)' : 'NO (active)'));
      console.log('  Module exists:      ' + (status.moduleExists ? 'YES' : 'NO'));
      console.log('  Module path:        ' + status.modulePath);
      console.log('  Captured log:       ' + status.logPath);
      console.log('  Pause flag:         ' + status.pausePath);
      console.log('  Enabled profiles:   ' + (status.enabledProfiles.length > 0 ? status.enabledProfiles.join(', ') : 'none'));
    });

  shell
    .command('ingest')
    .description('Ingest newly captured PowerShell events into SQLite database.')
    .action(async () => {
      const db = openDatabase();
      runMigrations(db);
      const store = new Store(db);
      const ingestion = new JsonlEventIngestion();
      const res = ingestion.ingest(store);
      console.log('INGESTION SUMMARY:');
      console.log('  File:     ' + res.filePath);
      console.log('  Lines:    ' + res.linesProcessed);
      console.log('  Commands: ' + res.commandsIngested);
      console.log('  Sessions: ' + res.sessionsIngested);
      console.log('  Prompts:  ' + res.promptsIngested);
      if (res.errors > 0) {
        console.log('  Errors:   ' + res.errors);
      }
      db.close();
    });
}
