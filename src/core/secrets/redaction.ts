/**
 * Secret redaction applied before persistence, ingestion, export and display.
 * Patterns intentionally cover modern credential formats seen in developer
 * shells — not only classic GitHub/AWS tokens.
 */
const SECRET_PATTERNS: RegExp[] = [
  // Classic and fine-grained GitHub tokens.
  /(gh[pousr]_[A-Za-z0-9]{20,})/g,
  /(github_pat_[A-Za-z0-9_]{20,})/g,
  // OpenAI-compatible and Anthropic keys.
  /(sk-ant-[A-Za-z0-9_-]{16,})/g,
  /(sk-[A-Za-z0-9_-]{20,})/g,
  // Slack tokens.
  /(xox[baprs]-[A-Za-z0-9-]{10,})/g,
  // JSON Web Tokens.
  /(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
  // Authorization headers.
  /(Bearer\s+[A-Za-z0-9._~+/=-]{10,})/gi,
  // Connection strings with embedded credentials.
  /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@[^\s/]+/g,
  // Common secret assignments, including AWS secret access keys.
  /(?:\b|_)(password|passwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|aws_secret_access_key)\s*[:=]\s*['"]?[^\s'"&;]+/gi,
  // v0.4 corpus additions: provider access keys and generic credential names.
  /(AKIA[0-9A-Z]{16})/g,
  /(xoxe[A-Za-z0-9-]{10,})/g,
  /(?:\b|_)(?:access[_-]?token|apikey|secret[_-]?key|private[_-]?key|auth[_-]?token)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{8,}/gi,
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED]');
  }
  return output;
}

/** Used by diagnostics: true when any known secret pattern is present. */
export function containsSuspectedSecret(input: string): boolean {
  return redactSecrets(input) !== input;
}
