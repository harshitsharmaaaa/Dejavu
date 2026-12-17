#!/usr/bin/env node
import { checkPlatform } from './core/platform.js';

// Clean, early failure for unsupported operating systems and architectures.
// Keep the CLI/program module graph dynamically imported so an unsupported
// host fails before database, profile or native-module work is touched.
const platform = checkPlatform();
if (!platform.supported) {
  console.error(`dejavu: ${platform.reason}`);
  console.error('Install DEJAVU on Windows 10/11 (x64) or macOS (Apple Silicon arm64 or Intel x64). Linux and Windows ARM64 are not supported.');
  process.exit(1);
}

const { runCli } = await import('./cli/program.js');
runCli(process.argv.slice(2)).catch((error: unknown) => {
  console.error('dejavu: fatal error', error);
  process.exit(1);
});
