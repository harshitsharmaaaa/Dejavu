import { existsSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

export interface DiscoveredProject {
  path: string;
  name: string;
  repositoryFullName: string | null;
}

const DEFAULT_EXCLUDED_NAMES = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'coverage', 'vendor', '__pycache__',
  'appdata', 'windows', 'programdata', '.cache', '.vscode', '.idea', 'venv', '.venv',
]);

export function isExcludedName(name: string, exclusions: string[]): boolean {
  const normalized = name.toLowerCase();
  const configured = exclusions.map((e) => e.toLowerCase());
  if (configured.includes(normalized) || DEFAULT_EXCLUDED_NAMES.has(normalized)) return true;
  return name.startsWith('.') && name !== '.git';
}

function hasPrimaryGitMetadata(path: string): boolean {
  const gitPath = join(path, '.git');
  if (!existsSync(gitPath)) return false;
  return safeStat(gitPath)?.isDirectory() === true;
}

export function discoverGitRepos(
  root: string,
  exclusions: string[] = [],
  maxDepth = 4,
  shouldSuppress?: (path: string) => boolean,
): DiscoveredProject[] {
  const results: DiscoveredProject[] = [];
  if (!existsSync(root)) return results;

  // A scan root may itself be a repository. Include it instead of only
  // examining its children.
  if (hasPrimaryGitMetadata(root) && !shouldSuppress?.(root)) {
    results.push({ path: root, name: root.split(/[\\/]/).filter(Boolean).pop() || root, repositoryFullName: 'local/' + root });
  }

  const stack: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
  const visited = new Set<string>();

  while (stack.length > 0) {
    const current = stack.pop() as { path: string; depth: number };
    if (visited.has(current.path) || current.depth > maxDepth) continue;
    visited.add(current.path);

    for (const entry of safeReaddir(current.path)) {
      if (isExcludedName(entry, exclusions)) continue;
      const child = join(current.path, entry);
      if (shouldSuppress?.(child)) continue;

      if (hasPrimaryGitMetadata(child)) {
        results.push({ path: child, name: entry, repositoryFullName: 'local/' + entry });
        continue;
      }

      const stats = safeStat(child);
      if (stats?.isDirectory()) {
        stack.push({ path: child, depth: current.depth + 1 });
      }
    }
  }
  return results;
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function safeStat(dir: string): { isDirectory: () => boolean } | null {
  try {
    return statSync(dir);
  } catch {
    return null;
  }
}
