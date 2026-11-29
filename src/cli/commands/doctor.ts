import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildDiagnostics } from '../../services/diagnostics.js';

export function registerDoctorCommand(program: Command): void {
  program
    .command('doctor')
    .description('Run diagnostics with honest status levels and actionable suggestions.')
    .action(async () => {
      await withServices(async (context) => {
        const report = buildDiagnostics(context);
        console.log('DEJAVU DIAGNOSTICS\n');
        for (const check of report.checks) {
          console.log(`[${check.status.toUpperCase().padEnd(14)}] ${check.name.padEnd(26)} ${check.detail}`);
          if (check.suggestion) console.log(`                 -> ${check.suggestion}`);
        }
        console.log('\nSUMMARY');
        for (const [status, count] of Object.entries(report.summary)) console.log(`  ${status}: ${count}`);
        console.log(`  Secret leak check: ${report.secretLeakCheck}`);
        if (report.summary.error > 0) console.log('\nErrors must be resolved before all features are available.');
        else if (report.summary.warning > 0) console.log('\nCore features are available; address warnings to enable everything.');
        else console.log('\nNo errors or warnings detected.');
      });
    });
}
