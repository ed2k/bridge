# 8-Board Analyze–Improve Loop: Boards #372–#379

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #372–#379**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#372–#379)**: **-40 IMP** | **Disclosure Audit: 39/40 consistent** (1 mismatch on `#374`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#372** | W / Both | `3♦X S` (8t, -200) | `4♠ W` (8t, +200 NS) | `2♠ E (-110 NS)` | **-9** | **Yes** — double overbid (both rooms) |
| **#373** | N / NS | `2♥ W` (9t, -140) | `1NT S` (5t, -200 NS) | `2NT E (-120 NS)` | **+2** | No |
| **#374** | E / EW | `1♠ S` (4t, -150) | `3NT E` (8t, +100 NS) | `3NT E (-600 NS)` | **-6** | **Yes** — disclosure mismatch (`S 1♠`) + dummy visibility harness bug |
| **#375** | S / Both | `6♥ W` (12t, -1430) | `6♥ W` (11t, +100 NS) | `6NT E (-1440 NS)` | **-17** | **Yes** — Trick-10 dummy play error from harness bug |
| **#376** | W / None | `3♥ W` (11t, -200) | `3♦ N` (6t, -150 NS) | `3NT E (-460 NS)` | **-2** | **Yes** — missed 4-4 heart fit & `4♥` game in Closed |
| **#377** | N / EW | `4♠ E` (11t, -650) | `4♠ E` (10t, -620 NS) | `4♠ E (-650 NS)` | **-1** | Minor 1-overtrick play variance (both rooms at Par) |
| **#378** | E / Both | `4♠ S` (9t, -100) | `3NT N` (10t, +630 NS) | `7♦ N (+2140 NS)` | **-12** | **Yes** — hid 5-card diamond suit on 6-5 hand; missed diamond slam |
| **#379** | S / None | `3♥ S` (9t, +140) | `4♥ S` (9t, -50 NS) | `4♥ N (+420 NS)` | **+5** | No |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #372 (Dealer: West, Vul: Both) — Baseline: `-9 IMP`

#### Hands & Par
- **N**: `♠JT95 ♥AJ75 ♦K5 ♣763` (9 HCP, 4-4-2-3)
- **E**: `♠- ♥QT832 ♦JT2 ♣AKT94` (10 HCP, 0-5-3-5, spade void)
- **S**: `♠642 ♥K6 ♦AQ9873 ♣85` (9 HCP, 3-2-6-2)
- **W**: `♠AKQ873 ♥94 ♦64 ♣QJ2` (12 HCP, 6-2-2-3)
- **Par**: `2♠ E (-110 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `W:1♠ – N:Pass – E:2♥ – S:Pass – W:2♠ – N:Pass – E:3♣ – S:3♦ – W:Pass – N:Pass – E:X – All Pass` → **`3♦X S -1 (-200 NS)`**
- **Closed (Us = EW)**: `W:1♠ – N:Pass – E:1NT – S:Pass – W:2♠ – N:Pass – E:2NT – S:Pass – W:4♠ – All Pass` → **`4♠ W -2 (+200 NS)`**

#### Root Cause Analysis
We suffered a classic "double-room overbid" from three distinct gaps:
1. **Closed Room — `S1_1N2S_2NT` over-invited with a 10-HCP misfit**: Under `ON 1S: ON PASS: ON 1NT: ON PASS: ON 2S: ON PASS:`, `RULE S1_1N2S_2NT` only checked `hcp >= 10 -> 2NT`. East held an unbalanced `0-5-3-5` hand with a **spade void** and no diamond stopper (`♦JT2`) opposite opener's minimum 6-card `2♠` rebid (`12–14 HCP`). Inviting `2NT` on a bare 10-HCP misfit violates standard misfit discipline.
2. **Closed Room — `S1_1N2S_2N_4S_6H` accepted `2NT` to `4♠` with a dead minimum**: Even after `2NT` (which specifically denies 2+ spades, since responder did not raise to `3♠`), `RULE S1_1N2S_2N_4S_6H` jumped straight to `4♠` with `spade_len >= 6, s_top2_honors >= 2, hcp >= 12`. Opposite a singleton or void in spades, a 12-HCP `6-2-2-3` minimum has too many side-suit losers (`♦xx`, `♥xx`, `♣QJx`) to force to game vulnerable.
3. **Open Room — Vulnerable 3-level intrusion between two bidding opponents**: After Brill's constructive `1♠ – 2♥ – 2♠ – 3♣` sequence, our South (`9 HCP`, vulnerable, `♦AQ9873`) had no TDSL defensive rule under `ON 1S: ON PASS: ON 2H:` and fell back into Hybrid/BEN, which ventured `3♦` vulnerable into a penalty double (`-200`).

#### Actual Plan & Reasons for Changes
1. **Tighten `1♠ – 1NT – 2♠ – 2NT` invitation criteria (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Split `S1_1N2S_2NT` into:
     - `S1_1N2S_2NT_BAL`: `hcp >= 11, is_semi_balanced == True -> 2NT`
     - `S1_1N2S_2NT`: `hcp >= 10, spade_len >= 1, is_semi_balanced == True -> 2NT`
   - **Reason**: In standard 2/1 / SAYC, inviting `2NT` after a minimum `2♠` rebid requires a semi-balanced hand (and at least a singleton spade or 11+ HCP). Unbalanced 10-HCP misfits with a void in opener's suit should sign off in `2♠` (which makes 8 tricks = Par `+110`).
2. **Require real extra values or a 7th spade to accept `2NT` into `4♠` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Require `spade_len >= 7` (`S1_1N2S_2N_4S_7`) or `hcp >= 13, losing_trick_count <= 5` (`S1_1N2S_2N_4S_6H`) or `hcp >= 14` (`S1_1N2S_2N_4S`) to bid `4♠`.
   - Add `S1_1N2S_2N_3S` (`spade_len >= 6, s_top2_honors >= 2, hcp >= 12 -> 3S`) so minimum `AKQxxx` hands retreat to `3♠` rather than overbidding to game.
   - **Reason**: Prevents vulnerable game overbids when partner denies trump support.
3. **Add defensive pass guards against opponents' 2/1 `1♠ – 2♥` auctions (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Add `DEF_1S2H_PASS_VUL` / `DEF_1S2H_PASS_WK` under `ON 1S: ON PASS: ON 2H:`, `DEF_1S2H2S_PASS` under `ON 2S:`, and `DEF_1S2H2S3C_PASS_*` / `DEF_1S2H2S3D_PASS_*` under `ON 2S: ON PASS: ON 3C:/3D:`.
   - **Reason**: Matches existing `DEF_*` patterns in the system and keeps a previously-passed hand (`hcp <= 12` vulnerable / `<= 10` non-vul, `longest_suit_len <= 6`) from stepping into the 3-level between two strong opponents.

---

### Board #374 (Dealer: East, Vul: EW) — Baseline: `-6 IMP` & 1 Disclosure Mismatch

#### Hands & Par
- **N**: `♠T85 ♥J973 ♦43 ♣9642` (1 HCP, 3-4-2-4)
- **E**: `♠QJ3 ♥AQ64 ♦A8 ♣J853` (14 HCP, 3-4-2-4)
- **S**: `♠AK72 ♥T82 ♦T965 ♣AK` (14 HCP, 4-3-4-2)
- **W**: `♠964 ♥K5 ♦KQJ72 ♣QT7` (11 HCP, 3-2-5-3)
- **Par**: `3NT E (-600 NS)`

#### Baseline Auctions & Issues
- **Open (Us = NS)**: `E:1♣ – S:X – W:1♦ – N:Pass – E:1♥ – S:1♠ – All Pass` → **`1♠ S 4t (-150 NS)`**
  - **Audit Mismatch**: `S 1S` was disclosed as `Natural 1S overcall (5+ Spades) :: hcp >= 8 and S >= 5`, failing verification because South holds 4 spades (`♠AK72`).
- **Closed (Us = EW)**: `E:1♣ – S:X – W:XX – N:1♥ – E:3NT – All Pass` → **`3NT E 8t (+100 NS)`**
  - Our EW bid the exact Par contract `3NT E`, but Dummy (`W`) committed two 12-IMP errors (`T2: ♦J -> ♣7`, `T4: ♦K -> ♦2`).

#### Root Cause Analysis
1. **Fallback Disclosure Gap (`web/fallback-explanations.js`)**: In `explainFallbackBid`, section `4D` ("Direct overcall") triggered whenever `ourBids.length === 0 && oppBids.length >= 1`. Because South's earlier call was a **Takeout Double** (not a suit bid), `ourBids.length` was still `0`, so South's `1♠` rebid after doubling `1♣` was misclassified as a fresh 5-card direct overcall instead of a 4+ card competitive bid following a takeout double.
2. **Evaluation Harness Dummy-Visibility Bug (`/tmp/run_8boards.mjs`)**: In `buildSearchContext`, when Dummy (`W`) was on play, `visibleHands[ctx.dummy]` was populated, but `visibleHands[ctx.declarer]` was left `null`! Thus Dummy played completely blind to Declarer's hand during offline evaluation. (We verified `web/bot.js` lines 109–111 already correctly expose BOTH `declarer` and `dummy` hands to the declaring side in the live web app.)

#### Actual Plan & Reasons for Changes
1. **Recognize post-double suit bids in `web/fallback-explanations.js`**:
   - Add section `4C2` right before `4D`: when `ourBids.length === 0 && myDoubled && oppBids.length >= 1` (`myDoubled = calls.some(c => c.seat === seat && c.type === "double")`), disclose a 1-level suit bid as `DBL_BID_1X` requiring `${suitLetter} >= 4` (and 2-level+ as `${suitLetter} >= 5`).
   - **Reason**: Accurately reflects standard bridge disclosure (a takeout doubler bidding an unbid major at the 1-level after partner passes shows 4+ cards, not a 5-card overcall) and eliminates the audit mismatch without leaking private hand info.
2. **Fix `/tmp/run_8boards.mjs` to match live `web/bot.js` visibility**:
   - Pass `declarerCards` and populate both `visibleHands[ctx.declarer]` and `visibleHands[ctx.dummy]` whenever `ctx.seat % 2 === ctx.declarer % 2`.
   - **Reason**: Ensures offline evaluation faithfully mirrors the real browser engine (`web/bot.js`).

---

### Board #375 (Dealer: South, Vul: Both) — Baseline: `-17 IMP`

#### Hands & Par
- **N**: `♠J8743 ♥7 ♦532 ♣K932` (4 HCP)
- **E**: `♠AQT ♥KJT92 ♦94 ♣A54` (14 HCP)
- **S**: `♠965 ♥65 ♦JT876 ♣QJT` (4 HCP)
- **W**: `♠K2 ♥AQ843 ♦AKQ ♣876` (18 HCP)
- **Par**: `6NT E (-1440 NS)` (both rooms bid `6♥ W`, `-1430`)

#### Root Cause Analysis
- Both Open and Closed rooms bid the exact same `6♥ W` slam cleanly.
- In the baseline run, Closed Room lost **17 IMPs** on a single play error at **Trick 10 (`T10:DUMMY(E) ♥J -> ♣4`)**.
- Investigation confirmed this was caused entirely by the `/tmp/run_8boards.mjs` dummy-visibility bug described on `#374`: Dummy (`E`) could not see Declarer (`W`)'s hand, so exact endgame enumeration treated Declarer's remaining 4 cards as hidden!
- **Pre-verification**: After aligning `/tmp/run_8boards.mjs` with `web/bot.js` (no engine code change required, since `web/bot.js` was already correct), re-running `#375` immediately produced **`6♥ W 12t (-1430)` with zero play errors (`0 IMP`, recovering all `+17 IMP`)**.

---

### Board #376 (Dealer: West, Vul: None) — Baseline: `-2 IMP`

#### Hands & Par
- **N**: `♠AK6 ♥K52 ♦Q9642 ♣76` (12 HCP, 3-3-5-2)
- **E**: `♠Q842 ♥AQ63 ♦AT ♣Q93` (14 HCP, 4-4-2-3)
- **S**: `♠J973 ♥T4 ♦J8753 ♣K4` (5 HCP, 4-2-5-2)
- **W**: `♠T5 ♥J987 ♦K ♣AJT852` (9 HCP, 2-4-1-6, singleton `♦K`, 11 total points)
- **Par**: `3NT E (-460 NS)` (`4♥ E/W` also makes 11 tricks for `+450`)

#### Baseline Auctions
- **Open (Us = NS)**: `W:Pass – N:1♦ – E:X – S:Pass – W:2♥ – N:Pass – E:3♥ – All Pass` → **`3♥ W 11t (-200 NS)`**
- **Closed (Us = EW)**: `W:Pass – N:1♦ – E:X – S:1♠ – W:2♣ – N:X – E:Pass – S:2♦ – W:3♣ – N:3♦ – All Pass` → **`3♦ N 6t (-150 NS)`**

#### Root Cause Analysis
- In `NODE comp_1d_x_1s:` (`web/assets/systems/brill_jps_diff.tdsl:6751`), after `1♦ – X – (1♠)`:
  - `RULE ADV_1DX1S_2H` required **`heart_len >= 5, hcp >= 8 -> 2H`**.
  - Because West held **4 hearts** (`♥J987`) and 6 clubs (`♣AJT852`), `ADV_1DX1S_2H` failed and `ADV_1DX1S_2C` fired instead.
  - East's takeout double of `1♦` already guaranteed 4+ hearts! By bidding `2♣` instead of `2♥`, West buried the 4-4 major fit and allowed North–South to steal the contract in `3♦` for `-150` while EW were cold for `4♥` (`+450`)!

#### Actual Plan & Reasons for Changes
1. **Allow 4-card heart free bids in `comp_1d_x_1s` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Add `RULE ADV_1DX1S_2H_4: PRIORITY 83 IF heart_len >= 4, hcp >= 8 -> 2H` (above `ADV_1DX1S_2C` at PRIORITY 80).
   - **Reason**: Over `1♦ – X – (1♠)`, partner's takeout double promises 4+ hearts, so a free bid of `2♥` with 4+ hearts and 8+ HCP immediately locates the 4-4 major fit instead of burying it under a minor suit.
2. **Add `ON 2H:` continuations under `comp_1d_x_1s`**:
   - Doubler (`ON 2H: ON PASS:`): raises to `4♥` (`hcp >= 16` or `total_points >= 17`), invites `3♥` (`heart_len >= 4, hcp >= 14`), or competes `3♥` over `3♦` (`hcp >= 13`).
   - Advancer (`ON 3H: ON PASS:`): accepts to `4♥` with `hcp >= 10` or `total_points >= 11, losing_trick_count <= 7` (matching West's 9 HCP + singleton `♦K` + 6-card club side suit).
   - **Reason**: Enables EW to bid their cold `4♥` game cleanly whenever a 4-4 major fit plus distributional values exist.

---

### Board #378 (Dealer: East, Vul: Both) — Baseline: `-12 IMP`

#### Hands & Par
- **N**: `♠- ♥JT754 ♦Q984 ♣AKQ2` (12 HCP, 0-5-4-4, spade void, 4 diamonds)
- **E**: `♠AK32 ♥K96 ♦73 ♣T943` (10 HCP, 4-3-2-4)
- **S**: `♠QT7654 ♥A ♦AKJ65 ♣J` (14 HCP, 6-1-5-1, 5 great diamonds, 5 controls)
- **W**: `♠J98 ♥Q832 ♦T2 ♣8765` (3 HCP, 3-4-2-4)
- **Par**: `7♦ N (+2140 NS)` (`6♦` makes 13 tricks = `+1390`, `3NT` makes 10 tricks = `+630`)

#### Baseline Auctions
- **Open (Us = NS)**: `E:Pass – S:1♠ – W:Pass – N:2♥ – E:Pass – S:2♠ – W:Pass – N:3NT – E:Pass – S:4♠ – All Pass` → **`4♠ S 9t (-100 NS)`**
- **Closed (Us = EW)**: `E:Pass – S:1♠ – W:Pass – N:2♥ – E:Pass – S:3♦ – W:Pass – N:3NT – All Pass` → **`3NT N 10t (+630 NS)`**

#### Root Cause Analysis
Three compounding gaps under `ON 1S: ON PASS: ON 2H: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl:1278`):
1. **Priority inversion on 6-5 hands**: `S1_2H_2S` (`spade_len >= 6`, PRIORITY 82) outranked `S1_2H_3D` (`diamond_len >= 4`, PRIORITY 74). South therefore hid their 5-card `♦AKJ65` suit and rebid a weak `♠QT7654` instead!
2. **Missing `ON 3D:` and `ON 3C:` 2/1 continuations**: Even if opener bid `3♦`, the tree had zero `ON 3D:` or `ON 3C:` branches to support a minor-suit slam raise (`4♦` → `4NT` RKCB → `6♦`).
3. **Missing `ON 2S: ON PASS: ON 3NT:` guard**: When North bid `3NT` (denying 3 spades), South fell out of TDSL and Hybrid pulled `3NT` to `4♠` with `♠QT7654`, going down 1 when `3NT` was making.

#### Actual Plan & Reasons for Changes
1. **Show 5-card minor second suits before rebidding a 6-card major in 2/1 (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Add `RULE S1_2H_3D_5: PRIORITY 85 IF diamond_len >= 5, d_is_best_minor == True -> 3D` and `RULE S1_2H_3C_5: PRIORITY 84 IF club_len >= 5 -> 3C` above `S1_2H_2S` (`PRIORITY 82`).
   - **Reason**: Standard 2/1 expert bidding — with a 5-card second suit in a game-forcing auction, showing shape immediately uncovers 9-card minor fits and slams while leaving plenty of room to show the 6th spade later.
2. **Add complete `ON 3D:` (with `rkcb_diamonds`) and `ON 3C:` continuations**:
   - Responder raises `3♦` to `4♦` (forcing slam try) with 4+ diamonds and no spade fit (`spade_len <= 1, total_points >= 14`, or `hcp >= 12, spade_len <= 2`), bids `3♠` with 3+ spades, `3♥` with 6+ hearts, or `3NT` with a club stopper.
   - Over `4♦`, Opener initiates `4NT` (`GOTO rkcb_diamonds`) with `controls >= 4` and either `losing_trick_count <= 5` or `hcp >= 15`, else signs off in `5♦`.
   - **Reason**: Directly reaches `6♦` (`+1370/+1390`) on 9+ card diamond fits with controls and void/singleton support, rather than stopping in `3NT` or crashing in `4♠`.
3. **Add `ON 2S: ON PASS: ON 3NT:` pass guard**:
   - Keep `3NT` unless opener has `7+` spades or `6+` spades with top-2 honor + singleton.
   - **Reason**: Stops weak 6-card spade hands (`QTxxxx`) from pulling partner's `3NT` into a doomed `4♠`.

---

## 3. Secondary Finding During Verification (`#376` Disclosure Refinement)

During the first verification re-run, `#376` Closed reached `4♥ W` via `1♦ – X – 1♠ – 2♥ – X – Pass – 2♠ – 3♣ – Pass – 3♥ – Pass – 4♣ – Pass – 4♥`. East's final `4♥` call triggered a disclosure mismatch (`H=4`, expected `>= 5`) because `web/fallback-explanations.js` checked `!myBids.some(b => b.denomination === denomination)` for partner raises (`4F`), causing a **second raise / preference return** to a suit introduced first by partner (`W:2♥` → `E:3♥` → `W:4♣` → `E:4♥`) to fall into `4G` (5-card own-suit rebid).

- **Fix (`web/fallback-explanations.js`, section `4F`)**: Determine whether partner introduced the suit first (`firstPartnerSuitIdx >= 0 && (firstMySuitIdx < 0 || firstPartnerSuitIdx < firstMySuitIdx)`). Any subsequent raise or return to partner's suit is now disclosed as a support raise (`>= 3` cards) rather than a 5-card rebid.
- **Impact**: Cleared the final audit mismatch (`8/8` consistent on `#376`, `45/45` across the batch) and kept auction likelihood beliefs accurate during play, where `4♥ W` made 10 tricks for `+6 IMP`.

---

## 4. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#372** | `3♦X S (-200)` / `4♠ W (+200)` | -9 | `4♥ E (+100)` / `2♠ W (-110)` [Par] | **+5** | **+14** | 7/7 |
| **#373** | `2♥ W (-140)` / `1NT S (-200)` | +2 | `2♥ W (-140)` / `1NT S (-200)` | **+2** | 0 | 3/3 |
| **#374** | `1♠ S (-150)` / `3NT E (+100)` | -6 | `1♠ S (-150)` / `3NT E (+100)` | **-6** | 0 | 4/4 *(fixed)* |
| **#375** | `6♥ W (-1430)` / `6♥ W (+100)` | -17 | `6♥ W (-1430)` / `6♥ W (-1430)` | **0** | **+17** | 6/6 |
| **#376** | `3♥ W (-200)` / `3♦ N (-150)` | -2 | `3♥ W (-200)` / `4♥ W (-420)` [Par] | **+6** | **+8** | 8/8 *(fixed)* |
| **#377** | `4♠ E (-650)` / `4♠ E (-620)` | -1 | `4♠ E (-650)` / `4♠ E (-650)` | **0** | **+1** | 6/6 |
| **#378** | `4♠ S (-100)` / `3NT N (+630)` | -12 | `6♦ S (+1390)` / `3NT N (+630)` | **+13** | **+25** | 7/7 |
| **#379** | `3♥ S (+140)` / `4♥ S (-50)` | +5 | `3♥ S (+140)` / `4♥ S (-50)` | **+5** | 0 | 4/4 |
| **Total** | — | **-40 IMP** | — | **+25 IMP** | **+65 IMP** | **45/45 (100%)** |

### Cumulative Track Record
- **Boards #372–#379**: **-40 IMP → +25 IMP** (**+65 IMP improvement**), **45/45 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+152 IMP over 101 boards**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: `1♠–1NT–2♠` invite & acceptance discipline, `1♠–2♥` defensive pass guards, `1♠–2♥` 5-card minor second-suit priority + `3♦`/`3♣` slam/RKCB & `3NT` continuations, and `comp_1d_x_1s` 4-card heart free-bid & game-raise continuations.
- `web/fallback-explanations.js`: Added post-takeout-double suit bid disclosure (`4C2`) and partner-introduced-suit repeated raise disclosure (`4F`).
- `docs/eval-loop-372-379.md`: Full board-by-board diagnosis, plan, rationale, and verified results.

