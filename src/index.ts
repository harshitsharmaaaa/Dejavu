#!/usr/bin/env node
import { runCli } from './cli/program.js';
import { checkPlatform } from './core/platform.js';

// Clean, early failure for unsupported operating systems and architectures.
const platform = checkPlatform();
if (!platform.supported) {
  console.error(`dejavu: ${platform.reason}`);
  console.error('DEJAVU is Windows-only. Install it on Windows 10/11 (x64); Linux, macOS, Bash, Zsh and ARM64 are not supported.');
  process.exit(1);
}

runCli(process.argv.slice(2)).catch((error: unknown) => {
  console.error('dejavu: fatal error', error);
  process.exit(1);
});
