/**
 * Cross-platform contracts.
 *
 * Core services, CLI and TUI depend on these interfaces and capability flags
 * rather than sprinkling `process.platform` checks throughout the codebase.
 * Windows and macOS provide concrete adapters under `src/platform/<os>/`.
 */

import type { HistoryCollector } from '../sources/types.js';

export type SupportedPlatformId = 'win32' | 'darwin';
export type PlatformFamily = 'windows' | 'macos';

export interface PlatformCapabilities {
  platformId: SupportedPlatformId;
  family: PlatformFamily;
  /** Human readable operating system name, e.g. "macOS" or "Windows". */
  displayName: string;
  /** Label used for the shell integration surface, e.g. "PowerShell" or "Zsh / Bash / Fish". */
  shellLabel: string;
  supportedArchitectures: readonly string[];
  supportsShellIntegration: boolean;
  supportsNativeHistory: boolean;
  supportsBackgroundAgent: boolean;
  requiresRoot: boolean;
  requiresFullDiskAccess: boolean;
}

export interface PlatformShellPaths {
  /** Generated integration helper location (module file on Windows, hooks directory on macOS). */
  modulePath: string;
  /** JSONL spool written by opt-in shell hooks and read by ingestion. */
  logPath: string;
  /** Presence of this file pauses hook writes without uninstalling anything. */
  pausePath: string;
  /** Ingestion checkpoint key owning the spool offset. */
  checkpointSource: string;
}

export interface ShellIntegrationStatus {
  platform: SupportedPlatformId;
  shellLabel: string;
  isEnabled: boolean;
  isPaused: boolean;
  moduleExists: boolean;
  modulePath: string;
  logPath: string;
  pausePath: string;
  enabledProfiles: string[];
  enabledShells: string[];
  checkpointSource: string;
  /** Present when the active installation differs from the current data directory or is ambiguous. */
  controlWarning?: string;
}

export interface ShellIntegrationResult {
  modulePath: string;
  changed: string[];
  shells: string[];
}

export interface PlatformShellIntegration {
  /** True when at least one supported shell host exists on this machine. */
  isAvailable(): boolean;
  getStatus(): ShellIntegrationStatus;
  enable(options?: { shells?: string[] }): ShellIntegrationResult;
  disable(): string[];
  pause(): void;
  resume(): void;
}

export interface BackgroundServiceStatus {
  supported: boolean;
  platformId: SupportedPlatformId;
  installed: boolean;
  loaded: boolean;
  label: string | null;
  plistPath: string | null;
  intervalMinutes: number | null;
  detail: string;
}

export interface BackgroundServiceResult {
  ok: boolean;
  message: string;
  status: BackgroundServiceStatus;
}

export interface PlatformBackgroundService {
  readonly supported: boolean;
  status(): BackgroundServiceStatus;
  /** Optional non-blocking status probe for UI refresh loops. */
  statusAsync?(): Promise<BackgroundServiceStatus>;
  enable(options?: { intervalMinutes?: number }): BackgroundServiceResult;
  disable(): BackgroundServiceResult;
}

export interface PlatformAdapter {
  readonly id: SupportedPlatformId;
  readonly capabilities: PlatformCapabilities;
  readonly shellIntegration: PlatformShellIntegration;
  readonly shellPaths: PlatformShellPaths;
  readonly background: PlatformBackgroundService;
  /** Native historical shell history collectors for this platform. */
  getHistoryCollectors(options?: { historyFiles?: string[] }): HistoryCollector[];
  /** Existing directories suitable as default repository scan roots. */
  getDefaultScanRoots(): string[];
}

/** Shell executable detected on the current machine. */
export interface DetectedShell {
  name: 'zsh' | 'bash' | 'fish' | 'powershell' | 'pwsh';
  executable: string | null;
  version: string | null;
  available: boolean;
  /** True when this is the user's current login/interactive shell. */
  active: boolean;
  /** Native history files that exist for this shell. */
  historyFiles: string[];
}

export type { HistoryCollector };
