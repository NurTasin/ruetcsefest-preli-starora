import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CompilationError, type RuleCompiler } from '../src/compiler/types.js';
import { collectRequiredFacts } from '../src/engine/features.js';
import { SessionManager } from '../src/session/manager.js';
import type { RawRuleset } from '../src/types/events.js';
import type { CompiledRule, CompiledRuleset } from '../src/types/rules.js';

/**
 * Deterministic stub compiler for session tests: supports Night 0 rulesets and
 * customizable compiled rule overrides.
 */
class StubCompiler implements RuleCompiler {
  private readonly map = new Map<string, CompiledRuleset>();
  public failVersions = new Set<string>();

  public register(version: string, ruleset: CompiledRuleset): void {
    this.map.set(version, ruleset);
  }

  public async compileRuleset(raw: RawRuleset): Promise<CompiledRuleset> {
    if (this.failVersions.has(raw.version)) {
      throw new CompilationError(`Forced failure for ${raw.version}`);
    }
    const found = this.map.get(raw.version);
    if (found) return found;
    throw new CompilationError(`Unregistered test version: ${raw.version}`);
  }
}

function makeCompiledRuleset(
  version: string,
  rules: CompiledRule[],
  defaultDecision: 'APPROVE' | 'HOLD' | 'DECLINE' = 'APPROVE',
): CompiledRuleset {
  return {
    version,
    default: { decision: defaultDecision, reason: 'NONE' },
    rules,
    requiredFacts: collectRequiredFacts(rules),
  };
}

function makeNight0Compiler(): StubCompiler {
  const compiler = new StubCompiler();

  const r1Rules: CompiledRule[] = [
    {
      id: 'R-ATO-02',
      priority: 10,
      enabled: true,
      when: {
        all: [
          { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
          { fact: 'counterparty.is_new', op: 'eq', value: true },
          {
            any: [
              { fact: 'event.amount', op: 'gte', value: 50000 },
              { fact: 'f.out_count_10m', op: 'gte', value: 1 },
            ],
          },
        ],
      },
      then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: true },
      stop: true,
    },
  ];

  const r2Rules: CompiledRule[] = [
    ...r1Rules,
    {
      id: 'R-ATO-03',
      priority: 20,
      enabled: true,
      when: {
        all: [
          { fact: 'f.failed_logins_45m', op: 'gte', value: 2 },
          { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
        ],
      },
      then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
      stop: false,
    },
  ];

  compiler.register('R-1', makeCompiledRuleset('R-1', r1Rules));
  compiler.register('R-2', makeCompiledRuleset('R-2', r2Rules));
  return compiler;
}

function makeSessionStart(
  sessionId: string,
  opts: {
    balance?: number;
    holdCap?: number;
    gapTimeoutMs?: number;
    rulesVersion?: string;
    extraAccounts?: Array<{ account_id: string; customer_id: string; balance: number }>;
  } = {},
) {
  return {
    session_id: sessionId,
    seq: 1,
    type: 'SESSION_START',
    ts: '2026-12-10T22:30:00+06:00',
    received_at: '2026-12-10T22:30:00+06:00',
    config: {
      night_start: '2026-12-10T22:30:00+06:00',
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: opts.holdCap ?? 5,
      gap_timeout_ms: opts.gapTimeoutMs ?? 1500,
      accounts: [
        { account_id: 'A-1', customer_id: 'C-1', balance: opts.balance ?? 100000 },
        ...(opts.extraAccounts ?? []),
      ],
      rules: {
        version: opts.rulesVersion ?? 'V-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
    },
  };
}

function makeCustomer(id = 'C-1') {
  return {
    id,
    segment: 'SALARIED',
    age_band: '26-35',
    account_age_days: 500,
    last_active_days: 1,
    avg_monthly_out: 20000,
    home_geo: 'Dhaka',
  };
}

function makeTransfer(
  sessionId: string,
  seq: number,
  ts: string,
  amount: number,
  overrides: Record<string, unknown> = {},
) {
  return {
    session_id: sessionId,
    seq,
    type: 'TRANSFER',
    ts,
    received_at: ts,
    customer: makeCustomer(),
    account_id: 'A-1',
    amount,
    rail: 'NPSB',
    device_id: 'D-1',
    geo: 'Dhaka',
    counterparty: {
      account_id: 'X-1',
      bank: 'City Bank',
      name: 'Payee',
      first_seen: '2026-12-01',
    },
    memo: 'payment',
    ...overrides,
  };
}

let activeManager: SessionManager | null = null;
afterEach(() => {
  activeManager?.dispose();
  activeManager = null;
});

describe('SessionManager & Night 0 replay', () => {
  it('replays Night_Watch_Night_0.json with concurrent out-of-order [4, 3] wave and matches every graded field', async () => {
    const raw = JSON.parse(
      readFileSync(
        resolve(process.cwd(), 'problem_set/Night_Watch_Night_0.json'),
        'utf-8',
      ),
    ) as {
      deliveries: Array<{
        wave: string;
        event: Record<string, unknown>;
        status: number;
        body: Record<string, unknown>;
      }>;
    };

    const manager = (activeManager = new SessionManager({
      compiler: makeNight0Compiler(),
    }));

    // seq 1, 2
    for (const idx of [0, 1]) {
      const d = raw.deliveries[idx];
      const res = await manager.handleEvent(d.event);
      expect(res.status).toBe(d.status);
      expect(res.body).toEqual(d.body);
    }

    // Wave ooo: send delivery[2] (seq 4) and delivery[3] (seq 3) concurrently
    const d4 = raw.deliveries[2];
    const d3 = raw.deliveries[3];
    const [res4, res3] = await Promise.all([
      manager.handleEvent(d4.event),
      manager.handleEvent(d3.event),
    ]);
    expect(res4.status).toBe(d4.status);
    expect(res4.body).toEqual(d4.body);
    expect(res3.status).toBe(d3.status);
    expect(res3.body).toEqual(d3.body);

    // seq 5, 6, 7
    for (const idx of [4, 5, 6]) {
      const d = raw.deliveries[idx];
      const res = await manager.handleEvent(d.event);
      expect(res.status).toBe(d.status);
      const actual = res.body as Record<string, unknown>;
      expect(actual.decision).toBe(d.body.decision);
      expect(actual.reason_codes).toEqual(d.body.reason_codes);
      expect(actual.matched_rules).toEqual(d.body.matched_rules);
      expect(actual.actions).toEqual(d.body.actions);
      if ('balance_after' in d.body) {
        expect(actual.balance_after).toBe(d.body.balance_after);
      }
      if ('facts' in d.body) {
        expect(actual.facts).toEqual(d.body.facts);
      }
    }
  });

  it('prevents overdraft under 30 concurrent rush-hour requests on the same account', async () => {
    const compiler = new StubCompiler();
    compiler.register('V-1', makeCompiledRuleset('V-1', []));
    const manager = (activeManager = new SessionManager({ compiler }));

    await manager.handleEvent(makeSessionStart('S-RUSH', { balance: 10000 }));

    // 30 concurrent transfers of 1000 Taka each -> only 10 should APPROVE, 20 should DECLINE INSUFFICIENT_FUNDS
    const reqs = Array.from({ length: 30 }, (_, i) => {
      const seq = i + 2;
      const sec = String(i).padStart(2, '0');
      return manager.handleEvent(
        makeTransfer('S-RUSH', seq, `2026-12-10T22:31:${sec}+06:00`, 1000),
      );
    });

    const results = await Promise.all(reqs);
    const approved = results.filter(
      (r) => 'decision' in r.body && r.body.decision === 'APPROVE',
    );
    const declined = results.filter(
      (r) =>
        'decision' in r.body &&
        r.body.decision === 'DECLINE' &&
        r.body.reason_codes[0] === 'INSUFFICIENT_FUNDS',
    );

    expect(approved).toHaveLength(10);
    expect(declined).toHaveLength(20);
    expect((results[29].body as { balance_after: number }).balance_after).toBe(0);
  });

  it('handles gap timeout for dropped seq and returns 409 STALE_SEQ when late copy arrives', async () => {
    const compiler = new StubCompiler();
    compiler.register('V-1', makeCompiledRuleset('V-1', []));
    const manager = (activeManager = new SessionManager({ compiler }));

    await manager.handleEvent(makeSessionStart('S-GAP', { gapTimeoutMs: 60 }));

    // seq 2 is dropped; send seq 3 and seq 4
    const p3 = manager.handleEvent(
      makeTransfer('S-GAP', 3, '2026-12-10T22:32:00+06:00', 1000),
    );
    const p4 = manager.handleEvent(
      makeTransfer('S-GAP', 4, '2026-12-10T22:33:00+06:00', 2000),
    );

    const [r3, r4] = await Promise.all([p3, p4]);
    expect(r3.status).toBe(200);
    expect(r4.status).toBe(200);
    expect((r4.body as { balance_after: number }).balance_after).toBe(97000);

    // Late copy of seq 2 arrives after gap was given up -> 409 STALE_SEQ
    const late2 = await manager.handleEvent(
      makeTransfer('S-GAP', 2, '2026-12-10T22:31:00+06:00', 500),
    );
    expect(late2).toEqual({ status: 409, body: { error: 'STALE_SEQ' } });
  });

  it('enforces idempotency across rule updates and returns 409 PAYLOAD_MISMATCH on conflict', async () => {
    const compiler = new StubCompiler();
    compiler.register('V-1', makeCompiledRuleset('V-1', []));
    compiler.register(
      'V-2',
      makeCompiledRuleset('V-2', [
        {
          id: 'R-ALL-DECLINE',
          priority: 1,
          enabled: true,
          when: { all: [] },
          then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: false },
          stop: true,
        },
      ]),
    );
    const manager = (activeManager = new SessionManager({ compiler }));

    await manager.handleEvent(makeSessionStart('S-DUP'));
    const ev2 = makeTransfer('S-DUP', 2, '2026-12-10T22:31:00+06:00', 1000);
    const first = await manager.handleEvent(ev2);
    expect((first.body as { decision: string }).decision).toBe('APPROVE');

    // Update rules to decline everything
    await manager.handleEvent({
      session_id: 'S-DUP',
      seq: 3,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:32:00+06:00',
      received_at: '2026-12-10T22:32:00+06:00',
      rules: {
        version: 'V-2',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
    });

    // Duplicate seq 2 (even with a different received_at) must return the original APPROVE, not DECLINE
    const dup = await manager.handleEvent({
      ...ev2,
      received_at: '2026-12-10T22:31:15+06:00',
    });
    expect(dup).toEqual(first);

    // Different payload with seq 2 -> 409 PAYLOAD_MISMATCH
    const conflict = await manager.handleEvent(
      makeTransfer('S-DUP', 2, '2026-12-10T22:31:00+06:00', 9999),
    );
    expect(conflict).toEqual({ status: 409, body: { error: 'PAYLOAD_MISMATCH' } });
  });

  it('implements HOLD capacity per Dhaka hour, ANALYST_VERDICT release/capture/internal/confirmed_fraud, and FREEZE', async () => {
    const compiler = new StubCompiler();
    compiler.register(
      'V-1',
      makeCompiledRuleset('V-1', [
        {
          id: 'R-HOLD-SMALL',
          priority: 10,
          enabled: true,
          when: {
            all: [
              { fact: 'event.amount', op: 'lt', value: 10000 },
              { fact: 'counterparty.confirmed_fraud', op: 'eq', value: false },
            ],
          },
          then: { decision: 'HOLD', reason: 'MULE_ACTIVITY', freeze: false },
          stop: true,
        },
        {
          id: 'R-FREEZE-CONFIRMED',
          priority: 20,
          enabled: true,
          when: { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true },
          then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true },
          stop: true,
        },
      ]),
    );
    const manager = (activeManager = new SessionManager({ compiler }));

    await manager.handleEvent(
      makeSessionStart('S-BANK', {
        balance: 50000,
        holdCap: 1,
        extraAccounts: [{ account_id: 'A-2', customer_id: 'C-2', balance: 1000 }],
      }),
    );

    // seq 2: INTERNAL transfer 5000 -> HOLD (uses 1/1 capacity for hour 22)
    const holdRes = await manager.handleEvent(
      makeTransfer('S-BANK', 2, '2026-12-10T22:31:00+06:00', 5000, {
        rail: 'INTERNAL',
        counterparty: {
          account_id: 'A-2',
          bank: 'Byte City Bank',
          name: 'Receiver',
          first_seen: null,
        },
      }),
    );
    expect((holdRes.body as { decision: string; balance_after: number }).decision).toBe('HOLD');
    expect((holdRes.body as { balance_after: number }).balance_after).toBe(45000);

    // seq 3: another transfer in hour 22 -> capacity exceeded -> APPROVE with HOLD_CAPACITY_EXCEEDED
    const capRes = await manager.handleEvent(
      makeTransfer('S-BANK', 3, '2026-12-10T22:32:00+06:00', 4000, {
        counterparty: {
          account_id: 'X-BAD',
          bank: 'Other',
          name: 'Bad Payee',
          first_seen: null,
        },
      }),
    );
    expect((capRes.body as { decision: string }).decision).toBe('APPROVE');
    expect((capRes.body as { reason_codes: string[] }).reason_codes).toEqual([
      'HOLD_CAPACITY_EXCEEDED',
    ]);
    expect((capRes.body as { matched_rules: string[] }).matched_rules).toEqual(['R-HOLD-SMALL']);
    expect((capRes.body as { balance_after: number }).balance_after).toBe(41000);

    // seq 4: ANALYST_VERDICT LEGIT on seq 2 -> A-2 gets credited, capacity does NOT return
    await manager.handleEvent({
      session_id: 'S-BANK',
      seq: 4,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:35:00+06:00',
      received_at: '2026-12-10T22:35:00+06:00',
      ref_seq: 2,
      verdict: 'LEGIT',
    });

    // seq 5: ANALYST_VERDICT FRAUD on seq 3 (which was APPROVED!) -> marks X-BAD as confirmed_fraud
    await manager.handleEvent({
      session_id: 'S-BANK',
      seq: 5,
      type: 'ANALYST_VERDICT',
      ts: '2026-12-10T22:36:00+06:00',
      received_at: '2026-12-10T22:36:00+06:00',
      ref_seq: 3,
      verdict: 'FRAUD',
    });

    // seq 6: Transfer to X-BAD -> counterparty.confirmed_fraud is true -> DECLINE + FREEZE!
    const freezeRes = await manager.handleEvent(
      makeTransfer('S-BANK', 6, '2026-12-10T22:40:00+06:00', 2000, {
        counterparty: {
          account_id: 'X-BAD',
          bank: 'Other',
          name: 'Bad Payee',
          first_seen: null,
        },
      }),
    );
    expect((freezeRes.body as { decision: string }).decision).toBe('DECLINE');
    expect((freezeRes.body as { actions: unknown[] }).actions).toEqual([
      { type: 'FREEZE', account_id: 'A-1' },
    ]);

    // seq 7: Salary credit into frozen A-1 still credits!
    const salRes = await manager.handleEvent({
      session_id: 'S-BANK',
      seq: 7,
      type: 'SALARY_CREDIT',
      ts: '2026-12-10T22:41:00+06:00',
      received_at: '2026-12-10T22:41:00+06:00',
      customer: makeCustomer(),
      account_id: 'A-1',
      amount: 10000,
      source: 'Acme Ltd',
    });
    expect((salRes.body as { balance_after: number }).balance_after).toBe(51000);

    // seq 8: Money-out on frozen A-1 -> DECLINE ACCOUNT_FROZEN at step 2
    const frozenOut = await manager.handleEvent(
      makeTransfer('S-BANK', 8, '2026-12-10T22:42:00+06:00', 1000),
    );
    expect((frozenOut.body as { reason_codes: string[] }).reason_codes).toEqual([
      'ACCOUNT_FROZEN',
    ]);
    expect((frozenOut.body as { matched_rules: string[] }).matched_rules).toEqual([]);

    // Verify A-2 received the 5000 credit from seq 2 when ANALYST_VERDICT LEGIT resolved it
    const a2Out = await manager.handleEvent(
      makeTransfer('S-BANK', 9, '2026-12-10T22:43:00+06:00', 5500, {
        account_id: 'A-2',
        customer: makeCustomer('C-2'),
      }),
    );
    expect((a2Out.body as { decision: string }).decision).toBe('APPROVE');
    expect((a2Out.body as { balance_after: number }).balance_after).toBe(500); // 1000 + 5000 - 5500
  });

  it('handles 422 COMPILATION_FAILED on SESSION_START and RULES_UPDATE while preserving turn & prior rules', async () => {
    const compiler = new StubCompiler();
    compiler.failVersions.add('BAD-1');
    compiler.failVersions.add('BAD-2');
    compiler.register(
      'GOOD-1',
      makeCompiledRuleset('GOOD-1', [
        {
          id: 'R-HOLD',
          priority: 1,
          enabled: true,
          when: { all: [] },
          then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false },
          stop: true,
        },
      ]),
    );

    const manager = (activeManager = new SessionManager({ compiler }));

    // Failed SESSION_START -> 422, takes seq 1, duplicate also 422, session uses default APPROVE
    const startEv = makeSessionStart('S-422', { rulesVersion: 'BAD-1' });
    expect(await manager.handleEvent(startEv)).toEqual({
      status: 422,
      body: { error: 'COMPILATION_FAILED' },
    });
    expect(await manager.handleEvent(startEv)).toEqual({
      status: 422,
      body: { error: 'COMPILATION_FAILED' },
    });

    const tx2 = await manager.handleEvent(
      makeTransfer('S-422', 2, '2026-12-10T22:31:00+06:00', 1000),
    );
    expect((tx2.body as { decision: string }).decision).toBe('APPROVE');

    // Update to GOOD-1 -> ACK
    await manager.handleEvent({
      session_id: 'S-422',
      seq: 3,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:32:00+06:00',
      received_at: '2026-12-10T22:32:00+06:00',
      rules: {
        version: 'GOOD-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
    });

    // Update to BAD-2 -> 422, GOOD-1 remains in force
    const badUpdate = await manager.handleEvent({
      session_id: 'S-422',
      seq: 4,
      type: 'RULES_UPDATE',
      ts: '2026-12-10T22:33:00+06:00',
      received_at: '2026-12-10T22:33:00+06:00',
      rules: {
        version: 'BAD-2',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
    });
    expect(badUpdate).toEqual({ status: 422, body: { error: 'COMPILATION_FAILED' } });

    const tx5 = await manager.handleEvent(
      makeTransfer('S-422', 5, '2026-12-10T22:34:00+06:00', 1000),
    );
    expect((tx5.body as { decision: string }).decision).toBe('HOLD');
  });
});
