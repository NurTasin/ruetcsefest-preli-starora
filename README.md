# Night Watch — Real-Time Fraud Rule Engine API

## Running Locally on Your Device

### Prerequisites
- **Node.js** v20 or newer (`node -v`) and **npm**
- A **DeepSeek API key** from [platform.deepseek.com](https://platform.deepseek.com)

### 1. Install Dependencies & Configure Environment
```bash
npm install
cp .env.example .env
```
Edit `.env` and set your `DEEPSEEK_API_KEY`:
```env
DEEPSEEK_API_KEY=your_real_deepseek_api_key
```

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP listen host |
| `DEEPSEEK_API_KEY` | — | DeepSeek API key (required for live rule compilation) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek API base URL |
| `DEEPSEEK_MODEL` | `deepseek-chat` | Model used for rule compilation |
| `COMPILER_TIMEOUT_MS` | `7200` | Per-ruleset compilation budget (under 8s `/decide` timeout) |
| `COMPILER_MAX_CONCURRENCY` | `50` | Max concurrent DeepSeek rule-compilation requests per ruleset |
| `SESSION_TTL_MS` | `600000` | Cleanup delay for finished sessions after `SESSION_END` |

### 2. Start the Server

**Development mode (auto-reload on file changes):**
```bash
npm run dev
```

**Production mode (compiled JavaScript):**
```bash
npm run build
npm start
```

Verify the server is live:
```bash
curl http://localhost:3000/health
# {"status":"ok"}
```

### 3. Run Tests & Verify
```bash
# Static TypeScript type-check
npm run typecheck

# Full unit & E2E test suite (includes Night_Watch_Night_0.json replay)
npm test

# Live DeepSeek compilation check against Night 0 rules (uses .env)
npm run test:deepseek
```
For manual interactive API testing, follow the step-by-step payloads in [POSTMAN_TEST_CASES.md](POSTMAN_TEST_CASES.md).

---

## Overview

TypeScript / Fastify implementation of Byte City Bank's **Night Watch** fraud rule engine for **RUET CSE Fest 2K27 AI Hackathon (Mission 01)**.

- **Exposed Endpoints:** `GET /health` and `POST /decide`
- **Problem Specification:** [Night_Watch_Problem_Statement.md](problem_set/Night_Watch_Problem_Statement.md) & [Night_Watch_Rule_Language.md](problem_set/Night_Watch_Rule_Language.md)
- **Manual Testing Guide:** [POSTMAN_TEST_CASES.md](POSTMAN_TEST_CASES.md)

---

## Tech Stack

| Layer | Technology | Role |
| :--- | :--- | :--- |
| **Runtime** | Node.js (v20+ / v24 ESM) | Single-process async runtime with native `fetch` and `crypto` |
| **Language** | TypeScript 5.9 (`strict: true`) | End-to-end static typing across events, ASTs, and ledger state |
| **HTTP Framework** | Fastify 5 | Low-overhead routing with custom JSON parser for strict `400 MALFORMED_JSON` |
| **LLM Compiler** | DeepSeek (`deepseek-chat`) | JSON-mode rule compilation called only on `SESSION_START` and `RULES_UPDATE` |
| **State & Cache** | In-Memory Maps + SHA-256 LRU | Isolated per-`session_id` ledgers, TTL cleanup, and zero external DB overhead |
| **Testing** | Vitest 3 + `tsx` | Unit, concurrency, Night 0 replay, HTTP E2E, and live DeepSeek checks |

---

## How We Built the Engine (Edge-Case Highlights)

Our engine was hardened against custom adversarial and exhaustive test suites (including 1,000+ edge-case scenarios) covering these key behaviors:

1. **Prompt-Injection Isolation:** Only bank rule texts reach DeepSeek during rule setup; transaction `memo` and payee names evaluate purely deterministically in TypeScript.
2. **Deeply Nested Rule ASTs:** Our AST validator supports full 5-level combinator nesting (`all`/`any`/`not`) and preserves `counterparty.is_new` so `facts` echoes stay complete.
3. **Parallel Large-Ruleset Compilation:** Enabled rules compile concurrently (up to 50-way parallelism) with SHA-256 caching and a `7200 ms` budget under the 8s timeout.
4. **Deterministic Outcome Reconciliation:** A post-compiler pass enforces Rule Language §1.7 `freeze` and `stop` phrases deterministically, preventing cached LLM slips on `DECLINE` rules.
5. **Strict Literal Type Preservation:** Numeric operators allow intentional type-mismatch literals like `"500"` in the AST so the evaluator strictly returns `false` per spec.
6. **Unicode NFC & NFD Fidelity:** Verbatim NFD quoted literals are restored for exact `eq`/`neq`, while `contains_any` applies Unicode NFC normalization and lower-casing for Bangla/English.
7. **Out-of-Order & Gap-Timeout Sequencing:** Events buffer per session, wait up to `gap_timeout_ms` (`1500 ms`) for missing sequences, skip permanently, and reject late copies with `409 STALE_SEQ`.
8. **Concurrent Ledger Safety & Idempotency:** Serial per-session draining prevents rush-hour overdrafts, replays cached responses across rule updates, and rejects conflicting `seq` payloads (`409 PAYLOAD_MISMATCH`).
9. **Dhaka Clock & Feature Windowing:** Explicit `+06:00` parsing handles midnight rollovers, `BigInt` flooring prevents overflow, missing keys yield `null`, and window scans resist timestamp anomalies.
10. **Bank Pipeline & Verdict Mechanics:** Enforces the 7-step pipeline: permanent `FREEZE`, incoming credits on frozen accounts, hourly Dhaka hold caps, internal captures, and `confirmed_fraud`.

---

## Project Structure

```text
├── src/
│   ├── index.ts                 # Entry point, env config & graceful shutdown
│   ├── server.ts                # Fastify server, /health & /decide, JSON error handling
│   ├── types/                   # Event, response, and rule AST TypeScript definitions
│   ├── utils/                   # Strict +06:00 Dhaka time/date & canonical equality helpers
│   ├── validation/validator.ts  # 400 error validation for all 15 event types
│   ├── engine/
│   │   ├── features.ts          # All 36 event fields, 8 built-in facts, 49 windowed features
│   │   └── evaluator.ts         # Deterministic condition evaluator & rule precedence
│   ├── session/
│   │   ├── state.ts             # Per-session balances, holds, freezes & buffers
│   │   ├── pipeline.ts          # 7-step decision pipeline & ANALYST_VERDICT handling
│   │   └── manager.ts           # Per-session sequencer, idempotency & gap-timeout drain
│   └── compiler/
│       ├── prompt.ts            # Static Keyword Table & §1.7 compiler prompt
│       ├── astValidator.ts      # Recursive AST schema & operator validator
│       └── deepseek.ts          # Parallel DeepSeek compiler, SHA-256 cache & reconciliation
├── tests/                       # Unit, replay, concurrency & HTTP E2E tests
├── scripts/test-deepseek.ts     # Live DeepSeek smoke test on Night 0 rules
├── problem_set/                 # Official Markdown specs, Night 0 JSON & QA reports
└── POSTMAN_TEST_CASES.md        # Manual Postman test suite with expected responses
```

---

## Lightweight VPS Deployment (No Docker)

1. Build on the VPS:
   ```bash
   npm ci
   npm run build
   ```
2. Run with **pm2**:
   ```bash
   pm2 start dist/index.js --name night-watch
   pm2 save
   ```
   Or with a **systemd** service (`/etc/systemd/system/night-watch.service`):
   ```ini
   [Unit]
   Description=Night Watch Rule Engine API
   After=network.target

   [Service]
   Type=simple
   WorkingDirectory=/path/to/preli
   EnvironmentFile=/path/to/preli/.env
   ExecStart=/usr/bin/node dist/index.js
   Restart=always
   RestartSec=2

   [Install]
   WantedBy=multi-user.target
   ```
3. Expose behind Nginx or Caddy over HTTPS pointing to `127.0.0.1:3000` (`GET /health` and `POST /decide`).
