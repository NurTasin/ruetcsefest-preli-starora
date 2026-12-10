# Night Watch — Fraud Rule Engine API

TypeScript / Fastify implementation of Byte City Bank's real-time **Night Watch** rule engine (RUET CSE Fest 2K27 AI Hackathon — Mission 01).

## Architecture & Prompt-Injection Immunity

- **LLM Isolation**: DeepSeek (`deepseek-chat`) is invoked **only** during `SESSION_START` and `RULES_UPDATE` to compile each enabled English `rule.text` into a validated JSON AST (`{ when, then, stop }`).
- **Deterministic Evaluation**: Transaction events (`TRANSFER`, `MFS_CASHOUT`, `CARD_TXN`, `BILL_PAY`, etc.), `memo` fields, counterparty names, built-in facts, and all 49 time-window/history features are evaluated **100% deterministically in TypeScript**. No user/transaction text ever enters an LLM prompt.
- **Caching & Speed**: Compiled rules are cached by SHA-256 of `rule.text`, uncached rules compile in parallel within `COMPILER_TIMEOUT_MS` (default `6500ms`), and per-session sequencing handles out-of-order waves, `gap_timeout_ms` drops, duplicates, and concurrent rush hours with zero overdrafts.

## Setup

```bash
npm install
cp .env.example .env
# Edit .env and set DEEPSEEK_API_KEY
```

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP listen host |
| `DEEPSEEK_API_KEY` | — | DeepSeek API key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` | DeepSeek API base URL |
| `DEEPSEEK_MODEL` | `deepseek-chat` | Model used for rule compilation |
| `COMPILER_TIMEOUT_MS` | `6500` | Per-ruleset compilation budget (under 8s `/decide` timeout) |
| `SESSION_TTL_MS` | `600000` | Cleanup delay for finished sessions (`SESSION_END`) |

## Commands

```bash
# Type-check
npm run typecheck

# Run full unit & E2E test suite (includes Night_Watch_Night_0.json replay)
npm test

# Test live DeepSeek compilation against Night 0 rules (requires DEEPSEEK_API_KEY in .env)
npm run test:deepseek

# Development server
npm run dev

# Production build & run
npm run build
npm start
```

## Lightweight VPS Deployment (No Docker)

1. Build on the VPS:
   ```bash
   npm ci
   npm run build
   ```
2. Run directly with **pm2**:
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
3. Expose behind Nginx/Caddy over HTTPS pointing to `127.0.0.1:3000` (`GET /health` and `POST /decide`).
