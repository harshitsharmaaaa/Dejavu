import { Command } from 'commander';
import { assertSupportedPlatform } from '../core/platform.js';
import { VERSION } from '../core/version.js';
import { startDashboard } from '../tui/app.js';
import { registerInitCommand } from './commands/init.js';
import { registerBriefingCommand } from './commands/briefing.js';
import { registerSessionsCommand } from './commands/sessions.js';
import { registerContributionsCommand } from './commands/contributions.js';
import { registerRecallCommand, registerResumeCommand } from './commands/recall.js';
import { registerHandoffCommand } from './commands/handoff.js';
import { registerStatusCommand } from './commands/status.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerProjectsCommand } from './commands/projects.js';
import { registerGitCommand } from './commands/git.js';
import { registerWorktreesCommand } from './commands/worktrees.js';
import { registerPrsCommand } from './commands/prs.js';
import { registerAttentionCommand } from './commands/attention.js';
import { registerTimelineCommand } from './commands/timeline.js';
import { registerTodayCommand } from './commands/today.js';
import { registerWeekCommand } from './commands/week.js';
import { registerSummaryCommand } from './commands/summary.js';
import { registerSearchCommand } from './commands/search.js';
import { registerShellCommand } from './commands/shell.js';
import { registerSyncCommand } from './commands/sync.js';
import { registerExportCommand } from './commands/export.js';
import { registerReportCommand } from './commands/report.js';
import { registerPurgeCommand } from './commands/purge.js';
import { registerPrivacyCommands } from './commands/privacy.js';
import { registerDatabaseCommands } from './commands/database.js';
import { registerBackgroundCommand } from './commands/background.js';

export function buildProgram(): Command {
  const program = new Command();
  program.name('dejavu').version(VERSION).description('Local-first developer activity intelligence for Windows and macOS.');

  registerInitCommand(program);
  registerBriefingCommand(program);
  registerSessionsCommand(program);
  registerContributionsCommand(program);
  registerRecallCommand(program);
  registerResumeCommand(program);
  registerHandoffCommand(program);
  registerStatusCommand(program);
  registerDoctorCommand(program);
  registerProjectsCommand(program);
  registerGitCommand(program);
  registerWorktreesCommand(program);
  registerPrsCommand(program);
  registerAttentionCommand(program);
  registerTimelineCommand(program);
  registerTodayCommand(program);
  registerWeekCommand(program);
  registerSummaryCommand(program);
  registerSearchCommand(program);
  registerShellCommand(program);
  registerSyncCommand(program);
  registerExportCommand(program);
  registerReportCommand(program);
  registerPurgeCommand(program);
  registerPrivacyCommands(program);
  registerDatabaseCommands(program);
  registerBackgroundCommand(program);

  return program;
}

export async function runCli(argv: string[]): Promise<void> {
  // Fail before onboarding, database access or profile edits on unsupported OSes.
  assertSupportedPlatform();
  if (argv.length === 0) {
    startDashboard();
    return;
  }
  const program = buildProgram();
  await program.parseAsync(argv, { from: 'user' });
}
