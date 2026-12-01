# Contextual Handoffs (v0.4)

`dejavu handoff` reconstructs a structured snapshot of current project context from data DEJAVU was permitted to observe. It is deterministic and explainable — not a chatbot and not an LLM wrapper.

```powershell
dejavu handoff                       # most recently active project
dejavu handoff --project alpha       # explicit project
dejavu handoff --no-store            # display only
```

A handoff includes:

- **Project identity**: name, normalized local path, matched repository identity, remote URL and associated GitHub repository only when local identity matching succeeds.
- **Working state**: current branch, HEAD, last indexed commit, dirty/clean status with staged/unstaged/untracked counts, upstream and ahead/behind, detached state and worktree count. No file contents or diffs are read.
- **Recent activity**: last observed activity, indexed commits, branch changes and last session, with explicit freshness.
- **GitHub context**: open PRs, review and check attention, and last successful synchronization. If GitHub data is missing, it is shown as *unavailable*, never as an empty success.
- **Continuation**: outstanding signals, open branches and recommended next steps phrased as observations ("your working tree had changes at the last observation"), never as claims about a task.
- **Data quality**: source availability, qualitative confidence (`high`/`medium`/`low`/`unknown`) and freshness (`fresh`/`stale`/`unknown`).

Handoffs are stored in the `handoffs` table with structured references and a JSON snapshot; they do not duplicate Git or GitHub tables. Writes are transactional, foreign keys use `ON DELETE SET NULL`, and latest-handoff lookup is indexed. Corrupted or old snapshots are treated as missing, not as valid data.

If several projects match a query, DEJAVU prints the ambiguity instead of selecting one. An empty database produces an explicit empty result.

Privacy: all free text in a snapshot passes through secret redaction. Excluded and opted-out projects never produce a handoff. A fresh handoff may perform **read-only** Git observations (working-tree status, HEAD and remote URL), but it never executes a suggested command or any Git mutation.
