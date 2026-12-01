import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildPrivacyAudit, formatPrivacyAudit, listConfigSettings } from '../../services/privacy.js';
import {
  addExclusion, auditStoredRecords, buildPrivacyPreview, forgetProject, formatPrivacyFindings,
  formatPrivacyPreview, isExcludedPath, isOptedOut, removeExclusion, setProjectOptOut,
} from '../../services/privacyControl.js';
import { resolveProject } from '../../services/projects.js';
import { loadConfig, saveConfig, setConfigValue, CONFIG_ALLOW_LIST } from '../../core/config/config.js';
import { getConfigPath } from '../../core/paths/paths.js';

export function registerPrivacyCommands(program: Command): void {
  program
    .command('settings')
    .description('Show current configuration settings.')
    .action(async () => {
      await withServices(async () => {
        const config = loadConfig();
        console.log(`SETTINGS (${getConfigPath()})`);
        for (const line of listConfigSettings(config)) console.log('  ' + line);
      });
    });

  program
    .command('config')
    .description('Show or change an allow-listed configuration setting.')
    .option('--set <key=value>', 'Set a setting. Use --yes to confirm changes to tracking settings.')
    .option('--yes', 'Confirm the change.')
    .option('--list', 'List available settings.')
    .action(async (options: { set?: string; yes?: boolean; list?: boolean }) => {
      await withServices(async () => {
        if (options.list) {
          for (const [key, spec] of Object.entries(CONFIG_ALLOW_LIST)) console.log(`${key}\t${spec.type}\t${spec.description}`);
          return;
        }
        if (!options.set) {
          for (const line of listConfigSettings(loadConfig())) console.log('  ' + line);
          return;
        }
        const index = options.set.indexOf('=');
        if (index === -1) {
          console.log('Expected --set key=value');
          return;
        }
        const key = options.set.slice(0, index);
        const value = options.set.slice(index + 1);
        if (key.startsWith('tracking.') && !options.yes) {
          console.log('Changing tracking settings requires explicit consent: re-run with --yes.');
          return;
        }
        const config = loadConfig();
        const result = setConfigValue(config, key, value);
        if (!result.ok) {
          console.log(result.message);
          return;
        }
        saveConfig(config);
        console.log(result.message);
      });
    });

  const privacy = program
    .command('privacy')
    .description('Show a privacy audit, preview collection, or manage exclusions.')
    .option('--audit', 'Alias for the full audit (default).')
    .action(async () => {
      await withServices(async (context) => {
        console.log(formatPrivacyAudit(buildPrivacyAudit(context)));
        console.log('\n' + formatPrivacyFindings(auditStoredRecords(context)));
      });
    });

  privacy
    .command('preview')
    .description('Show exactly what DEJAVU is configured to collect and persist on this machine.')
    .action(async () => {
      await withServices(async (context) => {
        console.log(formatPrivacyPreview(buildPrivacyPreview(context)));
      });
    });

  privacy
    .command('audit')
    .description('Read-only audit of stored records for suspected secrets. Never prints secret values.')
    .action(async () => {
      await withServices(async (context) => {
        console.log(formatPrivacyAudit(buildPrivacyAudit(context)));
        console.log('\n' + formatPrivacyFindings(auditStoredRecords(context)));
      });
    });

  const exclude = privacy.command('exclude').description('Manage directory, project and command-pattern exclusions.');

  exclude
    .command('list')
    .description('List configured exclusions and explain pattern interpretation.')
    .action(async () => {
      const config = loadConfig();
      console.log('EXCLUSIONS');
      for (const item of config.exclusions) console.log('  ' + item);
      console.log('Patterns are case-insensitive Windows directory names or forward/backslash-normalized path prefixes.');
      console.log('Exclusions are applied before persistence; existing records are not deleted.');
    });

  exclude
    .command('add')
    .description('Add an exclusion pattern used before persistence.')
    .argument('<pattern>', 'Directory name (for example secrets) or a specific path prefix.')
    .action(async (pattern: string) => {
      await withServices(async (context) => {
        const result = addExclusion(pattern, context.store);
        console.log(result.message);
        if (!result.ok) console.log('Avoid broad patterns such as *, drive roots or relative path components.');
      });
    });

  exclude
    .command('remove')
    .description('Remove an exclusion pattern.')
    .argument('<pattern>', 'Previously configured exclusion pattern.')
    .action(async (pattern: string) => {
      console.log(removeExclusion(pattern).message);
    });

  privacy
    .command('opt-out')
    .description('Exclude a project from all future collection and intelligence.')
    .argument('<project>', 'Project name or path fragment.')
    .option('--remove', 'Remove the opt-out instead of adding it.')
    .action(async (name: string, options: { remove?: boolean }) => {
      await withServices(async (context) => {
        const resolution = resolveProject(context, name);
        if (!resolution.selected) {
          console.log(resolution.reason);
          for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
          return;
        }
        const result = setProjectOptOut(context.store, resolution.selected.path, !options.remove);
        console.log(result.message);
        console.log(`Excluded by path rules: ${isExcludedPath(resolution.selected.path)} · opted out: ${isOptedOut(context.store, resolution.selected.path)}`);
        console.log('Existing historical records are preserved; use `privacy forget` for explicit deletion.');
      });
    });

  privacy
    .command('forget')
    .description('Explicitly delete a project\'s collected records after a preview.')
    .argument('<project>', 'Project name or path fragment.')
    .option('--dry-run', 'Show what would be removed without deleting anything.')
    .option('--yes', 'Confirm the deletion.')
    .action(async (name: string, options: { dryRun?: boolean; yes?: boolean }) => {
      await withServices(async (context) => {
        const resolution = resolveProject(context, name);
        if (!resolution.selected) {
          console.log(resolution.reason);
          for (const match of resolution.matches) console.log(`  ${match.name}\t${match.path}`);
          return;
        }
        const confirmed = options.yes === true && options.dryRun !== true;
        const result = forgetProject(context, resolution.selected, confirmed);
        console.log(result.applied ? 'PROJECT RECORDS DELETED' : 'PRIVACY DELETION PREVIEW — nothing will be deleted.');
        for (const [table, total] of Object.entries(result.preview)) console.log(`  ${table}: ${total}`);
        if (!result.applied) console.log('Pass --yes to confirm. Repository identities and synchronized PR metadata are preserved.');
        for (const item of result.preserved) console.log(`  Preserved: ${item}`);
      });
    });
}
