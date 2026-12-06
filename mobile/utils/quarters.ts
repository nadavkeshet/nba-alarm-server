import type { TFunc } from '../context/LanguageContext';

/** Label for a basketball alarm's start quarter: "Q1".."Q4", or "Last 5'" for 5. */
export function qLabel(q: number | string | undefined | null): string {
  return String(q) === '5' ? "Last 5'" : `Q${q ?? '?'}`;
}

/** "From Q4" / "From Last 5'", in the app's language. */
export function qFromLabel(q: number | string | undefined | null, t: TFunc): string {
  return String(q) === '5' ? t('ux.q.fromLast5') : t('ux.q.from', q ?? '?');
}

/**
 * A basketball gap alert in one line: "Any score · From Q4" when it fires
 * at the start whatever the score, otherwise "≤ 5 pts · From Q4".
 */
export function gapLabel(
  anyScore: boolean | null | undefined,
  maxDiff: number | string | null | undefined,
  q: number | string | undefined | null,
  t: TFunc,
): string {
  const from = qFromLabel(q, t);
  return anyScore ? t('ux.active.anyScore', from) : t('ux.active.maxDiff', maxDiff ?? '?', from);
}
