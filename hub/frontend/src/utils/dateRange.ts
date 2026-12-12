/** Turn the local calendar days of a date filter into ISO time bounds. */

function parseDay(day: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
}

/** Start of a local calendar day (YYYY-MM-DD), as an ISO time. */
export function dayStart(day: string): string | undefined {
  const parts = parseDay(day);
  return parts ? new Date(parts[0], parts[1], parts[2]).toISOString() : undefined;
}

/** Last millisecond of a local calendar day (YYYY-MM-DD), as an ISO time. */
export function dayEnd(day: string): string | undefined {
  const parts = parseDay(day);
  return parts ? new Date(parts[0], parts[1], parts[2] + 1, 0, 0, 0, -1).toISOString() : undefined;
}
