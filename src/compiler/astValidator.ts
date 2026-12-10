import { FRAUD_REASONS, type FraudReason } from '../types/responses.js';
import {
  RULE_DECISIONS,
  RULE_OPERATORS,
  type Condition,
  type RuleDecision,
  type RuleOperator,
} from '../types/rules.js';

export interface ValidatedCompiledRulePayload {
  when: Condition;
  then: {
    decision: RuleDecision;
    reason: FraudReason;
    freeze: boolean;
  };
  stop: boolean;
}

export type AstValidationResult =
  | { ok: true; value: ValidatedCompiledRulePayload }
  | { ok: false; reason: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validateCondition(node: unknown, depth: number): string | null {
  if (depth > 16) {
    return 'Condition nesting depth exceeds maximum of 16';
  }
  if (!isPlainObject(node)) {
    return 'Condition node must be a plain object';
  }

  const hasFact = Object.prototype.hasOwnProperty.call(node, 'fact');
  const hasAll = Object.prototype.hasOwnProperty.call(node, 'all');
  const hasAny = Object.prototype.hasOwnProperty.call(node, 'any');
  const hasNot = Object.prototype.hasOwnProperty.call(node, 'not');

  const kindCount = Number(hasFact) + Number(hasAll) + Number(hasAny) + Number(hasNot);
  if (kindCount !== 1) {
    return 'Condition node must have exactly one of fact, all, any, or not';
  }

  if (hasAll) {
    if (!Array.isArray(node.all)) {
      return '"all" must be an array';
    }
    for (const child of node.all) {
      const err = validateCondition(child, depth + 1);
      if (err) return err;
    }
    return null;
  }

  if (hasAny) {
    if (!Array.isArray(node.any)) {
      return '"any" must be an array';
    }
    for (const child of node.any) {
      const err = validateCondition(child, depth + 1);
      if (err) return err;
    }
    return null;
  }

  if (hasNot) {
    return validateCondition(node.not, depth + 1);
  }

  // Leaf condition
  if (typeof node.fact !== 'string' || node.fact.length === 0) {
    return 'Leaf "fact" must be a non-empty string';
  }
  if (typeof node.op !== 'string' || !RULE_OPERATORS.has(node.op as RuleOperator)) {
    return `Invalid operator: ${String(node.op)}`;
  }

  const op = node.op as RuleOperator;
  if (op === 'is_missing') {
    return null;
  }

  if (!Object.prototype.hasOwnProperty.call(node, 'value') || node.value === undefined) {
    return `Operator "${op}" requires a "value" field`;
  }

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    const t = typeof node.value;
    if (node.value !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
      return `Operator "${op}" requires a JSON primitive value`;
    }
    if (typeof node.value === 'number' && !Number.isSafeInteger(node.value)) {
      return `Operator "${op}" requires an integer when value is numeric`;
    }
  } else if (op === 'in' || op === 'not_in') {
    if (!Array.isArray(node.value)) {
      return `Operator "${op}" requires an array value`;
    }
  } else if (op === 'contains_any') {
    if (
      !Array.isArray(node.value) ||
      !node.value.every((el) => typeof el === 'string')
    ) {
      return 'Operator "contains_any" requires an array of strings';
    }
  } else {
    // eq | neq
    const t = typeof node.value;
    if (node.value !== null && t !== 'string' && t !== 'number' && t !== 'boolean') {
      return `Operator "${op}" requires a JSON primitive value`;
    }
  }

  return null;
}

/**
 * Strictly validates and normalizes a compiled rule AST produced by the LLM.
 */
export function validateCompiledRulePayload(raw: unknown): AstValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'Root compiled rule must be a JSON object' };
  }

  if (!Object.prototype.hasOwnProperty.call(raw, 'when')) {
    return { ok: false, reason: 'Missing "when" field' };
  }
  const whenErr = validateCondition(raw.when, 1);
  if (whenErr) {
    return { ok: false, reason: whenErr };
  }

  if (!isPlainObject(raw.then)) {
    return { ok: false, reason: 'Missing or invalid "then" object' };
  }
  if (
    typeof raw.then.decision !== 'string' ||
    !RULE_DECISIONS.has(raw.then.decision as RuleDecision)
  ) {
    return { ok: false, reason: `Invalid then.decision: ${String(raw.then.decision)}` };
  }
  if (
    typeof raw.then.reason !== 'string' ||
    !FRAUD_REASONS.has(raw.then.reason as FraudReason)
  ) {
    return { ok: false, reason: `Invalid then.reason: ${String(raw.then.reason)}` };
  }

  if (raw.then.freeze !== undefined && typeof raw.then.freeze !== 'boolean') {
    return { ok: false, reason: 'then.freeze must be a boolean when provided' };
  }
  if (typeof raw.stop !== 'boolean') {
    return { ok: false, reason: 'stop must be a boolean' };
  }

  const decision = raw.then.decision as RuleDecision;
  const freeze = decision === 'DECLINE' ? Boolean(raw.then.freeze) : false;

  return {
    ok: true,
    value: {
      when: raw.when as Condition,
      then: {
        decision,
        reason: raw.then.reason as FraudReason,
        freeze,
      },
      stop: raw.stop,
    },
  };
}
