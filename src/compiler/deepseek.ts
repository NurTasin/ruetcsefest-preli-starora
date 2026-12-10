import { createHash } from 'node:crypto';
import { collectRequiredFacts } from '../engine/features.js';
import type { RawRule, RawRuleset } from '../types/events.js';
import type { CompiledRule, CompiledRuleset } from '../types/rules.js';
import {
  validateCompiledRulePayload,
  type ValidatedCompiledRulePayload,
} from './astValidator.js';
import { COMPILER_SYSTEM_PROMPT } from './prompt.js';
import { CompilationError, type RuleCompiler } from './types.js';

export interface DeepSeekCompilerOptions {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  maxConcurrency?: number;
  cacheSize?: number;
  fetchFn?: typeof fetch;
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export class DeepSeekRuleCompiler implements RuleCompiler {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxConcurrency: number;
  private readonly cacheSize: number;
  private readonly fetchFn: typeof fetch;
  private readonly cache = new Map<string, ValidatedCompiledRulePayload>();

  constructor(options: DeepSeekCompilerOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.deepseek.com').replace(/\/+$/, '');
    this.model = options.model ?? 'deepseek-chat';
    this.timeoutMs = options.timeoutMs ?? 7200;
    this.maxConcurrency = options.maxConcurrency ?? 50;
    this.cacheSize = options.cacheSize ?? 10_000;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private getCacheKey(text: string): string {
    return createHash('sha256').update(text).digest('hex');
  }

  private setCache(key: string, value: ValidatedCompiledRulePayload): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.cacheSize) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, value);
  }

  private async callChatCompletion(
    messages: ChatMessage[],
    remainingMs: number,
  ): Promise<string> {
    if (remainingMs <= 100) {
      throw new CompilationError('Compiler timeout budget exhausted');
    }

    const res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages,
      }),
      signal: AbortSignal.timeout(remainingMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new CompilationError(
        `DeepSeek API error ${res.status}: ${errText.slice(0, 200)}`,
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new CompilationError('Empty completion content from DeepSeek');
    }
    return content;
  }

  private async compileRuleText(
    ruleText: string,
    deadlineMs: number,
  ): Promise<ValidatedCompiledRulePayload> {
    const cacheKey = this.getCacheKey(ruleText);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    if (!this.apiKey) {
      throw new CompilationError('DEEPSEEK_API_KEY is not configured');
    }

    const userPrompt = `Compile the following rule text into JSON:\n<rule_text>${ruleText}</rule_text>`;
    const messages: ChatMessage[] = [
      { role: 'system', content: COMPILER_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ];

    const firstRaw = await this.callChatCompletion(messages, deadlineMs - Date.now());
    let firstError = '';

    try {
      const parsed: unknown = JSON.parse(firstRaw);
      const validated = validateCompiledRulePayload(parsed);
      if (validated.ok) {
        this.setCache(cacheKey, validated.value);
        return validated.value;
      }
      firstError = validated.reason;
    } catch (e) {
      firstError = e instanceof Error ? e.message : 'Invalid JSON';
    }

    // One targeted retry if enough budget remains
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 1500) {
      throw new CompilationError(`Compilation failed: ${firstError}`);
    }

    const retryMessages: ChatMessage[] = [
      ...messages,
      { role: 'assistant', content: firstRaw },
      {
        role: 'user',
        content: `Your JSON failed validation with error: ${firstError}. Fix it and output ONLY valid JSON matching the schema.`,
      },
    ];

    const secondRaw = await this.callChatCompletion(retryMessages, remainingMs);
    let secondParsed: unknown;
    try {
      secondParsed = JSON.parse(secondRaw);
    } catch (e) {
      throw new CompilationError(
        `Retry produced invalid JSON: ${e instanceof Error ? e.message : 'parse error'}`,
      );
    }

    const secondValidated = validateCompiledRulePayload(secondParsed);
    if (!secondValidated.ok) {
      throw new CompilationError(`Retry AST validation failed: ${secondValidated.reason}`);
    }

    this.setCache(cacheKey, secondValidated.value);
    return secondValidated.value;
  }

  public async compileRuleset(raw: RawRuleset): Promise<CompiledRuleset> {
    const deadlineMs = Date.now() + this.timeoutMs;

    const enabledRules = raw.rules.filter((r) => r.enabled);
    const uniqueTexts = Array.from(new Set(enabledRules.map((r) => r.text)));

    // Deduplicate concurrent compilation of identical rule texts within the ruleset
    const compiledByText = new Map<string, ValidatedCompiledRulePayload>();

    if (uniqueTexts.length > 0) {
      let idx = 0;
      const workerCount = Math.min(this.maxConcurrency, uniqueTexts.length);

      const workers = Array.from({ length: workerCount }, async () => {
        while (idx < uniqueTexts.length) {
          const text = uniqueTexts[idx++];
          const compiled = await this.compileRuleText(text, deadlineMs);
          compiledByText.set(text, compiled);
        }
      });

      try {
        await Promise.all(workers);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unknown compilation error';
        console.warn(`[DeepSeekRuleCompiler] compilation failed for ruleset ${raw.version}: ${msg}`);
        if (err instanceof CompilationError) {
          throw err;
        }
        throw new CompilationError(msg);
      }
    }

    const compiledRules: CompiledRule[] = raw.rules.map((r: RawRule) => {
      if (!r.enabled) {
        return {
          id: r.id,
          priority: r.priority,
          enabled: false,
          when: { all: [] },
          then: { decision: 'APPROVE', reason: 'NONE', freeze: false },
          stop: false,
        };
      }

      const payload = compiledByText.get(r.text)!;
      return {
        id: r.id,
        priority: r.priority,
        enabled: true,
        when: payload.when,
        then: payload.then,
        stop: payload.stop,
      };
    });

    const defaultDecision =
      raw.default.decision === 'HOLD' || raw.default.decision === 'DECLINE'
        ? raw.default.decision
        : 'APPROVE';
    const defaultReason =
      raw.default.reason === 'ACCOUNT_TAKEOVER' ||
      raw.default.reason === 'MULE_ACTIVITY' ||
      raw.default.reason === 'SOCIAL_ENGINEERING_SCAM' ||
      raw.default.reason === 'CARD_TESTING' ||
      raw.default.reason === 'DORMANT_REACTIVATION'
        ? raw.default.reason
        : 'NONE';

    return {
      version: raw.version,
      default: { decision: defaultDecision, reason: defaultReason },
      rules: compiledRules,
      requiredFacts: collectRequiredFacts(compiledRules),
    };
  }
}
