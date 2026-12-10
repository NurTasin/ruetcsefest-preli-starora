import type { ParsedTimestamp } from '../utils/time.js';

export const EVENT_TYPES = new Set([
  'ANALYST_VERDICT',
  'BENEFICIARY_ADD',
  'BILL_PAY',
  'CARD_TXN',
  'DEVICE_CHANGE',
  'LOGIN',
  'MFS_CASHOUT',
  'PASSWORD_RESET',
  'REMITTANCE_IN',
  'RULES_UPDATE',
  'SALARY_CREDIT',
  'SESSION_END',
  'SESSION_START',
  'SIM_SWAP',
  'TRANSFER',
] as const);

export type EventType =
  | 'ANALYST_VERDICT'
  | 'BENEFICIARY_ADD'
  | 'BILL_PAY'
  | 'CARD_TXN'
  | 'DEVICE_CHANGE'
  | 'LOGIN'
  | 'MFS_CASHOUT'
  | 'PASSWORD_RESET'
  | 'REMITTANCE_IN'
  | 'RULES_UPDATE'
  | 'SALARY_CREDIT'
  | 'SESSION_END'
  | 'SESSION_START'
  | 'SIM_SWAP'
  | 'TRANSFER';

export const MONEY_IN_TYPES = new Set<EventType>(['SALARY_CREDIT', 'REMITTANCE_IN']);

export const MONEY_OUT_TYPES = new Set<EventType>([
  'TRANSFER',
  'MFS_CASHOUT',
  'CARD_TXN',
  'BILL_PAY',
]);

export const MONEY_TYPES = new Set<EventType>([
  ...MONEY_IN_TYPES,
  ...MONEY_OUT_TYPES,
]);

export const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'] as const);
export type Rail = 'NPSB' | 'BEFTN' | 'RTGS' | 'INTERNAL';

export const ENTRY_MODES = new Set(['ONLINE', 'POS'] as const);
export type EntryMode = 'ONLINE' | 'POS';

export const VERDICTS = new Set(['FRAUD', 'LEGIT'] as const);
export type Verdict = 'FRAUD' | 'LEGIT';

export const SEGMENTS = new Set([
  'STUDENT',
  'SALARIED',
  'BUSINESS',
  'ELDERLY',
  'EXPAT_FAMILY',
  'GENERAL',
] as const);
export type Segment =
  | 'STUDENT'
  | 'SALARIED'
  | 'BUSINESS'
  | 'ELDERLY'
  | 'EXPAT_FAMILY'
  | 'GENERAL';

export const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+'] as const);
export type AgeBand = '18-25' | '26-35' | '36-45' | '46-59' | '60+';

export interface EventEnvelope {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
}

export interface CustomerBlock {
  id: string;
  segment: Segment;
  age_band: AgeBand;
  account_age_days: number;
  last_active_days: number;
  avg_monthly_out: number;
  home_geo: string;
}

export interface CounterpartyBlock {
  account_id: string;
  bank: string;
  name: string;
  first_seen: string | null;
}

export interface BeneficiaryBlock {
  account_id: string;
  bank: string;
  name: string;
}

export interface MerchantBlock {
  id: string;
  category: string;
  country: string;
}

export interface AccountConfig {
  account_id: string;
  customer_id: string;
  balance: number;
}

export interface RawRule {
  id: string;
  priority: number;
  enabled: boolean;
  text: string;
}

export interface RawRuleset {
  version: string;
  default: {
    decision: 'APPROVE' | 'HOLD' | 'DECLINE';
    reason: string;
  };
  rules: RawRule[];
}

export interface SessionConfig {
  night_start: string;
  night_end: string;
  hold_capacity_per_hour: number;
  gap_timeout_ms: number;
  accounts: AccountConfig[];
  rules: RawRuleset;
}

export interface SessionStartEvent extends EventEnvelope {
  type: 'SESSION_START';
  config: SessionConfig;
}

export interface SessionEndEvent extends EventEnvelope {
  type: 'SESSION_END';
}

export interface RulesUpdateEvent extends EventEnvelope {
  type: 'RULES_UPDATE';
  rules: RawRuleset;
}

export interface AnalystVerdictEvent extends EventEnvelope {
  type: 'ANALYST_VERDICT';
  ref_seq: number;
  verdict: Verdict;
}

export interface BeneficiaryAddEvent extends EventEnvelope {
  type: 'BENEFICIARY_ADD';
  customer: CustomerBlock;
  beneficiary: BeneficiaryBlock;
}

export interface BillPayEvent extends EventEnvelope {
  type: 'BILL_PAY';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  biller_category: string;
}

export interface CardTxnEvent extends EventEnvelope {
  type: 'CARD_TXN';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  card_id: string;
  merchant: MerchantBlock;
  entry_mode: EntryMode;
}

export interface DeviceChangeEvent extends EventEnvelope {
  type: 'DEVICE_CHANGE';
  customer: CustomerBlock;
  old_device_id: string;
  new_device_id: string;
}

export interface LoginEvent extends EventEnvelope {
  type: 'LOGIN';
  customer: CustomerBlock;
  device_id: string;
  geo: string;
  success: boolean;
}

export interface MfsCashoutEvent extends EventEnvelope {
  type: 'MFS_CASHOUT';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  agent_id: string;
  geo: string;
  memo?: string | null;
}

export interface PasswordResetEvent extends EventEnvelope {
  type: 'PASSWORD_RESET';
  customer: CustomerBlock;
  device_id: string;
  method: string;
}

export interface RemittanceInEvent extends EventEnvelope {
  type: 'REMITTANCE_IN';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  source_country: string;
}

export interface SalaryCreditEvent extends EventEnvelope {
  type: 'SALARY_CREDIT';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  source: string;
}

export interface SimSwapEvent extends EventEnvelope {
  type: 'SIM_SWAP';
  customer: CustomerBlock;
}

export interface TransferEvent extends EventEnvelope {
  type: 'TRANSFER';
  customer: CustomerBlock;
  account_id: string;
  amount: number;
  rail: Rail;
  device_id: string;
  geo: string;
  counterparty: CounterpartyBlock;
  memo?: string | null;
}

export type NightWatchEvent =
  | SessionStartEvent
  | SessionEndEvent
  | RulesUpdateEvent
  | AnalystVerdictEvent
  | BeneficiaryAddEvent
  | BillPayEvent
  | CardTxnEvent
  | DeviceChangeEvent
  | LoginEvent
  | MfsCashoutEvent
  | PasswordResetEvent
  | RemittanceInEvent
  | SalaryCreditEvent
  | SimSwapEvent
  | TransferEvent;

export interface ParsedEvent {
  event: NightWatchEvent;
  tsInfo: ParsedTimestamp;
}
