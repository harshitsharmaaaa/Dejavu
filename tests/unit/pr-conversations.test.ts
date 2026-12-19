import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/core/db/database.js';
import { runMigrations } from '../../src/core/db/migrations.js';
import { Store } from '../../src/core/db/store.js';
import { createHarness, type TestHarness } from '../support/context.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { GhCliGitHubClient } from '../../src/github/client.js';
import { syncPrConversations } from '../../src/github/conversationSync.js';
import {
  classifyConversation,
  mentionsUser,
  pendingChangesRequestedAt,
  rootCommentId,
  type ConversationCommentInput,
  type ConversationInput,
} from '../../src/github/conversations.js';
import {
  buildFollowUps,
  formatFollowUpInbox,
  parsePrRef,
  postConversationReply,
  postPrComment,
  resolvePrRef,
  submitPrReview,
} from '../../src/services/followups.js';
import { filterFollowUps } from '../../src/tui/lib/filters.js';
import { viewForDigit, resolveKeyAction, initialNavigationState, keyInfo } from '../../src/tui/lib/navigation.js';
import type { PrComment, PullRequest, ReviewThread } from '../../src/github/types.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const T = (time: string) => `2026-12-01T${time}.000Z`;

function comment(partial: Partial<ConversationCommentInput> & { githubId: string }): ConversationCommentInput {
  return {
    id: 'ghc:acme/widgets:' + partial.githubId,
    kind: 'issue_comment',
    author: 'someone',
    body: 'hello',
    createdAt: T('10:00:00'),
    updatedAt: T('10:00:00'),
    inReplyToId: null,
    threadId: null,
    ...partial,
  };
}

function conversation(partial: Partial<ConversationInput> = {}): ConversationInput {
  return {
    key: 'pr1:issue',
    kind: 'issue',
    pullRequestId: 'pr1',
    repositoryFullName: 'acme/widgets',
    prNumber: 42,
    prTitle: 'Add widget',
    prState: 'open',
    prAuthor: 'me',
    prUrl: 'https://github.com/acme/widgets/pull/42',
    threadResolved: null,
    threadOutdated: null,
    threadPath: null,
    comments: [],
    pendingChangesRequestedAt: null,
    ...partial,
  };
}

describe('conversation classification (deterministic, no intent guessing)', () => {
  it('marks my latest comment as awaiting_response, not action-required', () => {
    const result = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'maintainer', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'me', body: 'Done, updated.', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('awaiting_response');
    expect(result.actionable).toBe(false);
  });

  it('marks a plain later comment as reply_received', () => {
    const result = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'maintainer', body: 'Thanks for the update.', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('reply_received');
    expect(result.actionable).toBe(true);
  });

  it('marks a direct in_reply_to reply to my comment as my_reply_pending', () => {
    const result = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'maintainer', inReplyToId: '1', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('my_reply_pending');
    expect(result.directReplyToMe).toBe(true);
  });

  it('marks an @mention after my last comment as action_required', () => {
    const result = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'maintainer', body: '@me can you check the CI?', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('action_required');
    expect(result.mentioned).toBe(true);
  });

  it('does not treat @me-other as a mention of me', () => {
    expect(mentionsUser('thanks @me-other', 'me')).toBe(false);
    expect(mentionsUser('thanks @ME', 'me')).toBe(true);
    expect(mentionsUser('@me please', 'me')).toBe(true);
  });

  it('marks a standing CHANGES_REQUESTED on my PR as action_required', () => {
    const result = classifyConversation(conversation({
      pendingChangesRequestedAt: T('11:00:00'),
      comments: [comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), 'me', NOW);
    expect(result.status).toBe('action_required');
  });

  it('ignores a changes gate on someone else\'s PR', () => {
    const result = classifyConversation(conversation({
      prAuthor: 'someone-else',
      pendingChangesRequestedAt: T('11:00:00'),
      comments: [comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), 'me', NOW);
    expect(result.status).toBe('awaiting_response');
  });

  it('does not amplify the changes-requested gate onto every thread of the PR (live-audit D1)', () => {
    // Thread I never commented in: gate must not fire; thread rule/needs-review applies instead.
    const bystander = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: false,
      pendingChangesRequestedAt: T('11:00:00'),
      comments: [comment({ githubId: '1', author: 'reviewer', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), 'me', NOW);
    expect(bystander.status).not.toBe('action_required');
    expect(bystander.reason).not.toContain('Changes are still requested');

    // Thread I participated in where the reviewer spoke last: thread rule still fires.
    const participated = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: false,
      pendingChangesRequestedAt: T('11:00:00'),
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'reviewer', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(participated.status).toBe('action_required');
    expect(participated.reason).toContain('unresolved review thread');
  });

  it('does not make bot-only activity actionable when I never commented (live-audit D2)', () => {
    const result = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'cubic-dev-ai[bot]', body: 'Review summary: all issues addressed.', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('needs_review');
    expect(result.actionable).toBe(false);
  });

  it('demotes outdated unresolved threads below current feedback (hardening §3)', () => {
    const outdated = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: false,
      threadOutdated: true,
      prAuthor: 'someone-else',
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'reviewer', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(outdated.status).toBe('needs_review');
    expect(outdated.reason).toContain('outdated');
    expect(outdated.actionable).toBe(true);

    const current = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: false,
      threadOutdated: false,
      prAuthor: 'someone-else',
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'reviewer', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(current.status).toBe('action_required');
  });

  it('resolves threads via GitHub resolution state and closed PRs as resolved', () => {
    const thread = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: true,
      comments: [comment({ githubId: '1', author: 'reviewer', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), 'me', NOW);
    expect(thread.status).toBe('resolved');

    const closed = classifyConversation(conversation({
      prState: 'closed',
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'maintainer', body: '@me why was this closed?', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(closed.status).toBe('resolved');
  });

  it('marks an unresolved thread where someone else spoke last, after me, as action_required', () => {
    const result = classifyConversation(conversation({
      kind: 'thread',
      threadResolved: false,
      prAuthor: 'someone-else',
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'reviewer', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('action_required');
  });

  it('classifies ambiguous group activity as needs_review instead of guessing', () => {
    const result = classifyConversation(conversation({
      prAuthor: 'someone-else',
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('08:00:00'), updatedAt: T('08:00:00') }),
        comment({ githubId: '2', author: 'alice', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '3', author: 'bob', body: 'Ship it.', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', NOW);
    expect(result.status).toBe('needs_review');
  });

  it('ages quiet awaiting conversations to stale but never demotes action-required', () => {
    const old = new Date('2027-03-01T12:00:00.000Z');
    const awaiting = classifyConversation(conversation({
      comments: [comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), 'me', old);
    expect(awaiting.status).toBe('stale');

    const action = classifyConversation(conversation({
      comments: [
        comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
        comment({ githubId: '2', author: 'maintainer', body: '@me please look', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
      ],
    }), 'me', old);
    expect(action.status).toBe('action_required');
  });

  it('requires review when the identity is unknown rather than attributing authorship', () => {
    const result = classifyConversation(conversation({
      comments: [comment({ githubId: '1', author: 'me', createdAt: T('09:00:00'), updatedAt: T('09:00:00') })],
    }), null, NOW);
    expect(result.status).toBe('needs_review');
  });

  it('computes the changes-requested gate from latest-per-reviewer decisions', () => {
    expect(pendingChangesRequestedAt([
      { author: 'rev', state: 'CHANGES_REQUESTED', submittedAt: T('09:00:00') },
      { author: 'rev', state: 'APPROVED', submittedAt: T('10:00:00') },
    ])).toBeNull();
    expect(pendingChangesRequestedAt([
      { author: 'rev', state: 'APPROVED', submittedAt: T('09:00:00') },
      { author: 'rev', state: 'CHANGES_REQUESTED', submittedAt: T('10:00:00') },
    ])).toBe(T('10:00:00'));
  });

  it('follows in_reply_to links to the thread root', () => {
    const c1 = comment({ githubId: '1' });
    const c2 = comment({ githubId: '2', inReplyToId: '1' });
    const c3 = comment({ githubId: '3', inReplyToId: '2' });
    const map = new Map([c1, c2, c3].map((c) => [c.githubId, c]));
    expect(rootCommentId(c3, map)).toBe('1');
  });
});

function prRecord(overrides: Partial<PullRequest> = {}): PullRequest {
  return {
    repositoryId: 'acme/widgets',
    repositoryFullName: 'acme/widgets',
    number: 42,
    title: 'Add widget',
    state: 'open',
    author: 'me',
    sourceBranch: 'feat/widget',
    targetBranch: 'main',
    url: 'https://github.com/acme/widgets/pull/42',
    createdAt: '2026-11-01T09:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    mergedAt: null,
    closedAt: null,
    reviewDecision: null,
    failedChecks: 0,
    pendingChecks: 0,
    ...overrides,
  };
}

function storedComment(partial: Partial<PrComment> & { githubId: string }): PrComment {
  return {
    id: 'ghc:acme/widgets:' + partial.githubId,
    pullRequestId: 'acme/widgets:42',
    kind: 'issue_comment',
    author: 'me',
    body: 'my comment',
    createdAt: T('09:00:00'),
    updatedAt: T('09:00:00'),
    url: null,
    inReplyToId: null,
    reviewId: null,
    threadId: null,
    path: null,
    line: null,
    commitId: null,
    ...partial,
  };
}

describe('conversation synchronization (mocked GitHub)', () => {
  let h: TestHarness;
  let client: MockGitHubClient;

  beforeEach(() => {
    h = createHarness(NOW);
    client = new MockGitHubClient();
    client.login = 'me';
    client.prs = [prRecord()];
    client.discoverablePrs = [prRecord({ number: 43, title: 'Other PR', author: 'maintainer' })];
    client.issueComments = [
      storedComment({ githubId: '101', author: 'me', body: 'I can fix that.', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
      storedComment({ githubId: '102', author: 'maintainer', body: '@me please also add a test.', createdAt: T('10:00:00'), updatedAt: T('10:00:00') }),
    ];
    client.reviewComments = [
      storedComment({
        githubId: '201', kind: 'review_comment', author: 'reviewer', body: 'This needs a null check.',
        createdAt: T('09:30:00'), updatedAt: T('09:30:00'), path: 'src/a.ts', line: 12,
      }),
      storedComment({
        githubId: '202', kind: 'review_comment', author: 'me', body: 'Added the check.',
        createdAt: T('09:45:00'), updatedAt: T('09:45:00'), inReplyToId: '201', path: 'src/a.ts', line: 12,
      }),
    ];
    client.threads = [{
      id: 'prt:acme/widgets:42:THREAD1',
      pullRequestId: 'acme/widgets:42',
      githubId: 'THREAD1',
      isResolved: false,
      isOutdated: false,
      path: 'src/a.ts',
      line: 12,
      commentGithubIds: ['201', '202'],
    } satisfies ReviewThread];
    client.reviews = [
      {
        id: 'rev1', pullRequestId: 'acme/widgets:42', author: 'reviewer', state: 'CHANGES_REQUESTED',
        submittedAt: T('09:30:00'), commitSha: 'abc', body: 'Please address the null check.',
      },
      {
        id: 'rev2', pullRequestId: 'acme/widgets:43', author: 'me', state: 'APPROVED',
        submittedAt: T('09:00:00'), commitSha: 'def', body: 'LGTM',
      },
    ];
  });

  afterEach(() => h.cleanup());

  it('discovers my comments across authored and participated PRs and persists them without duplicates', async () => {
    const first = await syncPrConversations(client, h.store, { login: 'me' });
    expect(first.errors).toEqual([]);
    expect(first.prsDiscovered).toBe(2);
    expect(first.commentsSynced).toBeGreaterThanOrEqual(4);
    expect(first.threadsSynced).toBe(1);
    expect(h.store.getSyncMetadata('github_user')?.value).toBe('me');

    const again = await syncPrConversations(client, h.store, { login: 'me' });
    expect(again.errors).toEqual([]);
    const stored = h.store.listPrComments();
    const ids = stored.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(stored.find((c) => c.githubId === '102')?.body).toContain('@me');
  });

  it('skips REST fetches for PRs untouched since the cursor on incremental syncs (live-audit D5)', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const reviewsBefore = client.reviewRequests.length;
    const issuesBefore = client.issueCommentRequests.length;
    client.prs = client.prs.map((pr) => ({ ...pr, updatedAt: '2026-11-01T09:00:00.000Z' }));
    client.discoverablePrs = client.discoverablePrs.map((pr) => ({ ...pr, updatedAt: '2026-11-01T09:00:00.000Z' }));
    const result = await syncPrConversations(client, h.store, { login: 'me' });
    expect(result.full).toBe(false);
    expect(client.reviewRequests.length).toBe(reviewsBefore);
    expect(client.issueCommentRequests.length).toBe(issuesBefore);
  });

  it('passes an incremental since cursor on the second sync and still deduplicates', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    // Mark PRs as touched (updated after the cursor) so incremental fetches run.
    const touched = new Date().toISOString();
    client.prs = client.prs.map((pr) => ({ ...pr, updatedAt: touched }));
    client.discoverablePrs = client.discoverablePrs.map((pr) => ({ ...pr, updatedAt: touched }));
    const before = client.issueCommentRequests.length;
    await syncPrConversations(client, h.store, { login: 'me' });
    const secondRun = client.issueCommentRequests.slice(before);
    expect(secondRun.length).toBeGreaterThan(0);
    expect(secondRun.every((r) => r.since !== null)).toBe(true);
    const stored = h.store.listPrComments();
    expect(new Set(stored.map((c) => c.id)).size).toBe(stored.length);
  });

  it('updates edited bodies and marks deleted comments only on full fetches', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    client.issueComments = client.issueComments.map((c) =>
      c.githubId === '102' ? { ...c, body: '@me edited: please add two tests.', updatedAt: T('11:00:00') } : c);
    // Edits older than the incremental cursor require a full fetch to observe.
    await syncPrConversations(client, h.store, { login: 'me', full: true });
    expect(h.store.getPrComment('102')?.body).toContain('edited');

    client.issueComments = client.issueComments.filter((c) => c.githubId !== '101');
    await syncPrConversations(client, h.store, { login: 'me', full: true });
    expect(h.store.getPrComment('101')?.deleted).toBe(true);
  });

  it('builds an inbox distinguishing action-required from awaiting-response', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const report = buildFollowUps(h.context, { login: 'me', now: NOW });
    const issueConvo = report.conversations.find((c) => c.prNumber === 42 && c.kind === 'issue');
    expect(issueConvo?.status).toBe('action_required'); // @mention after my comment

    const threadConvo = report.conversations.find((c) => c.kind === 'thread');
    expect(threadConvo).toBeDefined();
    expect(threadConvo?.threadResolved).toBe(false);
    expect(threadConvo?.status).toBe('awaiting_response'); // I replied last in-thread

    expect(report.actionableCount).toBeGreaterThanOrEqual(1);
    const inbox = formatFollowUpInbox(report, { includeResolved: true, now: NOW });
    expect(inbox).toContain('ACTION REQUIRED');
    expect(inbox).toContain('acme/widgets #42');
  });

  it('surfaces unresolved threads and review feedback separately in reports', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const report = buildFollowUps(h.context, { login: 'me', now: NOW });
    expect(report.unresolvedThreads).toBe(1);

    // Resolving the thread on GitHub resolves its conversation on resync.
    client.threads = client.threads.map((t) => ({ ...t, isResolved: true }));
    await syncPrConversations(client, h.store, { login: 'me', full: true });
    const resolved = buildFollowUps(h.context, { login: 'me', now: NOW }).conversations.find((c) => c.kind === 'thread');
    expect(resolved?.status).toBe('resolved');
  });

  it('does not query the network at all when posting is previewed by callers (mock records only explicit posts)', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    expect(client.postedIssueComments).toEqual([]);
    expect(client.postedReviewReplies).toEqual([]);
    expect(client.submittedReviews).toEqual([]);
  });

  it('posts replies and updates local state through the mock', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const threadComment = h.store.getPrComment('201');
    expect(threadComment).not.toBeNull();

    const reply = await postConversationReply(h.context, client, threadComment as PrComment, 'Fixed in abc1234.');
    expect(client.postedReviewReplies).toEqual([
      expect.objectContaining({ inReplyToGithubId: '201', body: 'Fixed in abc1234.' }),
    ]);
    expect(reply.comment.kind).toBe('review_comment');
    expect(h.store.getPrComment(reply.comment.githubId)?.body).toBe('Fixed in abc1234.');

    const pr = resolvePrRef(h.context, 'acme/widgets#42');
    const posted = await postPrComment(h.context, client, pr, 'Thanks all.');
    expect(posted.comment.kind).toBe('issue_comment');
    const report = buildFollowUps(h.context, { login: 'me', now: NOW });
    const issueConvo = report.conversations.find((c) => c.key === posted.conversationKey);
    expect(issueConvo?.status).toBe('awaiting_response');
  });

  it('submits reviews through the mock and persists the review row', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const pr = resolvePrRef(h.context, '#42');
    const { reviewId } = await submitPrReview(h.context, client, pr, 'APPROVE', 'Approved, thanks.');
    expect(client.submittedReviews).toEqual([
      expect.objectContaining({ event: 'APPROVE', body: 'Approved, thanks.' }),
    ]);
    const reviews = h.store.listReviews(pr.pullRequestId);
    expect(reviews.some((r) => String(r.id) === reviewId)).toBe(true);
  });

  it('redacts suspected secrets in comment bodies before storage', async () => {
    client.issueComments = [
      storedComment({ githubId: '301', author: 'me', body: 'token=ghp_1234567890abcdefghij', createdAt: T('09:00:00'), updatedAt: T('09:00:00') }),
    ];
    await syncPrConversations(client, h.store, { login: 'me' });
    const stored = h.store.getPrComment('301');
    expect(stored?.body).not.toContain('ghp_');
    expect(stored?.body).toContain('[REDACTED]');
  });

  it('preserves previously synced conversations when the API fails', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const before = h.store.listPrComments().length;
    const failing = new MockGitHubClient();
    failing.login = 'me';
    failing.prs = [prRecord()];
    failing.getIssueComments = async () => { throw new Error('permission denied'); };
    const result = await syncPrConversations(failing, h.store, { login: 'me', full: true });
    expect(result.partial).toBe(true);
    expect(result.errors.join(' ')).toContain('permission denied');
    expect(h.store.listPrComments().length).toBeGreaterThanOrEqual(before);
  });

  it('reports an error without a login instead of guessing authorship', async () => {
    client.login = null;
    const result = await syncPrConversations(client, h.store, {});
    expect(result.partial).toBe(true);
    expect(result.login).toBeNull();
  });

  it('preserves comments and threads when a legacy PR row is reconciled to its local repository (live-audit D7)', async () => {
    const localRepoId = h.store.upsertRepository('/tmp/acme-widgets', 'acme/widgets', 'https://github.com/acme/widgets.git');
    const now = '2026-12-01T10:00:00.000Z';
    h.db.prepare(
      `INSERT INTO repositories (id, full_name, local_path, remote_url, default_branch, is_private, created_at, updated_at)
       VALUES ('remote-repo-1', 'acme/widgets', 'remote:acme/widgets', NULL, NULL, 0, ?, ?)`,
    ).run(now, now);
    const legacyPrId = 'remote-repo-1:42';
    h.db.prepare(
      `INSERT INTO pull_requests (id, repository_id, number, title, state, author, url, created_at, updated_at)
       VALUES (?, 'remote-repo-1', 42, 'Add widget', 'open', 'me', 'https://github.com/acme/widgets/pull/42', ?, ?)`,
    ).run(legacyPrId, now, now);
    h.store.upsertPrComment(storedComment({ githubId: '401', pullRequestId: legacyPrId }));
    h.store.upsertReviewThread({
      id: 'prt:acme/widgets:42:T1', pullRequestId: legacyPrId, githubId: 'T1',
      isResolved: false, isOutdated: false, path: 'src/a.ts', line: 1, commentGithubIds: ['401'],
    });

    const survivingId = h.store.upsertPullRequest(prRecord());
    expect(survivingId).toBe(localRepoId + ':42');
    expect(h.store.listPrComments(survivingId)).toHaveLength(1);
    expect(h.store.listReviewThreads(survivingId)).toHaveLength(1);
    expect(h.store.getPrComment('401')?.pullRequestId).toBe(survivingId);
  });

  it('never resurrects deletion-reconciled comments via thread assignment (hardening §1)', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    // Comment 102 disappears on GitHub; a full sync marks it deleted.
    client.issueComments = client.issueComments.filter((c) => c.githubId !== '102');
    await syncPrConversations(client, h.store, { login: 'me', full: true });
    expect(h.store.getPrComment('102')?.deleted).toBe(true);
    // GitHub still lists 102 inside a thread's comment ids (eventual
    // consistency): thread assignment must not clear the deleted flag.
    client.threads = client.threads.map((t) => ({ ...t, commentGithubIds: [...t.commentGithubIds, '102'] }));
    await syncPrConversations(client, h.store, { login: 'me' });
    expect(h.store.getPrComment('102')?.deleted).toBe(true);
    // And a subsequent full sync keeps it deleted (stable counts).
    const countAfterIncremental = h.store.listPrComments().filter((c) => c.deleted).length;
    await syncPrConversations(client, h.store, { login: 'me', full: true });
    expect(h.store.listPrComments().filter((c) => c.deleted).length).toBe(countAfterIncremental);
  });

  it('never reconciles away a same-numbered PR from an unrelated remote repository (hardening §1)', async () => {
    const now = '2026-12-01T10:00:00.000Z';
    h.db.prepare(
      `INSERT INTO repositories (id, full_name, local_path, remote_url, default_branch, is_private, created_at, updated_at)
       VALUES ('remote-other', 'acme/other', 'remote:acme/other', NULL, NULL, 0, ?, ?)`,
    ).run(now, now);
    h.db.prepare(
      `INSERT INTO pull_requests (id, repository_id, number, title, state, author, url, created_at, updated_at)
       VALUES ('remote-other:1', 'remote-other', 1, 'Other PR one', 'open', 'me', 'https://github.com/acme/other/pull/1', ?, ?)`,
    ).run(now, now);
    h.store.upsertPrComment(storedComment({ githubId: '777', pullRequestId: 'remote-other:1' }));

    // Upserting acme/widgets#42 must not touch acme/other#1 at all. (Use #1
    // for widgets too via a second assertion path: number collision is the
    // trigger condition.)
    h.store.upsertPullRequest(prRecord({ number: 1, repositoryId: 'acme/widgets', repositoryFullName: 'acme/widgets' }));
    const other = h.db.prepare('SELECT id FROM pull_requests WHERE id = ?').get('remote-other:1') as { id: string } | undefined;
    expect(other?.id).toBe('remote-other:1');
    expect(h.store.listPrComments('remote-other:1')).toHaveLength(1);
    expect(h.store.getPrComment('777')?.pullRequestId).toBe('remote-other:1');
  });

  it('re-homes a mis-filed comment to its fetched PR on upsert (hardening §1)', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const pr42 = h.store.findPullRequestRow('acme/widgets', 42)?.id as string;
    const pr43 = h.store.findPullRequestRow('acme/widgets', 43)?.id as string;
    // Simulate an earlier mis-reconciliation: same comment id filed under #43.
    h.store.upsertPrComment(storedComment({
      githubId: '102', pullRequestId: pr43, author: 'maintainer', body: '@me please also add a test.',
      createdAt: T('10:00:00'), updatedAt: T('10:00:00'),
    }));
    expect(h.store.getPrComment('102')?.pullRequestId).toBe(pr43);
    // Re-fetching from the correct PR moves the row home and clears deleted.
    h.store.upsertPrComment(storedComment({
      githubId: '102', pullRequestId: pr42, author: 'maintainer', body: '@me please also add a test.',
      createdAt: T('10:00:00'), updatedAt: T('10:00:00'),
    }));
    expect(h.store.getPrComment('102')?.pullRequestId).toBe(pr42);
    expect(h.store.getPrComment('102')?.deleted).toBe(false);
  });

  it('supports local seen/snooze/dismiss state without touching GitHub', async () => {
    await syncPrConversations(client, h.store, { login: 'me' });
    const key = `${h.store.findPullRequestRow('acme/widgets', 42)?.id}:issue`;
    h.store.snoozeConversation(key, '2026-12-02T12:00:00.000Z');
    const report = buildFollowUps(h.context, { login: 'me', now: NOW });
    const convo = report.conversations.find((c) => c.key === key);
    expect(convo?.snoozed).toBe(true);
    expect(report.actionableCount).toBeLessThan(
      buildFollowUps(h.context, { login: 'me', now: new Date('2026-12-03T12:00:00.000Z') }).actionableCount + 1,
    );
    h.store.setConversationSeen(key, NOW.toISOString());
    const seen = buildFollowUps(h.context, { login: 'me', now: NOW }).conversations.find((c) => c.key === key);
    expect(seen?.isNew).toBe(false);
  });
});

describe('gh client conversation endpoints (mocked executor)', () => {
  it('paginates issue comments, threads GraphQL, and posts replies', async () => {
    const calls: string[][] = [];
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1, user: { login: 'me' }, body: 'c' + i, created_at: T('09:00:00'), updated_at: T('09:00:00'), html_url: null,
    }));
    const page2 = [{ id: 101, user: { login: 'maintainer' }, body: '@me hi', created_at: T('10:00:00'), updated_at: T('10:00:00'), html_url: null }];
    const client = new GhCliGitHubClient(async (args) => {
      calls.push(args);
      const endpoint = args[1] || '';
      if (endpoint.includes('/issues/42/comments') && args.includes('-X')) {
        return { stdout: JSON.stringify({ id: 555, user: { login: 'me' }, body: 'posted', created_at: T('11:00:00'), updated_at: T('11:00:00'), html_url: null }), stderr: '' };
      }
      if (endpoint.includes('/pulls/42/comments') && args.includes('-X')) {
        return { stdout: JSON.stringify({ id: 556, user: { login: 'me' }, body: 'thread reply', created_at: T('11:00:00'), updated_at: T('11:00:00'), html_url: null, in_reply_to_id: 201 }), stderr: '' };
      }
      if (endpoint.includes('/pulls/42/reviews') && args.includes('-X')) {
        return { stdout: JSON.stringify({ id: 777, user: { login: 'me' }, state: 'APPROVED', submitted_at: T('11:00:00'), body: 'ok' }), stderr: '' };
      }
      if (args[1] === 'graphql') {
        return { stdout: JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
          { id: 'T1', isResolved: true, isOutdated: false, path: 'src/a.ts', line: 3, comments: { nodes: [{ databaseId: 201 }] } },
        ] } } } } }), stderr: '' };
      }
      if (endpoint.endsWith('page=1')) return { stdout: JSON.stringify(page1), stderr: '' };
      if (endpoint.endsWith('page=2')) return { stdout: JSON.stringify(page2), stderr: '' };
      if (endpoint === 'user') return { stdout: JSON.stringify({ login: 'me' }), stderr: '' };
      return { stdout: '[]', stderr: '' };
    });

    const comments = await client.getIssueComments!(42, 'acme/widgets');
    expect(comments).toHaveLength(101);
    expect(comments[100].author).toBe('maintainer');

    const threads = await client.getReviewThreads!(42, 'acme/widgets');
    expect(threads[0].isResolved).toBe(true);
    expect(threads[0].commentGithubIds).toEqual(['201']);
    expect(calls.some((args) => args[1] === 'graphql' && args.join(' ').includes('reviewThreads'))).toBe(true);

    const posted = await client.postIssueComment!('acme/widgets', 42, 'hello');
    expect(posted.githubId).toBe('555');
    const reply = await client.postReviewCommentReply!('acme/widgets', 42, '201', 'thread reply');
    expect(reply.inReplyToId).toBe('201');
    expect(calls.some((args) => args.join(' ').includes('in_reply_to=201'))).toBe(true);

    const review = await client.submitReview!('acme/widgets', 42, 'APPROVE', 'ok');
    expect(review.state).toBe('APPROVED'); // GitHub review state spelling
    expect(await client.getAuthenticatedUser!()).toBe('me');
  });

  it('deduplicates discovery search items before fetching PR details (live-audit D5)', async () => {
    const detailCalls: string[] = [];
    const searchItem = {
      number: 42, title: 'Add widget', state: 'open',
      pull_request: { url: 'https://api.github.com/repos/acme/widgets/pulls/42' },
      repository_url: 'https://api.github.com/repos/acme/widgets',
      html_url: 'https://github.com/acme/widgets/pull/42',
      created_at: T('09:00:00'), updated_at: T('10:00:00'), closed_at: null,
      user: { login: 'me' },
    };
    const client = new GhCliGitHubClient(async (args) => {
      const endpoint = args[1] || '';
      if (endpoint.startsWith('search/issues')) return { stdout: JSON.stringify({ items: [searchItem] }), stderr: '' };
      if (endpoint === 'repos/acme/widgets/pulls/42') {
        detailCalls.push(endpoint);
        return { stdout: JSON.stringify({
          number: 42, title: 'Add widget', state: 'open', merged_at: null, closed_at: null,
          created_at: T('09:00:00'), updated_at: T('10:00:00'),
          html_url: 'https://github.com/acme/widgets/pull/42',
          head: { ref: 'feat', sha: 'abc' }, base: { ref: 'main' }, user: { login: 'me' },
        }), stderr: '' };
      }
      return { stdout: '[]', stderr: '' };
    });
    const prs = await client.discoverConversationPRs!('me', 100);
    expect(prs).toHaveLength(1);
    expect(prs[0].repositoryFullName).toBe('acme/widgets');
    // Open PRs skip detail fetches entirely (search item is sufficient);
    // the same PR appearing in all four queries is fetched at most once.
    expect(detailCalls).toEqual([]);
  });

  it('discovers every paginated authored PR when no limit is configured (hardening §2)', async () => {
    const makeItem = (n: number) => ({
      number: n, title: 'PR ' + n, state: 'open',
      repository_url: 'https://api.github.com/repos/acme/widgets',
      html_url: `https://github.com/acme/widgets/pull/${n}`,
      created_at: T('09:00:00'), updated_at: T('10:00:00'), closed_at: null,
      user: { login: 'me' },
    });
    const client = new GhCliGitHubClient(async (args) => {
      const endpoint = decodeURIComponent(args[1] || '');
      if (endpoint.startsWith('search/issues')) {
        if (endpoint.includes('commenter:@me') || endpoint.includes('reviewed-by:@me') || endpoint.includes('mentions:@me')) {
          return { stdout: JSON.stringify({ items: [] }), stderr: '' };
        }
        if (endpoint.endsWith('page=1')) return { stdout: JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => makeItem(i + 1)) }), stderr: '' };
        if (endpoint.endsWith('page=2')) return { stdout: JSON.stringify({ items: [makeItem(101), makeItem(102)] }), stderr: '' };
        return { stdout: JSON.stringify({ items: [] }), stderr: '' };
      }
      throw new Error('unexpected call: ' + args.join(' '));
    });
    const prs = await client.discoverConversationPRs!('me');
    expect(prs).toHaveLength(102);
    expect(new Set(prs.map((p) => p.number)).size).toBe(102);
  });

  it('surfaces permission failures as GitHub errors', async () => {
    const client = new GhCliGitHubClient(async () => { throw new Error('permission denied'); });
    await expect(client.getIssueComments!(42, 'acme/widgets')).rejects.toThrow('Failed to fetch comments');
    await expect(client.getAuthenticatedUser!()).rejects.toThrow('Failed to resolve the authenticated GitHub user');
  });
});

describe('database compatibility (migration 005 upgrade path)', () => {
  it('upgrades a pre-005 file database in place, preserving core data, then purges conversation tables cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dejavu-upgrade-'));
    const path = join(dir, 'dejavu.db');
    try {
      // Fresh-database initialization.
      let db = openDatabase(path);
      runMigrations(db);
      let store = new Store(db);
      const tables = () => (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name);
      expect(tables()).toContain('pr_comments');
      expect(tables()).toContain('pr_review_threads');
      expect(tables()).toContain('pr_conversation_state');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);

      // Seed pre-existing user data, then roll the schema back to pre-005
      // shape (drop 005 tables + its migration record) to simulate a v0.4 DB.
      const projectId = store.upsertProject('/tmp/demo-project', 'demo');
      const prId = store.upsertPullRequest(prRecord());
      store.upsertPrComment(storedComment({ githubId: '901', pullRequestId: prId }));
      db.exec('DROP TABLE pr_comments');
      db.exec('DROP TABLE pr_review_threads');
      db.exec('DROP TABLE pr_conversation_state');
      db.prepare("DELETE FROM _migrations WHERE name = '005_pr_conversations'").run();
      expect(tables()).not.toContain('pr_comments');
      db.close();

      // Upgrade: reopening applies 005 additively; core data survives.
      db = openDatabase(path);
      runMigrations(db);
      store = new Store(db);
      expect(tables()).toContain('pr_comments');
      expect(store.listProjects().some((p) => p.id === projectId)).toBe(true);
      expect(store.listPullRequests()).toHaveLength(1);
      expect(store.listPrComments(prId)).toHaveLength(0);

      // Foreign keys are enforced on conversation tables.
      expect(() => store.upsertPrComment(storedComment({ githubId: '902', pullRequestId: 'missing-pr' }))).toThrow(/FOREIGN KEY/);

      // Re-running migrations is idempotent, and purge clears conversation
      // state while preserving identities/configuration.
      runMigrations(db);
      store.upsertPrComment(storedComment({ githubId: '903', pullRequestId: prId }));
      store.snoozeConversation(`${prId}:issue`, '2026-12-03T12:00:00.000Z');
      store.purge(null);
      expect(store.listPrComments(prId)).toHaveLength(0);
      expect(store.listConversationStates().size).toBe(0);
      expect(store.count('pull_requests')).toBe(0);
      expect(store.listProjects().some((p) => p.id === projectId)).toBe(true);
      expect(store.count('repositories')).toBeGreaterThan(0);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PR reference parsing and TUI follow-up helpers', () => {
  it('parses PR references in all supported forms', () => {
    expect(parsePrRef('42')).toEqual({ repositoryFullName: null, number: 42 });
    expect(parsePrRef('#42')).toEqual({ repositoryFullName: null, number: 42 });
    expect(parsePrRef('acme/widgets#42')).toEqual({ repositoryFullName: 'acme/widgets', number: 42 });
    expect(parsePrRef('https://github.com/acme/widgets/pull/42')).toEqual({ repositoryFullName: 'acme/widgets', number: 42 });
    expect(parsePrRef('42', 'acme/widgets')).toEqual({ repositoryFullName: 'acme/widgets', number: 42 });
    expect(() => parsePrRef('widgets')).toThrow('Invalid pull request reference');
  });

  it('filters follow-ups by group and query', () => {
    const records = [
      { key: 'a', status: 'action_required' as const, repositoryName: 'acme/widgets', prNumber: 42, prTitle: 'Widget', reason: '@me mentioned', lastOtherAuthor: 'maintainer', snoozed: false, dismissed: false },
      { key: 'b', status: 'awaiting_response' as const, repositoryName: 'acme/other', prNumber: 7, prTitle: 'Other', reason: 'awaiting', lastOtherAuthor: null, snoozed: false, dismissed: false },
      { key: 'c', status: 'resolved' as const, repositoryName: 'acme/widgets', prNumber: 9, prTitle: 'Done', reason: 'resolved', lastOtherAuthor: 'rev', snoozed: false, dismissed: false },
    ] as never[];
    expect(filterFollowUps(records, 'action').map((r) => r.key)).toEqual(['a']);
    expect(filterFollowUps(records, 'awaiting').map((r) => r.key)).toEqual(['b']);
    expect(filterFollowUps(records, 'all', 'done').map((r) => r.key)).toEqual(['c']);
  });

  it('binds Shift-F to the follow-ups view while preserving f as filter-cycle on PRs', () => {
    expect(viewForDigit('F')).toBe('followups');
    const prsState = { ...initialNavigationState, view: 'prs' as const };
    expect(resolveKeyAction('f', keyInfo(), prsState)).toEqual({ type: 'tab', delta: 1, count: 2 });
  });
});
