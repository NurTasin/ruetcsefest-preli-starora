import {
  AGE_BANDS,
  ENTRY_MODES,
  EVENT_TYPES,
  MONEY_TYPES,
  RAILS,
  SEGMENTS,
  VERDICTS,
  type EventType,
  type NightWatchEvent,
} from '../types/events.js';
import type { ErrorCode } from '../types/responses.js';
import {
  parseDhakaDate,
  parseDhakaTimestamp,
  type ParsedTimestamp,
} from '../utils/time.js';

export interface SessionValidationInfo {
  accountIds: ReadonlySet<string>;
}

export type ValidationResult =
  | { ok: true; event: NightWatchEvent; tsInfo: ParsedTimestamp }
  | { ok: false; error: ErrorCode };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function hasPresentField(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null;
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function validateCustomerBlock(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  const requiredFields = [
    'id',
    'segment',
    'age_band',
    'account_age_days',
    'last_active_days',
    'avg_monthly_out',
    'home_geo',
  ] as const;

  for (const field of requiredFields) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }

  if (
    !isNonEmptyString(raw.id) ||
    typeof raw.segment !== 'string' ||
    !SEGMENTS.has(raw.segment as never) ||
    typeof raw.age_band !== 'string' ||
    !AGE_BANDS.has(raw.age_band as never) ||
    !isSafeInt(raw.account_age_days) ||
    raw.account_age_days < 0 ||
    !isSafeInt(raw.last_active_days) ||
    raw.last_active_days < 0 ||
    !isSafeInt(raw.avg_monthly_out) ||
    raw.avg_monthly_out < 0 ||
    typeof raw.home_geo !== 'string'
  ) {
    return 'INVALID_FIELD';
  }

  return null;
}

function validateCounterpartyBlock(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  for (const field of ['account_id', 'bank', 'name'] as const) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }
  // first_seen key itself is required, though its value may be null
  if (!Object.prototype.hasOwnProperty.call(raw, 'first_seen') || raw.first_seen === undefined) {
    return 'MISSING_FIELD';
  }

  if (
    !isNonEmptyString(raw.account_id) ||
    typeof raw.bank !== 'string' ||
    typeof raw.name !== 'string'
  ) {
    return 'INVALID_FIELD';
  }

  if (raw.first_seen !== null) {
    if (typeof raw.first_seen !== 'string' || parseDhakaDate(raw.first_seen) === null) {
      return 'INVALID_FIELD';
    }
  }

  return null;
}

function validateBeneficiaryBlock(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  for (const field of ['account_id', 'bank', 'name'] as const) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }
  if (
    !isNonEmptyString(raw.account_id) ||
    typeof raw.bank !== 'string' ||
    typeof raw.name !== 'string'
  ) {
    return 'INVALID_FIELD';
  }
  return null;
}

function validateMerchantBlock(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  for (const field of ['id', 'category', 'country'] as const) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }
  if (
    !isNonEmptyString(raw.id) ||
    typeof raw.category !== 'string' ||
    typeof raw.country !== 'string'
  ) {
    return 'INVALID_FIELD';
  }
  return null;
}

function validateRulesetShape(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  for (const field of ['version', 'default', 'rules'] as const) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }
  if (
    typeof raw.version !== 'string' ||
    !isPlainObject(raw.default) ||
    !Array.isArray(raw.rules)
  ) {
    return 'INVALID_FIELD';
  }
  if (!hasPresentField(raw.default, 'decision') || !hasPresentField(raw.default, 'reason')) {
    return 'MISSING_FIELD';
  }
  if (typeof raw.default.decision !== 'string' || typeof raw.default.reason !== 'string') {
    return 'INVALID_FIELD';
  }
  return null;
}

function validateSessionConfig(raw: unknown): ErrorCode | null {
  if (!isPlainObject(raw)) {
    return 'INVALID_FIELD';
  }
  const requiredFields = [
    'night_start',
    'night_end',
    'hold_capacity_per_hour',
    'gap_timeout_ms',
    'accounts',
    'rules',
  ] as const;

  for (const field of requiredFields) {
    if (!hasPresentField(raw, field)) {
      return 'MISSING_FIELD';
    }
  }

  if (
    typeof raw.night_start !== 'string' ||
    parseDhakaTimestamp(raw.night_start) === null ||
    typeof raw.night_end !== 'string' ||
    parseDhakaTimestamp(raw.night_end) === null ||
    !isSafeInt(raw.hold_capacity_per_hour) ||
    raw.hold_capacity_per_hour < 0 ||
    !isSafeInt(raw.gap_timeout_ms) ||
    raw.gap_timeout_ms <= 0 ||
    !Array.isArray(raw.accounts)
  ) {
    return 'INVALID_FIELD';
  }

  for (const acct of raw.accounts) {
    if (!isPlainObject(acct)) {
      return 'INVALID_FIELD';
    }
    if (
      !hasPresentField(acct, 'account_id') ||
      !hasPresentField(acct, 'customer_id') ||
      !hasPresentField(acct, 'balance')
    ) {
      return 'MISSING_FIELD';
    }
    if (
      !isNonEmptyString(acct.account_id) ||
      !isNonEmptyString(acct.customer_id) ||
      !isSafeInt(acct.balance)
    ) {
      return 'INVALID_FIELD';
    }
  }

  return validateRulesetShape(raw.rules);
}

/**
 * Validates an incoming `/decide` event JSON object and returns either the
 * typed event with parsed timestamp metadata, or the exact 400 error code.
 */
export function validateEvent(
  raw: unknown,
  sessionLookup: (sessionId: string) => SessionValidationInfo | undefined,
): ValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'MALFORMED_JSON' };
  }

  for (const field of ['session_id', 'seq', 'type', 'ts', 'received_at'] as const) {
    if (!hasPresentField(raw, field)) {
      return { ok: false, error: 'MISSING_FIELD' };
    }
  }

  if (!isNonEmptyString(raw.session_id) || !isSafeInt(raw.seq) || raw.seq < 1) {
    return { ok: false, error: 'INVALID_FIELD' };
  }

  if (typeof raw.type !== 'string') {
    return { ok: false, error: 'INVALID_FIELD' };
  }

  if (!EVENT_TYPES.has(raw.type as EventType)) {
    return { ok: false, error: 'UNKNOWN_TYPE' };
  }
  const eventType = raw.type as EventType;

  if (typeof raw.ts !== 'string' || typeof raw.received_at !== 'string') {
    return { ok: false, error: 'INVALID_FIELD' };
  }

  const tsInfo = parseDhakaTimestamp(raw.ts);
  const receivedAtInfo = parseDhakaTimestamp(raw.received_at);
  if (!tsInfo || !receivedAtInfo || receivedAtInfo.epochMs < tsInfo.epochMs) {
    return { ok: false, error: 'INVALID_FIELD' };
  }

  let sessionInfo: SessionValidationInfo | undefined;
  if (eventType !== 'SESSION_START') {
    sessionInfo = sessionLookup(raw.session_id);
    if (!sessionInfo) {
      return { ok: false, error: 'UNKNOWN_SESSION' };
    }
  }

  // Validate per-type required fields and types
  switch (eventType) {
    case 'SESSION_START': {
      if (!hasPresentField(raw, 'config')) {
        return { ok: false, error: 'MISSING_FIELD' };
      }
      const err = validateSessionConfig(raw.config);
      if (err) return { ok: false, error: err };
      break;
    }

    case 'SESSION_END':
      break;

    case 'RULES_UPDATE': {
      if (!hasPresentField(raw, 'rules')) {
        return { ok: false, error: 'MISSING_FIELD' };
      }
      const err = validateRulesetShape(raw.rules);
      if (err) return { ok: false, error: err };
      break;
    }

    case 'ANALYST_VERDICT': {
      if (!hasPresentField(raw, 'ref_seq') || !hasPresentField(raw, 'verdict')) {
        return { ok: false, error: 'MISSING_FIELD' };
      }
      if (
        !isSafeInt(raw.ref_seq) ||
        raw.ref_seq < 1 ||
        typeof raw.verdict !== 'string' ||
        !VERDICTS.has(raw.verdict as never)
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'SIM_SWAP': {
      if (!hasPresentField(raw, 'customer')) {
        return { ok: false, error: 'MISSING_FIELD' };
      }
      const err = validateCustomerBlock(raw.customer);
      if (err) return { ok: false, error: err };
      break;
    }

    case 'LOGIN': {
      for (const f of ['customer', 'device_id', 'geo', 'success'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (
        !isNonEmptyString(raw.device_id) ||
        typeof raw.geo !== 'string' ||
        typeof raw.success !== 'boolean'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'DEVICE_CHANGE': {
      for (const f of ['customer', 'old_device_id', 'new_device_id'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (!isNonEmptyString(raw.old_device_id) || !isNonEmptyString(raw.new_device_id)) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'PASSWORD_RESET': {
      for (const f of ['customer', 'device_id', 'method'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (!isNonEmptyString(raw.device_id) || typeof raw.method !== 'string') {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'BENEFICIARY_ADD': {
      for (const f of ['customer', 'beneficiary'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      const benErr = validateBeneficiaryBlock(raw.beneficiary);
      if (benErr) return { ok: false, error: benErr };
      break;
    }

    case 'BILL_PAY': {
      for (const f of ['customer', 'account_id', 'amount', 'biller_category'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        typeof raw.biller_category !== 'string'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'CARD_TXN': {
      for (const f of [
        'customer',
        'account_id',
        'amount',
        'card_id',
        'merchant',
        'entry_mode',
      ] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      const merchErr = validateMerchantBlock(raw.merchant);
      if (merchErr) return { ok: false, error: merchErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        !isNonEmptyString(raw.card_id) ||
        typeof raw.entry_mode !== 'string' ||
        !ENTRY_MODES.has(raw.entry_mode as never)
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'MFS_CASHOUT': {
      for (const f of ['customer', 'account_id', 'amount', 'agent_id', 'geo'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        !isNonEmptyString(raw.agent_id) ||
        typeof raw.geo !== 'string'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      if (raw.memo !== undefined && raw.memo !== null && typeof raw.memo !== 'string') {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'TRANSFER': {
      for (const f of [
        'customer',
        'account_id',
        'amount',
        'rail',
        'device_id',
        'geo',
        'counterparty',
      ] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      const cpErr = validateCounterpartyBlock(raw.counterparty);
      if (cpErr) return { ok: false, error: cpErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        typeof raw.rail !== 'string' ||
        !RAILS.has(raw.rail as never) ||
        !isNonEmptyString(raw.device_id) ||
        typeof raw.geo !== 'string'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      if (raw.memo !== undefined && raw.memo !== null && typeof raw.memo !== 'string') {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'SALARY_CREDIT': {
      for (const f of ['customer', 'account_id', 'amount', 'source'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        typeof raw.source !== 'string'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }

    case 'REMITTANCE_IN': {
      for (const f of ['customer', 'account_id', 'amount', 'source_country'] as const) {
        if (!hasPresentField(raw, f)) {
          return { ok: false, error: 'MISSING_FIELD' };
        }
      }
      const custErr = validateCustomerBlock(raw.customer);
      if (custErr) return { ok: false, error: custErr };
      if (
        !isNonEmptyString(raw.account_id) ||
        !isSafeInt(raw.amount) ||
        raw.amount <= 0 ||
        typeof raw.source_country !== 'string'
      ) {
        return { ok: false, error: 'INVALID_FIELD' };
      }
      break;
    }
  }

  // Account existence checks on money events
  if (MONEY_TYPES.has(eventType) && sessionInfo) {
    const accountId = raw.account_id as string;
    if (!sessionInfo.accountIds.has(accountId)) {
      return { ok: false, error: 'UNKNOWN_ACCOUNT' };
    }
    if (eventType === 'TRANSFER' && raw.rail === 'INTERNAL') {
      const cp = raw.counterparty as { account_id: string };
      if (!sessionInfo.accountIds.has(cp.account_id)) {
        return { ok: false, error: 'UNKNOWN_ACCOUNT' };
      }
    }
  }

  return {
    ok: true,
    event: raw as unknown as NightWatchEvent,
    tsInfo,
  };
}
