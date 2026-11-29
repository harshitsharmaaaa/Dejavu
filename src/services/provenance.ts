/** Explicit provenance vocabulary. Missing facts are never rendered as successes. */

export const UNAVAILABLE = 'unavailable';
export const NOT_OBSERVED = 'not observed';
export const INFERRED = 'inferred';
export const OBSERVED = 'observed';

export type AssociationKind = 'none' | 'verified' | 'inferred';

export interface Provenance {
  source: string | null;
  association: AssociationKind;
  confidence: number;
  collectedAt: string | null;
  occurredAt: string | null;
}

export function describeProvenance(p: Provenance): string {
  const association = p.association === 'verified' ? 'verified association'
    : p.association === 'inferred' ? 'inferred association'
      : 'no association';
  const confidence = Number.isFinite(p.confidence) ? p.confidence.toFixed(2) : '0.00';
  return `${p.source || 'unknown source'} · ${association} · confidence ${confidence}`;
}

/**
 * Association priority used across recall, project history and sessions.
 * Higher values are more trustworthy. Temporal proximity is deliberately
 * excluded: events that merely happened near each other are not associated.
 */
export function associationScore(kind: AssociationKind, confidence: number): number {
  const weight = kind === 'verified' ? 1 : kind === 'inferred' ? 0.5 : 0;
  return weight * Math.max(0, Math.min(1, confidence));
}

export function availableOr(value: string | null | undefined, fallback = UNAVAILABLE): string {
  return value === null || value === undefined || value === '' ? fallback : value;
}
