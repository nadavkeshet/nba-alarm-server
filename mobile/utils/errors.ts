import type { TFunc } from '../context/LanguageContext';

const OFFLINE = /network request failed|network error|failed to fetch|unable to resolve host/i;

/**
 * The message the user sees when a request fails: one of two short, translated
 * lines. The technical text ("Network request failed", "Server returned 500",
 * a raw server body) only goes to the log.
 */
export function friendlyError(e: unknown, t: TFunc): string {
  const detail = e instanceof Error ? e.message : String(e ?? '');
  console.warn('[request failed]', detail);
  return OFFLINE.test(detail) ? t('ux.err.offline') : t('ux.err.generic');
}
