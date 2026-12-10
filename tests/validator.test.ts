import { describe, expect, it } from 'vitest';
import { validateEvent, type SessionValidationInfo } from '../src/validation/validator.js';

const baseSession: SessionValidationInfo = {
  accountIds: new Set(['A-113', 'A-114']),
};

const lookup = (sid: string) => (sid === 'S-014' ? baseSession : undefined);

function makeValidTransfer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: 'S-014',
    seq: 6,
    type: 'TRANSFER',
    ts: '2026-12-10T23:20:00+06:00',
    received_at: '2026-12-10T23:20:03+06:00',
    customer: {
      id: 'C-113',
      segment: 'SALARIED',
      age_band: '26-35',
      account_age_days: 1460,
      last_active_days: 1,
      avg_monthly_out: 30000,
      home_geo: 'Rajshahi',
    },
    account_id: 'A-113',
    amount: 15000,
    rail: 'NPSB',
    device_id: 'D-ff02',
    geo: 'Dhaka',
    counterparty: {
      account_id: 'X-771',
      bank: 'Eastern Bank',
      name: 'Rakib Traders',
      first_seen: null,
    },
    memo: 'invest bonus',
    ...overrides,
  };
}

describe('validateEvent', () => {
  it('returns MALFORMED_JSON when root is not a plain object', () => {
    expect(validateEvent(null, lookup)).toEqual({ ok: false, error: 'MALFORMED_JSON' });
    expect(validateEvent([], lookup)).toEqual({ ok: false, error: 'MALFORMED_JSON' });
    expect(validateEvent('hello', lookup)).toEqual({ ok: false, error: 'MALFORMED_JSON' });
  });

  it('returns MISSING_FIELD when required envelope or nested field is missing or null', () => {
    const noSeq = makeValidTransfer();
    delete noSeq.seq;
    expect(validateEvent(noSeq, lookup)).toEqual({ ok: false, error: 'MISSING_FIELD' });

    const nullGeo = makeValidTransfer({ geo: null });
    expect(validateEvent(nullGeo, lookup)).toEqual({ ok: false, error: 'MISSING_FIELD' });

    const missingFirstSeen = makeValidTransfer({
      counterparty: { account_id: 'X-1', bank: 'B', name: 'N' },
    });
    expect(validateEvent(missingFirstSeen, lookup)).toEqual({ ok: false, error: 'MISSING_FIELD' });
  });

  it('accepts optional memo when absent, null, or empty string, and rejects non-string memo', () => {
    const noMemo = makeValidTransfer();
    delete noMemo.memo;
    expect(validateEvent(noMemo, lookup).ok).toBe(true);
    expect(validateEvent(makeValidTransfer({ memo: null }), lookup).ok).toBe(true);
    expect(validateEvent(makeValidTransfer({ memo: '' }), lookup).ok).toBe(true);
    expect(validateEvent(makeValidTransfer({ memo: 123 }), lookup)).toEqual({
      ok: false,
      error: 'INVALID_FIELD',
    });
  });

  it('ignores extra unlisted fields on any event', () => {
    const withExtra = makeValidTransfer({ unknown_debug_tag: 'abc', nested: { x: 1 } });
    expect(validateEvent(withExtra, lookup).ok).toBe(true);
  });

  it('returns UNKNOWN_TYPE and UNKNOWN_SESSION appropriately', () => {
    expect(validateEvent(makeValidTransfer({ type: 'WIRE_TRANSFER' }), lookup)).toEqual({
      ok: false,
      error: 'UNKNOWN_TYPE',
    });
    expect(validateEvent(makeValidTransfer({ session_id: 'S-MISSING' }), lookup)).toEqual({
      ok: false,
      error: 'UNKNOWN_SESSION',
    });
  });

  it('returns INVALID_FIELD for bad amount, rail, timestamp, or received_at earlier than ts', () => {
    expect(validateEvent(makeValidTransfer({ amount: 0 }), lookup)).toEqual({
      ok: false,
      error: 'INVALID_FIELD',
    });
    expect(validateEvent(makeValidTransfer({ amount: -100 }), lookup)).toEqual({
      ok: false,
      error: 'INVALID_FIELD',
    });
    expect(validateEvent(makeValidTransfer({ amount: 12.5 }), lookup)).toEqual({
      ok: false,
      error: 'INVALID_FIELD',
    });
    expect(validateEvent(makeValidTransfer({ rail: 'SWIFT' }), lookup)).toEqual({
      ok: false,
      error: 'INVALID_FIELD',
    });
    expect(
      validateEvent(makeValidTransfer({ received_at: '2026-12-10T23:19:59+06:00' }), lookup),
    ).toEqual({ ok: false, error: 'INVALID_FIELD' });
  });

  it('returns UNKNOWN_ACCOUNT for missing source account or missing INTERNAL counterparty account', () => {
    expect(validateEvent(makeValidTransfer({ account_id: 'A-999' }), lookup)).toEqual({
      ok: false,
      error: 'UNKNOWN_ACCOUNT',
    });
    expect(
      validateEvent(
        makeValidTransfer({
          rail: 'INTERNAL',
          counterparty: {
            account_id: 'A-999',
            bank: 'Byte City Bank',
            name: 'Unknown',
            first_seen: '2026-12-01',
          },
        }),
        lookup,
      ),
    ).toEqual({ ok: false, error: 'UNKNOWN_ACCOUNT' });
    expect(
      validateEvent(
        makeValidTransfer({
          rail: 'INTERNAL',
          counterparty: {
            account_id: 'A-114',
            bank: 'Byte City Bank',
            name: 'Valid',
            first_seen: '2026-12-01',
          },
        }),
        lookup,
      ).ok,
    ).toBe(true);
  });
});
