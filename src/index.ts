#!/usr/bin/env node
import { runCli } from './cli/program.js';

runCli(process.argv.slice(2)).catch((error: unknown) => {
  console.error('dejavu: fatal error', error);
  process.exit(1);
});