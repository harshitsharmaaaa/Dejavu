/**
 * Pure reply-composer state machine for the PR Follow-ups view.
 *
 * Flow: create (edit) → type → Enter (preview) → Y (posting) → success
 * (closed) or failure (back to edit with the draft preserved). Escape cancels
 * at any non-busy stage and never posts. Keeping this pure makes the whole
 * workflow testable without a TTY or a network backend.
 */

import type { FollowUpRecord } from '../types.js';

export interface ComposeDraft {
  stage: 'edit' | 'preview';
  text: string;
  targetLabel: string;
  busy: boolean;
  error: string | null;
  record: FollowUpRecord;
}

export type ComposeAction =
  | { type: 'char'; ch: string }
  | { type: 'backspace' }
  | { type: 'enter' }
  | { type: 'escape' }
  | { type: 'post-success' }
  | { type: 'post-failure'; message: string };

export interface ComposeKey {
  escape?: boolean;
  return?: boolean;
  backspace?: boolean;
  ctrl?: boolean;
  meta?: boolean;
}

export function composeTargetLabel(record: FollowUpRecord): string {
  return record.replyTargetGithubId && record.replyTargetKind === 'review_comment'
    ? `${record.repositoryName} #${record.prNumber} · in-thread reply to @${record.replyTargetAuthor || 'unknown'}`
    : `${record.repositoryName} #${record.prNumber} · new PR comment`;
}

export function createCompose(record: FollowUpRecord): ComposeDraft {
  return {
    stage: 'edit',
    text: '',
    targetLabel: composeTargetLabel(record),
    busy: false,
    error: null,
    record,
  };
}

export function composeActionForKey(input: string, key: ComposeKey): ComposeAction | null {
  if (key.escape) return { type: 'escape' };
  if (key.return) return { type: 'enter' };
  if (key.backspace) return { type: 'backspace' };
  if (input.length === 1 && !key.ctrl && !key.meta) return { type: 'char', ch: input };
  return null;
}

export function reduceCompose(state: ComposeDraft | null, action: ComposeAction): ComposeDraft | null {
  if (!state) return null;
  if (action.type === 'post-success') return null;
  if (action.type === 'post-failure') {
    return { ...state, stage: 'edit', busy: false, error: action.message };
  }
  if (state.busy) return state;
  if (action.type === 'escape') return null;

  if (state.stage === 'edit') {
    if (action.type === 'char') return { ...state, text: state.text + action.ch, error: null };
    if (action.type === 'backspace') return { ...state, text: state.text.slice(0, -1), error: null };
    if (action.type === 'enter') {
      return state.text.trim() ? { ...state, stage: 'preview', error: null } : state;
    }
    return state;
  }

  // preview stage: explicit Y posts, N returns to editing, Esc cancels.
  if (action.type === 'char') {
    const choice = action.ch.toLowerCase();
    if (choice === 'y') return { ...state, busy: true, error: null };
    if (choice === 'n') return { ...state, stage: 'edit', error: null };
  }
  return state;
}
