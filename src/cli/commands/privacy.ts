import { Command } from 'commander';
import { withServices } from '../../services/context.js';
import { buildPrivacyAudit, formatPrivacyAudit, listConfigSettings } from '../../services/privacy.js';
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

  program
    .command('privacy')
    .description('Show a privacy audit of collected data, storage and integrations.')
    .option('--audit', 'Alias for the full audit (default).')
    .action(async () => {
      await withServices(async (context) => {
        console.log(formatPrivacyAudit(buildPrivacyAudit(context)));
      });
    });
}
