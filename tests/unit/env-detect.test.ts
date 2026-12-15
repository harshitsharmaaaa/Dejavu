import { describe, expect, it } from 'vitest';
import { parseGitHubAuthStatus } from '../../src/core/env/detect.js';

describe('GitHub CLI auth status parsing', () => {
  it('does not treat the unauthenticated message as logged in', () => {
    const message = 'You are not logged into any GitHub hosts. To log in, run: gh auth login';
    expect(parseGitHubAuthStatus(message, 1)).toEqual({ authenticated: false, user: null });
    expect(parseGitHubAuthStatus(message, 0)).toEqual({ authenticated: false, user: null });
  });

  it('recognizes authenticated output and never reports @null', () => {
    expect(parseGitHubAuthStatus(
      'github.com\n  ✓ Logged in to github.com account octocat (keyring)',
      0,
    )).toEqual({ authenticated: true, user: 'octocat' });
    expect(parseGitHubAuthStatus(
      'github.com\n  ✓ Logged in to github.com account null (keyring)',
      1,
    )).toEqual({ authenticated: false, user: null });
    expect(parseGitHubAuthStatus(
      'github.com\n  ✓ Logged in to github.com account null (keyring)',
      0,
    )).toEqual({ authenticated: true, user: null });
    // `log` is a valid GitHub account name, not a placeholder.
    expect(parseGitHubAuthStatus(
      'github.com\n  ✓ Logged in to github.com account log (keyring)',
      0,
    )).toEqual({ authenticated: true, user: 'log' });
  });
});
