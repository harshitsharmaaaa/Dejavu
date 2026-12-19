import { execFile } from 'child_process';
import { promisify } from 'util';
import { GitHubError } from '../core/errors.js';
import { CheckRun, GitHubClient, ListPRsOptions, PrComment, PullRequest, Review, ReviewEvent, ReviewThread } from './types.js';
import { redactSecrets } from '../core/secrets/redaction.js';

const execFileAsync = promisify(execFile);

// Bounded output and duration for hosted-machine safety. GitHub search
// responses for large accounts can exceed Node's 1 MB default buffer.
const GH_OPTIONS = { maxBuffer: 32 * 1024 * 1024, timeout: 30_000, windowsHide: true } as const;
type GhExec = (args: string[]) => Promise<{ stdout: string; stderr: string }>;
const ghExec: GhExec = (args) =>
  execFileAsync('gh', args, GH_OPTIONS) as Promise<{ stdout: string; stderr: string }>;

interface GhPrRecord {
  number: number;
  title: string;
  state: string;
  author: string | null;
  headRefName: string | null;
  baseRefName: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  closedAt: string | null;
  mergedAt: string | null;
  reviewDecision: string | null;
  url: string | null;
}

interface GhSearchIssue {
  number: number;
  title: string;
  state: string;
  pull_request?: { url: string; merged_at?: string | null };
  repository_url: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  user?: { login: string };
}

interface GhPullDetail {
  number: number;
  title: string;
  state: string;
  merged_at: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string;
  html_url: string;
  head?: { ref: string; sha: string };
  base?: { ref: string };
  user?: { login: string };
}

interface GhApiComment {
  id: number;
  user?: { login: string };
  body?: string | null;
  created_at: string | null;
  updated_at: string | null;
  html_url?: string | null;
  in_reply_to_id?: number | null;
  pull_request_review_id?: number | null;
  path?: string | null;
  line?: number | null;
  original_line?: number | null;
  commit_id?: string | null;
}

const REVIEW_THREADS_QUERY = `query($owner:String!,$name:String!,$number:Int!,$after:String){
  repository(owner:$owner,name:$name){
    pullRequest(number:$number){
      reviewThreads(first:100,after:$after){
        pageInfo{ hasNextPage endCursor }
        nodes{ id isResolved isOutdated path line
          comments(first:100){ nodes{ databaseId } } }
      }
    }
  }
}`;

function fullNameFromApiUrl(url: string): string {
  const marker = '/repos/';
  const index = url.indexOf(marker);
  return index === -1 ? url : url.slice(index + marker.length);
}

async function retryWithBackoff<T>(fn: () => Promise<T>, maxRetries = 2, baseDelayMs = 150): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error) {
      attempt++;
      const msg = String(error).toLowerCase();
      const isRateLimit = msg.includes('rate limit') || msg.includes('403');
      const isTransient = msg.includes('timeout') || msg.includes('connection') || msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('unexpected end of json');

      if (attempt > maxRetries || (!isRateLimit && !isTransient)) {
        throw error;
      }
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export class GhCliGitHubClient implements GitHubClient {
  constructor(private readonly runGh: GhExec = ghExec) {}

  async listPRs(options: ListPRsOptions): Promise<PullRequest[]> {
    const state = options.state || 'open';
    const limit = options.limit || 50;
    if (!options.repositoryFullName) {
      return this.listPRsAcrossRepositories(state, limit);
    }
    const args = [
      'pr', 'list', '--repo', options.repositoryFullName, '--state', state,
      '--limit', String(limit), '--json',
      'number,title,state,author,headRefName,baseRefName,createdAt,updatedAt,closedAt,mergedAt,reviewDecision,url',
    ];
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh(args)) as { stdout: string; stderr: string },
      );
      const records = JSON.parse(stdout) as GhPrRecord[];
      const prs = records.map((record) => this.fromGhPrRecord(record, options.repositoryFullName as string));

      // Enrich with reviews and checks
      for (const pr of prs) {
        await this.enrichPR(pr, options.repositoryFullName);
      }
      return prs;
    } catch (error) {
      throw new GitHubError('Failed to list pull requests via GitHub CLI: ' + String(error));
    }
  }

  async listPRsAcrossRepositories(state: 'open' | 'closed' | 'merged' | 'all' = 'all', limit = 100): Promise<PullRequest[]> {
    const stateFilter = state === 'open' ? ' is:open' : state === 'closed' ? ' is:closed' : state === 'merged' ? ' is:merged' : '';
    const query = 'is:pr author:@me' + stateFilter;
    const prs: PullRequest[] = [];
    const pages = Math.max(1, Math.ceil(limit / 100));

    for (let page = 1; page <= pages; page += 1) {
      const endpoint = 'search/issues?q=' + encodeURIComponent(query) + '&per_page=100&page=' + page;
      let items: GhSearchIssue[];
      try {
        const { stdout } = await retryWithBackoff(async () =>
          (await this.runGh(['api', endpoint])) as { stdout: string; stderr: string },
        );
        items = (JSON.parse(stdout) as { items?: GhSearchIssue[] }).items || [];
      } catch (error) {
        throw new GitHubError('GitHub search failed: ' + String(error));
      }
      if (items.length === 0) break;

      for (const item of items) {
        const fullName = fullNameFromApiUrl(item.repository_url || '');
        const detail = await this.fetchPullDetail(fullName, item.number);
        const pr = detail ? this.fromSearchAndDetail(item, fullName, detail) : this.fromSearch(item, fullName);

        // Do NOT enrich here. syncGitHub performs review/check retrieval and
        // persistence; duplicating it during discovery doubled API calls,
        // slowed sync and increased rate-limit risk.
        prs.push(pr);

        if (prs.length >= limit) return prs;
      }
    }
    return prs;
  }

  async getPR(number: number, repositoryFullName: string): Promise<PullRequest> {
    const detail = await this.fetchPullDetail(repositoryFullName, number);
    if (!detail) throw new GitHubError('Pull request #' + number + ' not found in ' + repositoryFullName);
    const pr = this.fromDetail(detail, repositoryFullName);
    await this.enrichPR(pr, repositoryFullName, detail.head?.sha);
    return pr;
  }

  async getReviews(number: number, repositoryFullName: string): Promise<Review[]> {
    const pullRequestId = repositoryFullName + ':' + number;
    try {
      // Parse inside the retry: a truncated gh response (observed live on a
      // large PR) is transient and must not fail the whole fetch unretried.
      const items = await retryWithBackoff(async () => {
        const { stdout } = (await this.runGh([
          'api', 'repos/' + repositoryFullName + '/pulls/' + number + '/reviews',
        ])) as { stdout: string; stderr: string };
        return JSON.parse(stdout) as Array<{
          id: number;
          user?: { login: string };
          state: string;
          submitted_at: string | null;
          commit_id?: string | null;
          body?: string | null;
        }>;
      });
      return items.map((item) => ({
        id: String(item.id),
        pullRequestId,
        author: item.user?.login || null,
        state: item.state,
        submittedAt: item.submitted_at,
        commitSha: item.commit_id || null,
        body: item.body || null,
        url: null,
      }));
    } catch (error) {
      throw new GitHubError(`Failed to fetch reviews for PR #${number} in ${repositoryFullName}: ${String(error)}`);
    }
  }

  async getCheckRuns(number: number, repositoryFullName: string, headSha?: string | null): Promise<CheckRun[]> {
    const pullRequestId = repositoryFullName + ':' + number;
    const checks: CheckRun[] = [];
    let checksCommandSucceeded = false;
    let checksCommandError: unknown;

    // Method 1: Try gh pr checks which handles both GitHub Actions check runs and legacy commit statuses
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh([
          'pr', 'checks', String(number), '--repo', repositoryFullName, '--json', 'name,state,bucket,startedAt,completedAt,link',
        ])) as { stdout: string; stderr: string },
      );
      const parsed = JSON.parse(stdout) as Array<{
        name: string;
        state: string;
        bucket: string;
        startedAt?: string | null;
        completedAt?: string | null;
        link?: string | null;
      }>;
      for (const item of parsed) {
        let status = 'completed';
        let conclusion: string | null = 'success';
        const bucket = (item.bucket || '').toLowerCase();
        const state = (item.state || '').toLowerCase();

        if (bucket === 'fail' || state === 'failure' || state === 'error') {
          conclusion = 'failure';
        } else if (bucket === 'pending' || state === 'pending' || state === 'in_progress') {
          status = 'in_progress';
          conclusion = null;
        } else if (state === 'cancelled') {
          conclusion = 'cancelled';
        } else if (state === 'skipped') {
          conclusion = 'skipped';
        } else if (bucket === 'pass' || state === 'success') {
          conclusion = 'success';
        }

        checks.push({
          id: pullRequestId + ':' + item.name,
          pullRequestId,
          name: item.name,
          status,
          conclusion,
          startedAt: item.startedAt || null,
          completedAt: item.completedAt || null,
          url: item.link || null,
          commitSha: headSha || null,
        });
      }
      checksCommandSucceeded = true;
      if (checks.length > 0) return checks;
    } catch (error) {
      // Fallback to API check-runs if gh pr checks failed
      checksCommandError = error;
    }

    // Method 2: If headSha is provided, call commit check-runs API
    if (headSha) {
      try {
        const { stdout } = await retryWithBackoff(async () =>
          (await this.runGh([
            'api', 'repos/' + repositoryFullName + '/commits/' + headSha + '/check-runs',
          ])) as { stdout: string; stderr: string },
        );
        const parsed = JSON.parse(stdout) as {
          check_runs?: Array<{
            id: number;
            name: string;
            status: string;
            conclusion: string | null;
            started_at: string | null;
            completed_at: string | null;
            html_url?: string | null;
          }>;
        };
        if (!Array.isArray(parsed.check_runs)) {
          throw new Error('GitHub API response did not contain a check_runs array.');
        }
        for (const run of parsed.check_runs) {
          checks.push({
            id: String(run.id),
            pullRequestId,
            name: run.name,
            status: run.status,
            conclusion: run.conclusion,
            startedAt: run.started_at,
            completedAt: run.completed_at,
            url: run.html_url || null,
            commitSha: headSha || null,
          });
        }
        return checks;
      } catch (error) {
        const primaryResult = checksCommandSucceeded
          ? 'gh pr checks returned no check runs'
          : String(checksCommandError);
        throw new GitHubError(
          `Failed to fetch check runs for PR #${number} in ${repositoryFullName}: ${primaryResult}; `
          + `check-runs API fallback failed: ${String(error)}`,
        );
      }
    }

    if (checksCommandSucceeded) return checks;
    throw new GitHubError(
      `Failed to fetch check runs for PR #${number} in ${repositoryFullName}: ${String(checksCommandError)}`,
    );
  }

  async getAuthenticatedUser(): Promise<string | null> {
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh(['api', 'user'])) as { stdout: string; stderr: string },
      );
      const parsed = JSON.parse(stdout) as { login?: string };
      return parsed.login || null;
    } catch (error) {
      throw new GitHubError('Failed to resolve the authenticated GitHub user: ' + String(error));
    }
  }

  async discoverConversationPRs(login: string, limit = 0): Promise<PullRequest[]> {
    // Comprehensive paginated discovery across all participation queries.
    // `limit <= 0` means "all matching PRs" (bounded only by per-query page
    // safety caps); a positive limit caps the merged unique set, with
    // participatory queries first so they keep priority under the cap.
    // Search items are deduplicated BEFORE per-PR detail fetches.
    const cap = limit > 0 ? limit : Number.POSITIVE_INFINITY;
    const queries = [
      'is:pr commenter:@me',
      'is:pr reviewed-by:@me',
      'is:pr mentions:@me',
      'is:pr author:@me',
    ];
    const unique = new Map<string, { item: GhSearchIssue; fullName: string }>();
    for (const query of queries) {
      if (unique.size >= cap) break;
      const items = await this.searchIssueItems(query, cap);
      for (const item of items) {
        const fullName = fullNameFromApiUrl(item.repository_url || '');
        const key = fullName.toLowerCase() + ':' + item.number;
        if (!unique.has(key)) unique.set(key, { item, fullName });
        if (unique.size >= cap) break;
      }
    }
    void login;
    const prs: PullRequest[] = [];
    for (const { item, fullName } of unique.values()) {
      // Open PRs need no detail call for conversation sync: the search item
      // already carries repo/number/title/state/author/updated_at/url.
      // Closed items still fetch detail to distinguish merged from closed.
      if (item.state === 'open') {
        prs.push(this.fromSearch(item, fullName));
        continue;
      }
      const detail = await this.fetchPullDetail(fullName, item.number);
      prs.push(detail ? this.fromSearchAndDetail(item, fullName, detail) : this.fromSearch(item, fullName));
    }
    return prs;
  }

  async getIssueComments(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]> {
    const base = 'repos/' + repositoryFullName + '/issues/' + number + '/comments';
    const items = await this.paginateApi(base, since);
    const pullRequestId = repositoryFullName + ':' + number;
    return items.map((item) => this.fromApiComment(item, pullRequestId, 'issue_comment', repositoryFullName));
  }

  async getReviewComments(number: number, repositoryFullName: string, since?: string | null): Promise<PrComment[]> {
    const base = 'repos/' + repositoryFullName + '/pulls/' + number + '/comments';
    const items = await this.paginateApi(base, since);
    const pullRequestId = repositoryFullName + ':' + number;
    return items.map((item) => this.fromApiComment(item, pullRequestId, 'review_comment', repositoryFullName));
  }

  async getReviewThreads(number: number, repositoryFullName: string): Promise<ReviewThread[]> {
    const slug = repositoryFullName.split('/');
    const owner = slug[0] || '';
    const name = slug.slice(1).join('/') || '';
    const pullRequestId = repositoryFullName + ':' + number;
    const threads: ReviewThread[] = [];
    let after: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const args = [
        'api', 'graphql',
        '-f', 'query=' + REVIEW_THREADS_QUERY,
        '-F', 'owner=' + owner,
        '-F', 'name=' + name,
        '-F', 'number=' + String(number),
      ];
      if (after) args.push('-F', 'after=' + after);
      let parsed: {
        data?: { repository?: { pullRequest?: { reviewThreads?: {
          pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
          nodes?: Array<{
            id: string; isResolved?: boolean | null; isOutdated?: boolean | null;
            path?: string | null; line?: number | null;
            comments?: { nodes?: Array<{ databaseId?: number | null }> };
          }>;
        } } } };
        errors?: Array<{ message?: string }>;
      };
      try {
        const { stdout } = await retryWithBackoff(async () =>
          (await this.runGh(args)) as { stdout: string; stderr: string },
        );
        parsed = JSON.parse(stdout);
      } catch (error) {
        throw new GitHubError(`Failed to fetch review threads for PR #${number} in ${repositoryFullName}: ${String(error)}`);
      }
      if (parsed.errors && parsed.errors.length > 0) {
        throw new GitHubError(`Failed to fetch review threads for PR #${number} in ${repositoryFullName}: ${parsed.errors.map((e) => e.message || 'unknown GraphQL error').join('; ')}`);
      }
      const connection = parsed.data?.repository?.pullRequest?.reviewThreads;
      const nodes = connection?.nodes || [];
      for (const node of nodes) {
        threads.push({
          id: 'prt:' + repositoryFullName + ':' + number + ':' + node.id,
          pullRequestId,
          githubId: node.id,
          isResolved: node.isResolved ?? null,
          isOutdated: node.isOutdated ?? null,
          path: node.path || null,
          line: node.line ?? null,
          commentGithubIds: (node.comments?.nodes || [])
            .map((c) => (c.databaseId === null || c.databaseId === undefined ? '' : String(c.databaseId)))
            .filter(Boolean),
        });
      }
      if (!connection?.pageInfo?.hasNextPage || !connection.pageInfo.endCursor) break;
      after = connection.pageInfo.endCursor;
    }
    return threads;
  }

  async postIssueComment(repositoryFullName: string, number: number, body: string): Promise<PrComment> {
    const endpoint = 'repos/' + repositoryFullName + '/issues/' + number + '/comments';
    const item = await this.postApiComment(endpoint, body, repositoryFullName, number);
    return this.fromApiComment(item, repositoryFullName + ':' + number, 'issue_comment', repositoryFullName);
  }

  async postReviewCommentReply(repositoryFullName: string, number: number, inReplyToGithubId: string, body: string): Promise<PrComment> {
    const endpoint = 'repos/' + repositoryFullName + '/pulls/' + number + '/comments';
    const inReplyTo = Number(inReplyToGithubId);
    if (!Number.isFinite(inReplyTo)) {
      throw new GitHubError('Invalid in-reply-to comment id: ' + inReplyToGithubId);
    }
    const item = await this.postApiComment(endpoint, body, repositoryFullName, number, ['-F', 'in_reply_to=' + String(inReplyTo)]);
    return this.fromApiComment(item, repositoryFullName + ':' + number, 'review_comment', repositoryFullName);
  }

  async submitReview(repositoryFullName: string, number: number, event: ReviewEvent, body: string): Promise<Review> {
    const endpoint = 'repos/' + repositoryFullName + '/pulls/' + number + '/reviews';
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh(['api', endpoint, '-X', 'POST', '-f', 'event=' + event, '-f', 'body=' + body])) as { stdout: string; stderr: string },
      );
      const item = JSON.parse(stdout) as {
        id: number; user?: { login: string }; state: string; submitted_at: string | null;
        commit_id?: string | null; body?: string | null; html_url?: string | null;
      };
      return {
        id: String(item.id),
        pullRequestId: repositoryFullName + ':' + number,
        author: item.user?.login || null,
        state: item.state,
        submittedAt: item.submitted_at,
        commitSha: item.commit_id || null,
        body: item.body ? redactSecrets(item.body) : item.body || null,
        url: item.html_url || null,
      };
    } catch (error) {
      throw new GitHubError(`Failed to submit review for PR #${number} in ${repositoryFullName}: ${String(error)}`);
    }
  }

  private async postApiComment(endpoint: string, body: string, repositoryFullName: string, number: number, extra: string[] = []): Promise<GhApiComment> {
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh(['api', endpoint, '-X', 'POST', '-f', 'body=' + body, ...extra])) as { stdout: string; stderr: string },
      );
      void repositoryFullName; void number;
      return JSON.parse(stdout) as GhApiComment;
    } catch (error) {
      throw new GitHubError(`Failed to post comment on ${endpoint}: ${String(error)}`);
    }
  }

  private async paginateApi(base: string, since?: string | null): Promise<GhApiComment[]> {
    const collected: GhApiComment[] = [];
    const seen = new Set<number>();
    for (let page = 1; page <= 20; page += 1) {
      let endpoint = base + '?per_page=100&page=' + page;
      if (since) endpoint += '&since=' + encodeURIComponent(since);
      let items: GhApiComment[];
      try {
        items = await retryWithBackoff(async () => {
          const { stdout } = (await this.runGh(['api', endpoint])) as { stdout: string; stderr: string };
          const parsed = JSON.parse(stdout) as unknown;
          return Array.isArray(parsed) ? (parsed as GhApiComment[]) : [];
        });
      } catch (error) {
        throw new GitHubError(`Failed to fetch comments from ${base}: ${String(error)}`);
      }
      for (const item of items) {
        if (!seen.has(item.id)) { seen.add(item.id); collected.push(item); }
      }
      if (items.length < 100) break;
    }
    return collected;
  }

  private async searchIssueItems(query: string, limit: number): Promise<GhSearchIssue[]> {
    const collected: GhSearchIssue[] = [];
    // Hard safety bound: at most 20 pages (2,000 items) per query even when
    // unlimited. Finite limits keep the previous page math.
    const pages = Number.isFinite(limit) ? Math.max(1, Math.min(20, Math.ceil(limit / 100))) : 20;
    for (let page = 1; page <= pages; page += 1) {
      const endpoint = 'search/issues?q=' + encodeURIComponent(query) + '&per_page=100&page=' + page;
      let items: GhSearchIssue[];
      try {
        items = await retryWithBackoff(async () => {
          const { stdout } = (await this.runGh(['api', endpoint])) as { stdout: string; stderr: string };
          return ((JSON.parse(stdout) as { items?: GhSearchIssue[] }).items || []) as GhSearchIssue[];
        });
      } catch (error) {
        throw new GitHubError('GitHub search failed: ' + String(error));
      }
      if (items.length === 0) break;
      collected.push(...items);
      if (collected.length >= limit) break;
    }
    return collected;
  }

  private fromApiComment(item: GhApiComment, pullRequestId: string, kind: PrComment['kind'], repositoryFullName: string): PrComment {
    return {
      id: 'ghc:' + repositoryFullName + ':' + item.id,
      githubId: String(item.id),
      pullRequestId,
      kind,
      author: item.user?.login || null,
      body: item.body ? redactSecrets(item.body) : item.body || null,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      url: item.html_url || null,
      inReplyToId: item.in_reply_to_id === null || item.in_reply_to_id === undefined ? null : String(item.in_reply_to_id),
      reviewId: item.pull_request_review_id === null || item.pull_request_review_id === undefined ? null : String(item.pull_request_review_id),
      threadId: null,
      path: item.path || null,
      line: item.line ?? item.original_line ?? null,
      commitId: item.commit_id || null,
    };
  }

  private async enrichPR(pr: PullRequest, repositoryFullName: string, headSha?: string | null): Promise<void> {
    try {
      const [reviews, checkRuns] = await Promise.all([
        this.getReviews(pr.number, repositoryFullName),
        this.getCheckRuns(pr.number, repositoryFullName, headSha || pr.headSha),
      ]);

      let failed = 0;
      let pending = 0;
      for (const check of checkRuns) {
        const conc = (check.conclusion || '').toLowerCase();
        const stat = (check.status || '').toLowerCase();
        if (['failure', 'cancelled', 'timed_out', 'action_required'].includes(conc)) {
          failed++;
        } else if (['queued', 'in_progress'].includes(stat) || (!check.conclusion && stat !== 'completed')) {
          pending++;
        }
      }
      pr.failedChecks = failed;
      pr.pendingChecks = pending;

      if (!pr.reviewDecision && reviews.length > 0) {
        // Derive review decision from latest reviews
        const latestByAuthor = new Map<string, string>();
        for (const r of reviews) {
          if (r.author && r.state && r.state !== 'COMMENTED') {
            latestByAuthor.set(r.author, r.state.toUpperCase());
          }
        }
        let hasChangesRequested = false;
        let hasApproval = false;
        for (const state of latestByAuthor.values()) {
          if (state === 'CHANGES_REQUESTED') hasChangesRequested = true;
          if (state === 'APPROVED') hasApproval = true;
        }
        if (hasChangesRequested) {
          pr.reviewDecision = 'CHANGES_REQUESTED';
        } else if (hasApproval) {
          pr.reviewDecision = 'APPROVED';
        } else if (pr.state === 'open') {
          pr.reviewDecision = 'REVIEW_REQUIRED';
        }
      }
    } catch (error) {
      throw new GitHubError(`Failed to enrich PR #${pr.number} in ${repositoryFullName}: ${String(error)}`);
    }
  }

  private async fetchPullDetail(repositoryFullName: string, number: number): Promise<GhPullDetail | null> {
    try {
      const { stdout } = await retryWithBackoff(async () =>
        (await this.runGh([
          'api', 'repos/' + repositoryFullName + '/pulls/' + number,
        ])) as { stdout: string; stderr: string },
      );
      return JSON.parse(stdout) as GhPullDetail;
    } catch {
      return null;
    }
  }

  private fromGhPrRecord(record: GhPrRecord, repositoryFullName: string): PullRequest {
    const stateLower = (record.state || '').toLowerCase();
    return {
      repositoryId: repositoryFullName,
      repositoryFullName,
      number: record.number,
      title: record.title,
      state: stateLower === 'merged' ? 'merged' : stateLower === 'closed' ? 'closed' : 'open',
      author: record.author,
      sourceBranch: record.headRefName,
      targetBranch: record.baseRefName,
      url: record.url,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      mergedAt: record.mergedAt,
      closedAt: record.closedAt,
      reviewDecision: record.reviewDecision,
      failedChecks: 0,
      pendingChecks: 0,
    };
  }

  private fromSearch(item: GhSearchIssue, fullName: string): PullRequest {
    return {
      repositoryId: fullName,
      repositoryFullName: fullName,
      number: item.number,
      title: item.title,
      state: (item.state === 'closed' ? 'closed' : 'open') as PullRequest['state'],
      author: item.user?.login || null,
      sourceBranch: null,
      targetBranch: null,
      url: item.html_url,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      mergedAt: null,
      closedAt: item.closed_at,
      reviewDecision: null,
      failedChecks: 0,
      pendingChecks: 0,
    };
  }

  private fromSearchAndDetail(item: GhSearchIssue, fullName: string, detail: GhPullDetail): PullRequest {
    const base = this.fromSearch(item, fullName);
    return {
      ...base,
      state: detail.merged_at ? 'merged' : detail.state === 'closed' ? 'closed' : 'open',
      mergedAt: detail.merged_at,
      closedAt: detail.closed_at,
      sourceBranch: detail.head?.ref || null,
      targetBranch: detail.base?.ref || null,
      headSha: detail.head?.sha || null,
      author: detail.user?.login || base.author,
      url: detail.html_url || base.url,
    };
  }

  private fromDetail(detail: GhPullDetail, fullName: string): PullRequest {
    return {
      repositoryId: fullName,
      repositoryFullName: fullName,
      number: detail.number,
      title: detail.title,
      state: detail.merged_at ? 'merged' : detail.state === 'closed' ? 'closed' : 'open',
      author: detail.user?.login || null,
      sourceBranch: detail.head?.ref || null,
      targetBranch: detail.base?.ref || null,
      headSha: detail.head?.sha || null,
      url: detail.html_url,
      createdAt: detail.created_at,
      updatedAt: detail.updated_at,
      mergedAt: detail.merged_at,
      closedAt: detail.closed_at,
      reviewDecision: null,
      failedChecks: 0,
      pendingChecks: 0,
    };
  }
}
