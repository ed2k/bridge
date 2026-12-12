# 8-Board Analyze–Improve Loop: Boards #380–#387

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #380–#387**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, **WASM `SuitCBridge`** single-suit combination tiebreak) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#380–#387)**: **+4 IMP** | **Disclosure Audit: 32/34 consistent** (2 mismatches on `#383` and `#385`) | **SuitC WASM**: `188` solves, `9` live tiebreaks.

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#380** | W / NS | `3NT E` (11t, -460) | `3NT E` (10t, -430) | `3NT E (-430 NS)` | **-1** | Minor 1-overtrick variance (both rooms at Par, 6/6 audit) |
| **#381** | N / Both | `1NT N` (7t, +90) | `1NT X N` (9t, +580) | `3NT N (+600 NS)` | **-10** | **Yes** — reckless vulnerable balancing penalty double of `1NT` |
| **#382** | E / None | `4♠ N` (11t, +450) | `4♠ N` (12t, +480) | `4♠ N (+450 NS)` | **-1** | Minor 1-overtrick variance (both rooms at Par, 4/4 audit) |
| **#383** | S / NS | `3♦ E` (8t, +50) | `1NT XX W` (8t, -760) | `3NT E (-400 NS)` | **+13** | **Yes** — disclosure audit mismatch on `E XX` (`7 HCP` vs `>= 10`) |
| **#384** | W / EW | `3♣ N` (9t, +110) | `3♣ N` (9t, +110) | `3♣ N (+110 NS)` | **0** | Flat at Par (5/5 audit) |
| **#385** | N / None | `4♣ E` (13t, -190) | `3NT E` (12t, -490) | `6NT E (-990 NS)` | **+7** | **Yes** — missed `6NT` slam in Closed + audit mismatch on `S 3♠` in Open |
| **#386** | E / NS | `3NT S` (10t, +630) | `3NT S` (11t, +660) | `4♥ N (+650 NS)` | **-1** | Minor 1-overtrick variance (5/5 audit) |
| **#387** | S / EW | `1NT W` (6t, +100) | `2♠ E` (6t, +200) | `2♦ N (+130 NS)` | **-3** | **Yes** — missing `1♣–(1♥)–1♠` TDSL continuation (Hybrid fallback in Closed) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #381 (Dealer: North, Vul: Both) — Baseline: `-10 IMP`

#### Hands & Par
- **N**: `♠Q53 ♥KJ5 ♦AKJ ♣KT62` (17 HCP, 3-3-3-4)
- **E**: `♠J72 ♥8432 ♦854 ♣984` (1 HCP, 3-4-3-3)
- **S**: `♠K984 ♥Q96 ♦763 ♣Q75` (7 HCP, 4-3-3-3)
- **W**: `♠AT6 ♥AT7 ♦QT92 ♣AJ3` (15 HCP, 3-3-4-3, 6 controls, 8 LTC)
- **Par**: `3NT N (+600 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `N:1NT – E:Pass – S:Pass – W:Pass` → **`1NT N 7t (+90 NS)`**
- **Closed (Us = EW)**: `N:1NT – E:Pass – S:Pass – W:X [TDSL:BAL_1NT_X] – All Pass` → **`1NT X N 9t (+580 NS)`**

#### Root Cause Analysis
- In `NODE bal_vs_1nt:` (`web/assets/systems/brill_jps_diff.tdsl:5806`), `RULE BAL_1NT_X` triggered a balancing penalty double of opponents' strong `15–17` `1NT` with only `hcp >= 15 -> X`.
- West sits **under** the `1NT` opener (LHO of `1NT`) with a completely flat `3-3-4-3` 15-HCP hand and no 5-card running suit, vulnerable against vulnerable.
- When `1NT` is passed back to 4th seat and West holds `15 HCP`, partner holds only `1–5 HCP` while responder still holds `3–7 HCP`. Doubling for penalty into a 17-HCP opener sitting behind all of West's tenaces hands declarer a blueprint of every missing high card, turning an innocuous `+90/+120` partscore into a doubled overtrick game (`+580`, `-10 IMP`).

#### Actual Plan & Reasons for Changes
1. **Tighten balancing penalty double criteria over strong `1NT` (`web/assets/systems/brill_jps_diff.tdsl`, `NODE bal_vs_1nt:`)**:
   - Replace `RULE BAL_1NT_X: PRIORITY 86 IF hcp >= 15 -> X` with three disciplined tiers:
     - `RULE BAL_1NT_X_STR: PRIORITY 86 IF hcp >= 17 -> X`
     - `RULE BAL_1NT_X_SUIT: PRIORITY 85 IF hcp >= 16, longest_suit_len >= 5 -> X`
     - `RULE BAL_1NT_X_NV: PRIORITY 84 IF is_vulnerable == False, hcp >= 16 -> X`
   - **Reason**: Standard expert balancing discipline over a strong `1NT` opening. Sitting under a `15–17` opener requires either `17+ HCP`, `16+ HCP` with a 5-card source of tricks, or `16+ HCP` non-vulnerable before risking a doubled game into opener's hand. Flat 15-HCP hands pass out `1NT` peacefully.

---

### Board #383 (Dealer: South, Vul: NS) — Baseline: `+13 IMP` & 1 Disclosure Mismatch

#### Hands & Par
- **N**: `♠A9754 ♥J2 ♦AQJ ♣AT9` (16 HCP, 5-2-3-3)
- **E**: `♠T6 ♥A83 ♦K8632 ♣854` (7 HCP, 2-3-5-3, 3 controls)
- **S**: `♠J32 ♥T765 ♦T74 ♣632` (1 HCP, 3-4-3-3)
- **W**: `♠KQ8 ♥KQ94 ♦95 ♣KQJ7` (16 HCP, 3-4-2-4)
- **Par**: `3NT E (-400 NS)`

#### Baseline Auctions & Issue
- **Open (Us = NS)**: `S:Pass – W:1NT – N:2♠ – E:2NT – S:Pass – W:3♣ – N:Pass – E:3♦ – All Pass` → **`3♦ E 8t (+50 NS)`**
- **Closed (Us = EW)**: `S:Pass – W:1NT – N:X – E:XX – All Pass` → **`1NT XX W 8t (-760 NS)`**
  - **Audit Mismatch**: `E XX` was disclosed by `web/fallback-explanations.js` as `Redouble (10+ HCP, interest in penalizing opponents) :: hcp >= 10`, failing verification because East held `7 HCP` (`♥A`, `♦Kxxxx`).

#### Root Cause Analysis
- In `web/fallback-explanations.js:132` (section `3. REDOUBLE`), the check for a `10+ HCP` strength redouble matched:
  `partnerBids.length === 1 && partnerBids[0].level === 1 && myBids.length === 0 && lastNonPass?.type === "double"`
- This failed to distinguish a **1-of-a-suit opening** (`1♣/1♦/1♥/1♠ – (X) – XX`, where redouble classically promises `10+ HCP`) from a **strong `1NT` opening** (`1NT – (X) – XX`, where `denomination === 4` and redouble is an SOS rescue or cooperative/business redouble on `7+ HCP` with trick-taking cards like an Ace and King opposite `15–17`).

#### Actual Plan & Reasons for Changes
1. **Restrict `STRENGTH_REDOUBLE` (`hcp >= 10`) to 1-level suit openings (`web/fallback-explanations.js`)**:
   - Add `partnerBids[0].denomination !== 4` to the `STRENGTH_REDOUBLE` guard so `1NT – (X) – XX` falls cleanly to `SOS_OR_PENALTY_XX` (`Redouble (rescue / to play)`, `alert: true`, `requires: ""`).
   - **Reason**: Matches standard bridge disclosure rules accurately and prevents bogus `hcp >= 10` auction constraints from distorting play-phase particle sampling (indeed, with accurate beliefs in the verified run, `1NT XX W` improved from 8 tricks `-760` to 9 tricks `-960`, gaining an extra `+1 IMP` and eliminating the Trick-8 play mistake!).

---

### Board #385 (Dealer: North, Vul: None) — Baseline: `+7 IMP` (Missed `6NT` Slam + 1 Disclosure Mismatch)

#### Hands & Par
- **N**: `♠A84 ♥JT4 ♦9743 ♣J54` (6 HCP, 3-3-4-3)
- **E**: `♠J63 ♥KQ73 ♦KJ6 ♣732` (10 HCP, 3-4-3-3)
- **S**: `♠QT952 ♥962 ♦QT85 ♣6` (4 HCP, 5-3-4-1)
- **W**: `♠K7 ♥A85 ♦A2 ♣AKQT98` (20 HCP, 2-3-2-6, 8 controls, 4 LTC, 6 solid clubs + stoppers in all 4 suits)
- **Par**: `6NT E (-990 NS)`

#### Baseline Auctions & Issues
- **Open (Us = NS)**: `N:Pass – E:Pass – S:Pass – W:2NT – N:Pass – E:3♣ – S:3♠ [Hybrid] – W:Pass – N:Pass – E:X – S:Pass – W:4♣ – All Pass` → **`4♣ E 13t (-190 NS)`**
  - **Audit Mismatch**: `S 3♠` was disclosed as `Natural 3S overcall (5+ Spades) :: hcp >= 10 and S >= 5`, violating `HCP = 4 (expected >= 10)`.
- **Closed (Us = EW)**: `N:Pass – E:Pass – S:Pass – W:2♣ [TDSL:OPEN_2C_STRONG] – N:Pass – E:2NT [TDSL:C2_POS_2NT] – S:Pass – W:3NT [Hybrid] – All Pass` → **`3NT E 12t (-490 NS)`**
  - Missed cold **`6NT E (-990 NS)`** (`12` top tricks with running clubs and East's `10 HCP` tenaces protected on lead!).

#### Root Cause Analysis
Three distinct structural gaps caused both issues:
1. **Closed Room — Missing `ON 2NT:` subtree under Strong `2♣` (`web/assets/systems/brill_jps_diff.tdsl:602`)**:
   - Under `ON 2C: ON PASS:`, responder has `RULE C2_POS_2NT: PRIORITY 75 IF hcp >= 8, is_semi_balanced == True -> 2NT`.
   - However, the tree only defined `ON 2D:` below it and had **zero `ON 2NT:` continuation**! After East showed a positive `8+ HCP` balanced hand via `2NT`, West (`20 HCP`, `8` controls, `6` solid clubs, `4` LTC, all 4 suits stopped) fell out of TDSL into Hybrid and lazily signed off in `3NT` instead of inviting slam (`4NT` quantitative).
2. **Open Room — Missing 4th-hand defensive rules over opponents' `2NT – P – 3♣/3♦/3♥` (`web/assets/systems/brill_jps_diff.tdsl:523`)**:
   - Under `ON 2NT: ON PASS: ON 3C:` (and `3D:`, `3H:`), there were no rules for 4th hand before `ON PASS:`. Passed-hand South (`4 HCP`, `♠QT952`) therefore fell out of TDSL into Hybrid and ventured a reckless `3♠` overcall at the 3-level.
3. **Open Room — Fallback overcall disclosure (`web/fallback-explanations.js:346`)**:
   - Section `4D` disclosed any non-jump 2- or 3-level suit overcall as `hcp >= 10 and S >= 5`, even when the bidder was a **previously passed hand** or intervening **over opponents' strong `2NT` opening** (where a suit bid is lead-directing/competitive rather than a full `10+ HCP` constructive overcall).

#### Actual Plan & Reasons for Changes
1. **Add complete `ON 2NT: ON PASS:` continuation after strong `2♣ – 2NT` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Opener over `2♣ – (P) – 2NT – (P)`:
     - `C2_2NP_6NT_BAL`: `hcp >= 25, is_balanced == True, longest_suit_len <= 5 -> 6NT`
     - `C2_2NP_4NT_BAL`: `hcp >= 22, is_balanced == True, longest_suit_len <= 5 -> 4NT`
     - `C2_2NP_4NT_RUN`: `hcp >= 20, longest_suit_len >= 6, controls >= 7, losing_trick_count <= 4, s_stopper >= 1, h_stopper >= 1, d_stopper >= 1, c_stopper >= 1 -> 4NT`
     - Natural 5-card major (`3♠`/`3♥`) or 6-card unstopped minor (`3♦`/`3♣`), else `3NT`.
   - Responder over quantitative `4NT` (`ON 4NT: ON PASS:`):
     - `C2_2NP4N_7NT`: `hcp >= 13 -> 7NT`
     - `C2_2NP4N_6NT`: `hcp >= 10 -> 6NT`
     - `C2_2NP4N_PASS`: `TRUE -> PASS` (stops safely in `4NT` with `8–9 HCP`).
   - **Reason**: Textbook SAYC/2/1 quantitative slam bidding after a positive `2NT` response to `2♣`. Opposite `8–9 HCP`, partnership stops safely in `4NT`; opposite `10+ HCP` (as here), responder accepts to **`6NT E`** (played from the right side to protect tenaces, matching exact Par `-990`).
2. **Add 4th-hand defensive rules under `ON 2NT: ON PASS: ON 3C:/3D:/3H:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Lead-directing double (`X`) with `5+` cards, `2+` top-3 honors, `7+ HCP` in the artificial suit; otherwise `PASS` with `hcp <= 10` or `longest_suit_len <= 5`.
   - **Reason**: Keeps weak passed hands from jumping into a doomed 3-level overcall between strong opponents while still allowing textbook lead-directing doubles of Stayman/transfers.
3. **Refine passed-hand & over-`2NT` overcall disclosure (`web/fallback-explanations.js`)**:
   - When `myPassed || overStrongNt`, disclose suit overcalls as `COMP_OVERCALL_${level}${suitLetter}` (`Competitive / lead-directing overcall`, `requires: "${suitLetter} >= 5"` without a bogus `hcp >= 10` bound).
   - **Reason**: Guarantees audit consistency if Hybrid ever makes a competitive or lead-directing intervention as a passed hand or over `2NT`.

---

### Board #387 (Dealer: South, Vul: EW) — Baseline: `-3 IMP`

#### Hands & Par
- **N**: `♠K ♥Q8643 ♦AJ64 ♣KJ9` (15 HCP, 1-5-4-3)
- **E**: `♠AJ9864 ♥K752 ♦Q8 ♣T` (10 HCP, 6-4-2-1)
- **S**: `♠QT752 ♥- ♦KT532 ♣765` (5 HCP, 5-0-5-3)
- **W**: `♠3 ♥AJT9 ♦97 ♣AQ8432` (11 HCP, 1-4-2-6)
- **Par**: `2♦ N (+130 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `S:Pass – W:1♣ – N:1♥ – E:1♠ – S:Pass – W:1NT – All Pass` → **`1NT W 6t (+100 NS)`**
- **Closed (Us = EW)**: `S:Pass – W:1♣ – N:1♥ – E:1♠ [TDSL:C1_H1_1S] – S:Pass – W:2♣ [Hybrid] – N:Pass – E:2♠ [Hybrid] – All Pass` → **`2♠ E 6t (+200 NS)`**

#### Root Cause Analysis
- Under `ON 1C: ON 1H:` (`web/assets/systems/brill_jps_diff.tdsl:3349`), responder had `RULE C1_H1_1S` (`spade_len >= 5, hcp >= 6 -> 1S`), but there was **no `ON 1S:` continuation subtree** at all!
- Both West's `2♣` rebid (6-card clubs, singleton spade) and East's `2♠` preference (6-card spades, singleton club) fell out of TDSL into Hybrid. While `2♠` is a completely natural contract that merely ran into a freak 5-1 trump break (`♠QT752` behind `♠AJ9864`), adding explicit TDSL coverage provides cleaner, more informative disclosures (`6+ clubs` / `6+ spades`) for partner and the play engine.

#### Actual Plan & Reasons for Changes
1. **Add `ON 1S:` competitive continuation under `ON 1C: ON 1H:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Opener (`ON 1S: ON PASS:`): raise spades (`4♠`/`3♠`/`2♠`) with fit, `1NT`/`2NT` balanced with heart stopper, or `2♣`/`3♣` with `6+` clubs.
   - Responder over `2♣` (`ON 2C: ON PASS:`): `4♠`/`3♠`/`2♠` with `6+` spades, `2NT`/`3NT` with heart stopper and `11+`/`13+` HCP, `3♣` with fit, or `PASS` with `<= 11` HCP and 5 spades.
   - **Reason**: Closes a common competitive auction gap (`1♣ – (1♥) – 1♠ – (P)`) without overfitting to the 5-1 trump break.

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#380** | `3NT E (-460)` / `3NT E (-430)` | -1 | `3NT E (-460)` / `3NT E (-430)` | **-1** | 0 | 6/6 |
| **#381** | `1NT N (+90)` / `1NT X N (+580)` | -10 | `1NT N (+90)` / `1NT N (+120)` | **-1** | **+9** | 2/2 |
| **#382** | `4♠ N (+450)` / `4♠ N (+480)` | -1 | `4♠ N (+450)` / `4♠ N (+480)` | **-1** | 0 | 4/4 |
| **#383** | `3♦ E (+50)` / `1NT XX W (-760)` | +13 | `3♦ E (+50)` / `1NT XX W (-960)` | **+14** | **+1** | 2/2 *(fixed)* |
| **#384** | `3♣ N (+110)` / `3♣ N (+110)` | 0 | `3♣ N (+110)` / `3♣ N (+110)` | **0** | 0 | 5/5 |
| **#385** | `4♣ E (-190)` / `3NT E (-490)` | +7 | `3NT W (-490)` / `6NT E (-990)` [Par] | **+11** | **+4** | 5/5 *(fixed)* |
| **#386** | `3NT S (+630)` / `3NT S (+660)` | -1 | `3NT S (+630)` / `3NT S (+660)` | **-1** | 0 | 5/5 |
| **#387** | `1NT W (+100)` / `2♠ E (+200)` | -3 | `2♦ S (+130)` [Par] / `2♠ E (+200)` | **-2** | **+1** | 6/6 |
| **Total** | — | **+4 IMP** | — | **+19 IMP** | **+15 IMP** | **35/35 (100%)** |

- **Verified Auctions on Improved Boards**:
  - **#381 Closed**: `N:1NT – E:Pass – S:Pass – W:Pass` → **`1NT N 8t (+120 NS)`** (avoided `-580`, **+9 IMP**).
  - **#383 Closed**: `S:Pass – W:1NT – N:X – E:XX – All Pass` → **`1NT XX W 9t (-960 NS)`** (`2/2` consistent, **+1 IMP**).
  - **#385 Open**: `N:Pass – E:Pass – S:Pass – W:2NT – N:Pass – E:3♣ – S:Pass – W:3♦ – N:Pass – E:3NT – All Pass` → **`3NT W 12t (-490 NS)`** (sound pass, 0 audit errors).
  - **#385 Closed**: `N:Pass – E:Pass – S:Pass – W:2♣ – N:Pass – E:2NT – S:Pass – W:4NT – N:Pass – E:6NT – All Pass` → **`6NT E 12t (-990 NS)`** [exact Par, **+4 IMP** net].
  - **#387 Open / Closed**: Open balanced to exact Par **`2♦ S 10t (+130 NS)`** (`+1 IMP`); Closed bid `1♣–(1♥)–1♠–(P)–2♣–(P)–2♠` entirely in TDSL (`6/6` consistent).
- **SuitC WASM Telemetry (Verified Run)**: `173` exact single-suit solves, `10` live WASM tiebreak decisions (`#380–#383`: `101` solves / `7` tiebreaks; `#384–#387`: `72` solves / `3` tiebreaks).

### Cumulative Track Record
- **Boards #380–#387**: **+4 IMP → +19 IMP** (**+15 IMP improvement**), **35/35 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+171 IMP over 109 boards**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: Tightened `bal_vs_1nt` balancing penalty double tiers (`#381`), added 4th-hand defensive rules over `2NT – P – 3♣/3♦/3♥` (`#385` Open), added `2♣ – 2NT` positive-response quantitative `4NT` / slam continuation (`#385` Closed), and added `1♣ – (1♥) – 1♠` competitive continuation (`#387`).
- `web/fallback-explanations.js`: Restricted `STRENGTH_REDOUBLE` (`hcp >= 10`) to 1-of-a-suit openings (`denomination !== 4`) for `1NT – (X) – XX` (`#383`), and added competitive/lead-directing disclosure for passed-hand and over-`2NT` suit overcalls (`#385`).
- `docs/eval-loop-380-387.md`: Full board-by-board diagnosis, plan, rationale, and verified results.
