/**
 * Windows platform adapter.
 *
 * All shell integration remains in `src/shell/powershell.ts` so existing
 * Windows behavior, profile markers, tests and databases are untouched. This
 * adapter only exposes it through the cross-platform contract.
 */

import { existsSync } from 'fs';
import { getDefaultScanRootCandidates } from '../../core/paths/paths.js';
import { PowerShellHistoryCollector } from '../../sources/history.js';
import type { HistoryCollector } from '../../sources/types.js';
import {
  disableShellIntegration,
  enableShellIntegration,
  getShellPaths,
  getShellStatus,
  isPowerShellAvailable,
  isShellTrackingPaused,
  pauseShellTracking,
  resumeShellTracking,
} from '../../shell/powershell.js';
import type {
  BackgroundServiceResult,
  BackgroundServiceStatus,
  PlatformAdapter,
  PlatformBackgroundService,
  PlatformCapabilities,
  PlatformShellIntegration,
  PlatformShellPaths,
  ShellIntegrationResult,
  ShellIntegrationStatus,
} from '../types.js';

export const WINDOWS_CHECKPOINT_SOURCE = 'powershell_jsonl';

function paths(): PlatformShellPaths {
  const { modulePath, logPath, pausePath } = getShellPaths();
  return { modulePath, logPath, pausePath, checkpointSource: WINDOWS_CHECKPOINT_SOURCE };
}

const capabilities: PlatformCapabilities = {
  platformId: 'win32',
  family: 'windows',
  displayName: 'Windows',
  shellLabel: 'PowerShell',
  supportedArchitectures: ['x64'],
  supportsShellIntegration: true,
  supportsNativeHistory: true,
  supportsBackgroundAgent: false,
  requiresRoot: false,
  requiresFullDiskAccess: false,
};

const shellIntegration: PlatformShellIntegration = {
  isAvailable: isPowerShellAvailable,
  getStatus(): ShellIntegrationStatus {
    const status = getShellStatus();
    return {
      platform: 'win32',
      shellLabel: 'PowerShell',
      isEnabled: status.isEnabled,
      isPaused: status.isPaused,
      moduleExists: status.moduleExists,
      modulePath: status.modulePath,
      logPath: status.logPath,
      pausePath: status.pausePath,
      enabledProfiles: status.enabledProfiles,
      enabledShells: status.isEnabled ? ['powershell'] : [],
      checkpointSource: WINDOWS_CHECKPOINT_SOURCE,
    };
  },
  enable(): ShellIntegrationResult {
    const result = enableShellIntegration();
    return { modulePath: result.modulePath, changed: result.changed, shells: ['powershell'] };
  },
  disable: disableShellIntegration,
  pause: pauseShellTracking,
  resume: resumeShellTracking,
};

const background: PlatformBackgroundService = {
  supported: false,
  status(): BackgroundServiceStatus {
    return {
      supported: false,
      platformId: 'win32',
      installed: false,
      loaded: false,
      label: null,
      plistPath: null,
      intervalMinutes: null,
      detail: 'Scheduled background collection is not configured by DEJAVU on Windows. Use Windows Task Scheduler with `dejavu sync` if desired.',
    };
  },
  enable(): BackgroundServiceResult {
    return { ok: false, message: 'Background agent installation is not supported on Windows by DEJAVU.', status: this.status() };
  },
  disable(): BackgroundServiceResult {
    return { ok: false, message: 'No DEJAVU background agent is configured on Windows.', status: this.status() };
  },
};

export function createWindowsAdapter(): PlatformAdapter {
  return {
    id: 'win32',
    capabilities,
    shellIntegration,
    get shellPaths(): PlatformShellPaths {
      return paths();
    },
    background,
    getHistoryCollectors(options: { historyFiles?: string[] } = {}): HistoryCollector[] {
      if (options.historyFiles && options.historyFiles.length > 0) {
        return options.historyFiles.map((file) => new PowerShellHistoryCollector(file));
      }
      return [new PowerShellHistoryCollector()];
    },
    getDefaultScanRoots(): string[] {
      return getDefaultScanRootCandidates('win32').filter((candidate) => existsSync(candidate));
    },
  };
}
