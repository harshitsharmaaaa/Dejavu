import { describe, expect, it } from 'vitest';
import { assertSupportedPlatform, checkPlatform } from '../../src/core/platform.js';

describe('Windows-only platform contract', () => {
  it('accepts Windows x64', () => {
    expect(checkPlatform('win32', 'x64').supported).toBe(true);
    expect(() => assertSupportedPlatform('win32', 'x64')).not.toThrow();
  });

  it('rejects Linux and macOS before onboarding', () => {
    expect(checkPlatform('linux', 'x64').supported).toBe(false);
    expect(checkPlatform('darwin', 'arm64').supported).toBe(false);
    expect(() => assertSupportedPlatform('linux', 'x64')).toThrow(/Windows-only/);
  });

  it('does not claim Windows ARM64 support', () => {
    expect(checkPlatform('win32', 'arm64').supported).toBe(false);
    expect(() => assertSupportedPlatform('win32', 'arm64')).toThrow(/x64/);
  });
});
