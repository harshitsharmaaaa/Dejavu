import React from 'react';
import type { Layout } from '../lib/layout.js';
import { ServiceView } from './ServiceView.js';
import { buildPrivacyAudit, formatPrivacyAudit } from '../../services/privacy.js';
import {
  auditStoredRecords, buildPrivacyPreview, formatPrivacyFindings, formatPrivacyPreview,
} from '../../services/privacyControl.js';
import type { ServiceContext } from '../../services/context.js';

const load = (context: ServiceContext): string[] => [
  ...formatPrivacyPreview(buildPrivacyPreview(context)).split('\n'),
  '',
  ...formatPrivacyAudit(buildPrivacyAudit(context)).split('\n'),
  '',
  ...formatPrivacyFindings(auditStoredRecords(context)).split('\n'),
];

export function Privacy({ layout, refreshToken = 0 }: { layout: Layout; refreshToken?: number }): React.JSX.Element {
  return <ServiceView title="Privacy Audit" subtitle="Local-first data boundaries" layout={layout} load={load} refreshToken={refreshToken} />;
}
