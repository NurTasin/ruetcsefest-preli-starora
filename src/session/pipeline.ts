import { CompilationError, type RuleCompiler } from '../compiler/types.js';
import { evaluateRuleset } from '../engine/evaluator.js';
import { MONEY_IN_TYPES, type NightWatchEvent } from '../types/events.js';
import type {
  DecideSuccessBody,
  FreezeAction,
  HttpResult,
  ReasonCode,
} from '../types/responses.js';
import type { ParsedTimestamp } from '../utils/time.js';
import type { SessionState } from './state.js';

const ACK_BODY: DecideSuccessBody = {
  decision: 'ACK',
  reason_codes: ['NONE'],
  matched_rules: [],
  actions: [],
};

function ackResult(): HttpResult {
  return { status: 200, body: ACK_BODY };
}

function buildExplanation(
  decision: string,
  reasonCodes: ReasonCode[],
  matchedRules: string[],
  facts: Record<string, unknown>,
): string {
  const rulePart =
    matchedRules.length > 0 ? `by ${matchedRules.join(', ')}` : 'by default/pipeline';
  const reasonPart = `(${reasonCodes.join(', ')})`;
  const factEntries = Object.entries(facts);
  if (factEntries.length === 0) {
    return `${decision} ${rulePart} ${reasonPart}.`;
  }
  const factStr = factEntries
    .map(([k, v]) => `${k}=${v === null ? 'null' : String(v)}`)
    .join(', ');
  return `${decision} ${rulePart} ${reasonPart}; facts: ${factStr}.`;
}

/**
 * Executes a single validated, ordered event against the session's bank state
 * and returns its exact HTTP result.
 */
export async function processOrderedEvent(
  session: SessionState,
  event: NightWatchEvent,
  tsInfo: ParsedTimestamp,
  compiler: RuleCompiler,
): Promise<HttpResult> {
  switch (event.type) {
    case 'SESSION_START': {
      try {
        session.ruleset = await compiler.compileRuleset(event.config.rules);
        session.history.push({ seq: event.seq, event, tsInfo });
        return ackResult();
      } catch (err) {
        if (err instanceof CompilationError) {
          session.history.push({ seq: event.seq, event, tsInfo });
          return { status: 422, body: { error: 'COMPILATION_FAILED' } };
        }
        throw err;
      }
    }

    case 'RULES_UPDATE': {
      try {
        session.ruleset = await compiler.compileRuleset(event.rules);
        session.history.push({ seq: event.seq, event, tsInfo });
        return ackResult();
      } catch (err) {
        if (err instanceof CompilationError) {
          session.history.push({ seq: event.seq, event, tsInfo });
          return { status: 422, body: { error: 'COMPILATION_FAILED' } };
        }
        throw err;
      }
    }

    case 'ANALYST_VERDICT': {
      if (event.verdict === 'FRAUD') {
        const payee = session.transfersBySeq.get(event.ref_seq);
        if (payee !== undefined) {
          session.confirmedFraudPayees.add(payee);
        }
      }

      const hold = session.openHolds.get(event.ref_seq);
      if (hold && !hold.resolved) {
        hold.resolved = true;
        if (event.verdict === 'FRAUD') {
          const sender = session.accounts.get(hold.account_id);
          if (sender) {
            sender.availableBalance += hold.amount;
          }
        } else if (event.verdict === 'LEGIT') {
          if (hold.isInternal && hold.counterpartyAccountId) {
            const receiver = session.accounts.get(hold.counterpartyAccountId);
            if (receiver) {
              receiver.availableBalance += hold.amount;
            }
          }
        }
      }

      session.history.push({ seq: event.seq, event, tsInfo });
      return ackResult();
    }

    case 'SESSION_END': {
      session.endedAt = Date.now();
      session.history.push({ seq: event.seq, event, tsInfo });
      return ackResult();
    }

    case 'LOGIN':
    case 'SIM_SWAP':
    case 'DEVICE_CHANGE':
    case 'PASSWORD_RESET':
    case 'BENEFICIARY_ADD': {
      session.history.push({ seq: event.seq, event, tsInfo });
      return ackResult();
    }

    case 'SALARY_CREDIT':
    case 'REMITTANCE_IN': {
      // Step 1: Money coming in is always credited, even into a frozen account
      const acct = session.accounts.get(event.account_id)!;
      acct.availableBalance += event.amount;
      session.history.push({ seq: event.seq, event, tsInfo });

      return {
        status: 200,
        body: {
          decision: 'APPROVE',
          reason_codes: ['NONE'],
          matched_rules: [],
          actions: [],
          balance_after: acct.availableBalance,
          explanation: `APPROVE incoming ${event.type} of ${event.amount} Taka.`,
        },
      };
    }

    case 'TRANSFER':
    case 'MFS_CASHOUT':
    case 'CARD_TXN':
    case 'BILL_PAY': {
      const acct = session.accounts.get(event.account_id)!;

      if (event.type === 'TRANSFER') {
        session.transfersBySeq.set(event.seq, event.counterparty.account_id);
      }

      // Step 2: Frozen account
      if (acct.frozen) {
        session.history.push({ seq: event.seq, event, tsInfo });
        return {
          status: 200,
          body: {
            decision: 'DECLINE',
            reason_codes: ['ACCOUNT_FROZEN'],
            matched_rules: [],
            actions: [],
            balance_after: acct.availableBalance,
            explanation: `DECLINE by pipeline (ACCOUNT_FROZEN); account ${acct.account_id} is frozen.`,
          },
        };
      }

      // Step 3: Funds
      if (acct.availableBalance < event.amount) {
        session.history.push({ seq: event.seq, event, tsInfo });
        return {
          status: 200,
          body: {
            decision: 'DECLINE',
            reason_codes: ['INSUFFICIENT_FUNDS'],
            matched_rules: [],
            actions: [],
            balance_after: acct.availableBalance,
            explanation: `DECLINE by pipeline (INSUFFICIENT_FUNDS); balance ${acct.availableBalance} < amount ${event.amount}.`,
          },
        };
      }

      // Step 4: Rule engine
      const evalRes = evaluateRuleset(session.ruleset, {
        event,
        tsInfo,
        accountBalanceBefore: acct.availableBalance,
        confirmedFraudPayees: session.confirmedFraudPayees,
        history: session.history,
      });

      let finalDecision = evalRes.decision;
      let finalReasons: ReasonCode[] = [...evalRes.reason_codes];
      const matchedRules = [...evalRes.matched_rules];

      // Step 5: Hold capacity
      if (finalDecision === 'HOLD') {
        const used = session.holdsByHour.get(tsInfo.dhakaHourKey) ?? 0;
        if (used >= session.config.hold_capacity_per_hour) {
          finalDecision = 'APPROVE';
          finalReasons = ['HOLD_CAPACITY_EXCEEDED'];
        } else {
          session.holdsByHour.set(tsInfo.dhakaHourKey, used + 1);
        }
      }

      // Step 6: Freeze
      const actions: FreezeAction[] = [];
      if (finalDecision === 'DECLINE' && evalRes.shouldFreeze) {
        actions.push({ type: 'FREEZE', account_id: event.account_id });
        acct.frozen = true;
      }

      // Step 7: Apply and store
      const isInternalTransfer = event.type === 'TRANSFER' && event.rail === 'INTERNAL';
      if (finalDecision === 'APPROVE') {
        acct.availableBalance -= event.amount;
        if (isInternalTransfer) {
          const receiver = session.accounts.get(event.counterparty.account_id);
          if (receiver) {
            receiver.availableBalance += event.amount;
          }
        }
      } else if (finalDecision === 'HOLD') {
        acct.availableBalance -= event.amount;
        session.openHolds.set(event.seq, {
          seq: event.seq,
          account_id: event.account_id,
          amount: event.amount,
          isInternal: isInternalTransfer,
          counterpartyAccountId: isInternalTransfer
            ? event.counterparty.account_id
            : undefined,
          resolved: false,
        });
      }

      session.history.push({ seq: event.seq, event, tsInfo });

      return {
        status: 200,
        body: {
          decision: finalDecision,
          reason_codes: finalReasons,
          matched_rules: matchedRules,
          actions,
          balance_after: acct.availableBalance,
          facts: evalRes.facts,
          explanation: buildExplanation(
            finalDecision,
            finalReasons,
            matchedRules,
            evalRes.facts,
          ),
        },
      };
    }
  }
}

export { MONEY_IN_TYPES };
