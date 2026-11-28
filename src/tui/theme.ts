/**
 * DEJAVU visual design system.
 *
 * Ink passes colour values to Chalk, which automatically degrades hex colours to
 * 256-colour or 16-colour equivalents when the host terminal cannot display
 * true colour. That gives us a graceful fallback without any extra dependency.
 *
 * Glyphs are kept deliberately conservative: box drawing is universally
 * supported by Windows Terminal and modern conhost, while decorative symbols
 * are avoided. Set DEJAVU_ASCII=1 for a pure-ASCII fallback.
 */

export interface Palette {
  background: string;
  panel: string;
  panelElevated: string;
  border: string;
  borderBright: string;
  primary: string;
  secondary: string;
  success: string;
  warning: string;
  error: string;
  text: string;
  textMuted: string;
  textFaint: string;
}

export const palette: Palette = {
  background: '#0B0F14',
  panel: '#111821',
  panelElevated: '#151F2A',
  border: '#263342',
  borderBright: '#3A4E63',
  primary: '#55D6E8',
  secondary: '#8293A5',
  success: '#42D392',
  warning: '#F0B45B',
  error: '#F16C76',
  text: '#E7EDF4',
  textMuted: '#8998A8',
  textFaint: '#5C6B7A',
};

const useAscii = process.env.DEJAVU_ASCII === '1';

export interface GlyphSet {
  bullet: string;
  active: string;
  dot: string;
  dotEmpty: string;
  arrow: string;
  line: string;
  topLeft: string;
  topRight: string;
  bottomLeft: string;
  bottomRight: string;
  horizontal: string;
  vertical: string;
  teeDown: string;
  bars: string[];
  search: string;
  branch: string;
}

const unicodeGlyphs: GlyphSet = {
  bullet: '•',
  active: '▸',
  dot: '●',
  dotEmpty: '○',
  arrow: '→',
  line: '─',
  topLeft: '┌',
  topRight: '┐',
  bottomLeft: '└',
  bottomRight: '┘',
  horizontal: '─',
  vertical: '│',
  teeDown: '┬',
  bars: ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'],
  search: '⌕',
  branch: '⑂',
};

const asciiGlyphs: GlyphSet = {
  bullet: '*',
  active: '>',
  dot: '*',
  dotEmpty: 'o',
  arrow: '>',
  line: '-',
  topLeft: '+',
  topRight: '+',
  bottomLeft: '+',
  bottomRight: '+',
  horizontal: '-',
  vertical: '|',
  teeDown: '+',
  bars: ['.', ':', '-', '=', '=', '+', '*', '#'],
  search: '?',
  branch: '|',
};

export const glyphs: GlyphSet = useAscii ? asciiGlyphs : unicodeGlyphs;

export type Tone = 'primary' | 'secondary' | 'success' | 'warning' | 'error' | 'muted' | 'text';

export function toneColor(tone: Tone | undefined): string {
  switch (tone) {
    case 'primary': return palette.primary;
    case 'success': return palette.success;
    case 'warning': return palette.warning;
    case 'error': return palette.error;
    case 'muted': return palette.textFaint;
    case 'text': return palette.text;
    default: return palette.secondary;
  }
}

/** Human-readable label for an event type (no invented data). */
export function eventLabel(type: string): string {
  const labels: Record<string, string> = {
    command: 'Command',
    branch_observed: 'Branch observed',
    pr_review: 'PR review',
    pr_checks_failed: 'PR checks failed',
    commit: 'Commit',
    file_change: 'File change',
    session_start: 'Session started',
  };
  return labels[type] || type.replace(/_/g, ' ');
}

/** Tone used for a raw event type. */
export function eventTone(type: string): 'primary' | 'success' | 'warning' | 'error' | 'secondary' {
  if (type === 'pr_checks_failed') return 'error';
  if (type === 'pr_review') return 'warning';
  if (type === 'commit') return 'success';
  if (type === 'branch_observed') return 'primary';
  return 'secondary';
}
