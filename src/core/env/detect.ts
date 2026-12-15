import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { release } from 'os';
import { getProfilePaths } from '../../shell/powershell.js';
import { getAppDataDir, getDatabasePath } from '../paths/paths.js';
import { activeShellName, detectMacShells, detectMacTerminal } from '../../platform/macos/system/shells.js';
import type { DetectedShell } from '../../platform/types.js';

export interface PowerShellInfo {
  version: string | null;
  edition: string | null;
  pwshAvailable: boolean;
  powershell5Available: boolean;
  profilePaths: string[];
}

export interface DetectedEnvironment {
  os: 'windows' | 'linux' | 'darwin';
  osRelease: string;
  /** Runtime architecture (arm64, x64, ...). Optional for injected test fixtures. */
  architecture?: string;
  isWindows: boolean;
  isMacOs?: boolean;
  nodeVersion: string;
  shell: string;
  /** Shells detected on macOS; empty on Windows (PowerShell is reported separately). */
  shells?: DetectedShell[];
  powershell: PowerShellInfo;
  terminal: string;
  gitAvailable: boolean;
  gitVersion: string | null;
  ghAvailable: boolean;
  ghAuthenticated: boolean;
  ghUser: string | null;
  appDataDir: string;
  databasePath: string;
  databaseExists: boolean;
}

/**
 * Bounded, local-only process probe. `gh auth status` writes to stderr, so
 * both streams are captured. A short timeout keeps environment detection
 * from blocking CLI startup or tests on slow CI runners.
 */
function safeExec(cmd: string, args: string[]): string | null {
  try {
    const result = spawnSync(cmd, args, {
      encoding: 'utf-8',
      timeout: 1500,
      maxBuffer: 1024 * 256,
      windowsHide: true,
      env: { ...process.env, GH_NO_UPDATE_NOTIFIER: '1' },
    });
    if (result.error || result.status !== 0) return null;
    const combined = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    return combined.length > 0 ? combined : null;
  } catch {
    return null;
  }
}

/**
 * Parse `gh auth status` without relying on a bare substring check:
 * "You are not logged into any GitHub hosts" contains "logged in".
 * Callers only pass output from a successful (exit 0) gh invocation.
 */
export function parseGitHubAuthStatus(
  authStatus: string,
  exitStatus: number | null = 0,
): { authenticated: boolean; user: string | null } {
  if (exitStatus !== 0 || !/\blogged in to\b/i.test(authStatus)) {
    return { authenticated: false, user: null };
  }
  const match = authStatus.match(/\baccount\s+([^\s(]+)/i);
  const candidate = match?.[1]?.replace(/[),.;]+$/, '');
  // `log` is a valid GitHub account name. Only the literal placeholder `null`
  // (and a missing match) means the account is unknown.
  const user = candidate && candidate.toLowerCase() !== 'null' ? candidate : null;
  return { authenticated: true, user };
}

export function detectEnvironment(): DetectedEnvironment {
  const isWindows = process.platform === 'win32';
  const isMacOs = process.platform === 'darwin';
  const os = isWindows ? 'windows' : isMacOs ? 'darwin' : (process.platform as 'linux' | 'darwin');
  const osRelease = release();
  const nodeVersion = process.version;
  const architecture = process.arch;
  // npm is an install-time tool only. DEJAVU does not invoke it at runtime.

  const terminal = isWindows
    ? (process.env.WT_SESSION || process.env.TERM_PROGRAM === 'vscode')
      ? 'windows-terminal'
      : 'conhost'
    : isMacOs
      ? detectMacTerminal(process.env)
      : 'unknown';

  // PowerShell is only probed on Windows; macOS never spawns PowerShell.
  let pwshAvailable = false;
  let powershell5Available = false;
  let psVersion: string | null = null;
  let psEdition: string | null = null;
  if (isWindows) {
    const pwshVer = safeExec('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
    const ps5Ver = safeExec('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
    pwshAvailable = !!pwshVer;
    powershell5Available = !!ps5Ver;
    psVersion = pwshVer || ps5Ver || process.env.POWERSHELL_VERSION || null;
    psEdition = pwshVer ? 'Core' : ps5Ver ? 'Desktop' : null;
  }

  const powershell: PowerShellInfo = {
    version: psVersion,
    edition: psEdition,
    pwshAvailable,
    powershell5Available,
    profilePaths: isWindows ? getProfilePaths() : [],
  };

  const shells = isMacOs ? detectMacShells(process.env) : [];
  const shell = isWindows
    ? process.env.SHELL || (pwshAvailable ? 'pwsh' : 'powershell')
    : isMacOs
      ? activeShellName(process.env)
      : process.env.SHELL || 'bash';

  // Git checks
  const gitOut = safeExec('git', ['--version']);
  const gitAvailable = !!gitOut;
  const gitVersion = gitOut ? gitOut.replace(/^git version\s*/i, '') : null;

  // GitHub CLI checks
  const ghOut = safeExec('gh', ['--version']);
  const ghAvailable = !!ghOut;
  let ghAuthenticated = false;
  let ghUser: string | null = null;

  if (ghAvailable) {
    // `gh auth status` is local. Parse it instead of calling `gh api user`,
    // which performs a network request and made environment detection slow
    // (and unreliable) on CI runners. Non-zero exits (unauthenticated) are
    // reported as null by safeExec.
    const authStatus = safeExec('gh', ['auth', 'status']);
    if (authStatus) {
      const auth = parseGitHubAuthStatus(authStatus);
      ghAuthenticated = auth.authenticated;
      ghUser = auth.user;
    }
  }

  const appDataDir = getAppDataDir();
  const databasePath = getDatabasePath();
  const databaseExists = existsSync(databasePath);

  return {
    os,
    osRelease,
    architecture,
    isWindows,
    isMacOs,
    nodeVersion,
    shell,
    shells,
    powershell,
    terminal,
    gitAvailable,
    gitVersion,
    ghAvailable,
    ghAuthenticated,
    ghUser,
    appDataDir,
    databasePath,
    databaseExists,
  };
}
