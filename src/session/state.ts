import type { HistoryRecord } from '../engine/features.js';
import type { SessionConfig } from '../types/events.js';
import type { HttpResult } from '../types/responses.js';
import type { CompiledRuleset } from '../types/rules.js';

export interface AccountState {
  account_id: string;
  customer_id: string;
  availableBalance: number;
  frozen: boolean;
}

export interface OpenHold {
  seq: number;
  account_id: string;
  amount: number;
  isInternal: boolean;
  counterpartyAccountId?: string;
  resolved: boolean;
}

export interface BufferedEntry {
  seq: number;
  rawPayload: unknown;
  arrivedAt: number;
  promise: Promise<HttpResult>;
  resolve: (res: HttpResult) => void;
}

export interface InFlightEntry {
  rawPayload: unknown;
  promise: Promise<HttpResult>;
}

export interface CompletedEntry {
  rawPayload: unknown;
  result: HttpResult;
}

export interface SessionState {
  sessionId: string;
  config: SessionConfig;
  accountIds: Set<string>;
  accounts: Map<string, AccountState>;
  ruleset: CompiledRuleset;
  history: HistoryRecord[];
  holdsByHour: Map<string, number>;
  openHolds: Map<number, OpenHold>;
  transfersBySeq: Map<number, string>;
  confirmedFraudPayees: Set<string>;
  nextExpectedSeq: number;
  completedResponses: Map<number, CompletedEntry>;
  skippedSeqs: Set<number>;
  pendingBuffer: Map<number, BufferedEntry>;
  inFlight: Map<number, InFlightEntry>;
  isProcessing: boolean;
  gapTimer: NodeJS.Timeout | null;
  endedAt: number | null;
}

export function makeDefaultEmptyRuleset(raw: SessionConfig['rules']): CompiledRuleset {
  const decision =
    raw.default.decision === 'HOLD' || raw.default.decision === 'DECLINE'
      ? raw.default.decision
      : 'APPROVE';
  const reason =
    raw.default.reason === 'ACCOUNT_TAKEOVER' ||
    raw.default.reason === 'MULE_ACTIVITY' ||
    raw.default.reason === 'SOCIAL_ENGINEERING_SCAM' ||
    raw.default.reason === 'CARD_TESTING' ||
    raw.default.reason === 'DORMANT_REACTIVATION'
      ? raw.default.reason
      : 'NONE';

  return {
    version: raw.version,
    default: { decision, reason },
    rules: [],
    requiredFacts: [],
  };
}
