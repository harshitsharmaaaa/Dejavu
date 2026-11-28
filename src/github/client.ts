import { execFile } from 'child_process';
import { promisify } from 'util';
import { GitHubError } from '../core/errors.js';
import { CheckRun, GitHubClient, ListPRsOptions, PullRequest, Review } from './types.js';

const execFileAsync = promisify(execFile);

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

function fullNameFromApiUrl(url: string): string {
  const marker = '/repos/';
  const index = url.indexOf(marker);
  return index === -1 ? url : url.slice(index + marker.length);
}

export class GhCliGitHubClient implements GitHubClient {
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
      const { stdout } = (await execFileAsync('gh', args)) as { stdout: string };
      const records = JSON.parse(stdout) as GhPrRecord[];
      return records.map((record) => this.fromGhPrRecord(record, options.repositoryFullName as string));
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
        const { stdout } = (await execFileAsync('gh', ['api', endpoint])) as { stdout: string };
        items = (JSON.parse(stdout) as { items?: GhSearchIssue[] }).items || [];
      } catch (error) {
        throw new GitHubError('GitHub search failed: ' + String(error));
      }
      if (items.length === 0) break;
      for (const item of items) {
        const fullName = fullNameFromApiUrl(item.repository_url || '');
        const detail = await this.fetchPullDetail(fullName, item.number);
        prs.push(detail ? this.fromSearchAndDetail(item, fullName, detail) : this.fromSearch(item, fullName));
        if (prs.length >= limit) return prs;
      }
    }
    return prs;
  }

  async getPR(number: number, repositoryFullName: string): Promise<PullRequest> {
    const detail = await this.fetchPullDetail(repositoryFullName, number);
    if (!detail) throw new GitHubError('Pull request #' + number + ' not found in ' + repositoryFullName);
    return this.fromDetail(detail, repositoryFullName);
  }

  private async fetchPullDetail(repositoryFullName: string, number: number): Promise<GhPullDetail | null> {
    try {
      const { stdout } = (await execFileAsync('gh', [
        'api', 'repos/' + repositoryFullName + '/pulls/' + number,
      ])) as { stdout: string };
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
