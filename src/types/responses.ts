export type Decision = 'APPROVE' | 'HOLD' | 'DECLINE' | 'ACK';

export const FRAUD_REASONS = new Set([
  'ACCOUNT_TAKEOVER',
  'MULE_ACTIVITY',
  'SOCIAL_ENGINEERING_SCAM',
  'CARD_TESTING',
  'DORMANT_REACTIVATION',
  'NONE',
] as const);

export type FraudReason =
  | 'ACCOUNT_TAKEOVER'
  | 'MULE_ACTIVITY'
  | 'SOCIAL_ENGINEERING_SCAM'
  | 'CARD_TESTING'
  | 'DORMANT_REACTIVATION'
  | 'NONE';

export type SystemReason =
  | 'ACCOUNT_FROZEN'
  | 'INSUFFICIENT_FUNDS'
  | 'HOLD_CAPACITY_EXCEEDED';

export type ReasonCode = FraudReason | SystemReason;

export type ErrorCode =
  | 'MALFORMED_JSON'
  | 'MISSING_FIELD'
  | 'INVALID_FIELD'
  | 'UNKNOWN_TYPE'
  | 'UNKNOWN_SESSION'
  | 'UNKNOWN_ACCOUNT'
  | 'PAYLOAD_MISMATCH'
  | 'STALE_SEQ'
  | 'COMPILATION_FAILED';

export interface FreezeAction {
  type: 'FREEZE';
  account_id: string;
}

export interface DecideSuccessBody {
  decision: Decision;
  reason_codes: ReasonCode[];
  matched_rules: string[];
  actions: FreezeAction[];
  balance_after?: number;
  facts?: Record<string, unknown>;
  explanation?: string;
}

export interface DecideErrorBody {
  error: ErrorCode;
}

export interface HttpResult {
  status: number;
  body: DecideSuccessBody | DecideErrorBody;
}
