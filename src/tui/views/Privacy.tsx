import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { buildPrivacyAudit, formatPrivacyAudit } from '../../services/privacy.js';
import type { ServiceContext } from '../../services/context.js';

const load = (context: ServiceContext): string[] => formatPrivacyAudit(buildPrivacyAudit(context)).split('\n');

export function Privacy({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Privacy Audit" subtitle="Local-first data boundaries" layout={layout} load={load} refreshToken={refreshToken} />;
}
