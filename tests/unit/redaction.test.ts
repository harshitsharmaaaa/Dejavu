import { describe, expect, it } from 'vitest';
import { containsSuspectedSecret, redactSecrets } from '../../src/core/secrets/redaction.js';

describe('redactSecrets', () => {
  it('redacts GitHub token patterns', () => {
    const input = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    expect(redactSecrets(input)).not.toContain('ghp_');
    expect(redactSecrets(input)).toContain('[REDACTED]');
  });

  it('redacts api key assignments', () => {
    const input = 'api_key = supersecretvalue123';
    expect(redactSecrets(input)).not.toContain('supersecretvalue123');
  });

  it('leaves normal commands untouched', () => {
    expect(redactSecrets('npm test -- --run')).toBe('npm test -- --run');
  });

  it('redacts realistic modern secret formats', () => {
    const cases = [
      'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234567890',
      'xoxb-DEJAVUFIXTURE-DEJAVUFIXTURE',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijklmnop',
      'password=hunter2',
      'postgres://admin:s3cr3t@db.example.internal:5432/app',
      'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    ];
    for (const value of cases) {
      expect(containsSuspectedSecret(value), value).toBe(true);
      expect(redactSecrets(value), value).not.toContain('hunter2');
      expect(redactSecrets(value), value).toContain('[REDACTED]');
    }
  });

  it('does not flag ordinary developer commands', () => {
    expect(containsSuspectedSecret('git status --short --branch')).toBe(false);
    expect(containsSuspectedSecret('dejavu config --list')).toBe(false);
  });
});