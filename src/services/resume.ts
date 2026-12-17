/**
 * Safe resume suggestions. This module never launches a process; it only
 * describes explicitly choosable, allow-listed actions. The CLI may execute an
 * action only when the user names it and passes --yes.
 *
 * Actions are Windows-only and are reported as unavailable (with a reason)
 * when their host executable cannot be found. No action uses `cmd.exe /c`,
 * so URLs and paths are never re-parsed by a second shell.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { existsSync } from 'fs';
import { delimiter, join } from 'path';
import type { ServiceContext } from './context.js';
import type { ProjectMatch } from './projects.js';

const execFileAsync = promisify(execFile);

export type ResumeActionKind =
  | 'open-directory'
  | 'open-terminal'
  | 'open-vscode'
  | 'open-repository'
  | 'open-pr'
  | 'copy-path'
  | 'copy-command';

export interface ResumeAction {
  kind: ResumeActionKind;
  label: string;
  value: string;
  available: boolean;
  reason?: string;
  requiresConfirmation: true;
}

export interface ResumeSuggestions {
  project: string;
  path: string;
  actions: ResumeAction[];
  suggestedCommand: string;
  note: string;
}

function findOnPath(command: string): string | null {
  if (process.platform !== 'win32') return null;
  const dirs = (process.env.PATH || '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const candidate of [command, `${command}.exe`, `${command}.cmd`]) {
      const full = join(dir, candidate);
      if (existsSync(full)) return full;
    }
  }
  return null;
}

function findVsCode(): string | null {
  if (process.platform !== 'win32') return null;
  const roots = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
  for (const root of roots) {
    const candidate = join(root, 'Microsoft VS Code', 'Code.exe');
    if (existsSync(candidate)) return candidate;
  }
  return findOnPath('Code');
}

export function buildResumeSuggestions(
  context: ServiceContext,
  project: ProjectMatch,
  details: { repositoryUrl?: string | null; prUrl?: string | null; branch?: string | null } = {},
): ResumeSuggestions {
  const windows = process.platform === 'win32';
  const explorer = windows ? findOnPath('explorer.exe') : null;
  const powershell = windows ? findOnPath('powershell.exe') : null;
  const code = findVsCode();
  const pathExists = existsSync(project.path);
  const unavailable = (what: string) => windows ? `${what} not found` : 'Unsupported on this platform (launch/copy actions are Windows-only)';

  const actions: ResumeAction[] = [
    {
      kind: 'open-directory', label: 'Open directory in Explorer', value: project.path,
      available: Boolean(pathExists && explorer), reason: pathExists && explorer ? undefined : unavailable('Explorer'), requiresConfirmation: true,
    },
    {
      kind: 'open-terminal', label: 'Open directory in a new terminal', value: `Set-Location -LiteralPath '${project.path.replace(/'/g, "''")}'`,
      available: Boolean(pathExists && powershell), reason: pathExists && powershell ? undefined : unavailable('Windows PowerShell'), requiresConfirmation: true,
    },
    {
      kind: 'open-vscode', label: 'Open in VS Code (if installed)', value: project.path,
      available: Boolean(pathExists && code), reason: pathExists && code ? undefined : unavailable('VS Code Code.exe'), requiresConfirmation: true,
    },
    {
      kind: 'open-repository', label: 'Open GitHub repository', value: details.repositoryUrl || '',
      available: Boolean(details.repositoryUrl && explorer), reason: details.repositoryUrl && explorer ? undefined : (!details.repositoryUrl ? 'No remote URL observed' : unavailable('Explorer')), requiresConfirmation: true,
    },
    {
      kind: 'open-pr', label: 'Open associated PR', value: details.prUrl || '',
      available: Boolean(details.prUrl && explorer), reason: details.prUrl && explorer ? undefined : (!details.prUrl ? 'No associated PR observed' : unavailable('Explorer')), requiresConfirmation: true,
    },
    {
      kind: 'copy-path', label: 'Copy directory path', value: project.path,
      available: Boolean(powershell), reason: powershell ? undefined : unavailable('Windows PowerShell'), requiresConfirmation: true,
    },
  ];
  // PowerShell treats single quotes literally, so a path containing $() is not
  // evaluated. POSIX shells need each apostrophe closed, escaped and reopened;
  // otherwise `/Users/me/O'Reilly` becomes the wrong directory (or fails)
  // while the following command still runs in the previous directory.
  const literalPath = windows
    ? "'" + project.path.replace(/'/g, "''") + "'"
    : "'" + project.path.replace(/'/g, "'\\''") + "'";
  const suggestedCommand = `cd ${literalPath}; git status --short --branch${details.branch ? `  # observed branch: ${details.branch}` : ''}`;
  actions.push({
    kind: 'copy-command', label: 'Copy a suggested (read-only) command', value: suggestedCommand,
    available: Boolean(powershell), reason: powershell ? undefined : unavailable('Windows PowerShell'), requiresConfirmation: true,
  });
  void context;
  return {
    project: project.name,
    path: project.path,
    actions,
    suggestedCommand,
    note: windows
      ? 'Suggestions only. No Git mutation, branch change or stored command is executed automatically. Launch/copy actions are Windows-only in this release; the suggested command is printed for your terminal.'
      : 'Suggestions only. No Git mutation, branch change or stored command is executed automatically. Launch/copy actions are unavailable on this platform; the suggested command is shell-quoted for macOS zsh/bash and printed for your terminal.',
  };
}

/** Execute an allow-listed action only after an explicit user choice. */
export async function runResumeAction(action: ResumeAction, confirmed: boolean): Promise<{ launched: boolean; reason: string }> {
  if (!confirmed) return { launched: false, reason: 'Action requires explicit confirmation (--yes).' };
  if (!action.available) return { launched: false, reason: action.reason || 'Action is unavailable.' };
  if (!action.value) return { launched: false, reason: 'No value for this action.' };

  let command: string | null = null;
  let args: string[] = [];
  switch (action.kind) {
    case 'open-directory':
    case 'open-repository':
    case 'open-pr':
      command = findOnPath('explorer.exe');
      args = [action.value];
      break;
    case 'open-terminal':
      command = findOnPath('powershell.exe');
      args = ['-NoExit', '-Command', action.value];
      break;
    case 'open-vscode':
      command = findVsCode();
      args = [action.value];
      break;
    case 'copy-path':
    case 'copy-command':
      command = findOnPath('powershell.exe');
      args = ['-NoProfile', '-Command', `Set-Clipboard -Value '${action.value.replace(/'/g, "''")}'`];
      break;
    default:
      return { launched: false, reason: 'Unknown action kind.' };
  }
  if (!command) return { launched: false, reason: 'Required Windows executable was not found.' };

  try {
    await execFileAsync(command, args, { windowsHide: true, timeout: 10_000 });
    return { launched: true, reason: `Launched ${action.kind}.` };
  } catch (error) {
    return { launched: false, reason: `Could not launch ${action.kind}: ${String(error)}` };
  }
}
