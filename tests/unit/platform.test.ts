import { describe, expect, it } from 'vitest';
import { assertSupportedPlatform, checkPlatform } from '../../src/core/platform.js';

describe('cross-platform contract', () => {
  it('accepts Windows x64', () => {
    expect(checkPlatform('win32', 'x64').supported).toBe(true);
    expect(() => assertSupportedPlatform('win32', 'x64')).not.toThrow();
  });

  it('accepts macOS Apple Silicon and Intel', () => {
    expect(checkPlatform('darwin', 'arm64').supported).toBe(true);
    expect(checkPlatform('darwin', 'x64').supported).toBe(true);
    expect(() => assertSupportedPlatform('darwin', 'arm64')).not.toThrow();
    expect(() => assertSupportedPlatform('darwin', 'x64')).not.toThrow();
  });

  it('rejects Linux before onboarding', () => {
    expect(checkPlatform('linux', 'x64').supported).toBe(false);
    expect(() => assertSupportedPlatform('linux', 'x64')).toThrow(/Windows x64 and macOS/);
  });

  it('does not claim Windows ARM64 support', () => {
    expect(checkPlatform('win32', 'arm64').supported).toBe(false);
    expect(() => assertSupportedPlatform('win32', 'arm64')).toThrow(/Windows x64/);
  });
});
