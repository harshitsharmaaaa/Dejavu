/**
 * Pure parser for `git worktree list --porcelain`. Porcelain fields are stable
 * and machine-readable; human-readable `git worktree list` output is never
 * parsed. Paths are preserved verbatim, including spaces and Windows drives.
 */

export interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  prunable: string | null;
  isMain: boolean;
}

export function parseWorktreePorcelain(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;

  const commit = (): void => {
    if (current && current.path) entries.push(current);
    current = null;
  };

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '');
    if (line === '') {
      commit();
      continue;
    }
    if (line.startsWith('worktree ')) {
      commit();
      current = {
        path: line.slice('worktree '.length),
        head: null, branch: null, detached: false, bare: false, prunable: null, isMain: false,
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('HEAD ')) {
      current.head = line.slice(5).trim() || null;
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length).trim();
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref || null;
    } else if (line === 'detached') {
      current.detached = true;
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line.startsWith('prunable ')) {
      current.prunable = line.slice('prunable '.length).trim() || 'unknown';
    }
    // Unknown future porcelain fields are ignored, never guessed from.
  }
  commit();
  return entries;
}
