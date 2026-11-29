/** Redacted, exportable developer reports in Markdown, JSON and CSV. */

import type { ServiceContext } from './context.js';
import { buildBriefing } from './briefing.js';
import { buildContributions } from './contributions.js';
import { buildAttention } from './attention.js';
import { dayWindow, weekWindow, startOfLocalMonth } from './time.js';
import { redactSecrets } from '../core/secrets/redaction.js';

export type ReportFormat = 'markdown' | 'json' | 'csv';
export type ReportRange = 'day' | 'week' | 'month';

export interface ReportData {
  generatedAt: string;
  range: ReportRange;
  from: string;
  to: string;
  briefing: ReturnType<typeof buildBriefing>;
  contributions: ReturnType<typeof buildContributions>;
  attention: ReturnType<typeof buildAttention>;
  project: string | null;
}

export function buildReportData(context: ServiceContext, options: {
  range?: ReportRange; from?: string; to?: string; project?: string; now?: Date;
} = {}): ReportData {
  const now = options.now || context.now;
  const range = options.range || 'day';
  const window = options.from && options.to
    ? { from: options.from, to: options.to }
    : range === 'week' ? weekWindow(now)
      : range === 'month' ? { from: startOfLocalMonth(now).toISOString(), to: now.toISOString() }
        : dayWindow(now);
  const briefing = buildBriefing(context, { ...window, range: range === 'month' ? 'week' : range, detailed: true });
  if (options.project) {
    briefing.projects = briefing.projects.filter((project) =>
      project.name.toLowerCase().includes(options.project!.toLowerCase()) ||
      project.path.toLowerCase().includes(options.project!.toLowerCase()),
    );
  }
  return {
    generatedAt: now.toISOString(), range, ...window,
    briefing,
    contributions: buildContributions(context, { from: window.from, to: window.to, now }),
    attention: buildAttention(context, { now }),
    project: options.project || null,
  };
}

function redact(value: unknown): string {
  return redactSecrets(value === null || value === undefined ? '' : String(value));
}

export function renderReport(data: ReportData, format: ReportFormat): string {
  if (format === 'json') {
    return redactSecrets(JSON.stringify(data, null, 2));
  }
  if (format === 'csv') {
    const rows: string[][] = [['section', 'timestamp', 'name', 'detail', 'source', 'association', 'confidence', 'freshness', 'priority']];
    for (const milestone of data.briefing.milestones) {
      rows.push(['milestone', milestone.at, milestone.label, milestone.detail, milestone.source, milestone.association, String(milestone.confidence), '', '']);
    }
    for (const item of data.attention.items) {
      rows.push(['attention', data.generatedAt, item.title, `${item.detail} (${item.priority})`, item.kind, 'documented-rule', '', item.freshness, item.priority]);
    }
    for (const project of data.briefing.projects) {
      rows.push(['project', project.lastActiveAt || '', project.name, `${project.path} (commits ${project.commits})`, project.repository || '', 'observed', '1', '', '']);
    }
    for (const bucket of data.contributions.timeline) {
      rows.push(['contribution', bucket.key, bucket.label, `opened ${bucket.prsOpened}, merged ${bucket.prsMerged}, reviews ${bucket.reviews}, commits ${bucket.commits}`, 'aggregated', 'observed', '1', '', '']);
    }
    return rows.map((row) => row.map((cell) => '"' + redact(cell).replace(/"/g, '""') + '"').join(',')).join('\n');
  }

  const lines: string[] = [];
  lines.push(`# DEJAVU Developer Report — ${data.range.toUpperCase()}`);
  lines.push(`Generated: ${data.generatedAt}`);
  lines.push(`Window: ${data.from} → ${data.to}`);
  if (data.project) lines.push(`Project filter: ${redact(data.project)}`);
  lines.push('');
  lines.push('## Activity overview');
  const o = data.briefing.overview;
  lines.push(`- Projects: ${o.projectsWorkedOn}`);
  lines.push(`- Repositories: ${o.repositoriesObserved}`);
  lines.push(`- Commits: ${o.commits}`);
  lines.push(`- PRs opened/merged: ${o.prsOpened}/${o.prsMerged}`);
  lines.push(`- Reviews: ${o.reviewsSubmitted}`);
  lines.push(`- Sessions: ${o.sessionsObserved}`);
  lines.push(`- Files changed: ${o.filesChanged === null ? 'unavailable' : o.filesChanged} (coverage may be incomplete)`);
  lines.push('');
  lines.push('## Projects');
  for (const project of data.briefing.projects) {
    lines.push(`- **${redact(project.name)}** — ${redact(project.repository || 'repository unavailable')} · ${redact(project.path)}`);
    lines.push(`  - Branch: ${redact(project.branch || 'not observed')}; commits: ${project.commits}; PRs: ${project.prs}; sessions: ${project.sessions}`);
  }
  lines.push('');
  lines.push('## Milestones');
  for (const item of data.briefing.milestones) lines.push(`- ${item.at} — ${redact(item.label)}: ${redact(item.detail)} (${item.source}, ${item.association}, ${item.confidence.toFixed(2)})`);
  lines.push('');
  lines.push('## Contributions');
  lines.push(`- PRs opened ${data.contributions.overview.prsOpened}, merged ${data.contributions.overview.prsMerged}, closed ${data.contributions.overview.prsClosed}`);
  lines.push(`- Reviews ${data.contributions.overview.reviews}, local commits ${data.contributions.overview.commits}, repositories ${data.contributions.overview.repositories}`);
  lines.push('');
  lines.push('## Attention');
  for (const item of data.attention.items) lines.push(`- [${item.priority.toUpperCase()}] ${redact(item.title)} — ${redact(item.detail)} (${item.freshnessLabel})`);
  lines.push('');
  lines.push('## Data limitations');
  for (const note of [...data.briefing.notes, ...data.contributions.notes]) lines.push(`- ${redact(note)}`);
  lines.push('');
  lines.push('All text in this report has passed through DEJAVU secret redaction.');
  return lines.join('\n');
}
