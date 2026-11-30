import { describe, expect, it } from 'vitest';
import { containsSuspectedSecret, redactSecrets } from '../../src/core/secrets/redaction.js';

// Fixtures are assembled from parts at runtime so no real-looking credential
// string is stored in source control. They are deliberately fake values.
const part = (value: string): string => value;
const githubToken = part('ghp_') + part('abcdefghijklmnopqrstuvwxyz1234567890');
const githubPat = part('github_pat_') + part('11ABCDEFG0abcdefghijklmnopqrstuvwxyz');
const openAiKey = part('sk-') + part('abcdefghijklmnopqrstuvwxyz1234567890');
const anthropicKey = part('sk-ant-') + part('abcdefghijklmnopqrstuvwxyz123456');
const slackToken = part('xox') + part('b-123456789012-1234567890123-abcdefghijklmnopqrstuvwx');
const jwt = part('eyJ') + part('hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz');
const bearer = part('Authorization: Bearer ') + part('abcdefghijklmnopqrstuvwxyz123456');
const credentialUrl = part('https://user:') + part('password123') + part('@example.internal/repo.git');
const passwordAssignment = part('DB_PASSWORD="') + part('hunter2supersecret') + part('"');
const envSecret = part('export AWS_SECRET_ACCESS_KEY=') + part('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');
const accessToken = part('access_token=') + part('abcdefghijklmnopqrstuvwxyz123456');
const awsKeyId = part('AKIA') + part('IOSFODNN7EXAMPLE');

describe('v0.4 redaction test corpus', () => {
  const secrets: Array<[string, string]> = [
    ['GitHub token', githubToken],
    ['GitHub fine-grained token', githubPat],
    ['OpenAI key', openAiKey],
    ['Anthropic key', anthropicKey],
    ['Slack token', slackToken],
    ['JWT', jwt],
    ['Bearer token', bearer],
    ['Credential-bearing URL', credentialUrl],
    ['Password assignment', passwordAssignment],
    ['Environment secret', envSecret],
    ['Generic access token', accessToken],
    ['AWS access key id', awsKeyId],
  ];

  for (const [label, secret] of secrets) {
    it(`redacts ${label} without echoing it`, () => {
      const output = redactSecrets('command --value ' + secret);
      expect(output).not.toContain(secret);
      expect(containsSuspectedSecret(secret)).toBe(true);
    });
  }

  it('does not redact ordinary developer commands', () => {
    const ordinary = [
      'git status --short --branch',
      'npm run build',
      'BRANCH=feature/auth',
      'PATH=C:/tools/bin;C:/Windows',
      'dejavu handoff --project alpha',
    ];
    for (const command of ordinary) expect(redactSecrets(command)).toBe(command);
  });

  it('handles malformed or empty inputs without throwing', () => {
    expect(redactSecrets('')).toBe('');
    expect(redactSecrets('Bearer')).toBe('Bearer');
    expect(redactSecrets(part('ghp_') + 'short')).toBe(part('ghp_') + 'short');
    expect(redactSecrets('https://user@@host/path')).toBe('https://user@@host/path');
    expect(redactSecrets('token=')).toBe('token=');
  });

  it('redacts credentials embedded in handoff-like JSON text', () => {
    const text = JSON.stringify({ remote: 'https://user:secret@github.com/acme/alpha.git', title: 'fix token ' + githubToken });
    const output = redactSecrets(text);
    expect(output).not.toContain('secret@github.com');
    expect(output).not.toContain(githubToken);
  });
});
