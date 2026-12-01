import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { discoverWorktrees, formatWorktrees, listWorktrees } from '../../services/worktrees.js';

export function registerWorktreesCommand(program: Command): void {
  program
    .command('worktrees')
    .description('Show Git worktree relationships from read-only porcelain metadata.')
    .option('--all', 'Include unavailable, prunable or stale worktree records already known locally.')
    .action(async (options: { all?: boolean }) => {
      await withServices(async (context) => {
        const repos = context.db.prepare(
          `SELECT id, full_name, local_path FROM repositories
            WHERE local_path IS NOT NULL AND local_path NOT LIKE 'remote:%'
            ORDER BY updated_at DESC LIMIT 100`,
        ).all() as Array<{ id: string; full_name: string; local_path: string }>;
        const notes: string[] = [
          'No Git operation modifies a repository. Files and diffs are never read.',
          'Pass --all to include records whose path is missing or prunable.',
        ];
        for (const repo of repos) {
          const report = await discoverWorktrees(context, repo.local_path, { now: context.now });
          if (report.availability === 'unavailable') {
            notes.push(`${repo.full_name}: ${report.reason}`);
          }
        }
        const worktrees = listWorktrees(context, Boolean(options.all));
        console.log(formatWorktrees({ worktrees, notes }));
      });
    });
}
