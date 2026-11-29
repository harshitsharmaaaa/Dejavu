/** Pure normalization of GitHub check-run and review response shapes. */

export type NormalizedCheck =
  | 'pending' | 'in_progress' | 'success' | 'failure'
  | 'cancelled' | 'skipped' | 'unknown';

export function normalizeCheck(status: string | null | undefined, conclusion: string | null | undefined, bucket?: string | null): NormalizedCheck {
  const s = (status || '').toLowerCase();
  const c = (conclusion || '').toLowerCase();
  const b = (bucket || '').toLowerCase();
  if (c === 'failure' || c === 'timed_out' || c === 'action_required' || b === 'fail' || s === 'failure' || s === 'error') return 'failure';
  if (c === 'cancelled' || s === 'cancelled') return 'cancelled';
  if (c === 'skipped' || s === 'skipped') return 'skipped';
  if (c === 'success' || b === 'pass' || s === 'success') return 'success';
  if (s === 'in_progress' || b === 'pending') return 'in_progress';
  if (s === 'queued' || s === 'waiting' || s === 'requested') return 'pending';
  return 'unknown';
}

export type NormalizedReview = 'approved' | 'changes_requested' | 'commented' | 'pending' | 'dismissed' | 'unknown';

export function normalizeReview(state: string | null | undefined): NormalizedReview {
  switch ((state || '').toUpperCase()) {
    case 'APPROVED': return 'approved';
    case 'CHANGES_REQUESTED': return 'changes_requested';
    case 'COMMENTED': return 'commented';
    case 'PENDING': return 'pending';
    case 'DISMISSED': return 'dismissed';
    default: return 'unknown';
  }
}

export function isRateLimitError(error: unknown): boolean {
  const message = String(error).toLowerCase();
  return message.includes('rate limit') || message.includes('secondary rate') || message.includes('429') || message.includes('403');
}
