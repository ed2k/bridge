# 8-Board Analyze–Improve Loop: Boards #404–#411

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #404–#411**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#404–#411)**: **-11 IMP** | **Disclosure Audit: 28/29 consistent** (1 mismatch on `#410`) | **SuitC WASM**: `134` solves (`87` on `#404–#407`, `47` on `#408–#411`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#404** | W / Both | `3NT W` (10t, -630) | `1NT W` (10t, -180) | `4♠ E (-650 NS)` | **-10** | **Yes** — opener passed `1♦–1NT` with **18 HCP** (`4-3-5-1`, 7 controls, singleton club) |
| **#405** | N / NS | `2♠ N` (9t, +140) | `2♠ N` (12t, +230) | `5♣X E (+300 NS)` | **-3** | Play variance only (`Closed T2/T4` in `2♠ N`; identical `1♠–1NT–2♠` auctions) |
| **#406** | E / EW | `3♠ E` (9t, -140) | `3♠ E` (8t, +100) | `2♠ W (-140 NS)` | **-6** | Play variance only (`Open T1/T5`, `Closed T5`; identical `1NT–2♣–2♠–3♠` auctions) |
| **#407** | S / Both | `4♠ S` (10t, +620) | `4♠ S` (10t, +620) | `4♠ N (+620 NS)` | **0** | Flat at Par (4/4 audit) |
| **#408** | W / None | `1NT W` (6t, +50) | `1NT W` (7t, -90) | `2♠X E (+100 NS)` | **+4** | No (2/2 audit) |
| **#409** | N / EW | `4♦ N` (9t, -50) | `4♦ N` (9t, -50) | `6♦X N (-500 NS)` | **0** | **Yes** — advancer sold out to `4♦` holding `♠632 ♥J95 ♦- ♣AKQJ982` (cold for `4♠`/`5♠` `-650/-680`) |
| **#410** | E / Both | `4♠ S` (9t, -100) | `4♠ S` (8t, -200) | `5♥X E (+200 NS)` | **+3** | **Yes** — 2 disclosure bugs in `fallback-explanations.js` (`N:X` mislabeled `LEAD_DIRECTING_X_4H`; `S:4♠` required `S >= 5` on forced `S=4` response) |
| **#411** | S / None | `2♠ E` (9t, -140) | `3♠ E` (10t, -170) | `5♦X N (-300 NS)` | **+1** | No (5/5 audit) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #404 (Dealer: West, Vul: Both) — Baseline: `-10 IMP`

#### Hands & Par
- **N**: `♠94 ♥T8743 ♦Q432 ♣76` (2 HCP, 2-5-4-2)
- **E**: `♠AT72 ♥AQ9 ♦AKJT6 ♣4` (**18 HCP**, 20 TP, 5 LTC, 7 controls, 4-3-5-1, singleton club)
- **S**: `♠K863 ♥65 ♦987 ♣AQJ3` (10 HCP, 4-2-3-4)
- **W**: `♠QJ5 ♥KJ2 ♦5 ♣KT9852` (10 HCP, 12 TP, 7 LTC, 3-3-1-6, singleton diamond)
- **Par**: `4♠ E (-650 NS)` (11 tricks in spades; `3NT W` makes 10 tricks = `-630 NS`)

#### Baseline Auctions
- **Open (Us = NS)**: `W:Pass – N:Pass – E:1♦ – S:Pass – W:1NT – N:Pass – E:2♠ – S:Pass – W:3♠ – N:Pass – E:3NT – All Pass` → **`3NT W 10t (-630 NS)`**
- **Closed (Us = EW)**: `W:Pass – N:Pass – E:1♦ [TDSL] – S:Pass – W:1NT [TDSL] – N:Pass – E:Pass [TDSL:D1_1N_PASS!!] – S:Pass` → **`1NT W 10t (-180 NS)`**

#### Root Cause Analysis
- Under `ON 1D: ON PASS: ON 1NT: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl:3084`) and symmetrically under `ON 1C: ON PASS: ON 1NT: ON PASS:` (`line 3994`), opener's rebid rules ONLY handled:
  - `18–19` or `20+` **balanced** (`2NT` / `3NT`),
  - `6+` diamonds (`2♦` / `3♦`), or
  - `4+` clubs (`2♣`).
- There were **no reverse rules (`2♠` / `2♥` / `2♦`) or strong jump-shift rules (`3♣`)** for an unbalanced `17+ HCP` opener holding `5+` cards in the opened minor and a `4-card` higher suit (`4-3-5-1`, `3-4-5-1`, etc.)!
- Consequently, East with **18 HCP, 7 controls, and a singleton club** fell straight through to `D1_1N_PASS` and passed `1NT`, giving up a vulnerable game swing (`-10 IMP`).
- Additionally, neither `ON 2NT:` nor the new reverse branches had responder continuations in TDSL.

#### Actual Plan & Reasons for Changes
1. **Add opener reverse & strong jump-shift rebids after `1♦–1NT` and `1♣–1NT` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Under `1♦ – (P) – 1NT – (P)`:
     - `D1_1N_2S_REV`: `spade_len >= 4, diamond_len >= 5, hcp >= 17 -> 2S` (natural 1-round forcing reverse)
     - `D1_1N_2H_REV`: `heart_len >= 4, diamond_len >= 5, hcp >= 17 -> 2H` (natural 1-round forcing reverse)
     - `D1_1N_3C_JS`: `club_len >= 4, diamond_len >= 5, hcp >= 18 -> 3C` (game-forcing jump shift)
   - Symmetric rules under `1♣ – (P) – 1NT – (P)`: `C1_1N_2S_REV`, `C1_1N_2H_REV`, `C1_1N_2D_REV` (`club_len >= 5, hcp >= 17`).
   - **Reason**: In standard SAYC / 2/1 bidding, a `17+ HCP` unbalanced opener with `5+` cards in the minor and a `4-card` higher suit must reverse over `1NT` rather than pass `1NT` and miss vulnerable games (`3NT`, 4–3 Moysian `4M`, or `5m`).
2. **Add responder and opener continuations under `ON 2NT:`, `ON 2S:`, `ON 2H:` (and `ON 2D:` for `1♣`)**:
   - Over `1♦ – 1NT – 2♠`: responder with `spade_len >= 3, hcp >= 8, diamond_len <= 1` raises to `3♠` (`R_1D1N2S_3S_SH`), letting opener choose `4♠` with club shortness (`club_len <= 1 -> 4S`, reaching the 4–3 Moysian Par contract!) or `3NT` with a club stopper (`c_stopper >= 1 -> 3NT`); responder with `hcp >= 8` and stoppers in both unbid suits bids `3NT`; weak responders (`hcp <= 7`) sign off in `2NT`/`3♦`.
   - Over `ON 2NT:`: responder bids `3NT` with `hcp >= 7` and passes otherwise.
   - **Reason**: Keeps the entire reverse auction inside TDSL with clean, auditable disclosures and lands accurately in `4♠` (with club shortness) or `3NT` (with stoppers).

---

### Board #409 (Dealer: North, Vul: EW) — Baseline: `0 IMP` (Missed Cold Vulnerable Game / Sacrifice)

#### Hands & Par
- **N**: `♠97 ♥AK64 ♦AJ9862 ♣5` (12 HCP, 2-4-6-1)
- **E**: `♠AKT854 ♥T3 ♦K3 ♣743` (10 HCP, 6-2-2-3)
- **S**: `♠QJ ♥Q872 ♦QT754 ♣T6` (7 HCP, 2-4-5-2)
- **W**: `♠632 ♥J95 ♦- ♣AKQJ982` (11 HCP, 14 TP, 6 LTC, 3 controls, 3-3-0-7, **diamond void + 7 solid clubs**)
- **Par**: `6♦X N (-500 NS)` (`4♠/5♠ E` makes 11–12 tricks = `-650/-680 NS`)

#### Baseline Auctions
- **Open (Us = NS)**: `N:1♦ – E:2♠ – S:3♦ – W:3♠ – N:4♦ – All Pass` → **`4♦ N 9t (-50 NS)`**
- **Closed (Us = EW)**: `N:1♦ – E:2♠ [TDSL: Weak Jump Overcall] – S:3♦ – W:3♠ [Hybrid] – N:4♦ – E:Pass [Hybrid] – S:Pass – W:Pass [Hybrid]` → **`4♦ N 9t (-50 NS)`**

#### Root Cause Analysis
Two structural gaps in TDSL's handling of advancer decisions after partner's weak jump overcall (`1m – 2M`):
1. **No `ON 3D:` / `ON 3C:` competitive branch under `1♦ – (2♠/2♥)` and `1♣ – (2♠/2♥)`**:
   - TDSL only had `ON X:` and `ON PASS: GOTO adv_wjo_2s`, so when responder raised opener's minor (`1♦ – 2♠ – 3♦`), advancer fell out of TDSL into Hybrid, which timidly bid `3♠` and then **sold out to `4♦`** despite holding a 9-card spade fit, a **void in opponents' suit**, and **7 solid club tricks**!
   - Even in uncontested `NODE adv_wjo_2s` / `adv_wjo_2h`, jumping to `4M` required raw `hcp >= 13` and completely ignored distributional powerhouses (`total_points >= 14, losing_trick_count <= 6, controls >= 3`).
2. **Missing 5-over-4 sacrifice decision (`ON 5D:` / `ON 5C:`)**:
   - Once West properly bids `4♠` over `3♦`, non-vulnerable opponents frequently sacrifice in `5♦` (`1♦ – 2♠ – 3♦ – 4♠ – 5♦ – ?`). Without a TDSL continuation, both East and West passed `5♦` **undoubled** (`-100 NS`) when `5♠` is cold for 11–12 tricks (`-650/-680 NS`) and even `5♦X` collects `+300`!

#### Actual Plan & Reasons for Changes
1. **Add distributional game raises in `NODE adv_wjo_2s:` and `NODE adv_wjo_2h:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `RULE ADV_W2S_4S_DIST: PRIORITY 84 IF spade_len >= 3, total_points >= 14, losing_trick_count <= 6, controls >= 3 -> 4S` (and symmetric `ADV_W2H_4H_DIST`).
   - **Reason**: Opposite a sound 6-card weak jump overcall (`5–10 HCP`, top honor), a 9+ card fit with 6 losers and 3+ controls belongs in game regardless of raw HCP.
2. **Add `ON 3D:` / `ON 3C:` advancer competitive raise ladders under `1♦–2♠`, `1♦–2♥`, `1♣–2♠`, `1♣–2♥`**:
   - Bid `4M` immediately with `3+` trumps and either `hcp >= 13`, OR **void in opponents' minor** (`diamond_len == 0, hcp >= 10, controls >= 3`), OR **distributional 6-loser powerhouse** (`total_points >= 14, losing_trick_count <= 6, controls >= 3`), OR `4+` trumps with shortness (`diamond_len <= 1, total_points >= 9`, Law of Total Tricks).
   - Bid competitive `3M` with `3+` trumps and `hcp >= 7`.
   - **Reason**: Puts maximum immediate pressure on opponents over their minor-suit raise and stops advancer from letting opponents steal the hand in `4m`.
3. **Add principled 5-over-4 sacrifice handling (`ON 5D:` / `ON 5C:`) under `4M`**:
   - Weak jump overcaller passes `5m` (`hcp <= 10 -> PASS`), leaving the decision to captain advancer.
   - Advancer bids **`5M`** with a **void in opponents' minor and strong offensive hand** (`trump_len >= 3, opp_minor_len == 0, losing_trick_count <= 6, controls >= 3`), **doubles (`X`)** with defensive values (`hcp >= 11`) so opponents never play `5m` undoubled, and passes only on weak preemptive `4M` raises.
   - If opponents advance further to `6m` over `5M`, overcaller doubles (`controls >= 2 -> X`).
   - **Reason**: Classic bridge 5-level judgment ("the 5-level belongs to the opponents unless you have a void in their suit and massive playing strength; otherwise double their sacrifice"). On `#409`, West bids `4♠`, Brill North sacrifices in `5♦`, West bids `5♠`, Brill North doubles, and East makes **11 tricks in `5♠X` (`-850 NS`, `+13 IMP`)**!

---

### Board #410 (Dealer: East, Vul: Both) — Baseline: `+3 IMP` & 1 Disclosure Audit Mismatch

#### Hands & Par
- **N**: `♠AT87 ♥KJ3 ♦A96 ♣Q76` (14 HCP, 4-3-3-3)
- **E**: `♠Q93 ♥AQT98652 ♦- ♣K4` (11 HCP, 3-8-0-2)
- **S**: `♠KJ62 ♥- ♦KJ42 ♣JT532` (9 HCP, 4-0-4-5)
- **W**: `♠54 ♥74 ♦QT8753 ♣A98` (6 HCP, 2-2-6-3)
- **Par**: `5♥X E (+200 NS)`

#### Baseline Auction & Issues
- **Open (Us = NS)**: `E:4♥ – S:Pass – W:Pass – N:Double [Hybrid:LEAD_DIRECTING_X_4H!!] – E:Pass – S:4♠ [Hybrid:ADV_TKO_4S :: S >= 5!!] – All Pass`
  - **Bug 1 (Misclassification)**: `N Double` over East's opening `4♥` preempt was labeled `Lead-directing double of 4H` (`alert: true`) instead of a **Takeout / optional double**!
  - **Bug 2 (Audit Mismatch)**: `S 4♠` was disclosed as `Response to partner's takeout double (Spades) :: S >= 5`, violating `S=4 (expected >= 5)`.

#### Root Cause Analysis
1. **`web/fallback-explanations.js:108` (Section `2. DOUBLE`)**: The `LEAD_DIRECTING_X` condition checked `ourBids.length === 0 && !partnerDoubled && lastBid.level >= 3 && lastBid.denomination < 4` **without checking `oppBids.length >= 2`**! As a result, a balancing/direct double of an opponent's **opening 3- or 4-level preempt** (`oppBids.length === 1`, such as `4♥ – P – P – X`) fell into `LEAD_DIRECTING_X` instead of `TAKEOUT_DOUBLE`.
2. **`web/fallback-explanations.js:299` (Section `4C. ADV_TKO`)**: The suit length requirement used `level <= 2 ? ">= 4" : ">= 5"`, assuming any 3- or 4-level suit response to partner's takeout double was a jump showing 5+ cards. When partner doubles a **high-level preempt** (`4♥ – P – P – X – P – 4♠`), `4♠` is the **forced cheapest-level response** (`4♠` over `4♥`), which routinely shows only a **4-card suit**!

#### Actual Plan & Reasons for Changes
1. **Distinguish takeout/optional doubles of opening 3–4 level preempts from lead-directing doubles (`web/fallback-explanations.js`, Section `2. DOUBLE`)**:
   - When `ourBids.length === 0 && !partnerDoubled && oppBids.length === 1 && lastBid.level >= 3 && lastBid.level <= 4 && lastBid.denomination < 4`, classify as `TAKEOUT_DOUBLE` (`Takeout / optional double of ${level}${suit}`, `requires: "hcp >= 11"`, `alert: false`).
   - Require `oppBids.length >= 2` for `LEAD_DIRECTING_X` (so only constructive multi-bid opponent auctions like `#401`'s `1♠–2♠–2NT–3♣–3♦–X` are classified as lead-directing).
   - **Reason**: Accurately reflects standard bridge agreements for doubles of opening preempts while preserving `#401`'s lead-directing double fix.
2. **Compute `cheapestLevel` for advancer responses to partner's takeout double (`web/fallback-explanations.js`, Section `4C`)**:
   - `const cheapestLevel = lastBid ? lastBid.level + (denomination > lastBid.denomination ? 0 : 1) : level;`
   - `const isForcedCheapest = level <= cheapestLevel;`
   - Require `${suitLetter} >= 4` when `level <= 2 || isForcedCheapest`, and `${suitLetter} >= 5` only on jumps above the 2-level.
   - **Reason**: Forced responses at the 3- or 4-level (e.g., `4♥ – P – P – X – P – 4♠` or `2♠ – X – P – 3♣`) only promise 4+ cards. Clears the `#410` audit mismatch (`3/3` consistent, including `N:Double` now actively verified).

---

### Notes on Play-Variance Boards (`#405`, `#406`)
- **#405 (`-3 IMP`)**: Both rooms played the identical textbook auction `N:1♠ – P – S:1NT – P – N:2♠ – All Pass` (`4/4` audit consistent). Loss was strictly card-play variance in Closed Room defense (`Closed T2/T4` in `2♠ N`, DD = 8 tricks).
- **#406 (`-6 IMP`)**: Both rooms played the identical textbook Stayman auction `E:1NT – P – W:2♣ – P – E:2♠ – P – W:3♠ – All Pass` (`4/4` audit consistent). Loss was card-play variance (`Open T1/T5`, `Closed T5`, DD = 8 tricks).
- **Decision**: Preserve sound bidding on `#405` and `#406` without distorting healthy TDSL sequences.

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#404** | `3NT W (-630)` / `1NT W (-180)` | -10 | `3NT W (-630)` / `4♠ E (-620)` [Par] | **0** | **+10** | 7/7 |
| **#405** | `2♠ N (+140)` / `2♠ N (+230)` | -3 | `2♠ N (+140)` / `2♠ N (+230)` | **-3** | 0 | 4/4 |
| **#406** | `3♠ E (-140)` / `3♠ E (+100)` | -6 | `3♠ E (-140)` / `3♠ E (+100)` | **-6** | 0 | 4/4 |
| **#407** | `4♠ S (+620)` / `4♠ S (+620)` | 0 | `4♠ S (+620)` / `4♠ S (+620)` | **0** | 0 | 4/4 |
| **#408** | `1NT W (+50)` / `1NT W (-90)` | +4 | `1NT W (+50)` / `1NT W (-90)` | **+4** | 0 | 2/2 |
| **#409** | `4♦ N (-50)` / `4♦ N (-50)` | 0 | `4♦ N (-50)` / `5♠X E (-850)` | **+13** | **+13** | 7/7 |
| **#410** | `4♠ S (-100)` / `4♠ S (-200)` | +3 | `4♠ S (-200)` / `4♠ S (-200)` | **0** | -3 *(play)* | 3/3 *(fixed)* |
| **#411** | `2♠ E (-140)` / `3♠ E (-170)` | +1 | `2♠ E (-140)` / `3♠ E (-170)` | **+1** | 0 | 5/5 |
| **Total** | — | **-11 IMP** | — | **+9 IMP** | **+20 IMP** | **36/36 (100%)** |

- **Verified Auctions on Improved Boards**:
  - **#404 Closed**: `W:Pass – N:Pass – E:1♦ – S:Pass – W:1NT – N:Pass – E:2♠ [D1_1N_2S_REV] – S:Pass – W:3♠ [R_1D1N2S_3S_SH] – N:Pass – E:4♠ [OP_1D1N2S3S_4S_SH] – S:Pass – W:Pass [R_1D1N2S4S_PASS] – N:Pass` → **`4♠ E 10t (-620 NS)`** (`+10 IMP` swing, `7/7` consistent).
  - **#409 Closed**: `N:1♦ – E:2♠ [WJO] – S:3♦ – W:4♠ [ADV_1D2S3D_4S_VOID] – N:5♦ – E:Pass [W2S_4S5D_PASS] – S:Pass – W:5♠ [ADV_1D2S3D4S_5D_5S] – N:X – E:Pass – S:Pass – W:Pass` → **`5♠X E 11t (-850 NS)`** (`+13 IMP` swing, `7/7` consistent).
  - **#410 Open**: `E:4♥ – S:Pass – W:Pass – N:Double [TAKEOUT_DOUBLE :: hcp >= 11] – E:Pass – S:4♠ [ADV_TKO_4S :: S >= 4] – All Pass` (`3/3` consistent — both disclosure bugs resolved).
- **SuitC WASM Telemetry (Verified Run)**: `119` exact single-suit solves (`#404–#407`: `70`; `#408–#411`: `49`).

### Cumulative Track Record
- **Boards #404–#411**: **-11 IMP → +9 IMP** (**+20 IMP improvement**), **36/36 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+206 IMP over 133 boards (+1.55 IMP/board)**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: Added opener reverse & strong jump-shift rebids plus responder/opener continuations after `1♦–1NT` and `1♣–1NT` (`#404`), added distributional game raises in `adv_wjo_2s`/`adv_wjo_2h`, and added `1m–2M–3m` advancer competitive raise ladders plus 5-over-4 sacrifice decisions (`#409`).
- `web/fallback-explanations.js`: Distinguished takeout/optional doubles of opening 3–4 level preempts from lead-directing doubles (`oppBids.length >= 2`), and computed `cheapestLevel` for forced advancer responses to partner's takeout double (`#410`).
- `docs/eval-loop-404-411.md`: Full board-by-board diagnosis, plan, rationale, and Before/After verification report.
