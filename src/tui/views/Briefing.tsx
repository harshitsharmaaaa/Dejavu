import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { buildBriefing } from '../../services/briefing.js';
import { getStoredHandoff } from '../../services/handoff.js';
import { localTime } from '../lib/search.js';

const load = async (context: Parameters<typeof buildBriefing>[0]): Promise<string[]> => {
  const briefing = buildBriefing(context, { range: 'day' });
  const handoff = getStoredHandoff(context);
  const o = briefing.overview;
  return [
    `Window ${localTime(briefing.from)} → ${localTime(briefing.to)}`,
    `Projects ${o.projectsWorkedOn} · Repositories ${o.repositoriesObserved} · Commits ${o.commits}`,
    `PRs opened ${o.prsOpened} · merged ${o.prsMerged} · Reviews ${o.reviewsSubmitted}`,
    `Sessions ${o.sessionsObserved} · Files ${o.filesChanged ?? 'unavailable'}`,
    '',
    'PROJECTS',
    ...(briefing.projects.length === 0 ? ['No observed project activity.'] : briefing.projects.slice(0, 8).map((p) => `${p.name} · ${p.repository || 'repo unavailable'} · branch ${p.branch || 'unobserved'} · commits ${p.commits}`)),
    '',
    'MILESTONES',
    ...(briefing.milestones.length === 0 ? ['None observed.'] : briefing.milestones.slice(0, 8).map((m) => `${localTime(m.at)} · ${m.label} — ${m.detail}`)),
    '',
    'HANDOFF CONTEXT',
    ...(handoff?.snapshot
      ? [
          `${handoff.snapshot.project.name} · branch ${handoff.snapshot.workingState.branch || 'unobserved'} · ${handoff.confidence}/${handoff.freshness}`,
          ...handoff.snapshot.continuation.nextSteps.slice(0, 3).map((step) => `- ${step}`),
        ]
      : ['No handoff recorded. Run `dejavu handoff` to reconstruct one.']),
    '',
    'ATTENTION',
    ...(briefing.attention.length === 0 ? ['No supported signals.'] : briefing.attention.slice(0, 8).map((a) => `[${a.priority.toUpperCase()}] ${a.title} — ${a.detail} (${a.freshnessLabel})`)),
    '',
    ...briefing.notes.slice(0, 4).map((note) => `NOTE: ${note}`),
  ];
};

export function Briefing({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Developer Briefing" subtitle="Observed activity only" layout={layout} load={load} refreshToken={refreshToken} />;
}
