# Git Worktree and Branch Intelligence (v0.4)

```powershell
dejavu worktrees          # active worktrees for indexed repositories
dejavu worktrees --all    # include missing or prunable records already known
dejavu branches --diverged
dejavu branches --stale
```

Discovery uses only `git worktree list --porcelain`, passed as an explicit argument array through `GitCliClient` (10 s timeout, 16 MB output cap, no shell interpolation). The parser in `src/git/worktrees.ts` preserves Windows paths with spaces and recognizes `HEAD`, `branch`, `detached`, `bare` and `prunable` fields. Human-readable Git output is never parsed.

Worktrees are matched to an already-indexed repository by normalized path; a linked worktree is never created as a separate project. Repository, branch, HEAD, main/linked, detached, availability and last observation are stored in the `worktrees` table. An open PR is associated only when the repository identity matches and the source branch matches exactly.

Branch divergence uses `git for-each-ref` with `%(upstream:short)` and `%(upstream:track)` in one bounded call. `branches --diverged` shows branches with both ahead and behind counts above zero. All Git operations are read-only: DEJAVU never checks out, prunes, resets, merges, deletes, commits or pushes.

If Git is missing, the repository path is gone, or the project is excluded/opted out, the command reports the source as unavailable rather than claiming no worktrees exist.
