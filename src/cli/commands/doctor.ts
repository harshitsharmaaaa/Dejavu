import { Command } from 'commander';
import { existsSync, accessSync, constants } from 'fs';
import { detectEnvironment } from '../../core/env/detect.js';
import { openDatabase } from '../../core/db/database.js';
import { getShellStatus } from '../../shell/powershell.js';

interface CheckItem {
  name: string;
  status: 'OK' | 'WARN' | 'FAIL';
  message: string;
}

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Run comprehensive system diagnostics and integration checks.')
    .action(async () => {
      console.log('Running DEJAVU system diagnostics...\n');
      const checks: CheckItem[] = [];
      const env = detectEnvironment();

      // Node version >= 22
      const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
      if (nodeMajor >= 22) {
        checks.push({ name: 'Node.js Runtime', status: 'OK', message: `v${process.versions.node} (>= 22 required)` });
      } else {
        checks.push({ name: 'Node.js Runtime', status: 'FAIL', message: `v${process.versions.node} is below Node.js 22 requirement` });
      }

      // Windows platform
      if (env.isWindows) {
        checks.push({ name: 'Operating System', status: 'OK', message: `Windows ${env.osRelease}` });
      } else {
        checks.push({ name: 'Operating System', status: 'WARN', message: `${env.os} detected. DEJAVU is optimized for Windows.` });
      }

      // PowerShell
      if (env.powershell.pwshAvailable) {
        checks.push({ name: 'PowerShell 7 (pwsh)', status: 'OK', message: `Version ${env.powershell.version} installed` });
      } else if (env.powershell.powershell5Available) {
        checks.push({ name: 'Windows PowerShell 5.1', status: 'OK', message: `PowerShell 5.1 available (PowerShell 7 recommended)` });
      } else {
        checks.push({ name: 'PowerShell', status: 'WARN', message: 'Neither pwsh nor powershell was detected in PATH' });
      }

      // Profile write permissions
      for (const p of env.powershell.profilePaths) {
        if (existsSync(p)) {
          try {
            accessSync(p, constants.W_OK | constants.R_OK);
            checks.push({ name: 'Profile: ' + p, status: 'OK', message: 'Readable and writable' });
          } catch {
            checks.push({ name: 'Profile: ' + p, status: 'WARN', message: 'Permission issue accessing profile' });
          }
        }
      }

      // SQLite database
      if (env.databaseExists) {
        try {
          const db = openDatabase();
          const check = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string };
          db.close();
          if (check.integrity_check === 'ok') {
            checks.push({ name: 'SQLite Database', status: 'OK', message: 'Integrity check passed: ' + env.databasePath });
          } else {
            checks.push({ name: 'SQLite Database', status: 'FAIL', message: 'Integrity check returned: ' + check.integrity_check });
          }
        } catch (err) {
          checks.push({ name: 'SQLite Database', status: 'FAIL', message: 'Cannot open database: ' + String(err) });
        }
      } else {
        checks.push({ name: 'SQLite Database', status: 'WARN', message: 'Database not initialized. Run `dejavu init`.' });
      }

      // Git CLI
      if (env.gitAvailable) {
        checks.push({ name: 'Git CLI', status: 'OK', message: `Available (${env.gitVersion})` });
      } else {
        checks.push({ name: 'Git CLI', status: 'WARN', message: 'Git not found in PATH; local repository indexing will be disabled' });
      }

      // GitHub CLI
      if (env.ghAvailable) {
        if (env.ghAuthenticated) {
          checks.push({ name: 'GitHub CLI', status: 'OK', message: `Authenticated as @${env.ghUser}` });
        } else {
          checks.push({ name: 'GitHub CLI', status: 'WARN', message: 'Installed but not authenticated. Run `gh auth login`.' });
        }
      } else {
        checks.push({ name: 'GitHub CLI', status: 'WARN', message: 'gh CLI not installed. Pull request sync will be disabled.' });
      }

      // Continuous tracking
      const shellStatus = getShellStatus();
      if (shellStatus.isEnabled && !shellStatus.isPaused) {
        checks.push({ name: 'Continuous Tracking', status: 'OK', message: 'Enabled and actively monitoring' });
      } else if (shellStatus.isEnabled && shellStatus.isPaused) {
        checks.push({ name: 'Continuous Tracking', status: 'WARN', message: 'Installed but currently PAUSED' });
      } else {
        checks.push({ name: 'Continuous Tracking', status: 'WARN', message: 'Not enabled. Run `dejavu shell enable`.' });
      }

      // Output diagnostics
      let okCount = 0;
      let warnCount = 0;
      let failCount = 0;

      for (const item of checks) {
        const marker = item.status === 'OK' ? '[OK]  ' : item.status === 'WARN' ? '[WARN]' : '[FAIL]';
        console.log(`${marker} ${item.name.padEnd(28)} : ${item.message}`);
        if (item.status === 'OK') okCount++;
        else if (item.status === 'WARN') warnCount++;
        else failCount++;
      }

      console.log('\nDIAGNOSTIC SUMMARY:');
      console.log(`  Passed:   ${okCount}`);
      console.log(`  Warnings: ${warnCount}`);
      console.log(`  Failures: ${failCount}`);

      if (failCount > 0) {
        console.log('\nCRITICAL ISSUES DETECTED. Please resolve the failures above.');
      } else if (warnCount > 0) {
        console.log('\nEverything is functional. Address optional warnings to enable all capabilities.');
      } else {
        console.log('\nAll systems operational. DEJAVU is ready.');
      }
    });
}
