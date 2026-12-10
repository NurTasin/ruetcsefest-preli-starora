const DHAKA_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DHAKA_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const DHAKA_OFFSET_MS = 6 * 3_600_000;
const MS_PER_DAY = 86_400_000;

export interface ParsedTimestamp {
  raw: string;
  epochMs: number;
  year: number;
  month: number;
  day: number;
  hour: number;
  dhakaHourKey: string;
  dhakaDayNumber: number;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Strictly parses a Dhaka timestamp (`YYYY-MM-DDTHH:MM:SS+06:00`), validating
 * the calendar date and clock components.
 */
export function parseDhakaTimestamp(s: string): ParsedTimestamp | null {
  const m = DHAKA_TS_RE.exec(s);
  if (!m) {
    return null;
  }

  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);

  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const utcWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const epochMs = utcWallMs - DHAKA_OFFSET_MS;
  const dhakaDayNumber = Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
  const dhakaHourKey = `${m[1]}-${m[2]}-${m[3]}T${m[4]}`;

  return {
    raw: s,
    epochMs,
    year,
    month,
    day,
    hour,
    dhakaHourKey,
    dhakaDayNumber,
  };
}

/**
 * Strictly parses a `YYYY-MM-DD` calendar date and returns its UTC day index.
 */
export function parseDhakaDate(s: string): number | null {
  const m = DHAKA_DATE_RE.exec(s);
  if (!m) {
    return null;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

/**
 * Computes whole minutes elapsed from `earlierMs` to `laterMs`, rounded down.
 */
export function wholeMinutesBetween(earlierMs: number, laterMs: number): number {
  return Math.floor((laterMs - earlierMs) / 60_000);
}
