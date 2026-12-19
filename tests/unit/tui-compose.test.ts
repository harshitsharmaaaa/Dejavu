import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React from 'react';
import { renderToString } from 'ink';
import { createHarness, type TestHarness } from '../support/context.js';
import { MockGitHubClient } from '../../src/github/mock.js';
import { syncPrConversations } from '../../src/github/conversationSync.js';
import { buildFollowUps, postConversationReply } from '../../src/services/followups.js';
import {
  composeActionForKey,
  createCompose,
  reduceCompose,
  type ComposeAction,
  type ComposeDraft,
} from '../../src/tui/lib/compose.js';
import { FollowUps } from '../../src/tui/views/FollowUps.js';
import { emptySnapshot } from '../../src/tui/data/queries.js';
import { computeLayout } from '../../src/tui/lib/layout.js';
import type { FollowUpRecord } from '../../src/tui/types.js';
import type { PrComment } from '../../src/github/types.js';

const NOW = new Date('2026-12-01T12:00:00.000Z');

function record(partial: Partial<FollowUpRecord> = {}): FollowUpRecord {
  return {
    key: 'pr1:thread:T1',
    kind: 'thread',
    repositoryName: 'acme/widgets',
    prNumber: 42,
    prTitle: 'Add widget',
    prState: 'open',
    prUrl: 'https://github.com/acme/widgets/pull/42',
    status: 'action_required',
    reason: 'Unresolved thread',
    latestActivityAt: '2026-12-01T10:00:00.000Z',
    lastOtherAuthor: 'reviewer',
    lastOtherSnippet: 'This needs a null check.',
    threadResolved: false,
    threadOutdated: false,
    threadPath: 'src/a.ts',
    participantCount: 2,
    commentCount: 1,
    isNew: true,
    snoozed: false,
    dismissed: false,
    replyTargetGithubId: '201',
    replyTargetKind: 'review_comment',
    replyTargetAuthor: 'reviewer',
    threadLines: ['@reviewer · 2026-12-01T09:30:00.000Z — This needs a null check.'],
    ...partial,
  };
}

function typeText(state: ComposeDraft | null, text: string): ComposeDraft | null {
  let current = state;
  for (const ch of text) current = reduceCompose(current, { type: 'char', ch });
  return current;
}

describe('TUI reply composer state machine', () => {
  it('opens in edit mode targeting the thread reply', () => {
    const draft = createCompose(record());
    expect(draft.stage).toBe('edit');
    expect(draft.targetLabel).toContain('in-thread reply to @reviewer');
    expect(draft.text).toBe('');
  });

  it('types, previews on Enter, returns to edit on N, and starts posting on Y', () => {
    let draft = typeText(createCompose(record()), 'Fixed in abc1234.');
    draft = reduceCompose(draft, { type: 'enter' });
    expect(draft?.stage).toBe('preview');
    draft = reduceCompose(draft, { type: 'char', ch: 'n' });
    expect(draft?.stage).toBe('edit');
    expect(draft?.text).toBe('Fixed in abc1234.');
    draft = reduceCompose(draft, { type: 'enter' });
    draft = reduceCompose(draft, { type: 'char', ch: 'y' });
    expect(draft?.busy).toBe(true);
    expect(draft?.stage).toBe('preview');
  });

  it('does not preview an empty reply', () => {
    const draft = reduceCompose(createCompose(record()), { type: 'enter' });
    expect(draft?.stage).toBe('edit');
  });

  it('cancels from edit and preview without posting', () => {
    let draft = typeText(createCompose(record()), 'draft');
    expect(reduceCompose(draft, { type: 'escape' })).toBeNull();
    draft = reduceCompose(draft, { type: 'enter' });
    expect(reduceCompose(draft, { type: 'escape' })).toBeNull();
  });

  it('ignores input while busy and returns to edit with the draft preserved on failure', () => {
    let draft = typeText(createCompose(record()), 'will fail');
    draft = reduceCompose(draft, { type: 'enter' });
    draft = reduceCompose(draft, { type: 'char', ch: 'y' });
    expect(draft?.busy).toBe(true);
    expect(reduceCompose(draft, { type: 'char', ch: 'x' })).toBe(draft);
    expect(reduceCompose(draft, { type: 'escape' })).toBe(draft);
    const failed = reduceCompose(draft, { type: 'post-failure', message: 'Post failed: boom' });
    expect(failed?.stage).toBe('edit');
    expect(failed?.busy).toBe(false);
    expect(failed?.error).toContain('boom');
    expect(failed?.text).toBe('will fail');
    expect(reduceCompose(failed, { type: 'post-success' })).toBeNull();
  });

  it('maps keys to composer actions', () => {
    expect(composeActionForKey('a', {})).toEqual<ComposeAction>({ type: 'char', ch: 'a' });
    expect(composeActionForKey('\r', { return: true })).toEqual<ComposeAction>({ type: 'enter' });
    expect(composeActionForKey('', { backspace: true })).toEqual<ComposeAction>({ type: 'backspace' });
    expect(composeActionForKey('', { escape: true })).toEqual<ComposeAction>({ type: 'escape' });
    expect(composeActionForKey('c', { ctrl: true })).toBeNull();
  });
});

describe('TUI composer with mocked GitHub backend (no real posts)', () => {
  let h: TestHarness;
  let client: MockGitHubClient;

  beforeEach(async () => {
    h = createHarness(NOW);
    client = new MockGitHubClient();
    client.login = 'me';
    client.prs = [{
      repositoryId: 'acme/widgets', repositoryFullName: 'acme/widgets', number: 42, title: 'Add widget',
      state: 'open', author: 'me', sourceBranch: 'feat', targetBranch: 'main',
      url: 'https://github.com/acme/widgets/pull/42',
      createdAt: '2026-11-01T09:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z',
      mergedAt: null, closedAt: null, reviewDecision: null, failedChecks: 0, pendingChecks: 0,
    }];
    const threadComment: PrComment = {
      id: 'ghc:acme/widgets:201', githubId: '201', pullRequestId: 'acme/widgets:42', kind: 'review_comment',
      author: 'reviewer', body: 'This needs a null check.', createdAt: '2026-12-01T09:30:00.000Z',
      updatedAt: '2026-12-01T09:30:00.000Z', url: null, inReplyToId: null, reviewId: 'rev1', threadId: null,
      path: 'src/a.ts', line: 12, commitId: 'abc',
    };
    client.reviewComments = [threadComment];
    client.threads = [{
      id: 'prt:acme/widgets:42:T1', pullRequestId: 'acme/widgets:42', githubId: 'T1',
      isResolved: false, isOutdated: false, path: 'src/a.ts', line: 12, commentGithubIds: ['201'],
    }];
    await syncPrConversations(client, h.store, { login: 'me' });
  });

  afterEach(() => h.cleanup());

  it('reads the discussion, previews, confirms, posts via mock, and updates local state', async () => {
    const report = buildFollowUps(h.context, { login: 'me', now: NOW });
    const convo = report.conversations.find((c) => c.kind === 'thread');
    expect(convo).toBeDefined();
    expect(convo?.comments[0].body).toContain('null check');

    let draft = typeText(createCompose(record()), 'Fixed — added the guard.');
    draft = reduceCompose(draft, { type: 'enter' });
    expect(draft?.stage).toBe('preview');
    draft = reduceCompose(draft, { type: 'char', ch: 'Y' });
    expect(draft?.busy).toBe(true);

    const target = h.store.getPrComment('201') as PrComment;
    const posted = await postConversationReply(h.context, client, target, draft?.text ?? '');
    expect(client.postedReviewReplies).toEqual([
      expect.objectContaining({ inReplyToGithubId: '201', body: 'Fixed — added the guard.' }),
    ]);
    const closed = reduceCompose(draft, { type: 'post-success' });
    expect(closed).toBeNull();

    // Local state reflects the new reply: I spoke last in the thread now.
    const updated = buildFollowUps(h.context, { login: 'me', now: NOW }).conversations.find((c) => c.kind === 'thread');
    expect(updated?.status).toBe('awaiting_response');
    expect(h.store.getPrComment(posted.comment.githubId)?.body).toBe('Fixed — added the guard.');
  });

  it('cancelling never reaches the mocked backend', () => {
    let draft = typeText(createCompose(record()), 'never sent');
    draft = reduceCompose(draft, { type: 'enter' });
    draft = reduceCompose(draft, { type: 'escape' });
    expect(draft).toBeNull();
    expect(client.postedReviewReplies).toEqual([]);
    expect(client.postedIssueComments).toEqual([]);
  });

  it('API failure returns to edit with error and stores nothing new', async () => {
    const failing = new MockGitHubClient();
    failing.login = 'me';
    failing.postReviewCommentReply = async () => { throw new Error('permission denied'); };
    let draft = typeText(createCompose(record()), 'try again later');
    draft = reduceCompose(draft, { type: 'enter' });
    draft = reduceCompose(draft, { type: 'char', ch: 'y' });
    const before = h.store.listPrComments().length;
    const target = h.store.getPrComment('201') as PrComment;
    let next: ComposeDraft | null = draft;
    try {
      await postConversationReply(h.context, failing, target, draft?.text ?? '');
      next = reduceCompose(next, { type: 'post-success' });
    } catch (cause) {
      next = reduceCompose(next, { type: 'post-failure', message: `Post failed: ${String(cause)}` });
    }
    expect(next?.stage).toBe('edit');
    expect(next?.error).toContain('permission denied');
    expect(next?.text).toBe('try again later');
    expect(h.store.listPrComments().length).toBe(before);
  });

  it('renders edit and preview composer panels', () => {
    const snapshot = emptySnapshot();
    snapshot.followUps = [record()];
    const layout = computeLayout(170, 45);
    const editing = renderToString(
      React.createElement(FollowUps, {
        data: snapshot, layout, cursor: 0, filterIndex: 0, query: '', searchFocused: false,
        compose: { stage: 'edit', text: 'hello draft', targetLabel: 'acme/widgets #42 · in-thread reply to @reviewer', busy: false, error: null },
      }),
      { columns: 170 },
    );
    expect(editing).toContain('REPLY —');
    expect(editing).toContain('hello draft');

    const previewing = renderToString(
      React.createElement(FollowUps, {
        data: snapshot, layout, cursor: 0, filterIndex: 0, query: '', searchFocused: false,
        compose: { stage: 'preview', text: 'hello draft', targetLabel: 'acme/widgets #42', busy: false, error: null },
      }),
      { columns: 170 },
    );
    expect(previewing).toContain('PREVIEW REPLY');
    expect(previewing).toContain('Y post to GitHub');
  });
});
