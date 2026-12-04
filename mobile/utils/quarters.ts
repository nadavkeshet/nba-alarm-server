/** Label for a basketball alarm's start quarter: "Q1".."Q4", or "Last 5'" for 5. */
export function qLabel(q: number | string | undefined | null): string {
  return String(q) === '5' ? "Last 5'" : `Q${q ?? '?'}`;
}
