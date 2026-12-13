# 8-Board Analyze–Improve Loop: Boards #428–#435

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #428–#435**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#428–#435)**: **+12 IMP** (`+4` on `#428–#431`, `+8` on `#432–#435`) | **Disclosure Audit: 39/40 consistent** (1 mismatch on `#433`) | **SuitC WASM**: `182` solves (`109` + `73`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#428** | W / NS | `2♥ E` (8t, -110) | `2♥ E` (9t, -140) | `1♥ E (-140 NS)` | **+1** | No (`3/3` audit) |
| **#429** | N / Both | `3♦ N` (9t, +110) | `3♥ E` (8t, +100) | `4NT E (-630 NS)` | **0** | **Yes** — 3-trick (`-7 IMP`) play error at Trick 2 (`DUMMY ♦8` instead of overtaking `♦K` with `♦A`) caused by a system-wide Bayesian `requires` AST bug erasing North's `1♦` opening prior and South's `3♦` upper HCP cap |
| **#430** | E / None | `2♥ S` (7t, -50) | `2♦ S` (6t, -100) | `2♠ N (+140 NS)` | **+2** | No (`4/4` audit) |
| **#431** | S / NS | `3♦ N` (8t, -100) | `3♥ W` (9t, -140) | `4♣ E (-130 NS)` | **+1** | No (`6/6` audit) |
| **#432** | W / EW | `1NTX E` (6t, +200) | `3♦ E` (9t, -110) | `1♥ N (+110 NS)` | **+7** | No (`5/5` audit; strong penalty X + runout) |
| **#433** | N / None | `3NT E` (9t, -400) | `4♠ W` (10t, -420) | `4♠ E (-420 NS)` | **+1** | **Yes** — disclosure audit mismatch (`6/7`) on `E 4♠` (`GAME_RAISE_4S :: S >= 3` on delayed 2-card preference `♠K5` to partner's `1♠` opening) |
| **#434** | E / NS | `4♠ N` (11t, +650) | `4♠ S` (11t, +650) | `4NT S (+660 NS)` | **0** | Flat (`5/5` audit) |
| **#435** | S / EW | `3NT E` (11t, -660) | `4♥ E` (11t, -650) | `6♣ E (-1370 NS)` | **0** | Flat (`5/5` audit; 24 combined HCP, Par `6♣` requires singleton `♣J` + doubleton `♥QJ` + onside `♠AQ`) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #429 (Dealer: North, Vul: Both) — Baseline: `0 IMP` (`-7 IMP` Play Error on Trick 2)

#### Hands & Par
- **N**: `♠AKQ ♥K4 ♦T742 ♣6543` (**12 HCP**, 3-2-4-4 — opened `1♦`)
- **E**: `♠J874 ♥AJT72 ♦K ♣AT7` (12 HCP, 4-5-1-3 — declarer in `3♥`)
- **S**: `♠653 ♥865 ♦QJ9653 ♣K` (6 HCP, 3-3-6-1 — preemptive `3♦` jump raise, singleton `♣K`)
- **W**: `♠T92 ♥Q93 ♦A8 ♣QJ982` (9 HCP, 3-3-2-5 — dummy with `♦A8` and running `♣QJ982` after `♣K` lead)
- **Par**: `4NT E (-630 NS)` (only double-dummy on 21 combined HCP; normal contract is `3♥ E` making 10–11 tricks)

#### Baseline Auctions & Play Trace
- **Open (Us = NS, Brill = EW)**: `N:1♦ – E:1♥ – S:Pass – W:2♥ – N:Pass – E:Pass – S:3♦ – All Pass` → **`3♦ N 9t (+110 NS)`**
- **Closed (Us = EW, Brill = NS)**: `N:1♦ – E:1♥ – S:3♦ – W:3♥ – All Pass` → **`3♥ E 8t (+100 NS)`**
- **Closed Room Play Error (Trick 1–2)**:
  - `T1`: `S` led singleton **`♣K`**, `W` played `♣2`, `N` `♣3`, `E` won `♣A`.
  - `T2`: `E` led singleton **`♦K`**, `S` played `♦3`, `W` (Dummy) played **`♦8`** instead of overtaking with **`♦A`** (`costTricks: 3`, `costImps: 7`)!
  - Because `W` did not overtake `♦K` with `♦A`, `E` stayed stuck in hand without an entry to Dummy to finesse North's `♥K` (`♥Q` through North's `♥K4`) and run `♣QJ98` for three spade discards. `E` led `♥A` at Trick 3, losing `♥K`, `♠AKQ`, and a club ruff to go down 1 (`+100 NS`) instead of making **11 tricks (`-200 NS`, `+7 IMP`)**!

#### Root Cause Analysis (System-Wide Bayesian Sampling Bug)
Inspecting `HybridWorkerCore` (`web/hybrid-worker-core.js:257–336`) revealed **two compounding bugs** in how opponent `requires` strings from the Brill API were parsed and scored during information-set world sampling:
1. **`OR` expressions containing an unknown branch silently erased ALL constraints and suppressed bridge priors**:
   - North's `1♦` opening carried Brill's `requires`:
     `((shapeopenings and hcp<= 21) and ...) | ((HCP >= 12 and hcp<= 21) and ...) | (lightminoropening('D'))`
   - `parseRequiresExpression` parsed `lightminoropening('D')` as `{ kind: "unknown" }`, for which `penaltyForRequiresAst` returns **`0`**.
   - Therefore `Math.min(branch1, branch2, 0)` evaluated to **`0` for every possible hand** (even 0 HCP, 0 diamonds!).
   - Yet `scoreParsedMeaning` checked `hasKnownPredicate(ast)` (which returned `true` because branch 2 had `HCP >= 12`), returning **`{ delta: 0, handled: true }`** — causing `auctionLogLikelihood` to **skip its built-in `1♦` opening-bid prior (`11–21 HCP, 3+♦`) completely**!
2. **Unrecognized Brill suit support-point predicates (`D_points <= 9`) dropped South's upper HCP cap**:
   - South's preemptive jump raise `3♦` carried `requires: "D >= 5 and hcp >= 4 and D_points <= 9"`.
   - `D_points <= 9` parsed as `{ kind: "unknown" }`, so `scoreParsedMeaning` enforced `D >= 5 and hcp >= 4` with **no upper HCP bound**.
   - Together, bugs (1) and (2) let the sampler place `12+ HCP` (including **`♥K` and `♠AKQ`**) in **South** while starving opening bidder **North** — making `♦8` look better than `♦A` in sampled worlds (expecting to finesse `♥Q` through South!).
   - Additionally, in `auctionLogLikelihood`'s fallback (`line 653`), competitive jump raises (`1m–(1X)–3m` / `1M–(1X)–3M`) were treated as constructive `hcp >= 9` unbounded instead of preemptive (`4–9 HCP`, `4+` major / `5+` minor).

#### Actual Plan & Reasons for Changes
1. **Replace `hasKnownPredicate(ast)` with `hasEffectiveConstraint(ast)` in `web/hybrid-worker-core.js`**:
   - An `and` node has an effective constraint if *either* child does (necessary condition); an `or` node has an effective constraint **only if BOTH children do** (`hasEffectiveConstraint(left) && hasEffectiveConstraint(right)`).
   - **Reason**: Mathematically, `A | unknown` evaluates to `min(penalty(A), 0) = 0` everywhere and carries zero constraint. Returning `handled: false` guarantees `auctionLogLikelihood` applies its sound opening/overcall priors (`11–21 HCP, 3+♦`) whenever a third-party `requires` expression has an unparsed `OR` fallback branch.
2. **Parse Brill suit support-point predicates (`[cdhs]_points`) and `tp` / `total_points` in `parseRequiresExpression` & `penaltyForRequiresAst` (`web/hybrid-worker-core.js`)**:
   - Compute conservative suit support points (`hcp + shortness` where void = 3, singleton = 2, doubleton = 1 in side suits) so constraints like `D_points <= 9` accurately cap preemptive jump raises.
3. **Model competitive jump raises (`1X–(1Y/X)–3X`) as preemptive in `auctionLogLikelihood` (`web/hybrid-worker-core.js:653`)**:
   - When `oppActed && prevBids.length === 0 && level === 3 && denom < 4`, require `5+` minor / `4+` major and `4–9 HCP`.
   - **Reason**: Standard modern competitive bidding and Bayesian inference. With North accurately modeled as an `11–21 HCP` opening bidder and South capped by `D_points <= 9`, Dummy (`W`) immediately reads North for `♥K` and overtakes `♦K` with **`♦A`** at Trick 2, making **11 tricks with zero play mistakes (`+7 IMP` swing)**!

---

### Board #433 (Dealer: North, Vul: None) — Baseline: `+1 IMP` & 1 Audit Mismatch (`6/7`)

#### Hands & Par
- **N**: `♠T3 ♥J986 ♦AJ54 ♣763` (6 HCP, 2-4-4-3)
- **E**: `♠K5 ♥KT75 ♦Q6 ♣Q9852` (10 HCP, 2-4-2-5 — passed hand)
- **S**: `♠9742 ♥432 ♦K32 ♣KJT` (7 HCP, 4-3-3-3)
- **W**: `♠AQJ86 ♥AQ ♦T987 ♣A4` (17 HCP, 5-2-4-2)
- **Par**: **`4♠ E/W (-420 NS)`**

#### Baseline Auction & Audit Issue
- **Open (Us = NS, Brill = EW)**: `W:1♠ – E:1NT – W:2NT – E:3NT – All Pass` → **`3NT E 9t (-400 NS)`**
- **Closed (Us = EW, Brill = NS)**: `W:1♠ – E:1NT – W:2♦ – E:2NT – W:3NT – E:4♠ [Hybrid] – All Pass` → **`4♠ W 10t (-420 NS, Par!)`**
  - **Audit Mismatch**: `E 4♠: Game raise in partner's Spades :: S >= 3 :: S=2 (expected >= 3) (actual: 10 HCP · 2-4-2-5)`

#### Root Cause Analysis
- In `web/fallback-explanations.js` (Section `4F`, lines `438–449`), returning to partner's suit only allowed `minSupp = 2` if partner had bid that suit twice (`partnerSuitBidCount >= 2`), requiring `>= 3` otherwise.
- However, in 5-card major bidding, a **delayed preference or game correction back to partner's `1♥`/`1♠` opening** after already making a non-support call (`1♠ – 1NT – 2♦ – 2♠` or `1♠ – 1NT – 2♦ – 2NT – 3NT – 4♠`) explicitly promises **2+ cards** (since responder denied 3+ cards on round 1 by bidding `1NT`!).

#### Actual Plan & Reasons for Changes
1. **Detect delayed preferences / corrections to partner's 5-card major opening in Section `4F` of `web/fallback-explanations.js`**:
   - `partnerOpenedMajor`: partner's first bid was `1♥` or `1♠` in the same denomination.
   - `isDelayedPreference`: `partnerOpenedMajor && myBids.length >= 1 && !myBids.some((b) => b.denomination === denomination)`.
   - Set `minSupp = (partnerSuitBidCount >= 2 || isDelayedPreference) ? 2 : 3` and label as `Preference / Game preference in partner's 5+ Spades/Hearts :: S >= 2`.
   - **Reason**: Standard 5-card major preference semantics. Preserves the Par-reaching `4♠ W` call on `#433` while resolving the disclosure audit mismatch (`7/7` consistent).

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#428** | `2♥ E (-110)` / `2♥ E (-140)` | +1 | `2♥ E (-140)` / `2♥ E (-140)` | **0** | -1 *(play)* | 3/3 |
| **#429** | `3♦ N (+110)` / `3♥ E (+100)` | 0 | `3♦ N (+110)` / `3♥ E (-200)` | **+7** | **+7** | 5/5 |
| **#430** | `2♥ S (-50)` / `2♦ S (-100)` | +2 | `2♥ S (-50)` / `2♦ S (-50)` | **0** | -2 *(play)* | 4/4 |
| **#431** | `3♦ N (-100)` / `3♥ W (-140)` | +1 | `3♦ N (-100)` / `3♥ W (-140)` | **+1** | 0 | 6/6 |
| **#432** | `1NTX E (+200)` / `3♦ E (-110)` | +7 | `1NTX E (+200)` / `3♦ E (-110)` | **+7** | 0 | 5/5 |
| **#433** | `3NT E (-400)` / `4♠ W (-420)` | +1 | `3NT E (-400)` / `4♠ W (-420)` | **+1** | 0 | **7/7** *(fixed)* |
| **#434** | `4♠ N (+650)` / `4♠ S (+650)` | 0 | `4♠ N (+650)` / `4♠ S (+650)` | **0** | 0 | 5/5 |
| **#435** | `3NT E (-660)` / `4♥ E (-650)` | 0 | `3NT E (-660)` / `4♥ E (-620)` | **-1** | -1 *(play)* | 5/5 |
| **Total** | — | **+12 IMP** | — | **+15 IMP** | **+3 IMP** | **40/40 (100%)** |

- **Key Verified Wins**:
  - **#429 Closed**: With restored Bayesian `1♦` opening + `D_points <= 9` preemptive jump-raise inference, Dummy (`W`) now overtakes `♦K` with `♦A` at Trick 2, finesses North's `♥K`, and makes **11 tricks (`3♥ E -200 NS`)** with **zero play mistakes** (`+7 IMP` swing, `5/5` consistent).
  - **#433 Closed**: `E 4♠` now accurately discloses `Game preference in partner's 5+ Spades :: S >= 2`, resolving the audit mismatch (`7/7` consistent) while keeping the Par `4♠ W (-420 NS)` gain (`+1 IMP`).
- **SuitC WASM Telemetry (Verified Run)**: `197` exact single-suit solves (`#428–#431`: `127`; `#432–#435`: `70`).

### Cumulative Track Record
- **Boards #428–#435**: **+12 IMP → +15 IMP** (**+3 IMP net gain**, including a **+7 IMP** single-dummy card-reading fix on `#429`), **40/40 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+238 IMP over 157 boards (+1.52 IMP/board)**.

### Files Modified
- `web/hybrid-worker-core.js`: Fixed `OR`-with-unknown-branch short-circuiting in `scoreParsedMeaning` (`hasEffectiveConstraint`), added support for Brill suit support-points (`[cdhs]_points`) and `tp`/`total_points` predicates in `parseRequiresExpression`/`penaltyForRequiresAst`, and refined competitive jump-raise priors in `auctionLogLikelihood` (`#429`).
- `web/fallback-explanations.js`: Recognized delayed 2-card preferences/corrections to partner's 5-card major opening (`1♥`/`1♠`) in Section `4F` (`#433`).
- `docs/eval-loop-428-435.md`: Full board-by-board diagnosis, plan, rationale, and Before/After verification report.
