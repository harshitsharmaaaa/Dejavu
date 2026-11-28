# DEJAVU Security and Privacy

## 1. Threat model

DEJAVU processes highly sensitive developer activity (commands, paths, repo names,
PR content). Threats: accidental persistence of secrets, accidental upload of
history, destructive auto-actions, over-collection.

## 2. Data captured vs. not captured

Captured:
- Command text (redacted).
- Working directory, timestamp, exit status (prospective).
- Repository/branch/commit/PR identifiers (derived).

Not captured:
- Terminal output (by default).
- Passwords, tokens, API keys (redaction + exclusion).

## 3. Secret handling

- Redaction of potentially sensitive arguments before persistence.
- `.env` files and secret-bearing directories excluded by default.
- No credentials stored in DEJAVU database; GitHub auth delegated to `gh` CLI.

## 4. Privacy controls

- Opt-in tracking; `dejavu shell enable/disable`.
- Pause/resume, exclusions, retention limits.
- Export (`dejavu export`) and purge (`dejavu purge`).

## 5. Transparency

- Provenance (source/association/confidence/sync status) on every event.
- No fabricated historical data; inferred associations marked.

## 6. Failure modes

- Missing git / gh / network: graceful degradation, typed errors, local functionality intact.

## 7. Compliance posture

- Local-first, no telemetry backend, no data upload by default; user-controlled export/purge.