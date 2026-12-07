export interface DateTimeRangeFilterInput {
  fromDate?: string; // YYYY-MM-DD
  fromTime?: string; // HH:mm
  toDate?: string; // YYYY-MM-DD
  toTime?: string; // HH:mm
}

export function parseTimeMinutes(hhmm?: string): number | null {
  if (!hhmm || !hhmm.trim()) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function parseLocalDateAndTimeTs(
  ymd?: string,
  hhmm?: string,
  isEndBoundary = false
): number | null {
  if (!ymd || !ymd.trim()) return null;
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!dm) return null;
  const mins = parseTimeMinutes(hhmm);
  const hh = mins !== null ? Math.floor(mins / 60) : isEndBoundary ? 23 : 0;
  const mm = mins !== null ? mins % 60 : isEndBoundary ? 59 : 0;
  const ss = isEndBoundary ? 59 : 0;
  const ms = isEndBoundary ? 999 : 0;
  const d = new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), hh, mm, ss, ms);
  return Number.isFinite(d.getTime()) ? d.getTime() : null;
}

/**
 * Matches an invoice timestamp (ms) against custom Date + Time bounds.
 * Supports:
 * 1) Full Date + Time bounds (e.g. 2026-12-06 18:00 -> 2026-12-07 02:00)
 * 2) Time-of-day filter alone (works alongside Shift / Today / Yesterday / Week / All Time),
 *    including overnight spans (e.g. 20:00 -> 02:00).
 */
export function matchesDateAndTimeBounds(ts: number, input: DateTimeRangeFilterInput): boolean {
  if (!ts || !Number.isFinite(ts)) return false;
  const hasFromDate = Boolean(input.fromDate && input.fromDate.trim());
  const hasToDate = Boolean(input.toDate && input.toDate.trim());
  const fromMins = parseTimeMinutes(input.fromTime);
  const toMins = parseTimeMinutes(input.toTime);

  if (hasFromDate || hasToDate) {
    const fromTs = hasFromDate ? parseLocalDateAndTimeTs(input.fromDate, input.fromTime, false) : null;
    const toTs = hasToDate ? parseLocalDateAndTimeTs(input.toDate, input.toTime, true) : null;
    if (fromTs !== null && ts < fromTs) return false;
    if (toTs !== null && ts > toTs) return false;
    // If only ONE date boundary is provided plus a time filter on the other side, still respect clock bounds
    if (!hasFromDate && fromMins !== null) {
      const d = new Date(ts);
      const curMins = d.getHours() * 60 + d.getMinutes();
      if (curMins < fromMins) return false;
    }
    if (!hasToDate && toMins !== null) {
      const d = new Date(ts);
      const curMins = d.getHours() * 60 + d.getMinutes();
      if (curMins > toMins) return false;
    }
    return true;
  }

  // Time-of-day filter without custom dates (combines cleanly with Today / Shift / All Time)
  if (fromMins !== null || toMins !== null) {
    const d = new Date(ts);
    const curMins = d.getHours() * 60 + d.getMinutes();
    if (fromMins !== null && toMins !== null) {
      if (fromMins <= toMins) {
        return curMins >= fromMins && curMins <= toMins;
      }
      // Overnight span (e.g. 18:00 -> 02:00)
      return curMins >= fromMins || curMins <= toMins;
    }
    if (fromMins !== null && curMins < fromMins) return false;
    if (toMins !== null && curMins > toMins) return false;
  }

  return true;
}
