import { Command } from 'commander';
import { getPlatformAdapter } from '../../platform/index.js';
import { openDatabase } from '../../core/db/database.js';
import { runMigrations } from '../../core/db/migrations.js';
import { Store } from '../../core/db/store.js';
import { JsonlEventIngestion } from '../../sources/ingestion.js';

export function registerShellCommand(program: Command): void {
  const adapter = getPlatformAdapter();
  const label = adapter.capabilities.shellLabel;
  const shell = program.command('shell').description(`Manage ${label} integration and activity capture.`);

  shell
    .command('enable')
    .description(`Enable ${label} activity tracking (explicit opt-in).`)
    .action(async () => {
      if (!adapter.shellIntegration.isAvailable()) {
        console.log(`${label} tracking is unavailable on this machine; no shell profile was changed.`);
        if (adapter.capabilities.family === 'windows') {
          console.log('Windows continuous tracking requires Windows PowerShell 5.1 or PowerShell 7.');
        } else {
          console.log('Install zsh, bash or fish to enable continuous shell tracking.');
        }
        return;
      }
      const result = (() => {
        try {
          return adapter.shellIntegration.enable();
        } catch (error) {
          console.error(`${label} integration could not be enabled: ${(error as Error).message}`);
          process.exitCode = 1;
          return null;
        }
      })();
      if (!result) return;
      console.log(`${label} integration enabled.`);
      console.log('Integration files: ' + result.modulePath);
      if (result.changed.length === 0) {
        console.log('No shell profiles were changed (already enabled or directories absent).');
      }
      for (const path of result.changed) {
        console.log('Updated profile: ' + path);
      }
      if (adapter.capabilities.family === 'windows') {
        console.log('Existing prompt functions and PSReadLine options are preserved by delegation.');
      } else {
        console.log('Existing shell hooks and prompt settings are preserved; edits are marker-guarded and reversible.');
        console.log('No root access, Full Disk Access or background service is configured.');
      }
    });

  shell
    .command('disable')
    .description(`Disable ${label} activity tracking and remove profile snippets.`)
    .action(async () => {
      try {
        const changed = adapter.shellIntegration.disable();
        console.log(`${label} integration removed from ${changed.length} profile(s).`);
        console.log('Profile backups (.dejavu-backup) remain available.');
      } catch (error) {
        console.error(`${label} integration could not be disabled: ${(error as Error).message}`);
        process.exitCode = 1;
      }
    });

  shell
    .command('pause')
    .description(`Pause ${label} activity tracking without uninstalling it.`)
    .action(async () => {
      try {
        adapter.shellIntegration.pause();
      } catch (error) {
        console.error(`${label} tracking could not be paused: ${(error as Error).message}`);
        process.exitCode = 1;
        return;
      }
      console.log(`${label} tracking PAUSED.`);
      console.log('New terminal commands will not be collected until resumed.');
    });

  shell
    .command('resume')
    .description(`Resume ${label} activity tracking.`)
    .action(async () => {
      try {
        adapter.shellIntegration.resume();
      } catch (error) {
        console.error(`${label} tracking could not be resumed: ${(error as Error).message}`);
        process.exitCode = 1;
        return;
      }
      console.log(`${label} tracking RESUMED.`);
      console.log('Terminal commands will now be collected.');
    });

  shell
    .command('status')
    .description(`Show ${label} tracking and capture status.`)
    .action(async () => {
      const status = adapter.shellIntegration.getStatus();
      console.log(`${label} Tracking Status:`);
      console.log('  Integration active: ' + (status.isEnabled ? 'YES' : 'NO'));
      console.log('  Tracking paused:    ' + (!status.isEnabled ? 'NO (integration disabled)' : status.isPaused ? 'YES (paused)' : 'NO (active)'));
      console.log('  Files exist:        ' + (status.moduleExists ? 'YES' : 'NO'));
      console.log('  Integration path:   ' + status.modulePath);
      console.log('  Captured log:       ' + status.logPath);
      console.log('  Pause flag:         ' + status.pausePath);
      console.log('  Checkpoint source:  ' + status.checkpointSource);
      console.log('  Enabled profiles:   ' + (status.enabledProfiles.length > 0 ? status.enabledProfiles.join(', ') : 'none'));
      if (status.enabledShells.length > 0) {
        console.log('  Enabled shells:     ' + status.enabledShells.join(', '));
      }
      if (status.controlWarning) {
        console.log('  Warning:            ' + status.controlWarning);
      }
    });

  shell
    .command('ingest')
    .description('Ingest newly captured shell events into the SQLite database.')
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
