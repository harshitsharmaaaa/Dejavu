/** macOS platform adapter (Apple Silicon + Intel). */

import { basename } from 'path';
import { getExistingScanRoots } from '../../core/paths/paths.js';
import {
  BashHistoryCollector,
  FishHistoryCollector,
  ZshHistoryCollector,
} from './shell/history.js';
import type { HistoryCollector } from '../../sources/types.js';
import {
  disableMacShellIntegration,
  enableMacShellIntegration,
  getMacShellStatus,
  isMacShellIntegrationAvailable,
  macShellPathsForAdapter,
  pauseMacShellIntegration,
  resumeMacShellIntegration,
} from './shell/integration.js';
import {
  disableLaunchAgent,
  enableLaunchAgent,
  getLaunchAgentStatus,
  getLaunchAgentStatusAsync,
} from './system/background.js';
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

const capabilities: PlatformCapabilities = {
  platformId: 'darwin',
  family: 'macos',
  displayName: 'macOS',
  shellLabel: 'Zsh / Bash / Fish',
  supportedArchitectures: ['arm64', 'x64'],
  supportsShellIntegration: true,
  supportsNativeHistory: true,
  supportsBackgroundAgent: true,
  requiresRoot: false,
  requiresFullDiskAccess: false,
};

const shellIntegration: PlatformShellIntegration = {
  isAvailable: isMacShellIntegrationAvailable,
  getStatus: getMacShellStatus,
  enable(options): ShellIntegrationResult {
    return enableMacShellIntegration(options);
  },
  disable: disableMacShellIntegration,
  pause: pauseMacShellIntegration,
  resume: resumeMacShellIntegration,
};

function toBackgroundStatus(status: ReturnType<typeof getLaunchAgentStatus>): BackgroundServiceStatus {
  return {
    supported: true,
    platformId: 'darwin',
    installed: status.installed,
    loaded: status.loaded,
    label: status.label,
    plistPath: status.plistPath,
    intervalMinutes: status.intervalMinutes,
    detail: status.detail,
  };
}

const background: PlatformBackgroundService = {
  supported: true,
  status(): BackgroundServiceStatus {
    return toBackgroundStatus(getLaunchAgentStatus());
  },
  async statusAsync(): Promise<BackgroundServiceStatus> {
    return toBackgroundStatus(await getLaunchAgentStatusAsync());
  },
  enable(options): BackgroundServiceResult {
    const result = enableLaunchAgent(options);
    return {
      ok: result.ok,
      message: result.message,
      status: background.status(),
    };
  },
  disable(): BackgroundServiceResult {
    const result = disableLaunchAgent();
    return {
      ok: result.ok,
      message: result.message,
      status: background.status(),
    };
  },
};

function collectorForHistoryFile(file: string): HistoryCollector {
  const name = basename(file).toLowerCase();
  if (name === 'fish_history' || file.includes('/.local/share/fish/') || file.includes('/fish/')) {
    return new FishHistoryCollector(file);
  }
  if (name.includes('bash')) return new BashHistoryCollector(file);
  return new ZshHistoryCollector(file);
}

export function createMacOsAdapter(): PlatformAdapter {
  return {
    id: 'darwin',
    capabilities,
    shellIntegration,
    get shellPaths(): PlatformShellPaths {
      return macShellPathsForAdapter();
    },
    background,
    getHistoryCollectors(options: { historyFiles?: string[] } = {}): HistoryCollector[] {
      if (options.historyFiles && options.historyFiles.length > 0) {
        return options.historyFiles.map(collectorForHistoryFile);
      }
      return [
        new ZshHistoryCollector(),
        new BashHistoryCollector(),
        new FishHistoryCollector(),
      ];
    },
    getDefaultScanRoots(): string[] {
      return getExistingScanRoots('darwin');
    },
  };
}

export type { ShellIntegrationStatus };
