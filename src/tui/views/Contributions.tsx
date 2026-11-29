import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { buildContributions } from '../../services/contributions.js';
import type { ServiceContext } from '../../services/context.js';

const load = (context: ServiceContext): string[] => {
  const report = buildContributions(context, { now: context.now });
  const o = report.overview;
  const lines = [
    `${report.from} → ${report.to}`,
    `PRs opened ${o.prsOpened} · merged ${o.prsMerged} · closed ${o.prsClosed}`,
    `Reviews ${o.reviews} · comments ${o.reviewComments ?? 'unavailable'}`,
    `Local commits ${o.commits} · repositories ${o.repositories}`,
    '',
    'BY REPOSITORY',
    ...(report.byRepository.length === 0 ? ['No observed contributions.'] : report.byRepository.slice(0, 10).map((r) => `${r.repository} · opened ${r.prsOpened} · merged ${r.prsMerged} · reviews ${r.reviews} · commits ${r.commits}`)),
    '',
    'HEATMAP (observed activity only)',
    ...(report.heatmap.length === 0 ? ['No observed activity in this period.'] : report.heatmap.slice(0, 40).map((cell) => `${cell.date}  ${'#'.repeat(Math.min(cell.count, 20))} ${cell.count}`)),
    '',
    ...report.notes.slice(0, 3).map((note) => `NOTE: ${note}`),
  ];
  return lines;
};

export function Contributions({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Contributions" subtitle="GitHub and local Git kept separate" layout={layout} load={load} refreshToken={refreshToken} />;
}
