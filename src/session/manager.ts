import type { RuleCompiler } from '../compiler/types.js';
import type { NightWatchEvent, SessionStartEvent } from '../types/events.js';
import type { HttpResult } from '../types/responses.js';
import { deepEqualJson } from '../utils/canonical.js';
import type { ParsedTimestamp } from '../utils/time.js';
import { validateEvent } from '../validation/validator.js';
import { processOrderedEvent } from './pipeline.js';
import {
  makeDefaultEmptyRuleset,
  type AccountState,
  type BufferedEntry,
  type SessionState,
} from './state.js';

export interface SessionManagerOptions {
  compiler: RuleCompiler;
  sessionTtlMs?: number;
}

function stripReceivedAt(payload: unknown): unknown {
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    const { received_at: _ignored, ...rest } = payload as Record<string, unknown>;
    return rest;
  }
  return payload;
}

function isSameEventPayload(a: unknown, b: unknown): boolean {
  return deepEqualJson(stripReceivedAt(a), stripReceivedAt(b));
}

export class SessionManager {
  private readonly sessions = new Map<string, SessionState>();
  private readonly compiler: RuleCompiler;
  private readonly sessionTtlMs: number;
  private readonly cleanupTimer: NodeJS.Timeout;

  constructor(options: SessionManagerOptions) {
    this.compiler = options.compiler;
    this.sessionTtlMs = options.sessionTtlMs ?? 600_000;
    this.cleanupTimer = setInterval(() => this.cleanupExpiredSessions(), 60_000);
    this.cleanupTimer.unref();
  }

  public dispose(): void {
    clearInterval(this.cleanupTimer);
    for (const session of this.sessions.values()) {
      if (session.gapTimer) {
        clearTimeout(session.gapTimer);
        session.gapTimer = null;
      }
    }
    this.sessions.clear();
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (
        session.endedAt !== null &&
        session.pendingBuffer.size === 0 &&
        session.inFlight.size === 0 &&
        now - session.endedAt > this.sessionTtlMs
      ) {
        if (session.gapTimer) {
          clearTimeout(session.gapTimer);
          session.gapTimer = null;
        }
        this.sessions.delete(id);
      }
    }
  }

  private createSession(event: SessionStartEvent): SessionState {
    const accounts = new Map<string, AccountState>();
    const accountIds = new Set<string>();
    for (const acct of event.config.accounts) {
      accountIds.add(acct.account_id);
      accounts.set(acct.account_id, {
        account_id: acct.account_id,
        customer_id: acct.customer_id,
        availableBalance: acct.balance,
        frozen: false,
      });
    }

    return {
      sessionId: event.session_id,
      config: event.config,
      accountIds,
      accounts,
      ruleset: makeDefaultEmptyRuleset(event.config.rules),
      history: [],
      holdsByHour: new Map(),
      openHolds: new Map(),
      transfersBySeq: new Map(),
      confirmedFraudPayees: new Set(),
      nextExpectedSeq: 1,
      completedResponses: new Map(),
      skippedSeqs: new Set(),
      pendingBuffer: new Map(),
      inFlight: new Map(),
      isProcessing: false,
      gapTimer: null,
      endedAt: null,
    };
  }

  public async handleEvent(rawBody: unknown): Promise<HttpResult> {
    const validation = validateEvent(rawBody, (sid) => this.sessions.get(sid));
    if (!validation.ok) {
      return { status: 400, body: { error: validation.error } };
    }

    const { event, tsInfo } = validation;

    if (event.type === 'SESSION_START') {
      return this.handleSessionStart(event, tsInfo, rawBody);
    }

    const session = this.sessions.get(event.session_id);
    if (!session) {
      return { status: 400, body: { error: 'UNKNOWN_SESSION' } };
    }

    const seq = event.seq;

    // 1. Check completed responses (idempotency / payload mismatch)
    const completed = session.completedResponses.get(seq);
    if (completed) {
      if (isSameEventPayload(rawBody, completed.rawPayload)) {
        return completed.result;
      }
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // 2. Check currently in-flight seq
    const inflight = session.inFlight.get(seq);
    if (inflight) {
      if (isSameEventPayload(rawBody, inflight.rawPayload)) {
        return inflight.promise;
      }
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // 3. Check pending out-of-order buffer
    const buffered = session.pendingBuffer.get(seq);
    if (buffered) {
      if (isSameEventPayload(rawBody, buffered.rawPayload)) {
        return buffered.promise;
      }
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // 4. Check stale seq (already skipped by gap timeout or before nextExpectedSeq)
    if (session.skippedSeqs.has(seq) || seq < session.nextExpectedSeq) {
      return { status: 409, body: { error: 'STALE_SEQ' } };
    }

    // 5. Enqueue into out-of-order buffer and trigger serial session drain
    let resolveFn!: (res: HttpResult) => void;
    const promise = new Promise<HttpResult>((resolve) => {
      resolveFn = resolve;
    });

    const entry: BufferedEntry = {
      seq,
      rawPayload: rawBody,
      arrivedAt: Date.now(),
      promise,
      resolve: resolveFn,
    };

    // Store parsed event & tsInfo alongside entry via closure/map?
    // Let's attach parsed payload on an internal map or extend BufferedEntry cleanly.
    this.enqueueBuffered(session, entry, event, tsInfo);
    return promise;
  }

  private readonly parsedBySessionSeq = new WeakMap<
    SessionState,
    Map<number, { event: NightWatchEvent; tsInfo: ParsedTimestamp }>
  >();

  private enqueueBuffered(
    session: SessionState,
    entry: BufferedEntry,
    event: NightWatchEvent,
    tsInfo: ParsedTimestamp,
  ): void {
    let map = this.parsedBySessionSeq.get(session);
    if (!map) {
      map = new Map();
      this.parsedBySessionSeq.set(session, map);
    }
    map.set(entry.seq, { event, tsInfo });
    session.pendingBuffer.set(entry.seq, entry);
    void this.drainSession(session);
  }

  private async handleSessionStart(
    event: SessionStartEvent,
    tsInfo: ParsedTimestamp,
    rawBody: unknown,
  ): Promise<HttpResult> {
    const existing = this.sessions.get(event.session_id);
    if (existing) {
      const completed = existing.completedResponses.get(1);
      if (completed) {
        return isSameEventPayload(rawBody, completed.rawPayload)
          ? completed.result
          : { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
      }
      const inflight = existing.inFlight.get(1);
      if (inflight) {
        return isSameEventPayload(rawBody, inflight.rawPayload)
          ? inflight.promise
          : { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
      }
      return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
    }

    // What if SESSION_START arrives with seq !== 1?
    if (event.seq !== 1) {
      return { status: 400, body: { error: 'INVALID_FIELD' } };
    }

    const session = this.createSession(event);
    this.sessions.set(event.session_id, session);

    const startPromise = (async (): Promise<HttpResult> => {
      const result = await processOrderedEvent(session, event, tsInfo, this.compiler);
      session.completedResponses.set(1, { rawPayload: rawBody, result });
      session.inFlight.delete(1);
      session.nextExpectedSeq = 2;
      return result;
    })();

    session.inFlight.set(1, { rawPayload: rawBody, promise: startPromise });
    return startPromise;
  }

  private async drainSession(session: SessionState): Promise<void> {
    if (session.isProcessing) {
      return;
    }
    session.isProcessing = true;

    try {
      const parsedMap = this.parsedBySessionSeq.get(session);

      while (session.pendingBuffer.has(session.nextExpectedSeq)) {
        if (session.gapTimer) {
          clearTimeout(session.gapTimer);
          session.gapTimer = null;
        }

        const seq = session.nextExpectedSeq;
        const entry = session.pendingBuffer.get(seq)!;
        session.pendingBuffer.delete(seq);

        const parsed = parsedMap?.get(seq);
        parsedMap?.delete(seq);

        if (!parsed) {
          continue;
        }

        const execPromise = processOrderedEvent(
          session,
          parsed.event,
          parsed.tsInfo,
          this.compiler,
        );

        session.inFlight.set(seq, {
          rawPayload: entry.rawPayload,
          promise: execPromise,
        });

        const result = await execPromise;
        session.completedResponses.set(seq, {
          rawPayload: entry.rawPayload,
          result,
        });
        session.inFlight.delete(seq);
        session.nextExpectedSeq += 1;
        entry.resolve(result);
      }

      // If out-of-order events remain buffered, schedule gap timer for the missing seq(s)
      if (session.pendingBuffer.size > 0 && !session.gapTimer) {
        let minBufferedSeq = Infinity;
        let minEntry: BufferedEntry | null = null;
        for (const [s, entry] of session.pendingBuffer) {
          if (s < minBufferedSeq) {
            minBufferedSeq = s;
            minEntry = entry;
          }
        }
        if (minEntry) {
          const delay = Math.max(
            0,
            minEntry.arrivedAt + session.config.gap_timeout_ms - Date.now(),
          );
          session.gapTimer = setTimeout(() => {
            session.gapTimer = null;
            this.handleGapTimeout(session);
          }, delay);
          session.gapTimer.unref();
        }
      }
    } finally {
      session.isProcessing = false;
      // Re-check in case an expected event arrived right as we exited the loop
      if (session.pendingBuffer.has(session.nextExpectedSeq)) {
        void this.drainSession(session);
      }
    }
  }

  private handleGapTimeout(session: SessionState): void {
    if (session.pendingBuffer.size === 0) {
      return;
    }
    let minBufferedSeq = Infinity;
    for (const s of session.pendingBuffer.keys()) {
      if (s < minBufferedSeq) {
        minBufferedSeq = s;
      }
    }
    if (minBufferedSeq === Infinity || minBufferedSeq <= session.nextExpectedSeq) {
      void this.drainSession(session);
      return;
    }

    for (let m = session.nextExpectedSeq; m < minBufferedSeq; m++) {
      session.skippedSeqs.add(m);
    }
    session.nextExpectedSeq = minBufferedSeq;
    void this.drainSession(session);
  }
}
