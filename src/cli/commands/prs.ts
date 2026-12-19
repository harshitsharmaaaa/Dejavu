import { Command } from 'commander';
import { withServices, type ServiceContext } from '../../services/context.js';
import { buildAttention } from '../../services/attention.js';
import { classifyFreshness } from '../../services/time.js';
import { detectEnvironment } from '../../core/env/detect.js';
import type { PullRequest, ReviewEvent } from '../../github/types.js';
import { GhCliGitHubClient } from '../../github/client.js';
import { loadConfig } from '../../core/config/config.js';
import { syncPrConversations, type ConversationSyncResult } from '../../github/conversationSync.js';
import { statusLabel } from '../../github/conversations.js';
import {
  buildFollowUps,
  formatConversationDetail,
  formatFollowUpInbox,
  postConversationReply,
  postPrComment,
  relativeLabel,
  resolvePrRef,
  submitPrReview,
} from '../../services/followups.js';

interface PrCommandOptions {
  repo?: string;
  refresh?: boolean;
  full?: boolean;
  limit?: string;
  yes?: boolean;
  event?: string;
  message?: string;
  hours?: string;
  status?: string;
}

function resolveLogin(context: ServiceContext): string | null {
  return detectEnvironment().ghUser ?? context.store.getSyncMetadata('github_user')?.value ?? null;
}

async function refreshConversations(context: ServiceContext, options: { full?: boolean; limit?: string }): Promise<ConversationSyncResult> {
  const env = detectEnvironment();
  if (!env.ghAvailable || !env.ghAuthenticated) {
    throw new Error('GitHub CLI is unavailable or unauthenticated. Run `gh auth login`, then retry.');
  }
  const client = new GhCliGitHubClient();
  const cliLimit = options.limit !== undefined ? Number(options.limit) : NaN;
  const configured = loadConfig().github.conversationLimit;
  const effectiveLimit = Number.isFinite(cliLimit) && cliLimit >= 0
    ? (Math.floor(cliLimit) > 0 ? Math.floor(cliLimit) : undefined)
    : configured > 0 ? configured : undefined;
  const result = await syncPrConversations(client, context.store, {
    login: env.ghUser, limit: effectiveLimit, full: options.full === true,
  });
  console.log(`PR conversation sync: ${result.prsSynced}/${result.prsDiscovered} PR(s), ${result.commentsSynced} comment(s), ${result.threadsSynced} thread(s)${result.full ? ' (full fetch)' : ' (incremental)'}.`);
  if (result.skipped > 0) console.log(`Skipped by privacy controls: ${result.skipped}`);
  for (const error of result.errors) console.log(`Warning: ${String(error)}`);
  if (result.partial) process.exitCode = 1;
  return result;
}

function printPrHelp(): void {
  console.log([
    'Usage:',
    '  dejavu pr <number> [--repo owner/repo]           PR detail, reviews, checks and conversations',
    '  dejavu pr followups [--refresh]                 conversations needing your attention',
    '  dejavu pr conversations [--status <status>]     every tracked conversation',
    '  dejavu pr conversation <PR>                     full conversation thread(s) for a PR',
    '  dejavu pr threads <PR>                          review feedback and thread resolution',
    '  dejavu pr reply <comment-id> "text" [--yes]     reply (preview only without --yes)',
    '  dejavu pr comment <PR> "text" [--yes]           new PR comment (preview only without --yes)',
    '  dejavu pr review <PR> --event approve|request-changes|comment --message "text" [--yes]',
    '  dejavu pr sync [--full]                         fetch PR conversation updates now',
    '  dejavu pr seen|snooze|dismiss <conversation>    local inbox state (snooze: --hours N)',
    '',
    'PR references: #123, owner/repo#123, or a GitHub PR URL. Comment ids are printed by `pr conversation`.',
  ].join('\n'));
}

function requireText(rest: string[], options: PrCommandOptions, usage: string): string {
  const text = (options.message ?? rest.slice(1).join(' ')).trim();
  if (!text) throw new Error(`Missing comment text. ${usage}`);
  return text;
}

function printPreview(title: string, lines: string[], body: string, confirmed: boolean): void {
  console.log(title);
  for (const line of lines) console.log(`  ${line}`);
  console.log('  ---');
  for (const bodyLine of body.split('\n')) console.log(`  ${bodyLine}`);
  console.log('  ---');
  if (!confirmed) console.log('Preview only — nothing was posted. Re-run with --yes to post.');
}

export function registerPrsCommand(program: Command): void {
  program
    .command('prs')
    .description('List pull requests with lifecycle, attention and freshness signals.')
    .option('--all', 'List all pull requests.')
    .option('--open', 'List open pull requests.')
    .option('--merged', 'List merged pull requests.')
    .option('--closed', 'List closed pull requests.')
    .option('--mine', 'Only PRs authored by the authenticated GitHub user (when known).')
    .option('--failed-checks', 'Only PRs with failing checks.')
    .option('--awaiting-review', 'Only PRs awaiting review.')
    .option('--review-requested', 'Only PRs with REVIEW_REQUIRED.')
    .option('--attention', 'Only PRs with an explicit attention signal.')
    .option('--stale', 'Only PRs whose synchronization is stale or unknown.')
    .action(async (options: Record<string, unknown>) => {
      await withServices(async (context) => {
        let state: string | undefined;
        if (options.merged) state = 'merged';
        else if (options.closed) state = 'closed';
        else if (options.open) state = 'open';
        let prs = context.store.listPullRequests(state);

        if (options.mine) {
          const user = detectEnvironment().ghUser;
          if (!user) {
            console.log('Authenticated GitHub user is unknown. Run `gh auth status` and `dejavu sync --github`.');
            return;
          }
          prs = prs.filter((pr) => pr.author?.toLowerCase() === user.toLowerCase());
        }
        if (options.failedChecks) prs = prs.filter((pr) => pr.failedChecks > 0);
        if (options.awaitingReview) prs = prs.filter((pr) => !pr.reviewDecision || pr.reviewDecision === 'REVIEW_REQUIRED');
        if (options.reviewRequested) prs = prs.filter((pr) => pr.reviewDecision === 'REVIEW_REQUIRED');
        if (options.stale) prs = prs.filter((pr) => classifyFreshness(pr.lastSyncAt, context.now).freshness !== 'fresh');
        if (options.attention) {
          const attention = buildAttention(context, { now: context.now });
          const flagged = new Set(attention.items.filter((item) => item.prNumber !== null).map((item) => item.prNumber));
          prs = prs.filter((pr) => flagged.has(pr.number));
        }

        if (prs.length === 0) {
          console.log('No pull requests matched. Run `dejavu sync --github` to synchronize GitHub data.');
          return;
        }
        console.log('NUMBER\tSTATE\tREVIEW\tCHECKS\tFRESHNESS\tTITLE\tREPOSITORY');
        for (const pr of prs.slice(0, 300)) {
          const checks = pr.failedChecks > 0 ? 'failed:' + pr.failedChecks : pr.pendingChecks > 0 ? 'pending:' + pr.pendingChecks : 'ok/unknown';
          console.log([
            '#' + pr.number, pr.state, pr.reviewDecision || 'unknown', checks,
            classifyFreshness(pr.lastSyncAt, context.now).label, pr.title, pr.repositoryFullName,
          ].join('\t'));
        }
      });
    });

  program
    .command('pr')
    .description('PR detail plus conversation follow-ups: followups, conversations, conversation, threads, reply, comment, review, sync.')
    .argument('[target]', 'PR number/reference or a subcommand (followups, conversations, conversation, threads, reply, comment, review, sync, seen, snooze, dismiss).')
    .argument('[rest...]', 'Subcommand arguments (for reply/comment: the message text).')
    .option('--repo <slug>', 'Repository (owner/repo) when the PR number is ambiguous.')
    .option('--refresh', 'Fetch conversation updates before showing follow-ups.')
    .option('--full', 'Force a full conversation fetch (reconciles deletions/edits).')
    .option('--limit <n>', 'Max PRs to sync across participation queries (0 = all; default: github.conversationLimit config).')
    .option('--yes', 'Actually post. Without --yes, replies/comments/reviews are previewed only.')
    .option('--event <event>', 'Review event: approve, request-changes, or comment.')
    .option('--message <text>', 'Comment/review body (alternative to positional text).')
    .option('--hours <hours>', 'Snooze duration in hours (default 24).')
    .option('--status <status>', 'Filter conversations by status (action_required, reply_received, awaiting_response, resolved, stale, needs_review, my_reply_pending).')
    .action(async (target: string | undefined, rest: string[], options: PrCommandOptions) => {
      if (!target) {
        printPrHelp();
        return;
      }
      const subcommands = new Set(['followups', 'conversations', 'conversation', 'threads', 'reply', 'comment', 'review', 'sync', 'seen', 'snooze', 'dismiss']);
      if (!subcommands.has(target) && !/^#?\d+$/.test(target) && !target.includes('#') && !target.includes('/')) {
        console.log(`Unknown pr subcommand "${target}".`);
        printPrHelp();
        process.exitCode = 1;
        return;
      }

      await withServices(async (context) => {
        const login = resolveLogin(context);
        const report = () => buildFollowUps(context, { login, now: context.now });

        if (target === 'followups') {
          if (options.refresh) await refreshConversations(context, { full: options.full, limit: options.limit });
          const current = report();
          if (current.conversations.length === 0 && !options.refresh) {
            console.log('No PR conversations synchronized yet. Run `dejavu pr sync` or `dejavu pr followups --refresh`.');
            return;
          }
          console.log(formatFollowUpInbox(current, { includeResolved: true, now: context.now }));
          return;
        }

        if (target === 'conversations') {
          if (options.refresh) await refreshConversations(context, { full: options.full, limit: options.limit });
          const current = report();
          let items = current.conversations;
          if (options.status) items = items.filter((item) => item.status === options.status);
          if (items.length === 0) {
            console.log('No conversations matched. Run `dejavu pr sync` to fetch PR conversations.');
            return;
          }
          console.log(`PR CONVERSATIONS (${items.length}) — user ${current.login || 'unknown'} · last sync ${current.lastSyncAt || 'never'}`);
          for (const item of items) {
            console.log(`[${statusLabel(item.status)}] ${item.repositoryFullName} #${item.prNumber} — ${item.prTitle}`);
            console.log(`    ${item.reason} · last activity ${relativeLabel(item.latestActivityAt, context.now)} · key ${item.key}`);
          }
          return;
        }

        if (target === 'sync') {
          await refreshConversations(context, { full: options.full, limit: options.limit });
          return;
        }

        if (target === 'conversation') {
          const ref = rest[0];
          if (!ref) throw new Error('Missing PR reference. Usage: dejavu pr conversation <PR>');
          const pr = resolvePrRef(context, ref, options.repo);
          const current = report();
          const items = current.conversations.filter((item) => item.pullRequestId === pr.pullRequestId);
          if (items.length === 0) {
            console.log(`No synchronized conversations for ${pr.repositoryFullName} #${pr.number}. Run \`dejavu pr sync\` first.`);
            return;
          }
          for (const item of items) {
            console.log(formatConversationDetail(item, { now: context.now }));
            console.log('');
            context.store.setConversationSeen(item.key, context.now.toISOString());
          }
          console.log('Conversations marked seen locally; statuses still derive from GitHub activity.');
          return;
        }

        if (target === 'threads') {
          const ref = rest[0];
          if (!ref) throw new Error('Missing PR reference. Usage: dejavu pr threads <PR>');
          const pr = resolvePrRef(context, ref, options.repo);
          const reviews = context.store.listReviews(pr.pullRequestId);
          const threads = context.store.listReviewThreads(pr.pullRequestId);
          const mine = login ? reviews.filter((r) => String(r.author || '').toLowerCase() === login.toLowerCase()) : [];
          console.log(`REVIEW FEEDBACK — ${pr.repositoryFullName} #${pr.number} ${pr.title}`);
          const currentUnresolved = threads.filter((t) => t.isResolved === false && t.isOutdated !== true);
          const outdatedUnresolved = threads.filter((t) => t.isResolved === false && t.isOutdated === true);
          const resolved = threads.filter((t) => t.isResolved === true);
          const unknownResolution = threads.filter((t) => t.isResolved === null);
          console.log(`Reviews: ${reviews.length} total · ${mine.length} by you. Threads: ${currentUnresolved.length} current unresolved · ${outdatedUnresolved.length} outdated unresolved · ${resolved.length} resolved${unknownResolution.length ? ` · ${unknownResolution.length} resolution unknown` : ''} · ${threads.length} synced.`);
          console.log('\nREVIEWS');
          for (const review of reviews) {
            console.log(`  ${review.author || 'unknown'}\t${review.state}\t${review.submitted_at || 'no timestamp'}${login && String(review.author || '').toLowerCase() === login.toLowerCase() ? '\t(you)' : ''}`);
          }
          const printSection = (title: string, list: typeof threads): void => {
            console.log(`\n${title} (${list.length})`);
            if (list.length === 0) console.log('  None.');
            for (const thread of list) {
              console.log(`  ${thread.path || 'unknown path'}${thread.line ? ':' + thread.line : ''} · thread ${thread.id}`);
            }
          };
          if (threads.length === 0) console.log('\nREVIEW THREADS\n  No review threads synchronized. Run `dejavu pr sync` (uses GraphQL thread state when available).');
          printSection('CURRENT UNRESOLVED', currentUnresolved);
          printSection('OUTDATED UNRESOLVED', outdatedUnresolved);
          printSection('RESOLVED', resolved);
          if (unknownResolution.length > 0) printSection('RESOLUTION UNKNOWN', unknownResolution);
          return;
        }

        if (target === 'reply') {
          const commentRef = rest[0];
          if (!commentRef) throw new Error('Missing comment id. Usage: dejavu pr reply <comment-id> "text" [--yes]');
          const comment = context.store.getPrComment(commentRef);
          if (!comment || comment.deleted) throw new Error(`Comment "${commentRef}" was not found in local synchronized data. Run \`dejavu pr sync\` first.`);
          const body = requireText(rest, options, 'Usage: dejavu pr reply <comment-id> "Your response" [--yes]');
          const prRowDb = context.db.prepare(
            `SELECT pr.number, r.full_name AS repository_name FROM pull_requests pr LEFT JOIN repositories r ON r.id = pr.repository_id WHERE pr.id = ?`,
          ).get(comment.pullRequestId) as { number: number; repository_name: string } | undefined;
          if (!prRowDb) throw new Error('The pull request for this comment is not present locally.');
          const pr = resolvePrRef(context, `${String(prRowDb.repository_name)}#${prRowDb.number}`, undefined);
          printPreview('REPLY PREVIEW', [
            `${pr.repositoryFullName} #${pr.number} — ${pr.title}`,
            comment.kind === 'review_comment'
              ? `Replying in-thread to @${comment.author || 'unknown'} (comment ${comment.githubId})${comment.path ? ` on ${comment.path}${comment.line ? ':' + comment.line : ''}` : ''}.`
              : `GitHub issue comments have no threaded reply; this posts a new PR comment in response to @${comment.author || 'unknown'} (comment ${comment.githubId}).`,
          ], body, options.yes === true);
          if (!options.yes) return;
          const client = new GhCliGitHubClient();
          const { conversationKey } = await postConversationReply(context, client, comment, body);
          const updated = report().conversations.find((item) => item.key === conversationKey);
          console.log(`Posted. Conversation status now: ${updated ? `${statusLabel(updated.status)} — ${updated.reason}` : 'updated (resync to classify)'}.`);
          return;
        }

        if (target === 'comment') {
          const ref = rest[0];
          if (!ref) throw new Error('Missing PR reference. Usage: dejavu pr comment <PR> "text" [--yes]');
          const pr = resolvePrRef(context, ref, options.repo);
          const body = requireText(rest, options, 'Usage: dejavu pr comment <PR> "Your comment" [--yes]');
          printPreview('COMMENT PREVIEW', [`${pr.repositoryFullName} #${pr.number} — ${pr.title}`], body, options.yes === true);
          if (!options.yes) return;
          const client = new GhCliGitHubClient();
          const { conversationKey } = await postPrComment(context, client, pr, body);
          const updated = report().conversations.find((item) => item.key === conversationKey);
          console.log(`Posted. Conversation status now: ${updated ? `${statusLabel(updated.status)} — ${updated.reason}` : 'updated (resync to classify)'}.`);
          return;
        }

        if (target === 'review') {
          const ref = rest[0];
          if (!ref) throw new Error('Missing PR reference. Usage: dejavu pr review <PR> --event <event> --message "text" [--yes]');
          const pr = resolvePrRef(context, ref, options.repo);
          const eventMap: Record<string, ReviewEvent> = {
            approve: 'APPROVE', approved: 'APPROVE',
            'request-changes': 'REQUEST_CHANGES', 'request_changes': 'REQUEST_CHANGES', changes: 'REQUEST_CHANGES',
            comment: 'COMMENT',
          };
          const event = eventMap[(options.event || '').toLowerCase()];
          if (!event) throw new Error('Missing or invalid --event. Use approve, request-changes, or comment.');
          const body = requireText(rest, options, 'Usage: dejavu pr review <PR> --event approve --message "text" [--yes]');
          printPreview('REVIEW PREVIEW', [`${pr.repositoryFullName} #${pr.number} — ${pr.title}`, `Event: ${event}`], body, options.yes === true);
          if (!options.yes) return;
          const client = new GhCliGitHubClient();
          const { conversationKey } = await submitPrReview(context, client, pr, event, body);
          const updated = report().conversations.find((item) => item.key === conversationKey);
          console.log(`Review submitted. Conversation status now: ${updated ? `${statusLabel(updated.status)} — ${updated.reason}` : 'updated (resync to classify)'}.`);
          return;
        }

        if (target === 'seen' || target === 'snooze' || target === 'dismiss') {
          const keyOrRef = rest[0];
          if (!keyOrRef) throw new Error(`Missing conversation. Usage: dejavu pr ${target} <conversation-key-or-PR>`);
          const current = report();
          const direct = current.conversations.find((item) => item.key === keyOrRef);
          let key: string;
          if (direct) {
            key = direct.key;
          } else {
            const pr = resolvePrRef(context, keyOrRef, options.repo);
            key = `${pr.pullRequestId}:issue`;
          }
          if (target === 'seen') context.store.setConversationSeen(key, context.now.toISOString());
          else if (target === 'dismiss') context.store.dismissConversation(key);
          else {
            const hours = Math.max(1, Math.min(24 * 30, Number(options.hours || '24') || 24));
            context.store.snoozeConversation(key, new Date(context.now.getTime() + hours * 3_600_000).toISOString());
            console.log(`Snoozed ${key} for ${hours} hour(s) (local state only).`);
            return;
          }
          console.log(`${target === 'seen' ? 'Marked seen' : 'Dismissed'} ${key} (local state only; GitHub is unchanged).`);
          return;
        }

        // Legacy detail: `dejavu pr <number-or-reference>`
        const pr = resolvePrRef(context, target, options.repo);
        const prRow = context.store.listPullRequests().find((candidate) => candidate.number === pr.number && candidate.repositoryFullName.toLowerCase() === pr.repositoryFullName.toLowerCase()) as PullRequest | undefined;
        if (!prRow) throw new Error(`Pull request ${target} was not found in local data. Run \`dejavu sync --github\`.`);
        const reviews = context.store.listReviews(pr.pullRequestId);
        const checks = context.store.listCheckRuns(pr.pullRequestId);
        console.log('PULL REQUEST #' + prRow.number + '  ' + prRow.title);
        console.log('Repository: ' + prRow.repositoryFullName);
        console.log('State: ' + prRow.state);
        console.log('Review decision: ' + (prRow.reviewDecision || 'unknown'));
        console.log('Checks: ' + (prRow.failedChecks > 0 ? prRow.failedChecks + ' failed' : 'no failures recorded') + ', ' + prRow.pendingChecks + ' pending');
        console.log('Source branch: ' + (prRow.sourceBranch || 'unknown'));
        console.log('Target branch: ' + (prRow.targetBranch || 'unknown'));
        console.log('Created: ' + (prRow.createdAt || 'unknown'));
        console.log('Updated: ' + (prRow.updatedAt || 'unknown'));
        console.log('Merged: ' + (prRow.mergedAt || 'no'));
        console.log('Closed: ' + (prRow.closedAt || 'no'));
        console.log('URL: ' + (prRow.url || 'unknown'));
        console.log('Last sync: ' + classifyFreshness(prRow.lastSyncAt).label);
        console.log('\nREVIEWS (' + reviews.length + ')');
        for (const review of reviews) {
          console.log(`  ${review.author || 'unknown'}\t${review.state}\t${review.submitted_at || 'no timestamp'}`);
        }
        console.log('\nCHECK RUNS (' + checks.length + ')');
        for (const check of checks) {
          console.log(`  ${check.name || 'unnamed'}\t${check.status || 'unknown'}/${check.conclusion || 'unknown'}\tsha ${check.commit_sha || 'not recorded'}\t${check.url || 'no URL'}`);
        }
        const conversations = report().conversations.filter((item) => item.pullRequestId === pr.pullRequestId);
        console.log('\nCONVERSATIONS (' + conversations.length + ')');
        if (conversations.length === 0) {
          console.log('  None synchronized. Run `dejavu pr sync` to fetch comments and review threads.');
        }
        for (const item of conversations) {
          console.log(`  [${statusLabel(item.status)}] ${item.kind === 'thread' ? 'review thread' : 'discussion'} — ${item.reason}`);
          console.log(`      last activity ${relativeLabel(item.latestActivityAt, context.now)} · open with \`dejavu pr conversation ${pr.repositoryFullName}#${pr.number}\``);
        }
      });
    });
}
