# Privacy Control Center (v0.4)

The Control Center extends the existing privacy boundaries; it does not weaken them. Terminal output, source contents, tokens, cloud telemetry and AI APIs remain outside DEJAVU.

```powershell
dejavu privacy preview
dejavu privacy audit
dejavu privacy exclude list
dejavu privacy exclude add secrets
dejavu privacy exclude remove secrets
dejavu privacy opt-out alpha
dejavu privacy opt-out alpha --remove
dejavu privacy forget alpha --dry-run
dejavu privacy forget alpha --yes
```

- **Preview** reports actual configuration and collector availability: projects, repository/branch/commit metadata, GitHub synchronization, terminal commands, sessions, handoffs, lifecycle states, worktrees, file events, retention, exclusions and opt-outs. It also lists what is never collected. Sample text is redacted.
- **Audit** combines the configuration audit with a bounded, read-only scan of stored records for suspected secrets. Findings contain only record type, safe identifier, field and location. No secret value is printed, logged or rewritten.
- **Exclusions** edit the existing `AppConfig.exclusions` list (the single source of truth). Patterns are case-insensitive Windows directory names or normalized path prefixes; broad patterns such as `*` or a drive root are rejected. Exclusions apply before persistence in discovery, ingestion, file monitoring, handoff generation, lifecycle classification and worktree discovery.
- **Opt-out** is stored in `config.json` so the generated PowerShell hook reads the same authoritative state on every command; legacy `user_config` values from early builds are still honoured. It stops all future collection and v0.4 intelligence for a project. The hook checks exclusions and opt-outs **before** appending to the spool, and adding an exclusion or opt-out also scrubs already-captured spool records for that path. Historical database records are never silently deleted.
- **Forget** is the only project-scoped deletion path. It always shows a preview first; deletion requires `--yes` and runs in one transaction. Repository identities and synchronized PR metadata are deliberately preserved — use `dejavu purge` for a global, confirmation-gated purge.

Redaction patterns cover GitHub, OpenAI/Anthropic, Slack, JWT, Bearer, credential-bearing URLs, password assignments, environment secrets, provider access keys and generic access tokens. Tests use only fabricated fixtures assembled at runtime so no real-looking credential is stored in source control.
