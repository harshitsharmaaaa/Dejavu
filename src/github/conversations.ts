/**
 * Deterministic PR conversation classification.
 *
 * Statuses are derived only from objective GitHub signals — authorship,
 * ordering, explicit @mentions, direct-reply links (`in_reply_to_id`),
 * GraphQL review-thread resolution, PR state, and the latest-per-reviewer
 * review decision. Comment intent is never inferred from keywords: when the
 * objective signals cannot attribute the next step, the conversation is
 * `needs_review` rather than a guessed conclusion.
 *
 * Precedence (first match wins):
 *   resolved          thread resolved by GitHub, or PR merged/closed
 *   action_required   @mention since my last comment, or a still-standing
 *                     CHANGES_REQUESTED on my PR after my last activity, or
 *                     another participant spoke last in my unresolved thread
 *   my_reply_pending  a direct reply (in_reply_to) to my comment is latest
 *   needs_review      group activity I participated in, but no direct reply,
 *                     mention, or gate signal attributes the next step to me
 *   reply_received    someone else commented after me, individually attributable
 *   stale             awaiting/reply/needs-review with no activity past the
 *                     stale window (actionable states are never demoted)
 *   awaiting_response my comment/review is the latest activity
 */

export type FollowUpStatus =
  | 'action_required'
  | 'my_reply_pending'
  | 'reply_received'
  | 'needs_review'
  | 'awaiting_response'
  | 'resolved'
  | 'stale';

export const FOLLOW_UP_STATUSES: FollowUpStatus[] = [
  'action_required', 'my_reply_pending', 'reply_received', 'needs_review',
  'awaiting_response', 'resolved', 'stale',
];

export interface ConversationCommentInput {
  id: string;
  githubId: string;
  kind: 'issue_comment' | 'review_comment' | 'review_body';
  author: string | null;
  body: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  inReplyToId: string | null;
  threadId: string | null;
  path?: string | null;
  line?: number | null;
  deleted?: boolean;
}

export interface ConversationInput {
  key: string;
  kind: 'issue' | 'thread';
  pullRequestId: string;
  repositoryFullName: string;
  prNumber: number;
  prTitle: string;
  prState: string;
  prAuthor: string | null;
  prUrl: string | null;
  threadResolved: boolean | null;
  threadOutdated: boolean | null;
  threadPath: string | null;
  comments: ConversationCommentInput[];
  /** Submitted-at of a still-standing CHANGES_REQUESTED decision, if any. */
  pendingChangesRequestedAt: string | null;
}

export interface ConversationClassification {
  key: string;
  status: FollowUpStatus;
  reason: string;
  actionable: boolean;
  latestActivityAt: string | null;
  lastMineAt: string | null;
  lastOtherAt: string | null;
  lastOtherAuthor: string | null;
  lastOtherBody: string | null;
  lastOtherGithubId: string | null;
  mineCount: number;
  otherCount: number;
  participants: string[];
  mentioned: boolean;
  directReplyToMe: boolean;
  hasNewActivitySinceMine: boolean;
}

const DAY_MS = 86_400_000;

/** GitHub automation accounts carry the `[bot]` suffix (e.g. `cubic-dev-ai[bot]`). */
export function isBotAuthor(author: string | null): boolean {
  return author !== null && /\[bot\]$/i.test(author.trim());
}

function isMine(author: string | null, login: string): boolean {
  return author !== null && author.toLowerCase() === login.toLowerCase();
}

/** Objective @mention test: `@login` not glued to a longer handle. */
export function mentionsUser(body: string | null | undefined, login: string | null | undefined): boolean {
  if (!body || !login) return false;
  const escaped = login.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('@' + escaped + '(?![A-Za-z0-9_-])', 'i').test(body);
}

function timeOf(comment: ConversationCommentInput): number {
  const raw = comment.createdAt || comment.updatedAt;
  const parsed = raw ? new Date(raw).getTime() : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

export function classifyConversation(
  input: ConversationInput,
  login: string | null,
  now: Date = new Date(),
  staleDays = 30,
): ConversationClassification {
  const key = input.key;
  const visible = input.comments
    .filter((comment) => !comment.deleted)
    .sort((a, b) => timeOf(a) - timeOf(b) || a.githubId.localeCompare(b.githubId));
  const participants = [...new Set(visible.map((c) => c.author).filter((a): a is string => Boolean(a)))];
  const base = {
    key,
    latestActivityAt: visible.length ? (visible[visible.length - 1].createdAt || visible[visible.length - 1].updatedAt) : null,
    mineCount: 0,
    otherCount: 0,
    lastMineAt: null as string | null,
    lastOtherAt: null as string | null,
    lastOtherAuthor: null as string | null,
    lastOtherBody: null as string | null,
    lastOtherGithubId: null as string | null,
    participants,
    mentioned: false,
    directReplyToMe: false,
    hasNewActivitySinceMine: false,
  };

  if (input.threadResolved === true) {
    return { ...base, status: 'resolved', reason: 'Review thread resolved on GitHub.', actionable: false };
  }
  if (input.prState === 'merged' || input.prState === 'closed') {
    return { ...base, status: 'resolved', reason: `Pull request is ${input.prState}.`, actionable: false };
  }
  if (!login) {
    return {
      ...base, status: 'needs_review', actionable: true,
      reason: 'Authenticated GitHub user is unknown, so authorship cannot be attributed. Run `dejavu sync --github`.',
    };
  }
  if (visible.length === 0) {
    return { ...base, status: 'needs_review', reason: 'No visible comments are stored for this conversation yet.', actionable: true };
  }

  const mine = visible.filter((c) => isMine(c.author, login));
  const others = visible.filter((c) => !isMine(c.author, login));
  const lastMine = mine[mine.length - 1];
  const lastOther = others[others.length - 1];
  const lastMineAt = lastMine ? (lastMine.createdAt || lastMine.updatedAt) : null;
  const lastOtherAt = lastOther ? (lastOther.createdAt || lastOther.updatedAt) : null;
  const lastMineTime = lastMine ? timeOf(lastMine) : -1;
  const othersSinceMine = lastMine ? others.filter((c) => timeOf(c) > lastMineTime) : others;
  const mentioned = othersSinceMine.some((c) => mentionsUser(c.body, login));
  const myGithubIds = new Set(mine.map((c) => c.githubId));
  const directReplyToMe = Boolean(lastOther && lastMine && timeOf(lastOther) > lastMineTime
    && lastOther.inReplyToId && myGithubIds.has(lastOther.inReplyToId));
  const enriched = {
    ...base,
    mineCount: mine.length,
    otherCount: others.length,
    lastMineAt,
    lastOtherAt,
    lastOtherAuthor: lastOther?.author ?? null,
    lastOtherBody: lastOther?.body ?? null,
    lastOtherGithubId: lastOther?.githubId ?? null,
    mentioned,
    directReplyToMe,
    hasNewActivitySinceMine: Boolean(lastMine && lastOther && timeOf(lastOther) > lastMineTime),
  };

  const iAmPrAuthor = isMine(input.prAuthor, login);
  // The standing-changes gate describes the PR as a whole, so it applies only
  // to the general discussion — never amplified onto every review thread.
  const changesGate = Boolean(
    input.kind === 'issue'
    && iAmPrAuthor && input.pendingChangesRequestedAt
    && (!lastMineAt || new Date(input.pendingChangesRequestedAt).getTime() > lastMineTime),
  );
  if (mentioned) {
    return { ...enriched, status: 'action_required', reason: `${lastOther?.author || 'Someone'} mentioned you${lastMine ? ' after your last comment' : ' in this discussion'}.`, actionable: true };
  }
  if (changesGate) {
    return { ...enriched, status: 'action_required', reason: 'Changes are still requested on your pull request and no later comment from you is recorded.', actionable: true };
  }
  if (input.kind === 'thread' && input.threadResolved === false && lastMine && lastOther && timeOf(lastOther) > lastMineTime) {
    // Outdated threads (code moved on since the comment) stay visible and
    // actionable but are demoted below current feedback — never auto-resolved.
    if (input.threadOutdated === true) {
      return { ...enriched, status: 'needs_review', reason: 'An outdated unresolved review thread you participated in has a newer comment from someone else.', actionable: true };
    }
    return { ...enriched, status: 'action_required', reason: 'An unresolved review thread you participated in has a newer comment from someone else.', actionable: true };
  }
  if (directReplyToMe) {
    return { ...enriched, status: 'my_reply_pending', reason: `${lastOther?.author || 'Someone'} replied directly to your comment.`, actionable: true };
  }

  const latestTime = visible.length ? timeOf(visible[visible.length - 1]) : 0;
  const isStale = latestTime > 0 && now.getTime() - latestTime > staleDays * DAY_MS;
  const staleResult = (): ConversationClassification => ({
    ...enriched, status: 'stale',
    reason: `No activity for over ${staleDays} days; last activity ${enriched.latestActivityAt || 'unknown'}.`,
    actionable: false,
  });

  const otherSpokeLast = Boolean(lastMine && lastOther && timeOf(lastOther) > lastMineTime)
    || (!lastMine && others.length > 0);
  if (otherSpokeLast && lastMine) {
    // Group activity with several participants and no objective signal that
    // the next step is mine: do not guess intent.
    if (participants.length >= 3 && !iAmPrAuthor) {
      if (isStale) return staleResult();
      return { ...enriched, status: 'needs_review', reason: 'Group discussion has new activity since your last comment; no direct reply or mention attributes the next step to you.', actionable: true };
    }
    if (isStale) return staleResult();
    return { ...enriched, status: 'reply_received', reason: `${lastOther?.author || 'Someone'} commented after your last contribution.`, actionable: true };
  }

  if (!lastMine && others.length > 0) {
    if (isStale) return staleResult();
    // Bot-only activity (review bots, CI reporters) on a conversation I never
    // joined is recorded for visibility but is not actionable by itself.
    const botOnly = others.every((c) => isBotAuthor(c.author));
    if (botOnly) {
      return {
        ...enriched, status: 'needs_review', actionable: false,
        reason: 'Only automated bot activity is recorded here and you have not commented; nothing is attributed to you.',
      };
    }
    return { ...enriched, status: 'needs_review', reason: 'You have not commented in this conversation; check whether it needs you.', actionable: true };
  }

  // I spoke last (or only I commented): ball is with someone else, unless old.
  if (isStale) return staleResult();
  return { ...enriched, status: 'awaiting_response', reason: 'Your comment is the latest activity; awaiting a response.', actionable: false };
}

/** Root comment id for an inline comment, following `in_reply_to_id` links. */
export function rootCommentId(comment: ConversationCommentInput, byGithubId: Map<string, ConversationCommentInput>): string {
  let current = comment;
  const seen = new Set<string>();
  while (current.inReplyToId && byGithubId.has(current.inReplyToId) && !seen.has(current.githubId)) {
    seen.add(current.githubId);
    current = byGithubId.get(current.inReplyToId) as ConversationCommentInput;
  }
  return current.githubId;
}

/**
 * Latest still-standing CHANGES_REQUESTED gate for a PR: the newest review
 * per reviewer wins; the gate is open only when some reviewer's latest
 * decision is CHANGES_REQUESTED. Returns that review's timestamp.
 */
export function pendingChangesRequestedAt(
  reviews: Array<{ author: string | null; state: string; submittedAt: string | null }>,
): string | null {
  const latestByAuthor = new Map<string, { state: string; submittedAt: string | null }>();
  const sorted = [...reviews].sort((a, b) => String(a.submittedAt || '').localeCompare(String(b.submittedAt || '')));
  for (const review of sorted) {
    if (!review.author) continue;
    const state = review.state.toUpperCase();
    if (state === 'APPROVED' || state === 'CHANGES_REQUESTED') {
      latestByAuthor.set(review.author.toLowerCase(), { state, submittedAt: review.submittedAt });
    }
  }
  let gate: string | null = null;
  for (const entry of latestByAuthor.values()) {
    if (entry.state === 'CHANGES_REQUESTED' && entry.submittedAt && (!gate || entry.submittedAt > gate)) {
      gate = entry.submittedAt;
    }
  }
  return gate;
}

export function statusLabel(status: FollowUpStatus): string {
  switch (status) {
    case 'action_required': return 'ACTION REQUIRED';
    case 'my_reply_pending': return 'MY REPLY PENDING';
    case 'reply_received': return 'REPLY RECEIVED';
    case 'needs_review': return 'NEEDS REVIEW';
    case 'awaiting_response': return 'AWAITING RESPONSE';
    case 'resolved': return 'RESOLVED';
    case 'stale': return 'STALE';
  }
}
