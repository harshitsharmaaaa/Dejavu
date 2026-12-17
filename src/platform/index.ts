/**
 * Active platform adapter selection. Core CLI/services/TUI code depends on the
 * PlatformAdapter contract instead of branching on process.platform.
 */

import type { PlatformAdapter } from './types.js';
import { createWindowsAdapter } from './windows/index.js';
import { createMacOsAdapter } from './macos/index.js';

let cachedAdapter: PlatformAdapter | null = null;

export function getPlatformAdapter(): PlatformAdapter {
  if (cachedAdapter) return cachedAdapter;
  cachedAdapter = process.platform === 'darwin' ? createMacOsAdapter() : createWindowsAdapter();
  return cachedAdapter;
}

/** Test helper to clear the cached adapter after mocking platform-dependent env. */
export function resetPlatformAdapterForTests(): void {
  cachedAdapter = null;
}

export type {
  PlatformAdapter,
  PlatformCapabilities,
  PlatformShellIntegration,
  PlatformBackgroundService,
  PlatformShellPaths,
  ShellIntegrationStatus,
  ShellIntegrationResult,
  BackgroundServiceStatus,
  BackgroundServiceResult,
  DetectedShell,
} from './types.js';
