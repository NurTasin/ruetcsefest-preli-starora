import type { FraudReason } from './responses.js';

export const RULE_OPERATORS = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'contains_any',
  'is_missing',
] as const);

export type RuleOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'not_in'
  | 'contains_any'
  | 'is_missing';

export type RuleDecision = 'APPROVE' | 'HOLD' | 'DECLINE';

export const RULE_DECISIONS = new Set<RuleDecision>(['APPROVE', 'HOLD', 'DECLINE']);

export interface LeafCondition {
  fact: string;
  op: RuleOperator;
  value?: unknown;
}

export interface AllCondition {
  all: Condition[];
}

export interface AnyCondition {
  any: Condition[];
}

export interface NotCondition {
  not: Condition;
}

export type Condition = LeafCondition | AllCondition | AnyCondition | NotCondition;

export interface CompiledRule {
  id: string;
  priority: number;
  enabled: boolean;
  when: Condition;
  then: {
    decision: RuleDecision;
    reason: FraudReason;
    freeze: boolean;
  };
  stop: boolean;
}

export interface CompiledRuleset {
  version: string;
  default: {
    decision: RuleDecision;
    reason: FraudReason;
  };
  rules: CompiledRule[];
  requiredFacts: string[];
}
