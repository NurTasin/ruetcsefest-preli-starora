import type { FraudReason } from '../types/responses.js';
import type {
  CompiledRule,
  CompiledRuleset,
  Condition,
  RuleDecision,
  RuleOperator,
} from '../types/rules.js';
import { compareCodePoints } from '../utils/canonical.js';
import { resolveFactValue, type FeatureEvalContext } from './features.js';

export interface RuleEvalResult {
  decision: RuleDecision;
  reason_codes: FraudReason[];
  matched_rules: string[];
  shouldFreeze: boolean;
  facts: Record<string, unknown>;
}

const DECISION_SEVERITY: Record<RuleDecision, number> = {
  APPROVE: 0,
  HOLD: 1,
  DECLINE: 2,
};

function isMissing(v: unknown): boolean {
  return v === undefined || v === null;
}

function isStrictEqual(a: unknown, b: unknown): boolean {
  return typeof a === typeof b && a === b;
}

function evalLeaf(op: RuleOperator, factVal: unknown, ruleVal: unknown): boolean {
  if (op === 'is_missing') {
    return isMissing(factVal);
  }

  // Every other operator returns false when the fact is missing or null
  if (isMissing(factVal)) {
    return false;
  }

  switch (op) {
    case 'eq':
      return isStrictEqual(factVal, ruleVal);

    case 'neq':
      // Returns false if ruleVal has a different type (type mismatch)
      if (isMissing(ruleVal) || typeof factVal !== typeof ruleVal) {
        return false;
      }
      return factVal !== ruleVal;

    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof factVal !== 'number' || typeof ruleVal !== 'number') {
        return false;
      }
      if (op === 'gt') return factVal > ruleVal;
      if (op === 'gte') return factVal >= ruleVal;
      if (op === 'lt') return factVal < ruleVal;
      return factVal <= ruleVal;
    }

    case 'in': {
      if (!Array.isArray(ruleVal)) return false;
      return ruleVal.some((elem) => isStrictEqual(factVal, elem));
    }

    case 'not_in': {
      if (!Array.isArray(ruleVal)) return false;
      return !ruleVal.some((elem) => isStrictEqual(factVal, elem));
    }

    case 'contains_any': {
      if (typeof factVal !== 'string' || !Array.isArray(ruleVal)) {
        return false;
      }
      const haystack = factVal.normalize('NFC').toLowerCase();
      for (const item of ruleVal) {
        if (typeof item !== 'string') continue;
        const needle = item.normalize('NFC').toLowerCase();
        if (haystack.includes(needle)) {
          return true;
        }
      }
      return false;
    }
  }
}

export function evaluateCondition(
  cond: Condition,
  getFact: (name: string) => unknown,
): boolean {
  if ('fact' in cond) {
    return evalLeaf(cond.op, getFact(cond.fact), cond.value);
  }
  if ('all' in cond) {
    for (const child of cond.all) {
      if (!evaluateCondition(child, getFact)) {
        return false;
      }
    }
    return true;
  }
  if ('any' in cond) {
    for (const child of cond.any) {
      if (evaluateCondition(child, getFact)) {
        return true;
      }
    }
    return false;
  }
  if ('not' in cond) {
    return !evaluateCondition(cond.not, getFact);
  }
  return false;
}

/**
 * Evaluates a compiled ruleset against the current event context,
 * returning the decision, reason codes, matched rule IDs, freeze flag,
 * and precomputed `facts` object for all enabled rules' built-in facts & features.
 */
export function evaluateRuleset(
  ruleset: CompiledRuleset,
  ctx: FeatureEvalContext,
): RuleEvalResult {
  const factCache = new Map<string, unknown>();
  const getFact = (name: string): unknown => {
    if (factCache.has(name)) {
      return factCache.get(name);
    }
    const val = resolveFactValue(name, ctx);
    factCache.set(name, val);
    return val;
  };

  // Precompute all required built-in facts and features from enabled rules
  const factsRecord: Record<string, unknown> = {};
  for (const factName of ruleset.requiredFacts) {
    factsRecord[factName] = getFact(factName);
  }

  const enabledRules = ruleset.rules
    .filter((r) => r.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) {
        return a.priority - b.priority;
      }
      return compareCodePoints(a.id, b.id);
    });

  const matched: CompiledRule[] = [];
  for (const rule of enabledRules) {
    if (evaluateCondition(rule.when, getFact)) {
      matched.push(rule);
      if (rule.stop) {
        break;
      }
    }
  }

  if (matched.length === 0) {
    return {
      decision: ruleset.default.decision,
      reason_codes: [ruleset.default.reason],
      matched_rules: [],
      shouldFreeze: false,
      facts: factsRecord,
    };
  }

  let bestDecision: RuleDecision = 'APPROVE';
  const matchedIds: string[] = [];

  for (const r of matched) {
    matchedIds.push(r.id);
    if (DECISION_SEVERITY[r.then.decision] > DECISION_SEVERITY[bestDecision]) {
      bestDecision = r.then.decision;
    }
  }

  const reasonSet = new Set<FraudReason>();
  for (const r of matched) {
    if (r.then.decision === bestDecision && r.then.reason !== 'NONE') {
      reasonSet.add(r.then.reason);
    }
  }

  const reason_codes: FraudReason[] =
    reasonSet.size > 0 ? Array.from(reasonSet) : ['NONE'];

  const shouldFreeze =
    bestDecision === 'DECLINE' &&
    matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze === true);

  return {
    decision: bestDecision,
    reason_codes,
    matched_rules: matchedIds,
    shouldFreeze,
    facts: factsRecord,
  };
}
