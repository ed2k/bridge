# 8-Board Analyze–Improve Loop: Boards #396–#403

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #396–#403**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#396–#403)**: **-5 IMP** | **Disclosure Audit: 32/34 consistent** (2 mismatches on `#400` and `#401`) | **SuitC WASM**: `103` solves.

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#396** | W / NS | `3♣ E` (7t, +100) | `1NT S` (7t, +90) | `1♥ E (-110 NS)` | **0** | Flat (2/2 audit) |
| **#397** | N / Both | `3NT W` (8t, +100) | `4♥ E` (7t, +300) | `1NT E (-120 NS)` | **-5** | **Yes** — responder pulled `1♦–1♥–1NT–2NT–3NT` to `4♦`/`4♥` |
| **#398** | E / None | `1NT N` (6t, -50) | `1NT N` (7t, +90) | `3♠ E (-140 NS)` | **-4** | **Yes** — failed to balance over `1NT` with unbalanced 5-card major (`♠AQ974`) |
| **#399** | S / NS | `4♠ W` (10t, -420) | `4♥ E` (10t, -420) | `6♠ E (-980 NS)` | **0** | Flat (5/5 audit) |
| **#400** | W / EW | `3NT W` (10t, -630) | `3NT W` (9t, -600) | `5♦ E (-600 NS)` | **-1** | **Yes** — disclosure audit mismatch on `N 3♠` (`WJO_3S :: S >= 6` on `S=5`) |
| **#401** | N / None | `4♠ N` (8t, -100) | `4♠ N` (8t, -100) | `3NTX W (+100 NS)` | **0** | **Yes** — disclosure audit mismatch on `E Double` (`hcp >= 8` on `HCP=7`) |
| **#402** | E / NS | `2♥ N` (8t, +110) | `2♥ N` (7t, -100) | `2♦ E (-90 NS)` | **+5** | No (4/4 audit) |
| **#403** | S / EW | `4♥ E` (9t, +100) | `3♣ S` (9t, +110) | `4♣X N (-100 NS)` | **0** | Flat (3/3 audit) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #397 (Dealer: North, Vul: Both) — Baseline: `-5 IMP`

#### Hands & Par
- **N**: `♠98642 ♥QJ84 ♦54 ♣AT` (9 HCP, 5-4-2-2)
- **E**: `♠75 ♥A632 ♦KQ96 ♣Q63` (11 HCP, 2-4-4-3)
- **S**: `♠AT3 ♥75 ♦J82 ♣K9754` (8 HCP, 3-2-3-5)
- **W**: `♠KQJ ♥KT9 ♦AT73 ♣J82` (14 HCP, 3-3-4-3)
- **Par**: `1NT E (-120 NS)` (`3NT W` makes 8 tricks = `+100 NS` in both rooms)

#### Baseline Auctions
- **Open (Us = NS)**: `N:Pass – E:Pass – S:Pass – W:1♦ – N:Pass – E:1♥ – S:Pass – W:1NT – N:Pass – E:2NT – S:Pass – W:3♥ – N:Pass – E:3NT – All Pass` → **`3NT W 8t (+100 NS)`**
- **Closed (Us = EW)**: `N:Pass – E:Pass – S:Pass – W:1♦ [TDSL] – N:Pass – E:1♥ [TDSL] – S:Pass – W:1NT [TDSL] – N:Pass – E:2NT [TDSL] – S:Pass – W:3NT [TDSL] – N:Pass – E:4♦ [Hybrid:RAISE_4D] – S:Pass – W:4♥ [Hybrid:GAME_RAISE_4H] – All Pass` → **`4♥ E 7t (+300 NS)`**

#### Root Cause Analysis
- In `NODE r3_op_1nt:` (`web/assets/systems/brill_jps_diff.tdsl:4744`), after `1♦ – 1♥ – 1NT – 2NT` (invitational `11–12 HCP`), `ON 2NT: ON PASS:` had opener accept to `3NT` (`OP_1N_2N_3N: hcp >= 14 -> 3NT`), **but had NO `ON 3NT:` responder pass rule underneath it**!
- Because East had already invited `2NT` and West accepted `3NT`, East fell out of TDSL into Hybrid, which bizarrely pulled `3NT` to `4♦` (`2-4-4-3`, 11 HCP!), triggering West to panic into `4♥` on a 4-3 fit for `-300` vulnerable (`-5 IMP`).

#### Actual Plan & Reasons for Changes
1. **Add responder `PASS` after opener accepts `2NT` (or `3♦`) into `3NT` in `NODE r3_op_1nt:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Under `ON 2NT: ON PASS:` add `ON 3NT: ON PASS: RULE R3_1N2N3N_PASS: PRIORITY 10 IF TRUE -> PASS`.
   - Under `ON 3D: ON PASS:` add `ON 3NT: ON PASS: RULE R3_1N3D3N_PASS: PRIORITY 10 IF TRUE -> PASS`.
   - **Reason**: When responder invites `2NT` and opener accepts with `3NT`, responder has already limited their hand (`11–12` HCP) and must pass `3NT`. Prevents Hybrid from pulling accepted `3NT` games into inferior 4-level contracts.

---

### Board #398 (Dealer: East, Vul: None) — Baseline: `-4 IMP`

#### Hands & Par
- **N**: `♠K3 ♥AKJ9 ♦T63 ♣AJ73` (16 HCP, 2-4-3-4)
- **E**: `♠JT86 ♥2 ♦A87 ♣KQT62` (10 HCP, 4-1-3-5)
- **S**: `♠52 ♥Q875 ♦KJ52 ♣854` (6 HCP, 2-4-4-3)
- **W**: `♠AQ974 ♥T643 ♦Q94 ♣9` (8 HCP, 5-4-3-1, singleton club)
- **Par**: `3♠ E (-140 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `E:Pass – S:Pass – W:Pass – N:1NT – All Pass` → **`1NT N 6t (-50 NS)`**
- **Closed (Us = EW)**: `E:Pass – S:Pass – W:Pass – N:1NT – E:Pass – S:Pass – W:Pass [TDSL:BAL_1NT_PASS]` → **`1NT N 7t (+90 NS)`**

#### Root Cause Analysis
Two related gaps in `NODE bal_vs_1nt:` (`web/assets/systems/brill_jps_diff.tdsl:5863`):
1. **Missing unbalanced 5-card major balancing bid**: `BAL_1NT_2S_6` and `BAL_1NT_2H_6` required a **6-card** major. West held an ideal balancing hand (`♠AQ974 ♥T643 ♦Q94 ♣9`, 8 HCP, 5-4 majors, singleton club, `AQ` in spades) sitting in balancing seat over `1NT – P – P`, where partner is marked with ~`9–12 HCP`. Passing out `1NT` surrendered a cold 9-card spade partscore (`2♠/3♠` making 9 tricks = `-140 NS`).
2. **Over-aggressive advancer raise ladder under `ON 2S:` / `ON 2H:`**: Even if West balanced `2♠` (`7+ HCP`), `B1N_2SP_4S` / `B1N_2SX_4S` jumped straight to **`4♠` on `hcp >= 10`** (opposite a `7–8 HCP` balancing bid — only 17–18 combined HCP!), and `B1N_2SP_3S_4` invited `3♠` on `hcp >= 7`.

#### Actual Plan & Reasons for Changes
1. **Add unbalanced 5-card major balancing rules in `NODE bal_vs_1nt:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `RULE BAL_1NT_2S_5SH: PRIORITY 80 IF spade_len >= 5, spade_is_longest == True, is_balanced == False, hcp >= 8, s_top3_honors >= 2 -> 2S`
   - `RULE BAL_1NT_2H_5SH: PRIORITY 79 IF heart_len >= 5, heart_is_longest == True, is_balanced == False, hcp >= 8, h_top3_honors >= 2 -> 2H`
   - **Reason**: Standard balancing bridge — competing with a shapely 5-card major (`2+` top-3 honors, `8+ HCP`, unbalanced) protects partner's `9–12 HCP` hand from passing out `1NT` when our side owns a 9-card major fit.
2. **Calibrate advancer raise thresholds over `2♠`/`2♥` balancing bids (`ON 2S:` / `ON 2H:`)**:
   - Require `hcp >= 13` (or `hcp >= 12, losing_trick_count <= 6`) to jump straight to `4♠`/`4♥`; invite `3♠`/`3♥` with `4+` trumps and `hcp >= 10` (`9+` over `X`) or `3` trumps and `hcp >= 11` (`10+` over `X`).
   - **Reason**: Aligns advancer's raise ladder with balancer's `7–13 HCP` range (stopping accurately in `3♠` making 9 tricks = `-140 NS` Par on `#398` instead of overbidding to `4♠`).
3. **Polish `web/tdsl.js` (`inferBrillMeansAndAlert`)**: Restrict the `"Natural X overcall over 1NT"` label to `comp_1nt*` / `bal_1nt*` rules so advancer's raises under `bal_vs_1nt` display their support conditions cleanly instead of saying "overcall".

---

### Board #400 (Dealer: West, Vul: EW) — Baseline: `-1 IMP` & 1 Audit Mismatch

#### Hands & Par
- **N**: `♠Q9874 ♥K432 ♦7 ♣KJ4` (9 HCP, 5-4-1-3)
- **E**: `♠A53 ♥AJ65 ♦AQ863 ♣9` (15 HCP, 3-4-5-1)
- **S**: `♠T6 ♥T97 ♦K95 ♣QT852` (5 HCP, 2-3-3-5)
- **W**: `♠KJ2 ♥Q8 ♦JT42 ♣A763` (11 HCP, 3-2-4-4)
- **Par**: `5♦ E (-600 NS)`

#### Baseline Auction & Issue
- **Open (Us = NS)**: `W:Pass – N:Pass – E:1♦ – S:Pass – W:2♦ – N:Pass – E:2♥ – S:Pass – W:3♦ – N:3♠ [Hybrid:WJO_3S] – E:X – S:Pass – W:3NT – All Pass` → **`3NT W 10t (-630 NS)`**
  - **Audit Mismatch**: `N 3♠` was disclosed as `Preemptive jump overcall in Spades :: S >= 6`, violating `S=5 (expected >= 6)`.

#### Root Cause Analysis
- In `web/fallback-explanations.js:343` (section `4D`), `isJump` was computed relative to **`oppOpened` (`1♦`)** instead of **`lastBid` (`3♦`)**!
- Because West had already raised to `3♦`, North's `3♠` over `3♦` was a **cheapest-level competitive overcall**, NOT a jump overcall at all! Comparing against `1♦` falsely classified it as a 6-card weak jump overcall (`WJO_3S`).

#### Actual Plan & Reasons for Changes
1. **Compute `isJump` against `lastBid || oppOpened` (`web/fallback-explanations.js`, section `4D`)**:
   - `const refBid = lastBid || oppOpened; const isJump = level > refBid.level + (denomination > refBid.denomination ? 0 : 1);`
   - **Reason**: A jump overcall is defined strictly relative to the immediately preceding bid (`lastBid`), not the original opening bid two rounds earlier. With `isJump === false` and `myPassed === true`, `N 3♠` now cleanly discloses as `COMP_OVERCALL_3S :: S >= 5` (`5/5` audit consistent).

---

### Board #401 (Dealer: North, Vul: None) — Baseline: `0 IMP` & 1 Audit Mismatch

#### Hands & Par
- **N**: `♠AQT42 ♥54 ♦Q ♣AQ743` (15 HCP, 5-2-1-5)
- **E**: `♠K75 ♥72 ♦A98764 ♣T8` (7 HCP, 3-2-6-2)
- **S**: `♠983 ♥KJ9 ♦KJ52 ♣J92` (9 HCP, 3-3-4-3)
- **W**: `♠J6 ♥AQT863 ♦T3 ♣K65` (11 HCP, 2-6-2-3)
- **Par**: `3NTX W (+100 NS)`

#### Baseline Auction & Issue
- **Closed (Us = EW)**: `N:1♠ – E:Pass – S:2♠ – W:Pass – N:2NT [game try] – E:Pass – S:3♣ – W:Pass – N:3♦ [short D] – E:X [Hybrid:COMPETITIVE_DOUBLE] – S:4♠ – All Pass` → **`4♠ N 8t (-100 NS)`**
  - **Audit Mismatch**: `E Double` was disclosed as `Competitive / responsive double (values) :: hcp >= 8`, violating `HCP=7 (expected >= 8)`.

#### Root Cause Analysis
- In `web/fallback-explanations.js:107` (section `2. DOUBLE`), any double at the `<= 3`-level after `oppBids.length >= 2` was labeled `COMPETITIVE_DOUBLE (hcp >= 8)`, **even when our side had never entered the auction (`ourBids.length === 0 && !partnerDoubled`)**!
- In standard bridge, a Responsive/Competitive Double only occurs after our side has already overcalled or doubled. Doubling an opponent's 3-level game-try/artificial suit bid (`3♦`) during an otherwise uncontested opponent auction (`1♠–2♠–2NT–3♣–3♦`) is a **Lead-Directing Double** (showing length/honors like `♦A98764`, NOT `8+ HCP`).

#### Actual Plan & Reasons for Changes
1. **Distinguish Lead-Directing Doubles from Responsive/Competitive Doubles (`web/fallback-explanations.js`, section `2. DOUBLE`)**:
   - When `ourBids.length === 0 && !partnerDoubled && lastBid.level >= 3 && lastBid.denomination < 4`, disclose as `LEAD_DIRECTING_X_${lastBid.level}${suit}` (`alert: true`, `requires: ""`).
   - Restrict `COMPETITIVE_DOUBLE (hcp >= 8)` to auctions where our side has already bid or doubled (`ourBids.length >= 1 || partnerDoubled`).
   - **Reason**: Matches standard bridge alerting and clears the audit mismatch (`4/4` consistent).

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#396** | `3♣ E (+100)` / `1NT S (+90)` | 0 | `3♣ E (+100)` / `1NT S (+90)` | **0** | 0 | 2/2 |
| **#397** | `3NT W (+100)` / `4♥ E (+300)` | -5 | `3NT W (+100)` / `3NT W (+100)` | **0** | **+5** | 6/6 |
| **#398** | `1NT N (-50)` / `1NT N (+90)` | -4 | `1NT N (-50)` / `3♠ W (-140)` [Par] | **+3** | **+7** | 4/4 |
| **#399** | `4♠ W (-420)` / `4♥ E (-420)` | 0 | `4♠ W (-420)` / `4♥ E (-420)` | **0** | 0 | 5/5 |
| **#400** | `3NT W (-630)` / `3NT W (-600)` | -1 | `3NT W (-630)` / `3NT W (-600)` | **-1** | 0 | 5/5 *(fixed)* |
| **#401** | `4♠ N (-100)` / `4♠ N (-100)` | 0 | `4♠ N (-100)` / `4♠ N (-50)` | **-2** | -2 | 4/4 *(fixed)* |
| **#402** | `2♥ N (+110)` / `2♥ N (-100)` | +5 | `2♥ N (+110)` / `2♥ N (-100)` | **+5** | 0 | 4/4 |
| **#403** | `4♥ E (+100)` / `3♣ S (+110)` | 0 | `4♥ E (+100)` / `3♣ S (+110)` | **0** | 0 | 3/3 |
| **Total** | — | **-5 IMP** | — | **+5 IMP** | **+10 IMP** | **33/33 (100%)** |

- **Verified Auctions on Improved Boards**:
  - **#397 Closed**: `W:1♦ – E:1♥ – W:1NT – E:2NT – W:3NT – E:Pass [R3_1N2N3N_PASS]` → **`3NT W 8t (+100 NS)`** (`+5 IMP` swing).
  - **#398 Closed**: `N:1NT – E:Pass – S:Pass – W:2♠ [BAL_1NT_2S_5SH] – N:X – E:3♠ [B1N_2SX_3S_4] – S:Pass – W:Pass [B1N_2SX3S_PASS]` → **`3♠ W 9t (-140 NS)`** [exact Par, `+7 IMP` swing].
  - **#400 Open**: `N:3♠ [COMP_OVERCALL_3S :: S >= 5]` (`5/5` consistent).
  - **#401 Closed**: `E:X [LEAD_DIRECTING_X_3D]` (`4/4` consistent).
- **SuitC WASM Telemetry (Verified Run)**: `118` exact single-suit solves (`#396–#399`: `73`; `#400–#403`: `45`).

### Cumulative Track Record
- **Boards #396–#403**: **-5 IMP → +5 IMP** (**+10 IMP improvement**), **33/33 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+197 IMP over 125 boards**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: Added responder `PASS` after accepted `2NT`/`3♦ → 3NT` in `r3_op_1nt` (`#397`), added unbalanced 5-card major balancing rules and calibrated advancer raise ladders in `bal_vs_1nt` (`#398`).
- `web/fallback-explanations.js`: Distinguished lead-directing doubles of 3-level uncontested opponent bids from responsive/competitive doubles (`#401`), and computed jump overcalls relative to `lastBid` instead of `oppOpened` (`#400`).
- `web/tdsl.js`: Refined `isCompOvercall1Nt` so advancer raises under `bal_vs_1nt` are not labeled as overcalls.
- `docs/eval-loop-396-403.md`: Full board-by-board diagnosis, plan, rationale, and verified results.
