export const ActivityEventType = {
  COMMAND: 'command',
  BRANCH_SWITCHED: 'branch_switched',
  COMMIT: 'commit',
  PULL_REQUEST: 'pull_request',
} as const;

export type ActivityEventTypeValue = (typeof ActivityEventType)[keyof typeof ActivityEventType];

export const Association = {
  NONE: 'none',
  VERIFIED: 'verified',
  INFERRED: 'inferred',
} as const;

export type AssociationValue = (typeof Association)[keyof typeof Association];

export const SyncStatusValue = {
  FRESH: 'fresh',
  STALE: 'stale',
  ERROR: 'error',
} as const;

export type SyncStatusValueType = (typeof SyncStatusValue)[keyof typeof SyncStatusValue];