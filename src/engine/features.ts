import {
  MONEY_OUT_TYPES,
  type EventType,
  type NightWatchEvent,
} from '../types/events.js';
import type { CompiledRule, Condition } from '../types/rules.js';
import {
  parseDhakaDate,
  wholeMinutesBetween,
  type ParsedTimestamp,
} from '../utils/time.js';

export interface HistoryRecord {
  seq: number;
  event: NightWatchEvent;
  tsInfo: ParsedTimestamp;
}

export interface FeatureEvalContext {
  event: NightWatchEvent;
  tsInfo: ParsedTimestamp;
  accountBalanceBefore: number;
  confirmedFraudPayees: ReadonlySet<string>;
  history: readonly HistoryRecord[];
}

export const KNOWN_EVENT_FIELD_KEYWORDS = new Set([
  'event.type',
  'event.amount',
  'event.account_id',
  'event.customer.id',
  'event.customer.segment',
  'event.customer.age_band',
  'event.customer.account_age_days',
  'event.customer.last_active_days',
  'event.customer.avg_monthly_out',
  'event.customer.home_geo',
  'event.geo',
  'event.device_id',
  'event.rail',
  'event.memo',
  'event.counterparty.account_id',
  'event.counterparty.bank',
  'event.counterparty.name',
  'event.counterparty.first_seen',
  'event.agent_id',
  'event.card_id',
  'event.merchant.id',
  'event.merchant.category',
  'event.merchant.country',
  'event.entry_mode',
  'event.biller_category',
  'event.source',
  'event.source_country',
  'event.success',
  'event.old_device_id',
  'event.new_device_id',
  'event.method',
  'event.beneficiary.account_id',
  'event.beneficiary.bank',
  'event.beneficiary.name',
  'event.ref_seq',
  'event.verdict',
]);

export const BUILTIN_FACT_NAMES = new Set([
  'account.balance',
  'txn.hour',
  'txn.geo_is_home',
  'txn.amount_pct_of_monthly_avg',
  'counterparty.is_new',
  'counterparty.first_seen_days',
  'counterparty.confirmed_fraud',
  'counterparty.mins_since_beneficiary_add',
]);

type KeyExtractor = (event: NightWatchEvent) => unknown;

type FeatureSpec =
  | {
      kind: 'count' | 'sum_amount' | 'max_amount' | 'distinct';
      types: ReadonlySet<EventType>;
      key: KeyExtractor;
      windowMinutes: number;
      includeCurrent: boolean;
      filter?: (event: NightWatchEvent) => boolean;
      distinctField?: (event: NightWatchEvent) => unknown;
      emptyValue: number | null;
    }
  | {
      kind: 'mins_since';
      types: ReadonlySet<EventType>;
      key: KeyExtractor;
      filter?: (event: NightWatchEvent) => boolean;
    }
  | {
      kind: 'latest_field';
      types: ReadonlySet<EventType>;
      key: KeyExtractor;
      extractField: (event: NightWatchEvent) => unknown;
    };

const keyAccountId: KeyExtractor = (e) => ('account_id' in e ? e.account_id : undefined);
const keyCustomerId: KeyExtractor = (e) => ('customer' in e ? e.customer.id : undefined);
const keyCardId: KeyExtractor = (e) => ('card_id' in e ? e.card_id : undefined);
const keyDeviceId: KeyExtractor = (e) => ('device_id' in e ? e.device_id : undefined);
const keyCounterpartyAccountId: KeyExtractor = (e) =>
  e.type === 'TRANSFER' ? e.counterparty.account_id : undefined;

const TYPES_TRANSFER = new Set<EventType>(['TRANSFER']);
const TYPES_MFS = new Set<EventType>(['MFS_CASHOUT']);
const TYPES_CARD = new Set<EventType>(['CARD_TXN']);
const TYPES_BILL = new Set<EventType>(['BILL_PAY']);
const TYPES_LOGIN = new Set<EventType>(['LOGIN']);
const TYPES_DEVICE_CHANGE = new Set<EventType>(['DEVICE_CHANGE']);
const TYPES_PASSWORD_RESET = new Set<EventType>(['PASSWORD_RESET']);
const TYPES_SIM_SWAP = new Set<EventType>(['SIM_SWAP']);
const TYPES_OUT = new Set<EventType>(['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY']);
const TYPES_TRANSFER_MFS = new Set<EventType>(['TRANSFER', 'MFS_CASHOUT']);
const TYPES_TRANSFER_LOGIN = new Set<EventType>(['TRANSFER', 'LOGIN']);
const TYPES_LOGIN_TRANSFER = new Set<EventType>(['LOGIN', 'TRANSFER']);

const isFailedLogin = (e: NightWatchEvent) => e.type === 'LOGIN' && e.success === false;
const isSuccessLogin = (e: NightWatchEvent) => e.type === 'LOGIN' && e.success === true;

function buildFeatureSpecs(): Map<string, FeatureSpec> {
  const m = new Map<string, FeatureSpec>();

  m.set('f.agents_90m', {
    kind: 'distinct',
    types: TYPES_MFS,
    key: keyAccountId,
    windowMinutes: 90,
    includeCurrent: true,
    distinctField: (e) => (e.type === 'MFS_CASHOUT' ? e.agent_id : undefined),
    emptyValue: 0,
  });

  m.set('f.bills_20m', {
    kind: 'count',
    types: TYPES_BILL,
    key: keyAccountId,
    windowMinutes: 20,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.card_30m', {
    kind: 'count',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 30,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.card_cnt_5m', {
    kind: 'count',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 5,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.card_count_10m', {
    kind: 'count',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 10,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.card_max_120m', {
    kind: 'max_amount',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 120,
    includeCurrent: true,
    emptyValue: null,
  });

  m.set('f.card_max_30m', {
    kind: 'max_amount',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 30,
    includeCurrent: false,
    emptyValue: null,
  });

  m.set('f.card_txn_15m', {
    kind: 'count',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 15,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.cash_count_60m', {
    kind: 'count',
    types: TYPES_MFS,
    key: keyCustomerId,
    windowMinutes: 60,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.cash_max_45m', {
    kind: 'max_amount',
    types: TYPES_MFS,
    key: keyAccountId,
    windowMinutes: 45,
    includeCurrent: false,
    emptyValue: null,
  });

  m.set('f.cashouts_10m', {
    kind: 'count',
    types: TYPES_MFS,
    key: keyAccountId,
    windowMinutes: 10,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.cp_senders_30m', {
    kind: 'distinct',
    types: TYPES_TRANSFER,
    key: keyCounterpartyAccountId,
    windowMinutes: 30,
    includeCurrent: true,
    distinctField: (e) => ('account_id' in e ? e.account_id : undefined),
    emptyValue: 0,
  });

  m.set('f.cust_amt_60m', {
    kind: 'sum_amount',
    types: TYPES_TRANSFER_LOGIN,
    key: keyCustomerId,
    windowMinutes: 60,
    includeCurrent: false,
    emptyValue: 0,
  });

  m.set('f.dev_big_60m', {
    kind: 'count',
    types: TYPES_TRANSFER_MFS,
    key: keyDeviceId,
    windowMinutes: 60,
    includeCurrent: false,
    filter: (e) => 'amount' in e && typeof e.amount === 'number' && e.amount >= 10000,
    emptyValue: 0,
  });

  m.set('f.dev_fail_30m', {
    kind: 'count',
    types: TYPES_LOGIN,
    key: keyDeviceId,
    windowMinutes: 30,
    includeCurrent: false,
    filter: isFailedLogin,
    emptyValue: 0,
  });

  m.set('f.dev_people_60m', {
    kind: 'distinct',
    types: TYPES_LOGIN_TRANSFER,
    key: keyDeviceId,
    windowMinutes: 60,
    includeCurrent: false,
    distinctField: (e) => ('customer' in e ? e.customer.id : undefined),
    emptyValue: 0,
  });

  m.set('f.devices_60m', {
    kind: 'distinct',
    types: TYPES_LOGIN,
    key: keyCustomerId,
    windowMinutes: 60,
    includeCurrent: false,
    distinctField: (e) => ('device_id' in e ? e.device_id : undefined),
    emptyValue: 0,
  });

  m.set('f.failed_25m', {
    kind: 'count',
    types: TYPES_LOGIN,
    key: keyCustomerId,
    windowMinutes: 25,
    includeCurrent: false,
    filter: isFailedLogin,
    emptyValue: 0,
  });

  for (const n of [20, 30, 45, 60] as const) {
    m.set(`f.failed_logins_${n}m`, {
      kind: 'count',
      types: TYPES_LOGIN,
      key: keyCustomerId,
      windowMinutes: n,
      includeCurrent: false,
      filter: isFailedLogin,
      emptyValue: 0,
    });
  }

  m.set('f.last_memo', {
    kind: 'latest_field',
    types: TYPES_TRANSFER,
    key: keyAccountId,
    extractField: (e) => (e.type === 'TRANSFER' ? e.memo ?? null : null),
  });

  m.set('f.last_out_memo', {
    kind: 'latest_field',
    types: TYPES_TRANSFER_MFS,
    key: keyAccountId,
    extractField: (e) =>
      e.type === 'TRANSFER' || e.type === 'MFS_CASHOUT' ? e.memo ?? null : null,
  });

  m.set('f.last_reset_method', {
    kind: 'latest_field',
    types: TYPES_PASSWORD_RESET,
    key: keyCustomerId,
    extractField: (e) => (e.type === 'PASSWORD_RESET' ? e.method ?? null : null),
  });

  m.set('f.mins_since_device_change', {
    kind: 'mins_since',
    types: TYPES_DEVICE_CHANGE,
    key: keyCustomerId,
  });

  m.set('f.mins_since_fail', {
    kind: 'mins_since',
    types: TYPES_LOGIN,
    key: keyCustomerId,
    filter: isFailedLogin,
  });

  m.set('f.mins_since_login', {
    kind: 'mins_since',
    types: TYPES_LOGIN,
    key: keyCustomerId,
    filter: isSuccessLogin,
  });

  m.set('f.mins_since_out', {
    kind: 'mins_since',
    types: TYPES_OUT,
    key: keyAccountId,
  });

  m.set('f.mins_since_reset', {
    kind: 'mins_since',
    types: TYPES_PASSWORD_RESET,
    key: keyCustomerId,
  });

  m.set('f.mins_since_sim_swap', {
    kind: 'mins_since',
    types: TYPES_SIM_SWAP,
    key: keyCustomerId,
  });

  m.set('f.new_device', {
    kind: 'latest_field',
    types: TYPES_DEVICE_CHANGE,
    key: keyCustomerId,
    extractField: (e) => (e.type === 'DEVICE_CHANGE' ? e.new_device_id ?? null : null),
  });

  m.set('f.out_cnt_60m', {
    kind: 'count',
    types: TYPES_OUT,
    key: keyAccountId,
    windowMinutes: 60,
    includeCurrent: false,
    emptyValue: 0,
  });

  for (const n of [10, 15, 20, 25, 30] as const) {
    m.set(`f.out_count_${n}m`, {
      kind: 'count',
      types: TYPES_OUT,
      key: keyAccountId,
      windowMinutes: n,
      includeCurrent: false,
      emptyValue: 0,
    });
  }

  m.set('f.out_new_sum_90m', {
    kind: 'sum_amount',
    types: TYPES_TRANSFER,
    key: keyAccountId,
    windowMinutes: 90,
    includeCurrent: false,
    filter: (e) => e.type === 'TRANSFER' && e.counterparty.first_seen == null,
    emptyValue: 0,
  });

  m.set('f.out_sum_30m_inc', {
    kind: 'sum_amount',
    types: TYPES_OUT,
    key: keyAccountId,
    windowMinutes: 30,
    includeCurrent: true,
    emptyValue: 0,
  });

  for (const n of [15, 30, 60, 90] as const) {
    m.set(`f.out_sum_${n}m`, {
      kind: 'sum_amount',
      types: TYPES_OUT,
      key: keyAccountId,
      windowMinutes: n,
      includeCurrent: false,
      emptyValue: 0,
    });
  }

  m.set('f.payers_60m', {
    kind: 'distinct',
    types: TYPES_TRANSFER,
    key: keyCounterpartyAccountId,
    windowMinutes: 60,
    includeCurrent: false,
    distinctField: (e) => ('account_id' in e ? e.account_id : undefined),
    emptyValue: 0,
  });

  m.set('f.senders_15m', {
    kind: 'distinct',
    types: TYPES_TRANSFER,
    key: keyCounterpartyAccountId,
    windowMinutes: 15,
    includeCurrent: true,
    distinctField: (e) => ('account_id' in e ? e.account_id : undefined),
    emptyValue: 0,
  });

  m.set('f.senders_to_cp_60m', {
    kind: 'distinct',
    types: TYPES_TRANSFER,
    key: keyCounterpartyAccountId,
    windowMinutes: 60,
    includeCurrent: true,
    distinctField: (e) => ('account_id' in e ? e.account_id : undefined),
    emptyValue: 0,
  });

  m.set('f.small_card_10m', {
    kind: 'count',
    types: TYPES_CARD,
    key: keyCardId,
    windowMinutes: 10,
    includeCurrent: false,
    filter: (e) => 'amount' in e && typeof e.amount === 'number' && e.amount <= 100,
    emptyValue: 0,
  });

  m.set('f.tr_max_60m', {
    kind: 'max_amount',
    types: TYPES_TRANSFER,
    key: keyAccountId,
    windowMinutes: 60,
    includeCurrent: false,
    emptyValue: null,
  });

  return m;
}

export const KNOWN_FEATURE_SPECS: ReadonlyMap<string, FeatureSpec> = buildFeatureSpecs();

export function isKnownFactOrFeature(name: string): boolean {
  return (
    KNOWN_EVENT_FIELD_KEYWORDS.has(name) ||
    BUILTIN_FACT_NAMES.has(name) ||
    KNOWN_FEATURE_SPECS.has(name)
  );
}

export function isResponseFactKeyword(name: string): boolean {
  return BUILTIN_FACT_NAMES.has(name) || KNOWN_FEATURE_SPECS.has(name);
}

function collectConditionFacts(cond: Condition, out: Set<string>): void {
  if ('fact' in cond) {
    if (isResponseFactKeyword(cond.fact)) {
      out.add(cond.fact);
    }
    return;
  }
  if ('all' in cond) {
    for (const child of cond.all) {
      collectConditionFacts(child, out);
    }
    return;
  }
  if ('any' in cond) {
    for (const child of cond.any) {
      collectConditionFacts(child, out);
    }
    return;
  }
  if ('not' in cond) {
    collectConditionFacts(cond.not, out);
  }
}

/**
 * Collects all built-in facts and feature keywords referenced by enabled rules
 * in the ruleset (never disabled rules and never `event.*` fields).
 */
export function collectRequiredFacts(rules: readonly CompiledRule[]): string[] {
  const out = new Set<string>();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    collectConditionFacts(rule.when, out);
  }
  return Array.from(out);
}

function resolveEventPath(event: NightWatchEvent, factName: string): unknown {
  if (!KNOWN_EVENT_FIELD_KEYWORDS.has(factName)) {
    return null;
  }
  const parts = factName.slice('event.'.length).split('.');
  let cur: unknown = event;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object' || Array.isArray(cur)) {
      return null;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur === undefined ? null : cur;
}

function computeBuiltinFact(name: string, ctx: FeatureEvalContext): unknown {
  const { event, tsInfo } = ctx;
  const isMoneyOut = MONEY_OUT_TYPES.has(event.type);

  switch (name) {
    case 'account.balance':
      return isMoneyOut ? ctx.accountBalanceBefore : null;

    case 'txn.hour':
      return isMoneyOut ? tsInfo.hour : null;

    case 'txn.geo_is_home': {
      if (!isMoneyOut || !('geo' in event) || typeof event.geo !== 'string') {
        return null;
      }
      return event.geo === event.customer.home_geo;
    }

    case 'txn.amount_pct_of_monthly_avg': {
      if (!isMoneyOut || !('amount' in event) || !('customer' in event)) {
        return null;
      }
      const amt = BigInt(event.amount);
      const denom = BigInt(Math.max(1, event.customer.avg_monthly_out));
      return Number((amt * 100n) / denom);
    }

    case 'counterparty.is_new':
      return event.type === 'TRANSFER' ? event.counterparty.first_seen === null : null;

    case 'counterparty.first_seen_days': {
      if (event.type !== 'TRANSFER' || event.counterparty.first_seen === null) {
        return null;
      }
      const seenDay = parseDhakaDate(event.counterparty.first_seen);
      if (seenDay === null) return null;
      return tsInfo.dhakaDayNumber - seenDay;
    }

    case 'counterparty.confirmed_fraud':
      return event.type === 'TRANSFER'
        ? ctx.confirmedFraudPayees.has(event.counterparty.account_id)
        : null;

    case 'counterparty.mins_since_beneficiary_add': {
      if (event.type !== 'TRANSFER') {
        return null;
      }
      const customerId = event.customer.id;
      const targetAccount = event.counterparty.account_id;
      for (let i = ctx.history.length - 1; i >= 0; i--) {
        const rec = ctx.history[i];
        if (
          rec.event.type === 'BENEFICIARY_ADD' &&
          rec.event.customer.id === customerId &&
          rec.event.beneficiary.account_id === targetAccount
        ) {
          return wholeMinutesBetween(rec.tsInfo.epochMs, tsInfo.epochMs);
        }
      }
      return null;
    }

    default:
      return null;
  }
}

function isPresentKey(v: unknown): boolean {
  return v !== undefined && v !== null;
}

function computeFeature(name: string, ctx: FeatureEvalContext): unknown {
  const spec = KNOWN_FEATURE_SPECS.get(name);
  if (!spec) {
    return null;
  }

  const currentKey = spec.key(ctx.event);
  if (!isPresentKey(currentKey)) {
    return null;
  }

  const nowMs = ctx.tsInfo.epochMs;

  if (spec.kind === 'mins_since') {
    for (let i = ctx.history.length - 1; i >= 0; i--) {
      const rec = ctx.history[i];
      if (!spec.types.has(rec.event.type)) continue;
      if (spec.filter && !spec.filter(rec.event)) continue;
      const pastKey = spec.key(rec.event);
      if (pastKey === currentKey) {
        return wholeMinutesBetween(rec.tsInfo.epochMs, nowMs);
      }
    }
    return null;
  }

  if (spec.kind === 'latest_field') {
    for (let i = ctx.history.length - 1; i >= 0; i--) {
      const rec = ctx.history[i];
      if (!spec.types.has(rec.event.type)) continue;
      const pastKey = spec.key(rec.event);
      if (pastKey === currentKey) {
        const val = spec.extractField(rec.event);
        return val === undefined ? null : val;
      }
    }
    return null;
  }

  const minMs = nowMs - spec.windowMinutes * 60_000;

  let count = 0;
  let sum = 0;
  let maxVal: number | null = null;
  const distinctValues = spec.kind === 'distinct' ? new Set<string>() : null;

  const visit = (ev: NightWatchEvent) => {
    if (!spec.types.has(ev.type)) return;
    if (spec.filter && !spec.filter(ev)) return;

    if (spec.kind === 'count') {
      count += 1;
    } else if (spec.kind === 'sum_amount') {
      if ('amount' in ev && typeof ev.amount === 'number') {
        sum += ev.amount;
      }
    } else if (spec.kind === 'max_amount') {
      if ('amount' in ev && typeof ev.amount === 'number') {
        if (maxVal === null || ev.amount > maxVal) {
          maxVal = ev.amount;
        }
      }
    } else if (spec.kind === 'distinct' && distinctValues) {
      const val = spec.distinctField!(ev);
      if (val !== undefined && val !== null) {
        distinctValues.add(`${typeof val}:${String(val)}`);
      }
    }
  };

  for (let i = ctx.history.length - 1; i >= 0; i--) {
    const rec = ctx.history[i];
    if (rec.tsInfo.epochMs < minMs) {
      continue;
    }
    if (rec.tsInfo.epochMs > nowMs) {
      continue;
    }
    if (!spec.types.has(rec.event.type)) continue;
    const pastKey = spec.key(rec.event);
    if (pastKey !== currentKey) continue;
    visit(rec.event);
  }

  if (spec.includeCurrent) {
    visit(ctx.event);
  }

  if (spec.kind === 'count') return count;
  if (spec.kind === 'sum_amount') return sum;
  if (spec.kind === 'max_amount') return maxVal;
  if (spec.kind === 'distinct') return distinctValues!.size;
  return spec.emptyValue;
}

/**
 * Computes any keyword fact (`event.*`, built-in fact, or `f.*` feature) for the current event.
 */
export function resolveFactValue(name: string, ctx: FeatureEvalContext): unknown {
  if (name.startsWith('event.')) {
    return resolveEventPath(ctx.event, name);
  }
  if (BUILTIN_FACT_NAMES.has(name)) {
    return computeBuiltinFact(name, ctx);
  }
  if (KNOWN_FEATURE_SPECS.has(name)) {
    return computeFeature(name, ctx);
  }
  return null;
}
