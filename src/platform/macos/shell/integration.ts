/** macOS shell integration adapter (Zsh, Bash, Fish hooks). */

import { existsSync } from 'fs';
import { dirname } from 'path';
import type {
  ShellIntegrationResult,
  ShellIntegrationStatus,
} from '../../types.js';
import {
  detectInstalledMacHookInstallation,
  disableMacShellHooks,
  enableMacShellHooks,
  getEnabledMacRcProfiles,
  getMacShellPaths,
  hookFilesExist,
  isMacShellTrackingPaused,
  MACOS_CHECKPOINT_SOURCE,
  pauseMacShellTracking,
  resumeMacShellTracking,
  sameMacShellPaths,
} from './hooks.js';
import { isAnyMacShellAvailable } from '../system/shells.js';
import { loadConfig } from '../../../core/config/config.js';

function shellForRcPath(path: string): string {
  if (path.includes('/.config/fish/') || path.endsWith('/fish/config.fish')) return 'fish';
  if (path.endsWith('.zshrc') || path.includes('/.zsh')) return 'zsh';
  if (path.endsWith('.bashrc') || path.endsWith('.bash_profile') || path.includes('.bash')) return 'bash';
  return 'shell';
}

export function getMacShellStatus(): ShellIntegrationStatus {
  const current = getMacShellPaths();
  const installed = detectInstalledMacHookInstallation();
  const mismatch = installed.profiles.length > 0
    && (!installed.paths || !sameMacShellPaths(installed.paths, current));
  // Report the installation the markers actually source. If it differs from
  // the current APPDATA, controls will refuse to act on the wrong store; show
  // the real installation and a warning rather than falsely reporting the
  // current store as enabled/disabled.
  const paths = mismatch && installed.paths ? installed.paths : current;
  const enabledProfiles = mismatch ? installed.profiles : getEnabledMacRcProfiles();
  const enabledShells = Array.from(new Set(enabledProfiles.map(shellForRcPath)));
  let config = loadConfig();
  if (mismatch && installed.paths) {
    config = loadConfig(`${dirname(dirname(paths.logPath))}/config.json`);
  }
  const moduleExists = mismatch && !installed.paths ? false : hookFilesExist(paths);
  // Effective tracking requires all of: installed hook files, at least one
  // patched profile, and an explicit enabled/installed config state. A leftover
  // rc marker after `tracking.enabled=false` is installation evidence only.
  const isEnabled = moduleExists
    && enabledProfiles.length > 0
    && config.tracking.enabled
    && config.tracking.shellIntegration;
  const isPaused = mismatch && installed.paths
    ? existsSync(paths.pausePath) || config.tracking.paused === true
    : isMacShellTrackingPaused();
  const controlWarning = !mismatch
    ? undefined
    : installed.paths
      ? `Shell integration is installed for data directory ${dirname(dirname(installed.paths.logPath))}, not the current ${dirname(dirname(current.logPath))}. Run pause/resume/disable with APPDATA matching that installation.`
      : 'Managed shell profile markers exist, but the sourced hook path could not be identified unambiguously.';
  return {
    platform: 'darwin',
    shellLabel: 'Zsh / Bash / Fish',
    isEnabled,
    isPaused,
    moduleExists,
    modulePath: paths.hooksDir,
    logPath: paths.logPath,
    pausePath: paths.pausePath,
    enabledProfiles,
    enabledShells,
    checkpointSource: MACOS_CHECKPOINT_SOURCE,
    ...(controlWarning ? { controlWarning } : {}),
  };
}

export function isMacShellIntegrationAvailable(): boolean {
  return isAnyMacShellAvailable();
}

export function enableMacShellIntegration(options: { shells?: string[] } = {}): ShellIntegrationResult {
  return enableMacShellHooks(options);
}

export function disableMacShellIntegration(): string[] {
  return disableMacShellHooks();
}

export function pauseMacShellIntegration(): void {
  pauseMacShellTracking();
}

export function resumeMacShellIntegration(): void {
  resumeMacShellTracking();
}

export function macShellPathsForAdapter(): {
  modulePath: string;
  logPath: string;
  pausePath: string;
  checkpointSource: string;
} {
  const paths = getMacShellPaths();
  return {
    modulePath: paths.hooksDir,
    logPath: paths.logPath,
    pausePath: paths.pausePath,
    checkpointSource: MACOS_CHECKPOINT_SOURCE,
  };
}

// Keep imports referenced when hooks exist on disk check is used externally.
export function macHookFilesPresent(): boolean {
  return hookFilesExist() || existsSync(getMacShellPaths().helperPath);
}
