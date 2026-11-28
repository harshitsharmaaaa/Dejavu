import { describe, expect, it } from 'vitest';
import { redactSecrets } from '../../src/core/secrets/redaction.js';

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
});