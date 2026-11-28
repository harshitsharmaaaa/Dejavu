export interface PowerShellInfo {
  version: string | null;
  edition: string | null;
}

export interface DetectedEnvironment {
  os: 'windows' | 'linux' | 'darwin';
  shell: string;
  isWindows: boolean;
  powershell: PowerShellInfo | null;
  terminal: 'windows-terminal' | 'conhost' | 'unknown';
}

export function detectEnvironment(): DetectedEnvironment {
  const os = process.platform === 'win32' ? 'windows' : (process.platform as 'linux' | 'darwin');
  const isWindows = process.platform === 'win32';
  const shell = process.env.SHELL || (isWindows ? 'powershell' : 'bash');
  const terminal = (process.env.WT_SESSION || process.env.TERM_PROGRAM === 'vscode')
    ? 'windows-terminal'
    : (isWindows ? 'conhost' : 'unknown');
  let powershell: PowerShellInfo | null = null;
  if (isWindows) {
    const version = (process.env.POWERSHELL_VERSION || '').trim();
    powershell = { version: version || null, edition: process.env.POWERSHELL_EDITION || null };
  }
  return { os, shell, isWindows, powershell, terminal };
}