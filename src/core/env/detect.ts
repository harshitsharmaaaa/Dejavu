import { spawnSync } from 'child_process';
import { existsSync } from 'fs';
import { release } from 'os';
import { getProfilePaths } from '../../shell/powershell.js';
import { getAppDataDir, getDatabasePath } from '../paths/paths.js';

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
  isWindows: boolean;
  nodeVersion: string;
  shell: string;
  powershell: PowerShellInfo;
  terminal: 'windows-terminal' | 'conhost' | 'unknown';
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
    if (result.error) return null;
    const combined = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
    return combined.length > 0 ? combined : null;
  } catch {
    return null;
  }
}

export function detectEnvironment(): DetectedEnvironment {
  const isWindows = process.platform === 'win32';
  const os = isWindows ? 'windows' : (process.platform as 'linux' | 'darwin');
  const osRelease = release();
  const nodeVersion = process.version;
  // npm is an install-time tool only. DEJAVU does not invoke it at runtime.

  const terminal = (process.env.WT_SESSION || process.env.TERM_PROGRAM === 'vscode')
    ? 'windows-terminal'
    : (isWindows ? 'conhost' : 'unknown');

  // PowerShell checks
  const pwshVer = safeExec('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
  const ps5Ver = safeExec('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);

  const pwshAvailable = !!pwshVer;
  const powershell5Available = !!ps5Ver;
  const psVersion = pwshVer || ps5Ver || process.env.POWERSHELL_VERSION || null;
  const psEdition = pwshVer ? 'Core' : ps5Ver ? 'Desktop' : null;

  const powershell: PowerShellInfo = {
    version: psVersion,
    edition: psEdition,
    pwshAvailable,
    powershell5Available,
    profilePaths: getProfilePaths(),
  };

  const shell = process.env.SHELL || (pwshAvailable ? 'pwsh' : isWindows ? 'powershell' : 'bash');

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
    // (and unreliable) on CI runners.
    const authStatus = safeExec('gh', ['auth', 'status']) || '';
    if (authStatus.toLowerCase().includes('logged in')) {
      ghAuthenticated = true;
      const match = authStatus.match(/account\s+([^\s(-]+)/i);
      const candidate = match?.[1];
      // Never report "@null" or an empty marker when gh's output has no username.
      ghUser = candidate && candidate !== 'null' && candidate !== 'Log' ? candidate : null;
    }
  }

  const appDataDir = getAppDataDir();
  const databasePath = getDatabasePath();
  const databaseExists = existsSync(databasePath);

  return {
    os,
    osRelease,
    isWindows,
    nodeVersion,
    shell,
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
