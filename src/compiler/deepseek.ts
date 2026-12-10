import { createHash } from 'node:crypto';
import { collectRequiredFacts } from '../engine/features.js';
import type { RawRule, RawRuleset } from '../types/events.js';
import type { CompiledRule, CompiledRuleset, Condition } from '../types/rules.js';
import {
  validateCompiledRulePayload,
  type ValidatedCompiledRulePayload,
} from './astValidator.js';
import { COMPILER_SYSTEM_PROMPT } from './prompt.js';
import { CompilationError, type RuleCompiler } from './types.js';

function extractNonNfcQuotedLiterals(ruleText: string): Map<string, string> {
  const nfcMap = new Map<string, string>();
  const ambiguous = new Set<string>();
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ruleText)) !== null) {
    const raw = m[1].replace(/\\(["\\])/g, '$1');
    const nfc = raw.normalize('NFC');
    if (raw !== nfc) {
      const existing = nfcMap.get(nfc);
      if (existing !== undefined && existing !== raw) {
        ambiguous.add(nfc);
        nfcMap.delete(nfc);
      } else if (!ambiguous.has(nfc)) {
        nfcMap.set(nfc, raw);
      }
    }
  }
  return nfcMap;
}

function restoreLiteralsInValue(val: unknown, nfcMap: Map<string, string>): unknown {
  if (typeof val === 'string') {
    return nfcMap.get(val.normalize('NFC')) ?? val;
  }
  if (Array.isArray(val)) {
    return val.map((item) =>
      typeof item === 'string' ? (nfcMap.get(item.normalize('NFC')) ?? item) : item,
    );
  }
  return val;
}

function restoreLiteralsInCondition(
  cond: Condition,
  nfcMap: Map<string, string>,
): Condition {
  if ('fact' in cond) {
    if (cond.value === undefined) return cond;
    return { ...cond, value: restoreLiteralsInValue(cond.value, nfcMap) };
  }
  if ('all' in cond) {
    return { all: cond.all.map((c) => restoreLiteralsInCondition(c, nfcMap)) };
  }
  if ('any' in cond) {
    return { any: cond.any.map((c) => restoreLiteralsInCondition(c, nfcMap)) };
  }
  if ('not' in cond) {
    return { not: restoreLiteralsInCondition(cond.not, nfcMap) };
  }
  return cond;
}

/**
 * Reconciles fixed §1.7 outcome phrases (freeze/stop) and restores exact
 * non-NFC quoted string literals from the source rule text.
 */
export function reconcileWithRuleText(
  ruleText: string,
  payload: ValidatedCompiledRulePayload,
): ValidatedCompiledRulePayload {
  let freeze = payload.then.freeze;
  if (payload.then.decision === 'DECLINE') {
    if (
      /\bfreeze\s+the\s+account\b/i.test(ruleText) &&
      !/\b(?:don['’]t|do\s+not|not)\s+freeze\b/i.test(ruleText)
    ) {
      freeze = true;
    } else if (!/\bfreeze\b/i.test(ruleText)) {
      freeze = false;
    }
  } else {
    freeze = false;
  }

  let stop = payload.stop;
  if (/don['’]t\s+check\s+any\s+further\s+rules/i.test(ruleText)) {
    stop = true;
  } else if (/keep\s+checking\s+the\s+rest/i.test(ruleText)) {
    stop = false;
  }

  const nfcMap = extractNonNfcQuotedLiterals(ruleText);
  const when =
    nfcMap.size > 0 ? restoreLiteralsInCondition(payload.when, nfcMap) : payload.when;

  return {
    when,
    then: {
      decision: payload.then.decision,
      reason: payload.then.reason,
      freeze,
    },
    stop,
  };
}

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
  private readonly inFlight = new Map<string, Promise<ValidatedCompiledRulePayload>>();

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
    deadlineMs: number,
  ): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 150) {
        throw new CompilationError('Compiler timeout budget exhausted');
      }

      const attemptTimeoutMs =
        attempt === 0 && remainingMs > 5000 ? 4200 : remainingMs;

      let res: Response;
      try {
        res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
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
          signal: AbortSignal.timeout(attemptTimeoutMs),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        if (attempt === 0 && deadlineMs - Date.now() > 1200) {
          await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 150)));
          continue;
        }
        throw new CompilationError(`DeepSeek request failed: ${msg}`);
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const isTransient = res.status === 429 || res.status >= 500;
        if (isTransient && attempt === 0 && deadlineMs - Date.now() > 1200) {
          await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 150)));
          continue;
        }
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

    throw new CompilationError('DeepSeek completion failed after retries');
  }

  private async executeCompileRuleText(
    ruleText: string,
    cacheKey: string,
    deadlineMs: number,
  ): Promise<ValidatedCompiledRulePayload> {
    const userPrompt = `Compile the following rule text into JSON:\n<rule_text>${ruleText}</rule_text>`;
    const messages: ChatMessage[] = [
      { role: 'system', content: COMPILER_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ];

    const firstRaw = await this.callChatCompletion(messages, deadlineMs);
    let firstError = '';

    try {
      const parsed: unknown = JSON.parse(firstRaw);
      const validated = validateCompiledRulePayload(parsed);
      if (validated.ok) {
        const reconciled = reconcileWithRuleText(ruleText, validated.value);
        this.setCache(cacheKey, reconciled);
        return reconciled;
      }
      firstError = validated.reason;
    } catch (e) {
      firstError = e instanceof Error ? e.message : 'Invalid JSON';
    }

    // One targeted AST-fix retry if enough budget remains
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

    const secondRaw = await this.callChatCompletion(retryMessages, deadlineMs);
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

    const reconciled = reconcileWithRuleText(ruleText, secondValidated.value);
    this.setCache(cacheKey, reconciled);
    return reconciled;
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

    const existingInFlight = this.inFlight.get(cacheKey);
    if (existingInFlight) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 100) {
        throw new CompilationError('Compiler timeout budget exhausted');
      }
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          existingInFlight,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new CompilationError('Compiler timeout budget exhausted')),
              remainingMs,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    const promise = this.executeCompileRuleText(ruleText, cacheKey, deadlineMs).finally(
      () => {
        if (this.inFlight.get(cacheKey) === promise) {
          this.inFlight.delete(cacheKey);
        }
      },
    );
    this.inFlight.set(cacheKey, promise);
    return promise;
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
