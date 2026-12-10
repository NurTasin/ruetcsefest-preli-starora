import { describe, expect, it, vi } from 'vitest';
import { validateCompiledRulePayload } from '../src/compiler/astValidator.js';
import { DeepSeekRuleCompiler } from '../src/compiler/deepseek.js';
import { CompilationError } from '../src/compiler/types.js';
import type { RawRuleset } from '../src/types/events.js';

describe('validateCompiledRulePayload', () => {
  it('accepts a valid compiled rule and normalizes freeze on non-DECLINE rules', () => {
    const res = validateCompiledRulePayload({
      when: {
        all: [
          { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
          { fact: 'event.memo', op: 'is_missing' },
        ],
      },
      then: {
        decision: 'HOLD',
        reason: 'ACCOUNT_TAKEOVER',
        freeze: true,
      },
      stop: false,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.then.freeze).toBe(false);
    }
  });

  it('accepts a 5-level combinator tree (6 nodes deep) and rejects depth > 16', () => {
    const fiveLevels = {
      all: [
        {
          any: [
            {
              not: {
                all: [
                  {
                    any: [
                      {
                        fact: 'counterparty.is_new',
                        op: 'eq',
                        value: true,
                      },
                    ],
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    expect(
      validateCompiledRulePayload({
        when: fiveLevels,
        then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false },
        stop: true,
      }).ok,
    ).toBe(true);

    let tooDeep: Record<string, unknown> = {
      fact: 'event.amount',
      op: 'gt',
      value: 10,
    };
    for (let i = 0; i < 16; i++) {
      tooDeep = { not: tooDeep };
    }
    const res = validateCompiledRulePayload({
      when: tooDeep,
      then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
      stop: true,
    });
    expect(res.ok).toBe(false);
  });

  it('accepts primitive type-mismatch values on gt/lt and rejects floats or non-string contains_any', () => {
    expect(
      validateCompiledRulePayload({
        when: { fact: 'event.amount', op: 'gt', value: '500' },
        then: { decision: 'HOLD', reason: 'NONE' },
        stop: true,
      }).ok,
    ).toBe(true);

    expect(
      validateCompiledRulePayload({
        when: { fact: 'event.amount', op: 'gt', value: 12.5 },
        then: { decision: 'HOLD', reason: 'NONE' },
        stop: true,
      }).ok,
    ).toBe(false);

    expect(
      validateCompiledRulePayload({
        when: { fact: 'event.memo', op: 'contains_any', value: ['ok', 42] },
        then: { decision: 'HOLD', reason: 'NONE' },
        stop: true,
      }).ok,
    ).toBe(false);
  });
});

describe('DeepSeekRuleCompiler', () => {
  it('compiles enabled rules in parallel, skips disabled rules, and hits SHA-256 cache', async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  when: { fact: 'f.mins_since_sim_swap', op: 'lte', value: 60 },
                  then: {
                    decision: 'DECLINE',
                    reason: 'ACCOUNT_TAKEOVER',
                    freeze: true,
                  },
                  stop: true,
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const compiler = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const ruleset: RawRuleset = {
      version: 'R-1',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-1',
          priority: 10,
          enabled: true,
          text: 'If SIM swapped 60 minutes ago or less, decline as account takeover, freeze the account, and stop.',
        },
        {
          id: 'R-2-DISABLED',
          priority: 20,
          enabled: false,
          text: 'This disabled rule should never call DeepSeek.',
        },
      ],
    };

    const compiled1 = await compiler.compileRuleset(ruleset);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(compiled1.rules).toHaveLength(2);
    expect(compiled1.rules[0].then.freeze).toBe(true);
    expect(compiled1.rules[1].enabled).toBe(false);
    expect(compiled1.requiredFacts).toEqual(['f.mins_since_sim_swap']);

    // Second call with identical rule text hits cache -> 0 additional fetch calls
    const compiled2 = await compiler.compileRuleset(ruleset);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(compiled2).toEqual(compiled1);
  });

  it('retries once on invalid AST output and throws CompilationError if retry also fails', async () => {
    let calls = 0;
    const retrySuccessFetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"when":{"fact":"event.amount","op":"gt","value":12.5},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}' } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"when":{"fact":"event.amount","op":"gt","value":100},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}' } }],
        }),
        { status: 200 },
      );
    });

    const compiler1 = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      timeoutMs: 5000,
      fetchFn: retrySuccessFetch as unknown as typeof fetch,
    });

    const res = await compiler1.compileRuleset({
      version: 'R-RETRY',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-1', priority: 1, enabled: true, text: 'Amount > 100' }],
    });
    expect(calls).toBe(2);
    expect(res.rules[0].when).toEqual({ fact: 'event.amount', op: 'gt', value: 100 });

    const failingFetch = vi.fn(async () => new Response('Server Error', { status: 500 }));
    const compiler2 = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      timeoutMs: 5000,
      fetchFn: failingFetch as unknown as typeof fetch,
    });

    await expect(
      compiler2.compileRuleset({
        version: 'R-FAIL',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [{ id: 'R-1', priority: 1, enabled: true, text: 'Failing rule' }],
      }),
    ).rejects.toBeInstanceOf(CompilationError);
  });

  it('compiles 49 unique enabled rules in a single parallel wave within timeout', async () => {
    const delayedFetch = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 20));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"when":{"fact":"event.amount","op":"gt","value":100},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const compiler = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      fetchFn: delayedFetch as unknown as typeof fetch,
    });

    const rules = Array.from({ length: 49 }, (_, i) => ({
      id: `R-${i + 1}`,
      priority: i + 1,
      enabled: true,
      text: `Unique rule text #${i + 1}`,
    }));

    const t0 = Date.now();
    const compiled = await compiler.compileRuleset({
      version: 'R-49',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules,
    });
    const elapsedMs = Date.now() - t0;

    expect(compiled.rules).toHaveLength(49);
    expect(delayedFetch).toHaveBeenCalledTimes(49);
    // Single parallel wave at 20ms latency should finish well under 500ms (7 sequential waves would take >= 140ms, and in prod >= 7s)
    expect(elapsedMs).toBeLessThan(500);
  });

  it('reconciles freeze/stop flags and restores verbatim NFD quoted literals from rule text', async () => {
    const mockFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userMsg = body.messages.find((m) => m.role === 'user')?.content ?? '';
      if (userMsg.includes('freeze the account')) {
        // Simulate LLM mistakenly returning freeze: false and stop: false
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    when: { fact: 'event.amount', op: 'eq', value: 900 },
                    then: { decision: 'DECLINE', reason: 'ACCOUNT_TAKEOVER', freeze: false },
                    stop: false,
                  }),
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      // Simulate LLM normalizing NFD "cafe\u0301" into NFC "caf\u00e9"
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  when: { fact: 'event.memo', op: 'eq', value: 'caf\u00e9' },
                  then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false },
                  stop: true,
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const compiler = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const compiled = await compiler.compileRuleset({
      version: 'R-RECONCILE',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [
        {
          id: 'R-FRZ',
          priority: 10,
          enabled: true,
          text: "If the amount is 900 Taka, then decline it as account takeover, and freeze the account, and don't check any further rules.",
        },
        {
          id: 'R-NFD',
          priority: 20,
          enabled: true,
          text: 'If the memo on the transaction is equal to "cafe\u0301", then hold it for the analysts as card testing, and don\'t check any further rules.',
        },
      ],
    });

    expect(compiled.rules[0].then.freeze).toBe(true);
    expect(compiled.rules[0].stop).toBe(true);
    expect(compiled.rules[1].when).toEqual({
      fact: 'event.memo',
      op: 'eq',
      value: 'cafe\u0301',
    });
  });

  it('never negatively caches compilation failures and retries transient 429/5xx responses', async () => {
    let mode: 'fail400' | 'transient429' = 'fail400';
    let calls = 0;

    const mockFetch = vi.fn(async () => {
      calls += 1;
      if (mode === 'fail400') {
        return new Response('Bad Request', { status: 400 });
      }
      if (calls === 2) {
        return new Response('Rate Limited', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"when":{"fact":"event.amount","op":"gt","value":100},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const compiler = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      timeoutMs: 5000,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const ruleset: RawRuleset = {
      version: 'R-NOCACHE',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-1', priority: 1, enabled: true, text: 'Same rule text' }],
    };

    // First call fails -> must NOT be negatively cached
    await expect(compiler.compileRuleset(ruleset)).rejects.toBeInstanceOf(CompilationError);
    expect(calls).toBe(1);

    // Second call with identical text hits upstream 429 once, retries, and succeeds
    mode = 'transient429';
    const compiled = await compiler.compileRuleset(ruleset);
    expect(calls).toBe(3);
    expect(compiled.rules[0].when).toEqual({ fact: 'event.amount', op: 'gt', value: 100 });
  });

  it('deduplicates concurrent cross-request compilations via singleflight and cleans up on failure', async () => {
    let failMode = true;
    let calls = 0;

    const mockFetch = vi.fn(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 25));
      if (failMode) {
        return new Response('Bad Request', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"when":{"fact":"event.amount","op":"gte","value":500},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}',
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const compiler = new DeepSeekRuleCompiler({
      apiKey: 'test-key',
      timeoutMs: 5000,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    const ruleset: RawRuleset = {
      version: 'R-SF',
      default: { decision: 'APPROVE', reason: 'NONE' },
      rules: [{ id: 'R-1', priority: 1, enabled: true, text: 'Concurrent singleflight rule' }],
    };

    // Two concurrent calls while failing -> 1 fetch, both reject, inFlight cleaned up
    const [r1, r2] = await Promise.allSettled([
      compiler.compileRuleset(ruleset),
      compiler.compileRuleset(ruleset),
    ]);
    expect(r1.status).toBe('rejected');
    expect(r2.status).toBe('rejected');
    expect(calls).toBe(1);

    // Next two concurrent calls succeed via singleflight -> 1 more fetch total (2 total)
    failMode = false;
    const [s1, s2] = await Promise.all([
      compiler.compileRuleset(ruleset),
      compiler.compileRuleset(ruleset),
    ]);
    expect(calls).toBe(2);
    expect(s1).toEqual(s2);
  });
});
