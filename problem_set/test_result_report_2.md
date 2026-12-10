# Night Watch QA Test Results — 2nd Report (Post-Fix Verification)

**Target Service:** `http://192.168.0.167:3000`
**Run Date:** 2026-12-10
**Overall Result:** **49 / 51 tests passed** | **Score: 96.70 / 100.00** (Duration: `53.79s`, up from `92.42 / 100.00`)

---

## 1. Executive Summary

All **3 confirmed backend bugs** from the first report have been **fixed and verified passing**:
1. **49-rule `SESSION_START` compilation (`test_11`):** Fixed — all 49 rules now compile cleanly (`200 ACK`) and every initial `f.*` value (`0` vs. `null`) passes.
2. **Deeply nested AST fact extraction (`test_12`):** Fixed — `counterparty.is_new` is now properly extracted and echoed in `facts` for 5-level nested rules (`Rule engine` is now **14.00 / 14.00 PASS**).
3. **`f.failed_logins_20m` computation (`test_11`):** Fixed — now accurately computes `1` instead of `0`.

**Are we ready?** Almost! Out of the 2 remaining failures:
- **1 is a test-side bug** in `test_11` (your backend actually behaved properly on that check).
- **1 is a spec/design confirmation item** in `test_13` (`DECLINE > HOLD > APPROVE` severity precedence vs. last-matched-rule wins).

---

## 2. Updated Scoreboard Comparison

| Dimension | Modules | Run 1 | Run 2 | Score (Run 2) | Status |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Baseline (Health & Night 0) | `test_01_health_and_night0.py` | 2/2 | 2/2 | GATE CHECK | PASS |
| Validation | `test_02_validation.py` | 8/8 | 8/8 | 7.00 / 7.00 | PASS |
| Idempotency | `test_03_idempotency.py` | 3/3 | 3/3 | 9.00 / 9.00 | PASS |
| Out-of-order handling | `test_04_out_of_order.py` | 3/3 | 3/3 | 12.00 / 12.00 | PASS |
| Concurrency | `test_05_concurrency.py` | 2/2 | 2/2 | 12.00 / 12.00 | PASS |
| Ledger | `test_06` + `test_13` | 5/6 | 5/6 | 8.33 / 10.00 | PARTIAL |
| Rule engine | `test_07` + `test_12` | 13/14 | **14/14** | **14.00 / 14.00** | **PASS** |
| Facts & features | `test_08` + `test_11` | 8/11 | **10/11** | 16.36 / 18.00 | PARTIAL |
| Isolation | `test_09_isolation.py` | 1/1 | 1/1 | 6.00 / 6.00 | PASS |
| Consequences (Taka) | `test_10_consequences.py` | 1/1 | 1/1 | 12.00 / 12.00 | PASS |
| **TOTAL** | **13 modules** | **46/51 (92.42)** | **49/51 (96.70)** | **96.70 / 100.00** | **PARTIAL** |

---

## 3. Analysis of the 2 Remaining Failures

### Failure 1 (Test-Side Bug — Not a Server Bug): `test_11_all_features_exhaustive.py::test_last_memo_reset_device_and_all_mins_since_rounding_down`
- **Observed Response on `seq 7`:**
  - `decision: "HOLD"`, `matched_rules: ["R-3"]`
  - `facts`: `f.last_reset_method: "CALL_CENTER"`, `f.new_device: "D-99"`, `f.mins_since_*: -2`
- **Why This Failed in the Test (Backend Is Fine):**
  1. `seq 2..6` were sent with `ts = 22:04:01..22:04:05`, and then `seq 7` was sent with `ts = 22:03:00` (earlier than `seq 2..6`), violating Problem Statement §7.2 (*"`ts` strictly increasing with `seq`"*), which caused the `-2` minute deltas.
  2. `seq 5` sent `method: "CALL_CENTER"`, which legitimately matched rule `R-3` (`last_reset_method == "CALL_CENTER"` -> `HOLD`), whereas the test wrongly asserted `APPROVE` on `seq 7`.
- **Action Needed:** Fix the test script (`test_11`), **not** the server. Once `seq 7` is placed in valid chronological order (`ts` increasing with `seq`) and `R-3` checks a non-matching value (e.g., `"BIOMETRIC"`), this test will properly verify the `5m 59s -> 5` rounding behavior.

---

### Failure 2 (Design / Spec Decision Needed): `test_13_verdict_and_pipeline_edges.py::test_multi_rule_matching_stop_false_last_decision_wins_preserves_order`
- **Observed Response:**
  - `decision`: `"DECLINE"`
  - `matched_rules`: `["R-1", "R-2", "R-3"]` *(exact evaluation order preserved)*
  - `reason_codes`: `["ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM"]` *(exact evaluation order preserved)*
  - `balance_after`: `50000` *(no debit, consistent with `DECLINE`)*
- **What Happened:**
  - `R-1` (`HOLD`), `R-2` (`DECLINE`), and `R-3` (`APPROVE`) all matched with `stop: false`.
  - Your backend uses **severity precedence (`DECLINE > HOLD > APPROVE`)**, so `DECLINE` won over `HOLD` and `APPROVE`.
  - `test_13` asserted **last-matched-rule wins** (`APPROVE` from `R-3`).
- **Action for Team Lead:**
  - Note that `Night_Watch_Problem_Statement.pdf` §10.2 and `Night_Watch_Rule_Language.pdf` §1.2 do not explicitly spell out `severity-wins` vs. `last-wins` when `stop: false` matches rules of different decisions (though §10.2 Step 6's phrasing *"The final decision is DECLINE and any matched DECLINE rule has 'freeze': true"* is natural under severity precedence, and in fraud systems a low-priority `APPROVE` rule normally should not override an earlier `DECLINE`).
  - **Confirm which rule you want:**
    - If **severity precedence (`DECLINE > HOLD > APPROVE`)** is intentional -> backend is already correct; update `test_13` to expect `DECLINE`.
    - If **last-matched-rule wins** is intended -> update the rule-evaluation loop to overwrite `decision` with each matching rule's decision.

---

## 4. Bottom Line

Your backend is in great shape:
- **Zero remaining bugs** were found in validation, idempotency, out-of-order sequencing, concurrency, isolation, Taka consequences, rule compilation (all 49 features & deep nesting), or feature computation (`f.failed_logins_20m` fixed).
- Only two items remain before `51 / 51` (`100.00 / 100.00`):
  1. Fix the timestamp ordering and rule assertion in `test_11_all_features_exhaustive.py`.
  2. Confirm whether `stop: false` multi-rule combination should be **severity precedence (`DECLINE > HOLD > APPROVE`)** or **last-matched-rule wins**.
