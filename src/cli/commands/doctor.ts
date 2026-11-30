import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildDiagnostics } from '../../services/diagnostics.js';
import { redactSecrets } from '../../core/secrets/redaction.js';
import { buildSyncStatus, formatSyncStatus } from '../../services/syncStatus.js';
import { buildPrivacyPreview, formatPrivacyPreview } from '../../services/privacyControl.js';

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Run diagnostics with honest status levels and actionable suggestions.')
    .option('--verbose', 'Include synchronization status and a privacy collection preview.')
    .action(async (options: { verbose?: boolean }) => {
      // Even a broken/missing database must not prevent environment checks
      // from running. Turn connection failures into diagnostic results.
      let report;
      try {
        report = await withServices((context) => buildDiagnostics(context));
      } catch (error) {
        report = buildDiagnostics(null, String(error));
      }
      console.log('DEJAVU DIAGNOSTICS\n');
      for (const check of report.checks) {
        console.log(`[${check.status.toUpperCase().padEnd(14)}] ${check.name.padEnd(26)} ${redactSecrets(check.detail)}`);
        if (check.suggestion) console.log(`                 -> ${redactSecrets(check.suggestion)}`);
      }
      console.log('\nSUMMARY');
      for (const [status, count] of Object.entries(report.summary)) console.log(`  ${status}: ${count}`);
      console.log(`  Secret leak check: ${report.secretLeakCheck}`);
      if (report.summary.error > 0) console.log('\nErrors must be resolved before all features are available.');
      else if (report.summary.warning > 0) console.log('\nCore features are available; address warnings to enable everything.');
      else console.log('\nNo errors or warnings detected.');
      if (options.verbose) {
        try {
          await withServices(async (context) => {
            console.log('\n' + formatSyncStatus(buildSyncStatus(context)));
            console.log('\n' + formatPrivacyPreview(buildPrivacyPreview(context)));
          });
        } catch (error) {
          console.log('\nVerbose diagnostics unavailable: ' + redactSecrets(String(error)));
        }
      }
    });
}
