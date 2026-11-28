import { Command } from 'commander';
import { disableShellIntegration, enableShellIntegration, getShellStatus } from '../../shell/powershell.js';

export function registerShellCommand(program: Command): void {
  const shell = program.command('shell').description('Manage PowerShell integration.');

  shell
    .command('enable')
    .description('Enable PowerShell activity tracking.')
    .action(async () => {
      const result = enableShellIntegration();
      console.log('PowerShell integration enabled (prototype).');
      console.log('Module: ' + result.modulePath);
      if (result.changed.length === 0) {
        console.log('No PowerShell profiles were changed (already enabled or directories absent).');
      }
      for (const path of result.changed) {
        console.log('Updated profile: ' + path);
      }
      console.log('Existing prompt functions are preserved by delegation.');
    });

  shell
    .command('disable')
    .description('Disable PowerShell activity tracking.')
    .action(async () => {
      const changed = disableShellIntegration();
      console.log('PowerShell integration removed from ' + changed.length + ' profile(s).');
      console.log('Backups (.dejavu-backup) remain available for manual restoration.');
    });

  shell
    .command('status')
    .description('Show PowerShell tracking status.')
    .action(async () => {
      const status = getShellStatus();
      console.log('Module installed: ' + (status.moduleExists ? 'yes' : 'no'));
      console.log('Module path: ' + status.modulePath);
      console.log('Capture log: ' + status.logPath);
      console.log('Enabled profiles: ' + (status.enabledProfiles.length > 0 ? status.enabledProfiles.join(', ') : 'none'));
    });
}
