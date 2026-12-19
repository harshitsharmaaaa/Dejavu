/**
 * PR follow-up inbox service.
 *
 * Reads locally synchronized comments/threads/reviews and derives one
 * classification per conversation (see github/conversations.ts for the
 * deterministic rules). Local seen/snooze/dismiss state lives in
 * `pr_conversation_state` and never modifies GitHub data. Posting helpers
 * call the injected GitHub client and immediately persist the returned
 * comment so local state reflects the new activity.
 */

import type { ServiceContext } from './context.js';
import type { GitHubClient, PrComment, ReviewEvent } from '../github/types.js';
import {
  classifyConversation,
  pendingChangesRequestedAt,
  rootCommentId,
  statusLabel,
  type ConversationClassification,
  type ConversationCommentInput,
  type FollowUpStatus,
} from '../github/conversations.js';
import { redactSecrets } from '../core/secrets/redaction.js';

export interface FollowUpConversation extends ConversationClassification {
  kind: 'issue' | 'thread';
  pullRequestId: string;
  repositoryFullName: string;
  prNumber: number;
  prTitle: string;
  prState: string;
  prUrl: string | null;
  threadId: string | null;
  threadResolved: boolean | null;
  threadOutdated: boolean | null;
  threadPath: string | null;
  comments: ConversationCommentInput[];
  snoozed: boolean;
  dismissed: boolean;
  isNew: boolean;
}

export interface FollowUpReport {
  generatedAt: string;
  login: string | null;
  conversations: FollowUpConversation[];
  counts: Record<FollowUpStatus, number>;
  actionableCount: number;
  unresolvedThreads: number;
  currentUnresolvedThreads: number;
  outdatedUnresolvedThreads: number;
  resolvedThreads: number;
  lastSyncAt: string | null;
  notes: string[];
}

export interface FollowUpOptions {
  login?: string | null;
  now?: Date;
  staleDays?: number;
}

export interface ResolvedPrRef {
  pullRequestId: string;
  repositoryFullName: string;
  number: number;
  title: string;
  state: string;
  url: string | null;
}

const ACTIONABLE_ORDER: Record<FollowUpStatus, number> = {
  action_required: 0,
  my_reply_pending: 1,
  reply_received: 2,
  needs_review: 3,
  awaiting_response: 4,
  stale: 5,
  resolved: 6,
};

export function relativeLabel(iso: string | null, now: Date): string {
  if (!iso) return 'unknown time';
  const parsed = new Date(iso).getTime();
  if (!Number.isFinite(parsed)) return 'unknown time';
  const diff = Math.max(0, now.getTime() - parsed);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return `${Math.floor(days / 30)} month${Math.floor(days / 30) === 1 ? '' : 's'} ago`;
}

export function buildFollowUps(context: ServiceContext, options: FollowUpOptions = {}): FollowUpReport {
  const now = options.now || context.now;
  const { store, db } = context;
  const login = options.login ?? store.getSyncMetadata('github_user')?.value ?? null;
  const staleDays = options.staleDays ?? 30;
  const notes: string[] = [];
  if (!login) {
    notes.push('Authenticated GitHub user is unknown locally; statuses cannot be attributed until `dejavu sync --github` records the identity.');
  }
  const conversationCheckpoint = store.getSyncCheckpoint('pr_conversations');
  const lastSyncAt = store.getSyncMetadata('prconv_last_sync')?.value
    ?? (conversationCheckpoint?.last_success_at ? String(conversationCheckpoint.last_success_at) : null)
    ?? store.getSyncMetadata('github_last_sync')?.value
    ?? (conversationCheckpoint?.last_attempt_at ? String(conversationCheckpoint.last_attempt_at) : null)
    ?? null;
  const states = store.listConversationStates();

  const prRows = db.prepare(
    `SELECT pr.id, pr.number, pr.title, pr.state, pr.author, pr.url, r.full_name AS repository_name
       FROM pull_requests pr LEFT JOIN repositories r ON r.id = pr.repository_id
      ORDER BY pr.updated_at DESC LIMIT 1000`,
  ).all() as Array<Record<string, unknown>>;

  const conversations: FollowUpConversation[] = [];

  for (const row of prRows) {
    const prId = String(row.id);
    const repositoryFullName = row.repository_name ? String(row.repository_name) : 'unknown repository';
    const prNumber = Number(row.number);
    const prTitle = String(row.title);
    const prState = String(row.state);
    const prAuthor = row.author ? String(row.author) : null;
    const prUrl = row.url ? String(row.url) : null;

    const comments = store.listPrComments(prId);
    const threads = store.listReviewThreads(prId);
    if (comments.length === 0 && threads.length === 0) continue;

    const reviews = store.listReviews(prId).map((review) => ({
      author: review.author ? String(review.author) : null,
      state: String(review.state || ''),
      submittedAt: review.submitted_at ? String(review.submitted_at) : null,
    }));
    const changesGateAt = pendingChangesRequestedAt(reviews);
    const threadById = new Map(threads.map((thread) => [thread.id, thread]));

    const toInput = (comment: PrComment): ConversationCommentInput => ({
      id: comment.id,
      githubId: comment.githubId,
      kind: comment.kind,
      author: comment.author,
      body: comment.body,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt,
      inReplyToId: comment.inReplyToId,
      threadId: comment.threadId,
      path: comment.path,
      line: comment.line,
      deleted: comment.deleted === true,
    });

    const pushConversation = (
      kind: 'issue' | 'thread',
      key: string,
      group: PrComment[],
      thread: { id: string; isResolved: boolean | null; isOutdated: boolean | null; path: string | null } | null,
    ): void => {
      if (group.length === 0) return;
      const inputs = group.map(toInput);
      const classification = classifyConversation({
        key,
        kind,
        pullRequestId: prId,
        repositoryFullName,
        prNumber,
        prTitle,
        prState,
        prAuthor,
        prUrl,
        threadResolved: thread?.isResolved ?? null,
        threadOutdated: thread?.isOutdated ?? null,
        threadPath: thread?.path ?? null,
        comments: inputs,
        pendingChangesRequestedAt: changesGateAt,
      }, login, now, staleDays);
      const state = states.get(key);
      const latestTime = classification.latestActivityAt ? new Date(classification.latestActivityAt).getTime() : 0;
      const snoozeActive = Boolean(state?.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime());
      const dismissedActive = Boolean(state?.dismissed && state.updatedAt && new Date(state.updatedAt).getTime() >= latestTime);
      const seenBefore = Boolean(state?.seenAt && latestTime > 0 && new Date(state.seenAt).getTime() >= latestTime);
      conversations.push({
        ...classification,
        kind,
        pullRequestId: prId,
        repositoryFullName,
        prNumber,
        prTitle,
        prState,
        prUrl,
        threadId: thread?.id ?? null,
        threadResolved: thread?.isResolved ?? null,
        threadOutdated: thread?.isOutdated ?? null,
        threadPath: thread?.path ?? group.find((c) => c.path)?.path ?? null,
        comments: inputs.filter((c) => !c.deleted),
        snoozed: snoozeActive,
        dismissed: dismissedActive,
        isNew: !seenBefore,
      });
    };

    const issueGroup = comments.filter((c) => c.kind === 'issue_comment' || c.kind === 'review_body');
    pushConversation('issue', `${prId}:issue`, issueGroup, null);

    const reviewComments = comments.filter((c) => c.kind === 'review_comment');
    if (reviewComments.length > 0) {
      const byGithubId = new Map(reviewComments.map((c) => [c.githubId, toInput(c)]));
      const rootOf = (comment: PrComment): string => rootCommentId(toInput(comment), byGithubId);
      // A thread-assigned comment resolves the group for its whole reply
      // chain: unassigned descendants (e.g. a just-posted reply whose API
      // response carries no thread id) must join the same conversation.
      const threadByRoot = new Map<string, string>();
      for (const comment of reviewComments) {
        if (comment.threadId) threadByRoot.set(rootOf(comment), comment.threadId);
      }
      const groups = new Map<string, PrComment[]>();
      for (const comment of reviewComments) {
        const root = rootOf(comment);
        const threadId = comment.threadId ?? threadByRoot.get(root) ?? null;
        const groupKey = threadId ? `thread:${threadId}` : `root:${root}`;
        const list = groups.get(groupKey) || [];
        list.push(comment);
        groups.set(groupKey, list);
      }
      for (const [groupKey, group] of groups) {
        const thread = group[0].threadId ? threadById.get(group[0].threadId) ?? null : null;
        const discriminator = thread?.id || groupKey;
        pushConversation('thread', `${prId}:thread:${discriminator}`, group, thread);
      }
    }
  }

  conversations.sort((a, b) => {
    const byStatus = ACTIONABLE_ORDER[a.status] - ACTIONABLE_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    return String(b.latestActivityAt || '').localeCompare(String(a.latestActivityAt || ''));
  });

  const visible = conversations.filter((c) => !c.snoozed && !c.dismissed);
  const counts = Object.fromEntries(
    (Object.keys(ACTIONABLE_ORDER) as FollowUpStatus[]).map((status) => [status, visible.filter((c) => c.status === status).length]),
  ) as Record<FollowUpStatus, number>;
  const actionableCount = visible.filter((c) => c.actionable).length;

  return {
    generatedAt: now.toISOString(),
    login,
    conversations,
    counts,
    actionableCount,
    ...threadBreakdown(context),
    lastSyncAt,
    notes,
  };
}

function threadBreakdown(context: ServiceContext): {
  unresolvedThreads: number;
  currentUnresolvedThreads: number;
  outdatedUnresolvedThreads: number;
  resolvedThreads: number;
} {
  const empty = { unresolvedThreads: 0, currentUnresolvedThreads: 0, outdatedUnresolvedThreads: 0, resolvedThreads: 0 };
  try {
    const rows = context.db.prepare(
      'SELECT is_resolved, is_outdated, COUNT(*) AS total FROM pr_review_threads GROUP BY is_resolved, is_outdated',
    ).all() as Array<{ is_resolved: number | null; is_outdated: number | null; total: number }>;
    const result = { ...empty };
    for (const row of rows) {
      const total = Number(row.total || 0);
      if (row.is_resolved === 1) result.resolvedThreads += total;
      else if (row.is_resolved === 0) {
        result.unresolvedThreads += total;
        if (row.is_outdated === 1) result.outdatedUnresolvedThreads += total;
        else result.currentUnresolvedThreads += total;
      }
    }
    return result;
  } catch {
    return empty;
  }
}

export function parsePrRef(ref: string, repoOption?: string | null): { repositoryFullName: string | null; number: number } {
  const trimmed = ref.trim();
  const urlMatch = trimmed.match(/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i);
  if (urlMatch) return { repositoryFullName: `${urlMatch[1]}/${urlMatch[2]}`, number: Number(urlMatch[3]) };
  const hashMatch = trimmed.match(/^([^#\s]+)#(\d+)$/);
  if (hashMatch) return { repositoryFullName: hashMatch[1], number: Number(hashMatch[2]) };
  const slashMatch = trimmed.match(/^([^/\s]+)\/([^/\s]+)\/(\d+)$/);
  if (slashMatch) return { repositoryFullName: `${slashMatch[1]}/${slashMatch[2]}`, number: Number(slashMatch[3]) };
  const numberMatch = trimmed.match(/^#?(\d+)$/);
  if (numberMatch) return { repositoryFullName: repoOption || null, number: Number(numberMatch[1]) };
  throw new Error(`Invalid pull request reference "${ref}". Use #123, owner/repo#123, or a GitHub PR URL.`);
}

export function resolvePrRef(context: ServiceContext, ref: string, repoOption?: string | null): ResolvedPrRef {
  const parsed = parsePrRef(ref, repoOption);
  const rows = context.db.prepare(
    `SELECT pr.id, pr.number, pr.title, pr.state, pr.url, r.full_name AS repository_name
       FROM pull_requests pr LEFT JOIN repositories r ON r.id = pr.repository_id
      WHERE pr.number = ?`,
  ).all(parsed.number) as Array<Record<string, unknown>>;
  const candidates = parsed.repositoryFullName
    ? rows.filter((row) => String(row.repository_name || '').toLowerCase() === parsed.repositoryFullName?.toLowerCase())
    : rows;
  if (candidates.length === 0) {
    throw new Error(`Pull request #${parsed.number}${parsed.repositoryFullName ? ' in ' + parsed.repositoryFullName : ''} was not found locally. Run \`dejavu pr sync\` or \`dejavu sync --github\` first.`);
  }
  if (candidates.length > 1) {
    const list = candidates.map((row) => `${String(row.repository_name)}#${parsed.number}`).join(', ');
    throw new Error(`Pull request #${parsed.number} is ambiguous locally (${list}). Qualify it as owner/repo#${parsed.number} or pass --repo.`);
  }
  const row = candidates[0];
  return {
    pullRequestId: String(row.id),
    repositoryFullName: String(row.repository_name || 'unknown repository'),
    number: Number(row.number),
    title: String(row.title),
    state: String(row.state),
    url: row.url ? String(row.url) : null,
  };
}

function conversationKeyFor(pr: ResolvedPrRef): string {
  return `${pr.pullRequestId}:issue`;
}

export async function postConversationReply(
  context: ServiceContext,
  client: GitHubClient,
  targetComment: PrComment,
  body: string,
): Promise<{ comment: PrComment; conversationKey: string }> {
  const pr = context.db.prepare(
    `SELECT pr.id, pr.number, r.full_name AS repository_name
       FROM pull_requests pr LEFT JOIN repositories r ON r.id = pr.repository_id
      WHERE pr.id = ?`,
  ).get(targetComment.pullRequestId) as { id: string; number: number; repository_name: string } | undefined;
  if (!pr) throw new Error('The pull request for this comment is not present locally.');
  let created: PrComment;
  if (targetComment.kind === 'review_comment') {
    if (!client.postReviewCommentReply) throw new Error('This GitHub client cannot reply to review comments.');
    created = await client.postReviewCommentReply(String(pr.repository_name), Number(pr.number), targetComment.githubId, body);
  } else {
    if (!client.postIssueComment) throw new Error('This GitHub client cannot post issue comments.');
    created = await client.postIssueComment(String(pr.repository_name), Number(pr.number), body);
  }
  context.store.upsertPrComment({
    ...created,
    pullRequestId: targetComment.pullRequestId,
    threadId: targetComment.threadId ?? created.threadId,
  });
  const key = targetComment.kind === 'review_comment'
    ? `${targetComment.pullRequestId}:thread:${targetComment.threadId || targetComment.githubId}`
    : conversationKeyFor({ pullRequestId: targetComment.pullRequestId } as ResolvedPrRef);
  return { comment: created, conversationKey: key };
}

export async function postPrComment(
  context: ServiceContext,
  client: GitHubClient,
  pr: ResolvedPrRef,
  body: string,
): Promise<{ comment: PrComment; conversationKey: string }> {
  if (!client.postIssueComment) throw new Error('This GitHub client cannot post issue comments.');
  const created = await client.postIssueComment(pr.repositoryFullName, pr.number, body);
  context.store.upsertPrComment({ ...created, pullRequestId: pr.pullRequestId });
  return { comment: created, conversationKey: conversationKeyFor(pr) };
}

export async function submitPrReview(
  context: ServiceContext,
  client: GitHubClient,
  pr: ResolvedPrRef,
  event: ReviewEvent,
  body: string,
): Promise<{ reviewId: string; conversationKey: string }> {
  if (!client.submitReview) throw new Error('This GitHub client cannot submit reviews.');
  const review = await client.submitReview(pr.repositoryFullName, pr.number, event, body);
  context.store.upsertReview({
    ...review,
    pullRequestId: pr.pullRequestId,
    body: review.body ? redactSecrets(review.body) : review.body,
  });
  if (body.trim()) {
    context.store.upsertPrComment({
      id: `ghc:${pr.repositoryFullName}:${review.id}`,
      githubId: review.id,
      pullRequestId: pr.pullRequestId,
      kind: 'review_body',
      author: review.author,
      body: redactSecrets(body),
      createdAt: review.submittedAt,
      updatedAt: review.submittedAt,
      url: review.url || (pr.url ? `${pr.url}#pullrequestreview-${review.id}` : null),
      inReplyToId: null,
      reviewId: review.id,
      threadId: null,
      path: null,
      line: null,
      commitId: review.commitSha || null,
    });
  }
  return { reviewId: review.id, conversationKey: conversationKeyFor(pr) };
}

function snippet(body: string | null, max = 160): string {
  if (!body) return '(no body)';
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

export function formatFollowUpInbox(report: FollowUpReport, options: { includeResolved?: boolean; now?: Date } = {}): string {
  const now = options.now || new Date(report.generatedAt);
  const lines: string[] = [
    'DEJAVU — PR FOLLOW-UPS',
    `Generated: ${report.generatedAt} · GitHub user: ${report.login || 'unknown'} · Last sync: ${report.lastSyncAt || 'never'}`,
    '',
  ];
  const visible = report.conversations.filter((c) => !c.snoozed && !c.dismissed);
  const section = (title: string, items: FollowUpConversation[]): void => {
    lines.push(`${title} (${items.length})`, '');
    if (items.length === 0) {
      lines.push('  None.');
    } else {
      items.forEach((item, index) => {
        lines.push(`  ${index + 1}. ${item.repositoryFullName} #${item.prNumber}${item.isNew ? ' · NEW' : ''}${item.kind === 'thread' && item.threadOutdated ? ' · OUTDATED THREAD' : ''}`);
        lines.push(`     ${item.prTitle}`);
        lines.push(`     ${item.reason}`);
        const lastComment = item.comments[item.comments.length - 1];
        if (lastComment) lines.push(`     Latest: "${snippet(lastComment.body)}" — ${lastComment.author || 'unknown'}, ${relativeLabel(lastComment.createdAt || lastComment.updatedAt, now)}`);
        lines.push(`     Last activity: ${relativeLabel(item.latestActivityAt, now)} · Key: ${item.key}`);
      });
    }
    lines.push('');
  };
  section('ACTION REQUIRED', visible.filter((c) => c.status === 'action_required' || c.status === 'my_reply_pending'));
  section('REPLIES RECEIVED', visible.filter((c) => c.status === 'reply_received'));
  section('NEEDS REVIEW', visible.filter((c) => c.status === 'needs_review' && c.actionable));
  section('AWAITING RESPONSE', visible.filter((c) => c.status === 'awaiting_response'));
  section('STALE', visible.filter((c) => c.status === 'stale'));
  if (options.includeResolved) {
    section('RECENTLY RESOLVED', visible.filter((c) => c.status === 'resolved').slice(0, 10));
  }
  if (report.unresolvedThreads > 0) {
    lines.push(`Review threads: ${report.currentUnresolvedThreads} current unresolved · ${report.outdatedUnresolvedThreads} outdated unresolved · ${report.resolvedThreads} resolved (see \`dejavu pr threads <PR>\`).`, '');
  }
  for (const note of report.notes) lines.push(`NOTE: ${note}`);
  return lines.join('\n');
}

export function formatConversationDetail(conversation: FollowUpConversation, options: { now?: Date } = {}): string {
  const now = options.now || new Date();
  const lines: string[] = [
    `${conversation.repositoryFullName} #${conversation.prNumber} — ${conversation.prTitle}`,
    `Status: ${statusLabel(conversation.status)} — ${conversation.reason}`,
    `URL: ${conversation.prUrl || 'not available'} · Last activity: ${relativeLabel(conversation.latestActivityAt, now)}`,
  ];
  if (conversation.kind === 'thread') {
    lines.push(`Review thread${conversation.threadPath ? ' · ' + conversation.threadPath : ''} · resolved: ${conversation.threadResolved === null ? 'unknown' : String(conversation.threadResolved)}${conversation.threadOutdated ? ' · outdated' : ''}`);
  }
  lines.push('', 'CONVERSATION');
  for (const comment of conversation.comments) {
    lines.push('');
    lines.push(`@${comment.author || 'unknown'} · ${comment.createdAt || 'unknown time'} · id=${comment.githubId}${comment.inReplyToId ? ` · reply to ${comment.inReplyToId}` : ''}${comment.path ? ` · ${comment.path}:${comment.line ?? ''}` : ''}`);
    lines.push(comment.body ? comment.body : '(no body recorded)');
  }
  lines.push('', `Reply with: dejavu pr reply <comment-id> "…" --yes (preview first without --yes)`);
  return lines.join('\n');
}
