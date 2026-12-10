# Night Watch QA Test Results & Bug Report

**Target Service:** `http://192.168.0.167:3000`
**Run Date:** 2026-12-10
**Overall Result:** **46 / 51 tests passed** | **Score: 92.42 / 100.00** (Duration: `53.42s`)

---

## 1. Executive Summary & Scoreboard

All baseline, validation, idempotency, out-of-order, concurrency, isolation, and Taka-saved consequence dimensions scored **100%**. The 5 failures occurred exclusively in the newly added edge-case and exhaustive stress tests (`test_11`, `test_12`, `test_13`).

| Dimension | Modules | Checks Passed | Score | Status |
| :--- | :--- | :---: | :---: | :---: |
| Baseline (Health & Night 0) | `test_01_health_and_night0.py` | 2 / 2 | GATE CHECK | PASS |
| Validation | `test_02_validation.py` | 8 / 8 | 7.00 / 7.00 | PASS |
| Idempotency | `test_03_idempotency.py` | 3 / 3 | 9.00 / 9.00 | PASS |
| Out-of-order handling | `test_04_out_of_order.py` | 3 / 3 | 12.00 / 12.00 | PASS |
| Concurrency | `test_05_concurrency.py` | 2 / 2 | 12.00 / 12.00 | PASS |
| Ledger | `test_06` + `test_13` | 5 / 6 | 8.33 / 10.00 | PARTIAL |
| Rule engine | `test_07` + `test_12` | 13 / 14 | 13.00 / 14.00 | PARTIAL |
| Facts & features | `test_08` + `test_11` | 8 / 11 | 13.09 / 18.00 | PARTIAL |
| Isolation | `test_09_isolation.py` | 1 / 1 | 6.00 / 6.00 | PASS |
| Consequences (Taka) | `test_10_consequences.py` | 1 / 1 | 12.00 / 12.00 | PASS |
| **TOTAL** | **13 modules** | **46 / 51** | **92.42 / 100.00** | **PARTIAL** |

---

## 2. Server Bugs to Fix (3 Confirmed Issues + 1 Spec Alignment Check)

### Issue 1 (HIGH): `422 COMPILATION_FAILED` on Large Ruleset (49 Rules in One `SESSION_START`)
- **Failed Test:** `test_11_all_features_exhaustive.py::test_all_49_features_initial_empty_values`
- **Observed Behavior:** Sending a `SESSION_START` containing 49 rules returned `422 {"error": "COMPILATION_FAILED"}`.
- **Why This Is a Server Bug:** Those exact same 49 rule strings **all compiled successfully** when split across smaller rulesets in the other 4 tests in `test_11` (batches of 18, 7, 14, and 10 rules). This indicates a scaling limit in the rule compiler when handling many rules in one request (e.g., LLM output token truncation, batch JSON parsing failure, or per-request compilation timeout).
- **Recommended Fix:**
  - Compile rules in smaller chunks/batches or concurrently per rule (with a deterministic parser fallback for standard §1.7 templates) instead of a single large prompt for the whole ruleset.
  - Log the exact underlying exception when returning `422 COMPILATION_FAILED` to confirm whether it was a token limit, malformed JSON from the compiler, or timeout.

---

### Issue 2 (HIGH): `facts` Returned Empty (`{}`) on Deeply Nested Rule
- **Failed Test:** `test_12_paraphrased_and_edge_rules.py::test_deep_nesting_4_to_5_levels`
- **Observed Behavior:**
  - `R-DEEP-5` (a 5-level nested `all` / `any` / `not` rule referencing `counterparty.is_new`) compiled with `200 ACK` and matched on `seq 2` (`decision: "HOLD"`, `matched_rules: ["R-DEEP-5"]`).
  - However, the response contained `facts: {}` instead of including `"counterparty.is_new": true`.
- **Why This Is a Server Bug:** Per Problem Statement §8.2, every response that reaches the rule engine must echo every built-in fact and `f.*` feature read by enabled rules. Either:
  1. The AST fact-collector did not recurse through all nested `all` / `any` / `not` blocks, or
  2. The compiler miscompiled the nested clause `"whether this is a transfer to a payee this customer has never paid before equals false"` (for instance, dropping or mis-mapping `counterparty.is_new`).
- **Recommended Fix:**
  - Audit the compiler output for `R-DEEP-5` to confirm `counterparty.is_new` is present in the compiled AST.
  - Ensure the `facts` collector recursively traverses all `all`, `any`, and `not` nodes of every enabled rule.

---

### Issue 3 (MEDIUM-HIGH): `f.failed_logins_20m` Computed as `0` Instead of `1`
- **Failed Test:** `test_11_all_features_exhaustive.py::test_device_customer_login_and_payee_features`
- **Observed Behavior:**
  - `seq 6`: Failed `LOGIN` (`success: false`) for customer `C-100` at `ts = 22:50:00+06:00` (`base + 50m`).
  - `seq 11`: `TRANSFER` for customer `C-100` at `ts = 23:01:00+06:00` (`base + 61m`, i.e., **11 minutes later**).
  - Response returned `facts["f.failed_logins_20m"] == 0` (expected `1`).
- **Why This Is a Server Bug:** Notice `f.failed_logins_45m` passed in `test_07` and `test_08`, and `f.failed_logins_20m` appeared as a key in `facts` (so the compiler recognized it), yet its computed value was `0`. Check the feature computation lookup/window for `f.failed_logins_20m` (e.g., whether `20m` is missing from the supported windows list, keyed by `account_id`/`device_id` instead of `customer.id`, or using an off-by-one window check).
- **Recommended Fix:**
  - Verify `f.failed_logins_{N}m` supports all four windows defined in Rule Language §2 (`N = 20, 30, 45, 60`), keyed by `customer.id` and filtering `type == "LOGIN"` and `success is False`.

---

### Issue 4 (SPEC / DESIGN CHECK): Multi-Rule `stop: false` Decision Precedence (`DECLINE` vs. Last-Matched-Rule)
- **Failed Test:** `test_13_verdict_and_pipeline_edges.py::test_multi_rule_matching_stop_false_last_decision_wins_preserves_order`
- **Observed Behavior:**
  - Three rules matched in order with `stop: false`: `R-1` (`HOLD`), `R-2` (`DECLINE`), `R-3` (`APPROVE`).
  - Server returned:
    - `decision`: `"DECLINE"`
    - `matched_rules`: `["R-1", "R-2", "R-3"]`
    - `reason_codes`: `["ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM"]`
  - The test expected `decision: "APPROVE"` (last matched rule wins).
- **Analysis:** The server implements **highest-severity precedence** (`DECLINE > HOLD > APPROVE`), whereas `test_13` was written expecting **last-matched-rule wins**.
- **Action for Team Lead:** Confirm which decision-combining rule is intended by the team/spec (`DECLINE > HOLD > APPROVE` vs. last-matched-rule wins). Note that `Night_Watch_Problem_Statement.pdf` §10.2 Step 6 states *"The final decision is DECLINE and any matched DECLINE rule has 'freeze': true"*, which aligns with severity-based or multi-match handling—decide if the server should stay on severity precedence (and update the test) or switch to last-wins.

---

## 3. Test-Side Bug (Not a Server Bug — Do Not Chase on Backend)

### Test Defect in `test_11_all_features_exhaustive.py::test_last_memo_reset_device_and_all_mins_since_rounding_down`
- **Observed Failure:** `seq 7` returned `decision: "HOLD"` (`matched_rules: ["R-3"]`) and `f.mins_since_*: -2`, while the test expected `APPROVE`.
- **Root Cause in Test Code:**
  1. `seq 2..6` were sent with timestamps `22:04:01..22:04:05`, and then `seq 7` was sent with `ts = 22:03:00` (earlier than `seq 2..6`), violating Problem Statement §7.2 (*"`ts` strictly increasing with `seq`"*), which caused the negative `-2` minute deltas.
  2. `seq 5` set `method = "CALL_CENTER"`, which legitimately matched rule `R-3` (`last_reset_method == "CALL_CENTER"` -> `HOLD`), so asserting `APPROVE` on `seq 7` was a test assertion bug.
- **Note on Server Behavior:** In that same response, the server correctly computed `f.last_reset_method: "CALL_CENTER"` and `f.new_device: "D-99"`. Once the test timestamps and probe rule threshold are fixed in `test_11`, this test will accurately verify the `5m 59s -> 5` rounding behavior.

---

## 4. What Passed Cleanly (No Action Needed)

- **Health & Night 0 (`test_01`):** Exact match on `Night_Watch_Night_0.json` including `[4, 3]` OOO wave.
- **Input Validation (`test_02`):** All `400` codes (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`) and zero state/seq leakage passed.
- **Idempotency (`test_03`):** Exact cached replay after `RULES_UPDATE` and `ANALYST_VERDICT`, plus `409 PAYLOAD_MISMATCH`.
- **Out-of-Order & Gap Timeout (`test_04`):** `4 -> 3 -> 2` ordering, `1500ms` gap timeout, and `409 STALE_SEQ` after 4.1s.
- **Concurrency (`test_05`):** 30 concurrent `10000`-Taka transfers -> exact `10 APPROVE` / `20 DECLINE` (`INSUFFICIENT_FUNDS`), plus concurrent `HOLD` capacity.
- **Ledger & Midnight Rollover (`test_06`, `test_13`):** Account freeze vs. money-in, Dhaka hourly hold capacity + midnight rollover (`23:55 -> 00:05`), `INTERNAL` `HOLD`/`LEGIT`/`FRAUD`, `confirmed_fraud`, and no-op verdicts.
- **Rule Engine Core (`test_07`, `test_12`):** Priority & ASCII tie-breaking, `enabled: false`, `stop: true/false`, strict types, missing facts + `not`, Bangla NFD/NFC `contains_any`, 64-bit/negative ints, and 8-session concurrent compilation burst.
- **Isolation & Consequences (`test_09`, `test_10`):** Zero cross-session leakage across 5 concurrent sessions on `A-100`/`C-100`, and `1.0` Taka score.
