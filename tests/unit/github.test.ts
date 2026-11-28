import { describe, expect, it } from 'vitest';
import { MockGitHubClient } from '../../src/github/mock.js';

describe('GitHub client (mock)', () => {
  it('returns pull request records with expected fields', async () => {
    const client = new MockGitHubClient();
    const prs = await client.listPRs({ state: 'open' });
    expect(prs.length).toBeGreaterThan(0);
    expect(prs[0].number).toBeGreaterThan(0);
    expect(prs[0].state).toBe('open');
    expect(prs[0].repositoryFullName).toContain('/');
  });
});
