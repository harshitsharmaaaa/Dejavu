import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { checkIntegrity, databaseStats, retentionDryRun } from '../../services/database.js';
import type { ServiceContext } from '../../services/context.js';

const load = (context: ServiceContext): string[] => {
  const stats = databaseStats(context);
  const integrity = checkIntegrity(context);
  const plan = retentionDryRun(context);
  const lines = [
    `Database: ${stats.dbPath}`,
    `Size ${stats.sizeBytes} bytes · WAL ${stats.walBytes} bytes · journal ${stats.journalMode}`,
    `Integrity: ${integrity.ok ? 'OK' : 'FAILED'} (${integrity.full})`,
    `Migrations: ${stats.migrations.join(', ') || 'none'}`,
    `Indexes: ${stats.indexes.length}`,
    '',
    'TABLE COUNTS',
    ...Object.entries(stats.counts).map(([table, count]) => `${table.padEnd(24)} ${count}`),
    '',
    'RETENTION DRY RUN (nothing deleted)',
    `Boundary: ${plan.boundary}`,
    ...Object.entries(plan.wouldRemove).map(([table, count]) => `${table.padEnd(24)} ${count}`),
    `Estimated removable payload: ${plan.estimatedBytes} bytes`,
    `Preserved: ${plan.preserved.join(', ')}`,
  ];
  return lines;
};

export function DatabaseView({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Database Diagnostics" subtitle="Read-only maintenance preview" layout={layout} load={load} refreshToken={refreshToken} />;
}
