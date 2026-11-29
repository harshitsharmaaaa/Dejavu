import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { buildAttention } from '../../services/attention.js';
import type { ServiceContext } from '../../services/context.js';

const load = (context: ServiceContext): string[] => {
  const report = buildAttention(context, { now: context.now });
  const lines = [
    `Critical ${report.counts.critical} · Needs attention ${report.counts['needs-attention']} · Informational ${report.counts.informational}`,
    '',
  ];
  if (report.items.length === 0) {
    lines.push('No attention items. Run `dejavu attention --rules` to review the documented rules.');
  } else {
    for (const item of report.items.slice(0, 40)) {
      lines.push(`[${item.priority.toUpperCase()}] ${item.title} — ${item.detail}`);
      lines.push(`   freshness: ${item.freshnessLabel} · rule: ${item.evidence}`);
    }
  }
  for (const note of report.notes) lines.push(`NOTE: ${note}`);
  return lines;
};

export function Attention({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Attention Center" subtitle="Shared attention engine" layout={layout} load={load} refreshToken={refreshToken} />;
}
