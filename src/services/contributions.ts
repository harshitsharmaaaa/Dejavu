/**
 * Contribution intelligence. Definitions are explicit and GitHub activity is
 * reported separately from local Git activity. PR count is not presented as a
 * universal productivity metric.
 */

import type { ServiceContext } from './context.js';

export interface ContributionDefinition {
  metric: string;
  definition: string;
  source: 'github' | 'local-git';
}

export const CONTRIBUTION_DEFINITIONS: readonly ContributionDefinition[] = [
  { metric: 'PRs opened', definition: 'Pull requests whose created_at timestamp falls inside the selected period (GitHub observed).', source: 'github' },
  { metric: 'PRs merged', definition: 'Pull requests whose merged_at timestamp falls inside the selected period (GitHub observed).', source: 'github' },
  { metric: 'PRs closed', definition: 'Pull requests whose closed_at timestamp falls inside the selected period and which were not merged.', source: 'github' },
  { metric: 'Reviews submitted', definition: 'Review rows whose submitted_at timestamp falls inside the selected period.', source: 'github' },
  { metric: 'Review comments', definition: 'Reviews with a persisted comment body in the period; unavailable when the API response did not include a body.', source: 'github' },
  { metric: 'Commits', definition: 'Locally indexed commits whose committed_at falls inside the period. Not equivalent to GitHub contributions.', source: 'local-git' },
  { metric: 'Repositories', definition: 'Distinct repositories appearing in PRs, reviews or local commits in the period.', source: 'github' },
];

export interface ContributionBucket {
  key: string;
  label: string;
  prsOpened: number;
  prsMerged: number;
  reviews: number;
  commits: number;
  total: number;
}

export interface ContributionsReport {
  from: string;
  to: string;
  year: number | null;
  weekly: boolean;
  overview: {
    prsOpened: number; prsMerged: number; prsClosed: number;
    reviews: number; reviewComments: number | null; commits: number; repositories: number;
  };
  byRepository: Array<{ repository: string; prsOpened: number; prsMerged: number; reviews: number; commits: number }>;
  timeline: ContributionBucket[];
  heatmap: Array<{ date: string; count: number }>;
  definitions: readonly ContributionDefinition[];
  notes: string[];
}

function count(context: ServiceContext, sql: string, params: unknown[]): number {
  const row = context.db.prepare(sql).get(...params) as { total: number } | undefined;
  return Number(row?.total || 0);
}

export function buildContributions(context: ServiceContext, options: {
  year?: number; from?: string; to?: string; weekly?: boolean; repo?: string; now?: Date;
} = {}): ContributionsReport {
  const now = options.now || context.now;
  const year = options.year ?? null;
  const from = options.from || (year ? `${year}-01-01T00:00:00.000Z` : new Date(now.getTime() - 365 * 86_400_000).toISOString());
  const to = options.to || (year ? `${year}-12-31T23:59:59.999Z` : now.toISOString());
  const repoFilter = options.repo || null;

  const repoClause = repoFilter
    ? ' AND LOWER(r.full_name) LIKE ?'
    : '';
  const repoParam = repoFilter ? ['%' + repoFilter.toLowerCase() + '%'] : [];

  const prsOpened = count(context,
    `SELECT COUNT(*) AS total FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE p.created_at >= ? AND p.created_at <= ?${repoClause}`, [from, to, ...repoParam]);
  const prsMerged = count(context,
    `SELECT COUNT(*) AS total FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE p.merged_at >= ? AND p.merged_at <= ?${repoClause}`, [from, to, ...repoParam]);
  const prsClosed = count(context,
    `SELECT COUNT(*) AS total FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE p.closed_at >= ? AND p.closed_at <= ? AND p.merged_at IS NULL${repoClause}`, [from, to, ...repoParam]);
  const reviews = count(context,
    `SELECT COUNT(*) AS total FROM reviews rv JOIN pull_requests p ON p.id = rv.pull_request_id
      LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE rv.submitted_at >= ? AND rv.submitted_at <= ?${repoClause}`, [from, to, ...repoParam]);
  const missingBodies = count(context,
    `SELECT COUNT(*) AS total FROM reviews rv JOIN pull_requests p ON p.id = rv.pull_request_id
      LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE rv.submitted_at >= ? AND rv.submitted_at <= ? AND (rv.body IS NULL OR rv.body = '')${repoClause}`,
    [from, to, ...repoParam]);
  // Never present missing comment bodies as zero comments.
  const reviewComments: number | null = missingBodies > 0 ? null : count(context,
    `SELECT COUNT(*) AS total FROM reviews rv JOIN pull_requests p ON p.id = rv.pull_request_id
      LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE rv.submitted_at >= ? AND rv.submitted_at <= ? AND rv.body IS NOT NULL AND rv.body != ''${repoClause}`,
    [from, to, ...repoParam]);
  const commits = count(context,
    `SELECT COUNT(*) AS total FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id
      WHERE c.committed_at >= ? AND c.committed_at <= ?${repoClause}`, [from, to, ...repoParam]);
  const repositories = count(context,
    `SELECT COUNT(DISTINCT repository_id) AS total FROM (
       SELECT p.repository_id FROM pull_requests p JOIN repositories r ON r.id = p.repository_id
        WHERE (p.created_at >= ? AND p.created_at <= ? OR p.merged_at >= ? AND p.merged_at <= ?)${repoClause}
       UNION
       SELECT p.repository_id FROM reviews rv2
         JOIN pull_requests p ON p.id = rv2.pull_request_id
         JOIN repositories r ON r.id = p.repository_id
        WHERE rv2.submitted_at >= ? AND rv2.submitted_at <= ?${repoClause}
       UNION
       SELECT c.repository_id FROM commits c JOIN repositories r ON r.id = c.repository_id
        WHERE c.committed_at >= ? AND c.committed_at <= ?${repoClause}
     )`, [from, to, from, to, ...repoParam, from, to, ...repoParam, from, to, ...repoParam]);

  const repoMap = new Map<string, { repository: string; prsOpened: number; prsMerged: number; reviews: number; commits: number }>();
  const repoEntry = (name: string) => {
    const key = name || 'unattributed';
    let entry = repoMap.get(key);
    if (!entry) {
      entry = { repository: key, prsOpened: 0, prsMerged: 0, reviews: 0, commits: 0 };
      repoMap.set(key, entry);
    }
    return entry;
  };
  const prRepoRows = context.db.prepare(
    `SELECT COALESCE(r.full_name, 'unattributed') AS repository,
            COUNT(DISTINCT CASE WHEN p.created_at >= ? AND p.created_at <= ? THEN p.id END) AS prs_opened,
            COUNT(DISTINCT CASE WHEN p.merged_at >= ? AND p.merged_at <= ? THEN p.id END) AS prs_merged
       FROM pull_requests p LEFT JOIN repositories r ON r.id = p.repository_id
      GROUP BY repository`,
  ).all(from, to, from, to) as Array<Record<string, unknown>>;
  for (const row of prRepoRows) {
    const entry = repoEntry(String(row.repository));
    entry.prsOpened = Number(row.prs_opened || 0);
    entry.prsMerged = Number(row.prs_merged || 0);
  }
  const reviewRepoRows = context.db.prepare(
    `SELECT COALESCE(r.full_name, 'unattributed') AS repository, COUNT(DISTINCT rv.id) AS reviews
       FROM reviews rv JOIN pull_requests p ON p.id = rv.pull_request_id
       LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE rv.submitted_at >= ? AND rv.submitted_at <= ?
      GROUP BY repository`,
  ).all(from, to) as Array<Record<string, unknown>>;
  for (const row of reviewRepoRows) repoEntry(String(row.repository)).reviews = Number(row.reviews || 0);
  const commitRepoRows = context.db.prepare(
    `SELECT COALESCE(r.full_name, 'unattributed') AS repository, COUNT(DISTINCT c.hash) AS commits
       FROM commits c LEFT JOIN repositories r ON r.id = c.repository_id
      WHERE c.committed_at >= ? AND c.committed_at <= ?
      GROUP BY repository`,
  ).all(from, to) as Array<Record<string, unknown>>;
  for (const row of commitRepoRows) repoEntry(String(row.repository)).commits = Number(row.commits || 0);
  const byRepository = Array.from(repoMap.values())
    .filter((row) => !repoFilter || row.repository.toLowerCase().includes(repoFilter.toLowerCase()))
    .sort((a, b) => b.prsOpened - a.prsOpened)
    .slice(0, 100);

  const bucketKey = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'unknown';
    // Use local calendar components consistently: toISOString() would shift
    // a local-midnight bucket into the previous UTC day.
    if (options.weekly) {
      const day = date.getDay();
      date.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
    }
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  };

  const bucketMap = new Map<string, ContributionBucket>();
  const ensure = (key: string): ContributionBucket => {
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = { key, label: key, prsOpened: 0, prsMerged: 0, reviews: 0, commits: 0, total: 0 };
      bucketMap.set(key, bucket);
    }
    return bucket;
  };

  // Apply the repository filter to every source in the timeline/heatmap, not
  // just the overview counts. Aggregate all eligible rows before any display
  // limit so older buckets are never silently dropped.
  const timelineRepoClause = repoFilter ? ' AND LOWER(r.full_name) LIKE ?' : '';
  const timelineRepoParam = repoFilter ? ['%' + repoFilter.toLowerCase() + '%'] : [];
  const periodRows = context.db.prepare(
    `SELECT p.created_at AS at, 'pr-opened' AS kind FROM pull_requests p
       LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE p.created_at >= ? AND p.created_at <= ?${timelineRepoClause}
      UNION ALL
      SELECT p.merged_at AS at, 'pr-merged' AS kind FROM pull_requests p
       LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE p.merged_at >= ? AND p.merged_at <= ?${timelineRepoClause}
      UNION ALL
      SELECT rv.submitted_at AS at, 'review' AS kind FROM reviews rv
       JOIN pull_requests p ON p.id = rv.pull_request_id
       LEFT JOIN repositories r ON r.id = p.repository_id
      WHERE rv.submitted_at >= ? AND rv.submitted_at <= ?${timelineRepoClause}
      UNION ALL
      SELECT c.committed_at AS at, 'commit' AS kind FROM commits c
       LEFT JOIN repositories r ON r.id = c.repository_id
      WHERE c.committed_at >= ? AND c.committed_at <= ?${timelineRepoClause}
      ORDER BY at DESC LIMIT 100000`,
  ).all(
    from, to, ...timelineRepoParam,
    from, to, ...timelineRepoParam,
    from, to, ...timelineRepoParam,
    from, to, ...timelineRepoParam,
  ) as Array<{ at: string; kind: string }>;
  for (const row of periodRows) {
    const bucket = ensure(bucketKey(row.at));
    if (row.kind === 'pr-opened') bucket.prsOpened++;
    else if (row.kind === 'pr-merged') bucket.prsMerged++;
    else if (row.kind === 'review') bucket.reviews++;
    else bucket.commits++;
    bucket.total++;
  }
  const timeline = Array.from(bucketMap.values()).sort((a, b) => a.key.localeCompare(b.key));
  const heatmap = Array.from(bucketMap.values()).filter((bucket) => !options.weekly).map((bucket) => ({ date: bucket.key, count: bucket.total }));

  return {
    from, to, year, weekly: Boolean(options.weekly),
    overview: { prsOpened, prsMerged, prsClosed, reviews, reviewComments, commits, repositories },
    byRepository,
    timeline, heatmap,
    definitions: CONTRIBUTION_DEFINITIONS,
    notes: [
      'GitHub activity and local Git commits are separate sources; they are never summed into a single productivity score.',
      reviewComments === null
        ? 'Some reviews in this period have no persisted comment body; review comments are reported as unavailable rather than zero.'
        : 'Review comments are counted from persisted review bodies in the period.',
      'Heatmap cells use observed activity only; empty days are not inflated.',
    ],
  };
}
