/**
 * Safe resume suggestions. This module never launches a process; it only
 * describes explicitly choosable, allow-listed actions. The CLI may execute an
 * action only when the user names it and passes --yes.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';
import { existsSync } from 'fs';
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

export function buildResumeSuggestions(
  context: ServiceContext,
  project: ProjectMatch,
  details: { repositoryUrl?: string | null; prUrl?: string | null; branch?: string | null } = {},
): ResumeSuggestions {
  const codeAvailable = (['CODE', 'LOCALAPPDATA', 'ProgramFiles'] as const).some((key) => {
    const value = process.env[key];
    return Boolean(value) && existsSync(String(value));
  });
  const actions: ResumeAction[] = [
    { kind: 'open-directory', label: 'Open directory in Explorer', value: project.path, available: existsSync(project.path), reason: existsSync(project.path) ? undefined : 'Directory no longer exists', requiresConfirmation: true },
    { kind: 'open-terminal', label: 'Open directory in a new terminal', value: `Set-Location -LiteralPath '${project.path.replace(/'/g, "''")}'`, available: existsSync(project.path), requiresConfirmation: true },
    { kind: 'open-vscode', label: 'Open in VS Code (if installed)', value: `code "${project.path}"`, available: codeAvailable, reason: codeAvailable ? undefined : 'VS Code not detected on PATH/known locations', requiresConfirmation: true },
    { kind: 'open-repository', label: 'Open GitHub repository', value: details.repositoryUrl || '', available: Boolean(details.repositoryUrl), reason: details.repositoryUrl ? undefined : 'No remote URL observed', requiresConfirmation: true },
    { kind: 'open-pr', label: 'Open associated PR', value: details.prUrl || '', available: Boolean(details.prUrl), reason: details.prUrl ? undefined : 'No associated PR observed', requiresConfirmation: true },
    { kind: 'copy-path', label: 'Copy directory path', value: project.path, available: true, requiresConfirmation: true },
  ];
  // Single quotes are literal in PowerShell: a path containing $() is not
  // evaluated. Semicolons work in both PowerShell 7 and Windows PowerShell 5.1.
  const literalPath = "'" + project.path.replace(/'/g, "''") + "'";
  const suggestedCommand = `cd ${literalPath}; git status --short --branch${details.branch ? `  # observed branch: ${details.branch}` : ''}`;
  actions.push({ kind: 'copy-command', label: 'Copy a suggested (read-only) command', value: suggestedCommand, available: true, requiresConfirmation: true });
  void context;
  return {
    project: project.name,
    path: project.path,
    actions,
    suggestedCommand,
    note: 'Suggestions only. No Git mutation, branch change or stored command is executed automatically.',
  };
}

const ALLOWED: Record<ResumeActionKind, { command: string; args: (value: string) => string[] }> = {
  'open-directory': { command: 'explorer.exe', args: (value) => [value] },
  'open-terminal': { command: 'powershell.exe', args: (value) => ['-NoExit', '-Command', value] },
  'open-vscode': { command: 'cmd.exe', args: (value) => ['/c', value] },
  'open-repository': { command: 'cmd.exe', args: (value) => ['/c', 'start', '""', value] },
  'open-pr': { command: 'cmd.exe', args: (value) => ['/c', 'start', '""', value] },
  'copy-path': { command: 'powershell.exe', args: (value) => ['-NoProfile', '-Command', `Set-Clipboard -Value '${value.replace(/'/g, "''")}'`] },
  'copy-command': { command: 'powershell.exe', args: (value) => ['-NoProfile', '-Command', `Set-Clipboard -Value '${value.replace(/'/g, "''")}'`] },
};

/** Execute an allow-listed action only after an explicit user choice. */
export async function runResumeAction(action: ResumeAction, confirmed: boolean): Promise<{ launched: boolean; reason: string }> {
  if (!confirmed) return { launched: false, reason: 'Action requires explicit confirmation (--yes).' };
  if (!action.available) return { launched: false, reason: action.reason || 'Action is unavailable.' };
  const spec = ALLOWED[action.kind];
  if (!spec) return { launched: false, reason: 'Unknown action kind.' };
  if (!action.value) return { launched: false, reason: 'No value for this action.' };
  try {
    await execFileAsync(spec.command, spec.args(action.value), { windowsHide: true, timeout: 10_000 });
    return { launched: true, reason: `Launched ${action.kind}.` };
  } catch (error) {
    return { launched: false, reason: `Could not launch ${action.kind}: ${String(error)}` };
  }
}
