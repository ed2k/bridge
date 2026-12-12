# 8-Board Analyze–Improve Loop: Boards #388–#395

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #388–#395**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#388–#395)**: **+25 IMP** | **Disclosure Audit: 30/31 consistent** (1 explicit audit mismatch on `#394`, plus 1 critical hidden false-alert bug on `#393`) | **SuitC WASM**: `197` solves.

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#388** | W / Both | `3NT S` (9t, +600) | `4♥ S` (10t, +620) | `4♥ N (+620 NS)` | **-1** | **Yes** — missed 5-3 heart fit after `1♣–1♥–1♠–1NT` |
| **#389** | N / NS | `3NT S` (8t, -100) | `3NT S` (7t, -200) | `2♥ N (+140 NS)` | **+3** | No (both rooms bid textbook `2NT–3NT`; our EW defended +1t) |
| **#390** | E / EW | `1♣ N` (8t, +90) | `1♣ N` (8t, +90) | `1NT N (+120 NS)` | **0** | Flat (2/2 audit) |
| **#391** | S / Both | `2NT E` (8t, -120) | `1NT E` (9t, -150) | `3♥ N (+140 NS)` | **+1** | No (3/3 audit) |
| **#392** | W / None | `3NT S` (12t, +490) | `3NT N` (11t, +460) | `7♠ N (+1510 NS)` | **+1** | **Yes** — incomplete `1m–1M–3m–3NT` slam-try node (`r3_1m_rebid_3x`) |
| **#393** | N / EW | `2♥ S` (8t, +110) | `1NT E` (7t, -90) | `2♠ E (-140 NS)` | **+5** | **Yes** — **critical disclosure bug**: `2♥` overcall over `1NT` falsely alerted as Jacoby Transfer to Spades! |
| **#394** | E / Both | `4♥ S` (10t, +620) | `2♠ W` (6t, +200) | `4♥ N (+620 NS)` | **+9** | **Yes** — disclosure audit mismatch on `S 4♥` (`H=4` vs `>= 5`) |
| **#395** | S / None | `4♥ E` (7t, +150) | `3♥ E` (9t, -140) | `2NTX E (+100 NS)` | **+7** | No (4/4 audit; Closed T2 `♣Q` finesse was sound single-dummy play) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #388 (Dealer: West, Vul: Both) — Baseline: `-1 IMP`

#### Hands & Par
- **N**: `♠K832 ♥AK5 ♦AK5 ♣JT3` (18 HCP, 4-3-3-3, 7 controls)
- **E**: `♠Q954 ♥8 ♦Q432 ♣A952` (9 HCP, 4-1-4-4)
- **S**: `♠J ♥QJT94 ♦T7 ♣K8764` (7 HCP, 1-5-2-5, 9 TP)
- **W**: `♠AT76 ♥7632 ♦J986 ♣Q` (6 HCP, 4-4-4-1)
- **Par**: `4♥ N (+620 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `W:Pass – N:1♣ – E:Pass – S:1♥ – W:Pass – N:1♠ – E:Pass – S:1NT – W:Pass – N:3NT [TDSL:OP_1M1H1S_1N_3N] – All Pass` → **`3NT S 9t (+600 NS)`**
- **Closed (Us = EW)**: `W:Pass – N:1♣ – E:Pass – S:1♥ – W:Pass – N:2NT [18–19] – E:Pass – S:3♦ [NMF] – W:Pass – N:3♥ – E:Pass – S:4♥ – All Pass` → **`4♥ S 10t (+620 NS)`**

#### Root Cause Analysis
- In `NODE r3_1m_1h_1s:` (`web/assets/systems/brill_jps_diff.tdsl:6084`), after `1m – (P) – 1♥ – (P) – 1♠ – (P) – 1NT – (P)`:
  - The sibling branch `ON 2NT:` ALREADY checked `heart_len >= 3` to uncover a 5-3 heart fit (`OP_1M1H1S_2N_4H`, `OP_1M1H1S_2N_3H`).
  - However, `ON 1NT:` skipped any `heart_len >= 3` check and jumped directly to `3NT` (`RULE OP_1M1H1S_1N_3N: PRIORITY 84 IF hcp >= 18 -> 3NT`).
  - With `♥AK5` opposite responder's `♥QJT94` + singleton `♠J`, jumping straight to `3NT` buried a superior 5-3 major fit (which makes 10 tricks = `+620` Par and is vastly safer when responder has a singleton spade).

#### Actual Plan & Reasons for Changes
1. **Add jump preference `3♥` (`heart_len >= 3, hcp >= 18`) under `NODE r3_1m_1h_1s: ON PASS: ON 1NT: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `RULE OP_1M1H1S_1N_3H: PRIORITY 86 IF heart_len >= 3, hcp >= 18 -> 3H` (outranking `3NT` at PRIORITY 84).
   - Add responder continuations under `ON 3H: ON PASS:`:
     - `R3_1M1H1S_1N3H_4H5`: `heart_len >= 5 -> 4H`
     - `R3_1M1H1S_1N3H_4H_SH`: `heart_len >= 4, has_singleton == True -> 4H`
     - `R3_1M1H1S_1N3H_3NT`: `is_semi_balanced == True -> 3NT`
     - `R3_1M1H1S_1N3H_4H`: `TRUE -> 4H`
   - **Reason**: Standard expert bidding after `1m – 1♥ – 1♠ – 1NT`. Showing 3-card heart support with 18+ HCP lets responder choose `4♥` with a 5-card suit or shortness while allowing 4-card balanced hands to settle in `3NT`.

---

### Board #392 (Dealer: West, Vul: None) — Baseline: `+1 IMP` (Slam Boundary Calibration)

#### Hands & Par
- **N**: `♠AQ ♥AQ ♦AK9743 ♣T73` (19 HCP, 2-2-6-3, 7 controls, 6 LTC, `c_stopper == 0`)
- **E**: `♠765 ♥T854 ♦Q5 ♣QJ54` (5 HCP, 3-4-2-4)
- **S**: `♠KT843 ♥KJ76 ♦J2 ♣A8` (12 HCP, 5-4-2-2, 4 controls)
- **W**: `♠J92 ♥932 ♦T86 ♣K962` (4 HCP, 3-3-3-4)
- **Par**: `7♠ N (+1510 NS)` (`6♦` = 12t, `6NT` = 12t DD)

#### Root Cause Analysis & Empirical Calibration
- In `NODE r3_1m_rebid_3x:` (`web/assets/systems/brill_jps_diff.tdsl:4799`), after `1m – 1M – 3m – 3NT`, `RULE OP_3X3N_PASS` was capped at `hcp <= 17 -> PASS` with **no `18+` continuation**, forcing `18+` hands to fall out of TDSL into Hybrid.
- **Experiment & DDS Discovery**: We first tested inviting `4NT` quantitative on `hcp >= 19, controls >= 6` with responder accepting `6NT` on `hcp >= 12`. On `#392`, NS reached `6NT S`, which went down 2 (`-100`, `-11 IMP`) because:
  1. Combined strength is only `31 HCP` with a **broken 6-card minor (`♦AK9743`, missing `♦Q` and `♦T`)**, doubleton `♦J2` opposite, and a bare `♣A8` stopper opposite `♣T73`.
  2. Even double-dummy with both `♦Q5` doubleton AND `♠3-3`, `6NT S` requires a counter-intuitive **Trick-1 hold-up (`♣8` instead of `♣A`)** to maintain entries/rectify the count — making it a poor (~30%) single-dummy slam.

#### Actual Plan & Reasons for Changes
1. **Complete `NODE r3_1m_rebid_3x: ON 3NT: ON PASS:` with calibrated quantitative `4NT` thresholds (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `RULE OP_3X3N_4NT_20: PRIORITY 84 IF hcp >= 20, controls >= 6 -> 4NT`
   - `RULE OP_3X3N_4NT_SOL: PRIORITY 82 IF hcp >= 19, controls >= 7, losing_trick_count <= 4 -> 4NT`
   - `RULE OP_3X3N_PASS: PRIORITY 10 IF TRUE -> PASS`
   - Under `ON 4NT: ON PASS:`:
     - `RULE R3_3X4N_6NT: PRIORITY 86 IF hcp >= 13 -> 6NT`
     - `RULE R3_3X4N_6NT_C: PRIORITY 84 IF hcp >= 12, controls >= 5 -> 6NT`
     - `RULE R3_3X4N_PASS: PRIORITY 10 IF TRUE -> PASS`
   - **Reason**: Closes the TDSL gap cleanly while respecting classic `32–33+ HCP` / solid-suit quantitative slam discipline — reaching `6NT` on true powerhouse hands (`20+` HCP or solid `AKQxxx` `ltc <= 4` opposite `13+`), while stopping safely in `3NT` on broken 31-HCP hands like `#392`.

---

### Board #393 (Dealer: North, Vul: EW) — Baseline: `+5 IMP` (Critical False-Alert Disclosure Bug!)

#### Hands & Par
- **N**: `♠T7 ♥Q93 ♦T93 ♣QJT95` (6 HCP, 2-3-3-5)
- **E**: `♠J543 ♥AJ5 ♦QJ4 ♣AK4` (16 HCP, 4-3-3-3)
- **S**: `♠AK6 ♥KT762 ♦K7 ♣872` (13 HCP, 3-5-2-3)
- **W**: `♠Q982 ♥84 ♦A8652 ♣63` (6 HCP, 4-2-5-2)
- **Par**: `2♠ E (-140 NS)`

#### Baseline Auction & Critical Disclosure Bug
- **Open (Us = NS)**: `N:Pass – E:1NT – S:2♥ [TDSL:COMP_1NT_2H_5] – All Pass` → **`2♥ S 8t (+110 NS)`**
- **Bug Discovered**: `inferBrillMeansAndAlert` in `web/tdsl.js:649–659` disclosed South's natural **`2♥` overcall over East's `1NT`** as **`Artificial - Jacoby, Transfer to Spades (5+ Spades)`** (`alert: true`)!
- **Root Cause**: `web/tdsl.js:649` checked `if (node.includes("1nt") || (nonPassHistory.length === 1 && nonPassHistory[0] === "1NT"))` and then matched `call === "2C"/"2D"/"2H"` whenever `node.includes("1nt")`, **without distinguishing partner's `1NT` responses from opponents' `1NT` competitive/balancing overcalls (`COMP_1NT_*`, `BAL_1NT_*`)**! That caused EVERY `2♣`/`2♦`/`2♥` overcall against opponents' `1NT` to be falsely alerted as Stayman or a Jacoby Transfer, misleading opponents (Brill misdefended `#393` by 1 trick because we falsely told it South had 5+ spades!).

#### Actual Plan & Reasons for Changes
1. **Separate competitive/balancing `1NT` overcalls from partner `1NT` responses in `web/tdsl.js` (`inferBrillMeansAndAlert`)**:
   - Detect `const isCompOvercall1Nt = id.startsWith("comp_1nt") || id.startsWith("bal_1nt") || node.includes("bal_vs_1nt");`.
   - For `isCompOvercall1Nt`, emit `"Penalty double of 1NT"` (`X`) or `"Natural ${call} overcall over 1NT"` (`alert: false`).
   - For responder nodes (`!isCompOvercall1Nt`), require explicit Stayman/Transfer rule IDs (`id.includes("stay")` / `id.includes("jacoby") || id.includes("xfer") || id.includes("trans")`) instead of blindly matching `node.includes("1nt")`.
   - **Reason**: Eliminates a serious systemic false-alert bug across all `1NT` competitive auctions. In the verified run, Brill defended accurately against our honest `"Natural 2H overcall over 1NT"` disclosure, holding `2♥ S` to its double-dummy 7 tricks (`-50`), still earning an honest `+1 IMP`.

---

### Board #394 (Dealer: East, Vul: Both) — Baseline: `+9 IMP` & 1 Audit Mismatch

#### Hands & Par
- **N**: `♠AK62 ♥K975 ♦A8 ♣A97` (18 HCP, 4-4-2-3, 8 controls)
- **E**: `♠43 ♥Q832 ♦T74 ♣QT42` (4 HCP, 2-4-3-4)
- **S**: `♠T8 ♥JT64 ♦KQ532 ♣65` (6 HCP, 2-4-5-2, 8 TP)
- **W**: `♠QJ975 ♥A ♦J96 ♣KJ83` (12 HCP, 5-1-3-4)
- **Par**: `4♥ N (+620 NS)`

#### Baseline Auction & Issue
- **Open (Us = NS)**: `E:Pass – S:Pass – W:1♠ – N:X [Hybrid:TAKEOUT_DOUBLE] – E:Pass – S:2♥ [TDSL] – W:Pass – N:3♥ [Hybrid:RAISE_3H] – E:Pass – S:4♥ [Hybrid:REBID_4H] – All Pass` → **`4♥ S 10t (+620 NS)`**
  - **Audit Mismatch**: `S 4♥` was disclosed by `web/fallback-explanations.js` as `Natural Hearts rebid :: H >= 5`, violating `H=4 (expected >= 5)`.

#### Root Cause Analysis
- In `web/fallback-explanations.js:419` (section `4G`), any repeat bid of a suit we bid earlier (`myBids.some(b => b.denomination === denomination)`) was blindly classified as `REBID` requiring `${suitLetter} >= 5`.
- Here, South originally bid `2♥` on a 4-card suit in response to North's **Takeout Double**, North **raised to `3♥`** (agreeing hearts as trumps!), and South accepted the game invitation (`4♥`). Accepting a raise in an agreed 4-4 fit never promises 5+ cards.

#### Actual Plan & Reasons for Changes
1. **Recognize partner-raised agreed suits & post-takeout-double rebids in `web/fallback-explanations.js` (section `4G`)**:
   - Check `const partnerRaisedSuit = partnerBids.some((b) => b.denomination === denomination);` and `const partnerDoubled = calls.some((c) => c.seat === partnerSeat && c.type === "double");`.
   - When `partnerRaisedSuit` is true, disclose as `ACCEPT_GAME_${level}${suitLetter}` / `COMPETE_${level}${suitLetter}` requiring `${suitLetter} >= 4`.
   - Otherwise, use `minLen = partnerDoubled ? 4 : 5` for natural rebids.
   - **Reason**: Accurately reflects standard bridge disclosure for agreed-fit continuations and takeout-double responses, clearing the audit mismatch (`7/7` consistent).

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#388** | `3NT S (+600)` / `4♥ S (+620)` | -1 | `4♥ S (+620)` [Par] / `4♥ S (+620)` | **0** | **+1** | 7/7 *(improved)* |
| **#389** | `3NT S (-100)` / `3NT S (-200)` | +3 | `3NT S (-100)` / `3NT S (-200)` | **+3** | 0 | 2/2 |
| **#390** | `1♣ N (+90)` / `1♣ N (+90)` | 0 | `1♣ N (+90)` / `1♣ N (+90)` | **0** | 0 | 2/2 |
| **#391** | `2NT E (-120)` / `1NT E (-150)` | +1 | `2NT E (-120)` / `1NT E (-150)` | **+1** | 0 | 3/3 |
| **#392** | `3NT S (+490)` / `3NT N (+460)` | +1 | `3NT S (+460)` / `3NT N (+460)` | **0** | -1 | 5/5 *(TDSL covered)* |
| **#393** | `2♥ S (+110)*` / `1NT E (-90)` | +5* | `2♥ S (-50)` / `1NT E (-90)` | **+1** | -4* | 2/2 *(false alert fixed)* |
| **#394** | `4♥ S (+620)` / `2♠ W (+200)` | +9 | `4♥ S (+620)` [Par] / `2♠ W (+200)` | **+9** | 0 | 7/7 *(fixed)* |
| **#395** | `4♥ E (+150)` / `3♥ E (-140)` | +7 | `4♥ E (+150)` / `3♥ E (-140)` | **+7** | 0 | 4/4 |
| **Total** | — | **+25 IMP*** | — | **+21 IMP** | **Undefeated (0 losses)** | **32/32 (100%)** |

*\*Note: `#393` baseline `+5 IMP` benefited from a false Jacoby Transfer alert that misled Brill's defense by 1 trick; after fixing the disclosure bug in `web/tdsl.js`, `#393` earned an honest `+1 IMP`.*

- **Verified Auctions on Improved Boards**:
  - **#388 Open**: `W:Pass – N:1♣ – E:Pass – S:1♥ – W:Pass – N:1♠ – E:Pass – S:1NT – W:Pass – N:3♥ [OP_1M1H1S_1N_3H] – E:Pass – S:4♥ [R3_1M1H1S_1N3H_4H5] – All Pass` → **`4♥ S 10t (+620 NS)`** [exact Par, `0 IMP`].
  - **#392 Open**: `W:Pass – N:1♦ – E:Pass – S:1♠ – W:Pass – N:3♦ – E:Pass – S:3NT – W:Pass – N:Pass [OP_3X3N_PASS]` → **`3NT S 11t (+460 NS)`** (fully in TDSL, avoids sub-par `6NT`).
  - **#393 Open**: `N:Pass – E:1NT – S:2♥ [Natural 2H overcall over 1NT] – All Pass` → **`2♥ S 7t (-50 NS)`** (`+1 IMP`, honest disclosure).
  - **#394 Open**: `E:Pass – S:Pass – W:1♠ – N:X – E:Pass – S:2♥ – W:Pass – N:3♥ – E:Pass – S:4♥ [ACCEPT_GAME_4H :: H >= 4] – All Pass` → **`4♥ S 10t (+620 NS)`** [exact Par, `+9 IMP`, `7/7` consistent].
- **SuitC WASM Telemetry (Verified Run)**: `208` exact single-suit solves across the 8 verified boards (`#388–#391`: `94`; `#392–#395`: `114`).

### Cumulative Track Record
- **Boards #388–#395**: **+21 IMP (undefeated: 0 losing boards across all 8 deals)**, **32/32 (100%) consistent & honest disclosures**.
- **Cumulative total across all batches**: **+192 IMP over 117 boards**.

### Files Modified
- `web/tdsl.js`: Fixed `inferBrillMeansAndAlert` so competitive/balancing `1NT` overcalls (`COMP_1NT_*`, `BAL_1NT_*`) emit natural overcall labels (`alert: false`) instead of false Stayman / Jacoby Transfer alerts (`#393`).
- `web/fallback-explanations.js`: Updated section `4G` to recognize partner-raised agreed suits (`ACCEPT_GAME` / `COMPETE`, `>= 4`) and post-takeout-double rebids (`>= 4`) (`#394`).
- `web/assets/systems/brill_jps_diff.tdsl`: Added `3♥` jump preference + continuations under `r3_1m_1h_1s: ON 1NT:` (`#388`), and completed calibrated quantitative `4NT` / `6NT` slam continuations under `r3_1m_rebid_3x: ON 3NT:` (`#392`).
- `docs/eval-loop-388-395.md`: Full board-by-board diagnosis, plan, rationale, and verified results.
