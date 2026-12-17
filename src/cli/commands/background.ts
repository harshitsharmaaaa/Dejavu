import { Command, InvalidArgumentError } from 'commander';
import { getPlatformAdapter } from '../../platform/index.js';

function parseIntervalMinutes(value: string): number {
  if (!/^\d+$/.test(value)) throw new InvalidArgumentError('Expected a positive integer number of minutes.');
  const minutes = Number(value);
  if (!Number.isSafeInteger(minutes) || minutes < 1) {
    throw new InvalidArgumentError('Expected a positive integer number of minutes.');
  }
  return minutes;
}

export function registerBackgroundCommand(program: Command): void {
  const background = program
    .command('background')
    .description('Manage the optional macOS LaunchAgent for scheduled local sync. Never installed automatically.');

  background
    .command('enable')
    .description('Install and load the optional DEJAVU LaunchAgent (explicit consent; runs as your user, no sudo).')
    .option('--interval <minutes>', 'Sync interval in minutes (default 60).', parseIntervalMinutes)
    .action(async (options: { interval?: number }) => {
      const adapter = getPlatformAdapter();
      if (!adapter.background.supported) {
        const status = adapter.background.status();
        console.log(status.detail);
        return;
      }
      const result = adapter.background.enable({ intervalMinutes: options.interval });
      console.log(result.message);
      if (result.status.plistPath) console.log('Plist: ' + result.status.plistPath);
      console.log('Loaded: ' + (result.status.loaded ? 'YES' : 'NO'));
      if (!result.ok) process.exitCode = 1;
    });

  background
    .command('disable')
    .description('Unload and remove the DEJAVU LaunchAgent if installed.')
    .action(async () => {
      const adapter = getPlatformAdapter();
      if (!adapter.background.supported) {
        console.log(adapter.background.disable().message);
        return;
      }
      const result = adapter.background.disable();
      console.log(result.message);
      if (!result.ok) process.exitCode = 1;
    });

  background
    .command('status')
    .description('Show whether the optional DEJAVU LaunchAgent is installed and loaded.')
    .action(async () => {
      const status = getPlatformAdapter().background.status();
      console.log('DEJAVU Background Service');
      console.log('  Supported:   ' + (status.supported ? 'YES' : 'NO'));
      console.log('  Installed:   ' + (status.installed ? 'YES' : 'NO'));
      console.log('  Loaded:      ' + (status.loaded ? 'YES' : 'NO'));
      if (status.label) console.log('  Label:       ' + status.label);
      if (status.plistPath) console.log('  Plist:       ' + status.plistPath);
      if (status.intervalMinutes !== null) console.log('  Interval:    ' + status.intervalMinutes + ' minute(s)');
      console.log('  Detail:      ' + status.detail);
    });
}
