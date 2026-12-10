import { describe, expect, it } from 'vitest';
import { compareCodePoints, deepEqualJson } from '../src/utils/canonical.js';
import {
  parseDhakaDate,
  parseDhakaTimestamp,
  wholeMinutesBetween,
} from '../src/utils/time.js';

describe('Dhaka time utilities', () => {
  it('parses valid Dhaka timestamps accurately', () => {
    const ts = parseDhakaTimestamp('2026-12-10T23:20:00+06:00');
    expect(ts).not.toBeNull();
    expect(ts!.hour).toBe(23);
    expect(ts!.dhakaHourKey).toBe('2026-12-10T23');
    // 2026-12-10T23:20:00+06:00 == 2026-12-10T17:20:00Z
    expect(ts!.epochMs).toBe(Date.UTC(2026, 11, 10, 17, 20, 0));
  });

  it('rejects invalid calendar dates, leap-year misses, and non-+06:00 offsets', () => {
    expect(parseDhakaTimestamp('2026-02-29T10:00:00+06:00')).toBeNull(); // 2026 not leap year
    expect(parseDhakaTimestamp('2024-02-29T10:00:00+06:00')).not.toBeNull(); // 2024 is leap year
    expect(parseDhakaTimestamp('2026-04-31T10:00:00+06:00')).toBeNull();
    expect(parseDhakaTimestamp('2026-12-10T24:00:00+06:00')).toBeNull();
    expect(parseDhakaTimestamp('2026-12-10T10:00:00Z')).toBeNull();
    expect(parseDhakaTimestamp('2026-12-10T10:00:00+05:00')).toBeNull();
    expect(parseDhakaTimestamp('2026-12-10 10:00:00+06:00')).toBeNull();
  });

  it('parses YYYY-MM-DD dates and computes Dhaka day differences', () => {
    const prev = parseDhakaDate('2026-12-09');
    const cur = parseDhakaTimestamp('2026-12-10T00:05:00+06:00');
    expect(prev).not.toBeNull();
    expect(cur).not.toBeNull();
    expect(cur!.dhakaDayNumber - prev!).toBe(1);

    expect(parseDhakaDate('2026-02-30')).toBeNull();
    expect(parseDhakaDate('2026-12-10T00:00:00+06:00')).toBeNull();
  });

  it('computes wholeMinutesBetween rounded down', () => {
    const t1 = parseDhakaTimestamp('2026-12-10T23:05:30+06:00')!;
    const t2 = parseDhakaTimestamp('2026-12-10T23:20:29+06:00')!;
    const t3 = parseDhakaTimestamp('2026-12-10T23:20:30+06:00')!;
    expect(wholeMinutesBetween(t1.epochMs, t2.epochMs)).toBe(14);
    expect(wholeMinutesBetween(t1.epochMs, t3.epochMs)).toBe(15);
  });
});

describe('canonical utilities', () => {
  it('checks deepEqualJson ignoring object key order but preserving array order', () => {
    expect(deepEqualJson({ a: 1, b: { c: 2, d: [3, 4] } }, { b: { d: [3, 4], c: 2 }, a: 1 })).toBe(true);
    expect(deepEqualJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(deepEqualJson({ a: 1 }, { a: '1' })).toBe(false);
    expect(deepEqualJson({ a: null }, {})).toBe(false);
  });

  it('compares strings in ascending Unicode code-point order', () => {
    const ids = ['R-b', 'R-10', 'R-2', 'R-A', 'R-a'];
    ids.sort(compareCodePoints);
    expect(ids).toEqual(['R-10', 'R-2', 'R-A', 'R-a', 'R-b']);
    // Non-BMP code points vs BMP high surrogate
    expect(compareCodePoints('\u{1F600}', '\uFFFF')).toBe(1);
  });
});
