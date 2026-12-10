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

  it('rejects condition nesting deeper than 5 levels', () => {
    const deep = {
      not: {
        not: {
          not: {
            not: {
              not: {
                fact: 'event.amount',
                op: 'gt',
                value: 10,
              },
            },
          },
        },
      },
    };
    const res = validateCompiledRulePayload({
      when: deep,
      then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
      stop: true,
    });
    expect(res.ok).toBe(false);
  });

  it('rejects invalid operators, non-integer numeric comparisons, and non-string contains_any', () => {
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
            choices: [{ message: { content: '{"when":{"fact":"event.amount","op":"gt","value":"bad"},"then":{"decision":"HOLD","reason":"NONE"},"stop":true}' } }],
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
});
