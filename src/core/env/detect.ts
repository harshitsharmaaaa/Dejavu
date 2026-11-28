import { execFileSync } from 'child_process';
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
  npmVersion: string | null;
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

function safeExec(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 3000 }).trim();
  } catch {
    return null;
  }
}

export function detectEnvironment(): DetectedEnvironment {
  const isWindows = process.platform === 'win32';
  const os = isWindows ? 'windows' : (process.platform as 'linux' | 'darwin');
  const osRelease = release();
  const nodeVersion = process.version;
  const npmVersion = safeExec('npm', ['--version']);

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
    const authStatus = safeExec('gh', ['auth', 'status']);
    // gh auth status might exit 0 or stderr with logged in
    const userQuery = safeExec('gh', ['api', 'user', '--jq', '.login']);
    if (userQuery) {
      ghAuthenticated = true;
      ghUser = userQuery;
    } else if (authStatus && authStatus.toLowerCase().includes('logged in')) {
      ghAuthenticated = true;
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
    npmVersion,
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
