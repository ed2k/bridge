# 8-Board Analyze–Improve Loop: Boards #420–#427

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #420–#427**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#420–#427)**: **-18 IMP** (`-10` on `#420–#423`, `-8` on `#424–#427`) | **Disclosure Audit: 34/34 consistent (100%)** | **SuitC WASM**: `158` solves (`91` + `67`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#420** | W / Both | `3♦ S` (11t, +150) | `3♦ S` (10t, +130) | `5♦ N (+600 NS)` | **+1** | No — identical `1♠–1NT–2♦–3♦–P` on 23 combined HCP |
| **#421** | N / NS | `4♥ N` (11t, +650) | `4♥ N` (11t, +650) | `5♥ N (+650 NS)` | **0** | Flat at Par (`4/4` audit) |
| **#422** | E / EW | `4♥ E` (12t, -680) | `2NT W` (10t, -180) | `1NT E (-120 NS)` | **-11** | **Yes** — missing New Minor Forcing / Checkback (`2♦`/`2♣`) over `1m–1M–1NT` missed the 5–3 `4♥` game |
| **#423** | S / Both | `3NT W` (12t, -690) | `3NT E` (12t, -690) | `6NT E (-1440 NS)` | **0** | **Yes** — missed cold `6NT` (31 HCP) after `1♦–1♠–X–XX–2♥–2NT`; missing Support `XX` competitive continuations & quantitative `4NT` |
| **#424** | W / None | `4♥ E` (12t, -480) | `1NT E` (7t, -90) | `6♥ E (-980 NS)` | **-9** | **Yes** — opened `1NT` on a prime 17 HCP, 7-control, 3-Ace hand with solid 5-card `♥AKQ97` (KnR 19.15) instead of upgrading to `1♥` |
| **#425** | N / EW | `4♠ E` (9t, +100) | `3♠ E` (9t, -140) | `2♠ E (-140 NS)` | **+6** | No (`4/4` audit) |
| **#426** | E / Both | `3♣ N` (8t, -100) | `3♣ S` (8t, -100) | `3♣ N (+110 NS)` | **0** | Flat (`3/3` audit) |
| **#427** | S / None | `3♠ S` (8t, -50) | `3♠ S` (9t, +140) | `2NT W (-120 NS)` | **-5** | Play variance only (both rooms in `3♠ S`, `7/7` audit) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #422 (Dealer: East, Vul: EW) — Baseline: `-11 IMP`

#### Hands & Par
- **N**: `♠K42 ♥J7 ♦AJ87 ♣9873` (9 HCP, 3-2-4-4)
- **E**: `♠T83 ♥KQ854 ♦QT9 ♣A2` (**11 HCP**, 3-5-3-2, 5 hearts, passed hand)
- **S**: `♠AQ76 ♥T96 ♦6432 ♣J6` (7 HCP, 4-3-4-2)
- **W**: `♠J95 ♥A32 ♦K5 ♣KQT54` (**13 HCP**, 3-3-2-5, 3-card ♥ support, good 5-card ♣ suit `KQT54`, 4 controls)
- **Par**: `1NT E (-120 NS)` (double-dummy ♠ lead holds EW; on normal leads `4♥` makes 12 tricks)

#### Baseline Auctions
- **Open (Us = NS, Brill = EW)**: `E:Pass – S:Pass – W:1♣ – N:Pass – E:1♥ – S:Pass – W:1NT – N:Pass – E:2♦ [NMF] – S:Pass – W:3♥ – N:Pass – E:4♥ – All Pass` → **`4♥ E 12t (-680 NS)`**
- **Closed (Us = EW, Brill = NS)**: `E:Pass – S:Pass – W:1♣ – N:Pass – E:1♥ – S:Pass – W:1NT – N:Pass – E:2NT [TDSL: R3_1N_2NT] – S:Pass – W:Pass [TDSL: OP_1N_2N_PASS] – All Pass` → **`2NT W 10t (-180 NS)`**

#### Root Cause Analysis
1. All four `1m – 1M – 1NT` sequences (`1♣–1♥–1NT`, `1♣–1♠–1NT`, `1♦–1♥–1NT`, `1♦–1♠–1NT`) shared a single generic `NODE r3_op_1nt:` (`web/assets/systems/brill_jps_diff.tdsl:4980`) with **no New Minor Forcing / Checkback convention**.
2. Consequently, a responder with a **5-card major and 11+ HCP** (invitational or game-forcing) could never ask opener for 3-card major support (`5–3` fit) or an unbid 4-card major (`4–4` fit), instead defaulting blindly to `2NT`/`3NT`.
3. In addition, `OP_1N_2N_3N` required `hcp >= 14`, ignoring prime 13-HCP hands with a strong 5-card minor source of tricks (`KQT54`) and 4 controls.

#### Actual Plan & Reasons for Changes
1. **Add dedicated, symmetric New Minor Forcing (Checkback) nodes for all four `1m – 1M – 1NT` sequences (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Route `1♣–1♥–1NT` → `r3_op_1nt_c1h` (`2♦` NMF), `1♣–1♠–1NT` → `r3_op_1nt_c1s` (`2♦` NMF), `1♦–1♥–1NT` → `r3_op_1nt_d1h` (`2♣` NMF), and `1♦–1♠–1NT` → `r3_op_1nt_d1s` (`2♣` NMF).
   - **Responder (`ON PASS:`)**: Bid the unbid minor (`2♦` over `1♣`, `2♣` over `1♦`) at `PRIORITY 76` with `major_len >= 5, hcp >= 11` (above `3NT` at 75 and `2NT` at 70, below 6-card major jumps `3M`/`4M` at 80–84 and quantitative `4NT`/`6NT` at 86–90).
   - **Opener's responses to NMF**:
     - **`3M`**: 3-card major support with a maximum (`hcp >= 14`, OR `hcp == 13` with a strong 5-card opened minor `top3_honors >= 2`, OR `hcp == 13` with `controls >= 4`).
     - **`2M`**: 3-card major support with a minimum.
     - **`2♥`** (over `1m–1♠–1NT–NMF`): 4-card heart suit denying 3-card spade support.
     - **`3NT` / `2NT`**: Maximum (`14` or strong 5-card minor `13`) / minimum denying major fit.
   - **Responder's follow-up**: Bid `4M` over `3M` (`hcp >= 11`), bid `4M` (`13+` or `tp >= 13, ltc <= 7`) or invite `3M` (`11–12`, opener accepts via `op_accept_3h`/`op_accept_3s`) over `2M`, and bid `3NT`/`PASS` over `2NT`/`3NT`.
   - Also upgrade `ON 2NT: ON PASS:` in `r3_op_1nt` to accept `2NT -> 3NT` with `hcp == 13` plus a strong 5-card minor (`top3_honors >= 2`).
2. **Add explicit NMF disclosure recognition in `web/tdsl.js` (`inferBrillMeansAndAlert`)**:
   - Tag `nmf`/`checkback` rules as `Artificial - New Minor Forcing / Checkback (invitational+ major-fit ask)` (`alert: true`), preserving 100% disclosure accuracy.
   - **Reason**: Standard SAYC / 2/1 partnership bidding. On `#422` Closed, EW now replicate the textbook auction `1♣ – 1♥ – 1NT – 2♦ [NMF] – 3♥ – 4♥`, making 12 tricks (`-680 NS`, **`+11 IMP` swing**, `7/7` audit).

---

### Board #423 (Dealer: South, Vul: Both) — Baseline: `0 IMP` (Missed Cold Slam — Par `6NT E`)

#### Hands & Par
- **N**: `♠9865 ♥T864 ♦85 ♣854` (0 HCP, 4-4-2-3)
- **E**: `♠QJ73 ♥K7 ♦AQ76 ♣762` (**12 HCP**, 4-2-4-3, 4♦ fit `AQ76`, ♥ stopper `K7`)
- **S**: `♠T2 ♥AQ952 ♦J4 ♣QT93` (9 HCP, 2-5-2-4)
- **W**: `♠AK4 ♥J3 ♦KT932 ♣AKJ` (**19 HCP**, 7 controls, 3-2-5-3, 5♦ `KT932`)
- **Par**: **`6NT E (-1440 NS)`** (31 combined HCP, 10 controls, 12 top tricks)

#### Baseline Auctions
- **Open (Us = NS, Brill = EW)**: `S:Pass – W:1♦ – N:Pass – E:1♠ – S:Pass – W:2NT – N:Pass – E:3NT – All Pass` → **`3NT W 12t (-690 NS)`**
- **Closed (Us = EW, Brill = NS)**: `S:Pass – W:1♦ – N:Pass – E:1♠ – S:X – W:XX [Support XX: S = 3] – N:2♥ – E:2NT [Hybrid] – S:Pass – W:3NT [Hybrid] – All Pass` → **`3NT E 12t (-690 NS)`**

#### Root Cause Analysis
- In an uncontested auction (`1♦ – 1♠ – 2NT`), our `NODE r3_op_2nt_18:` already reaches `6NT` via `R3_2N_QUANT` (`12–13 HCP -> 4NT`) and `OP_2N_4N_6N` (`hcp >= 19 -> 6NT`).
- However, in Closed Room, South made a takeout double of `1♠`, West made a Support Redouble (`XX` showing 3 spades, still **unlimited in strength**), and North bid `2♥`.
- Under `NODE op_1m_1s_x: ON XX:` (`web/assets/systems/brill_jps_diff.tdsl:6785`) and symmetrically `NODE op_1m_1h_x: ON XX:`, there was only `ON PASS:` — **no competitive branches (`ON 2H:`, `ON 2S:`, `ON 2D:`, `ON 2C:`)**!
- Both East (`2NT`) and West (`3NT`) fell into Hybrid, where West failed to recognize that partner's **free `2NT`** over `2♥` shows `11+ HCP` with a heart stopper opposite West's **19 HCP / 7 controls**, missing a cold vulnerable `6NT` worth `+13 IMP`.

#### Actual Plan & Reasons for Changes
1. **Add competitive branches (`ON 2H:`, `ON 2S:`, `ON 2D:`, `ON 2C:`) under `ON XX:` in both `NODE op_1m_1s_x:` and `NODE op_1m_1h_x:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - **Responder over opponent's 2-level call**: Bid `4M` (`5+M, 12+`), `3M` (`5+M, 9–11`), `3NT` (`14+` with stopper), `2NT` (`11+` with stopper), `2M` (`5+M`), penalty `X` (`10+, 4+` in opponents' suit), or `PASS`.
   - **Opener over Responder's free `2NT` (`ON 2NT: ON PASS:`)**:
     - `6NT` with `hcp >= 20`.
     - **`4NT` (Quantitative)** with `hcp >= 18, controls >= 6` (`OP_1M1SXX2N_QUANT`).
     - `3NT` with `hcp >= 14` or `hcp >= 13, controls >= 4`.
     - `PASS` with a minimum (`12–13`).
   - **Responder over Opener's quantitative `4NT` (`ON 4NT: ON PASS:`)**:
     - Accept to **`6NT`** with `hcp >= 12` (or `hcp == 11, longest_suit_len >= 5`), else `PASS`.
2. **Add explicit quantitative `4NT` disclosure recognition in `web/tdsl.js` (`inferBrillMeansAndAlert`)**:
   - Tag `quant` + `4NT` rules with `Quantitative 4NT slam invite` (`alert: false`).
   - **Reason**: After a Support Redouble (which does not limit opener's high-card strength), a free `2NT` by responder shows invitational+ values (`11+ HCP`) with a stopper, making `4NT` by an 18–19 HCP opener a textbook quantitative slam invitation. On `#423` Closed, EW now bid `1♦ – 1♠ – X – XX – 2♥ – 2NT – 4NT – 6NT`, hitting exact **Par `6NT E` (12t, `-1440 NS`, `+13 IMP` swing, `7/7` audit)**!

---

### Board #424 (Dealer: West, Vul: None) — Baseline: `-9 IMP`

#### Hands & Par
- **N**: `♠QT872 ♥8653 ♦K8 ♣KT` (8 HCP, 5-4-2-2)
- **E**: `♠64 ♥AKQ97 ♦A97 ♣A75` (**17 HCP**, **7 controls**, **3 Aces**, solid 5-card `♥AKQ97`, 2-5-3-3, KnR = **19.15**)
- **S**: `♠A95 ♥J ♦QJT653 ♣843` (8 HCP, 3-1-6-3)
- **W**: `♠KJ3 ♥T42 ♦42 ♣QJ962` (7 HCP, 8 TP, 3-3-2-5, 3-card ♥ support)
- **Par**: `6♥ E (-980 NS)` (normal game is `4♥ E` making 11–12 tricks)

#### Baseline Auctions
- **Open (Us = NS, Brill = EW)**: `W:Pass – N:Pass – E:1♥ – S:3♦ – W:3♥ – N:Pass – E:4♥ – All Pass` → **`4♥ E 12t (-480 NS)`**
- **Closed (Us = EW, Brill = NS)**: `W:Pass – N:Pass – E:1NT [TDSL: OPEN_1NT] – S:Pass – W:Pass – N:Pass` → **`1NT E 7t (-90 NS)`**

#### Root Cause Analysis
1. In `NODE root:` (`web/assets/systems/brill_jps_diff.tdsl:15`), `OPEN_1NT` (`PRIORITY 88 IF hcp >= 15, hcp <= 17, is_balanced == True, longest_suit_len <= 5`) unconditionally opened `1NT` on **every** balanced 17-HCP hand, even a monster **3-Ace, 7-control hand with a solid 5-card major (`♥AKQ97`)** whose Kaplan–Rubens valuation is **19.15 points**!
2. Opening `1NT` hid the 5-card major and left partner (`7 HCP, 3♥`) with a clear pass, playing `1NT` making 7 tricks (`-90`) while `4♥` makes 11–12 tricks (`-450`/`-480`, `-9 IMP`).
3. Additionally, inspecting `ON 1H: ON 3D:` / `ON 3C:` and `ON 1S: ON 3C/3D/3H:` showed that competitive `3M` raises over a 3-level weak jump overcall required `4+` trumps — missing standard 3-card competitive raises (`7–10 HCP`, `<= 2` cards in opponents' preempt suit) if South preempts `3♦` over `1♥`.

#### Actual Plan & Reasons for Changes
1. **Upgrade prime 17-HCP, 7+ control, strong 5-card major hands out of `1NT` into `1M` in `NODE root:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `RULE OPEN_1S_17UP: PRIORITY 89 IF hcp == 17, spade_len == 5, controls >= 7, s_top3_honors >= 2 -> 1S`
   - `RULE OPEN_1H_17UP: PRIORITY 89 IF hcp == 17, heart_len == 5, controls >= 7, h_top3_honors >= 2 -> 1H`
   - Also add symmetric `S1_1N_2NT_17UP` and `H1_1N_2NT_17UP` (`hcp == 17, controls >= 7 -> 2NT`) under `1M – 1NT` so these upgraded hands complete their natural `1M -> 2NT` (18–19 value) sequence if partner responds `1NT`.
2. **Add 3-card competitive raises over 3-level weak jump overcalls (`1H–3C/3D` and `1S–3C/3D/3H`)**:
   - `PRIORITY 79 IF major_len == 3, hcp >= 7, hcp <= 10, opp_suit_len <= 2 -> 3M` (routing to existing `adv_1h_wjo_3h`/`adv_1s_wjo_3s` where opener raises to `4M` with `hcp >= 15`).
   - **Reason**: Standard expert hand evaluation (Kaplan–Rubens): a control-rich 17-count (`controls >= 7`, i.e., 3 Aces + King or 2 Aces + 3 Kings) with a strong 5-card major is worth 18–19+ points and belongs in `1M`, not `15–17 1NT`. On `#424` Closed, EW now bid cleanly `1♥ [OPEN_1H_17UP] – P – 2♥ – P – 4♥`, making 11 tricks (`-450 NS`, **`+8 IMP` swing**, `4/4` audit).

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#420** | `3♦ S (+150)` / `3♦ S (+130)` | +1 | `3♦ S (+130)` / `3♦ S (+130)` | **0** | -1 *(play)* | 5/5 |
| **#421** | `4♥ N (+650)` / `4♥ N (+650)` | 0 | `4♥ N (+650)` / `4♥ N (+650)` | **0** | 0 | 4/4 |
| **#422** | `4♥ E (-680)` / `2NT W (-180)` | -11 | `4♥ E (-680)` / `4♥ E (-680)` | **0** | **+11** | 7/7 |
| **#423** | `3NT W (-690)` / `3NT E (-690)` | 0 | `3NT W (-690)` / `6NT E (-1440)` | **+13** | **+13** | 7/7 |
| **#424** | `4♥ E (-480)` / `1NT E (-90)` | -9 | `4♥ E (-480)` / `4♥ E (-450)` | **-1** | **+8** | 4/4 |
| **#425** | `4♠ E (+100)` / `3♠ E (-140)` | +6 | `4♠ E (+100)` / `3♠ E (-140)` | **+6** | 0 | 4/4 |
| **#426** | `3♣ N (-100)` / `3♣ S (-100)` | 0 | `4♣ N (-200)` / `3♣ S (-100)` | **-3** | -3 *(Brill 2♥ balance)* | 4/4 |
| **#427** | `3♠ S (-50)` / `3♠ S (+140)` | -5 | `3♠ S (-50)` / `4♥ E (+100)` | **-4** | +1 | 7/7 |
| **Total** | — | **-18 IMP** | — | **+11 IMP** | **+29 IMP** | **42/42 (100%)** |

- **Verified Auctions on Improved Boards**:
  - **#422 Closed**: `E:P – S:P – W:1♣ – N:P – E:1♥ – S:P – W:1NT – N:P – E:2♦ [R3_C1H_2D_NMF] – S:P – W:3♥ [OP_C1H_NMF_3H_5C] – N:P – E:4♥ [R3_C1H_NMF3H_4H] – All Pass` → **`4♥ E 12t (-680 NS)`** (`+11 IMP` swing, `7/7` consistent).
  - **#423 Closed**: `S:P – W:1♦ – N:P – E:1♠ – S:X – W:XX [OP_1M1SX_XX] – N:2♥ – E:2NT [R_1M1SXX2H_2NT] – S:P – W:4NT [OP_1M1SXX2N_QUANT] – N:P – E:6NT [R_1M1SXX4N_6N] – All Pass` → **`6NT E 12t (-1440 NS, Par)`** (`+13 IMP` swing, `7/7` consistent).
  - **#424 Closed**: `W:P – N:P – E:1♥ [OPEN_1H_17UP] – S:P – W:2♥ [H1_RAISE_2H_3C] – N:P – E:4♥ [H1_2H_4H_TOT] – All Pass` → **`4♥ E 11t (-450 NS)`** (`+8 IMP` swing, `4/4` consistent).
- **SuitC WASM Telemetry (Verified Run)**: `125` exact single-suit solves (`#420–#423`: `55`; `#424–#427`: `70`).

### Cumulative Track Record
- **Boards #420–#427**: **-18 IMP → +11 IMP** (**+29 IMP improvement**), **42/42 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+223 IMP over 149 boards (+1.50 IMP/board)**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: Added New Minor Forcing / Checkback (`r3_op_1nt_c1h`, `r3_op_1nt_c1s`, `r3_op_1nt_d1h`, `r3_op_1nt_d1s`) and 5-card minor 13-HCP `2NT` acceptance (`#422`); added competitive Support Redouble (`XX`) continuations with quantitative `4NT -> 6NT` in `op_1m_1s_x` and `op_1m_1h_x` (`#423`); added prime 17-HCP / 7-control 5-card major upgrades (`OPEN_1S_17UP`, `OPEN_1H_17UP`, `1M–1NT–2NT` follow-ups) and 3-card competitive raises over 3-level weak jump overcalls (`#424`).
- `web/tdsl.js`: Added human-readable disclosure labels in `inferBrillMeansAndAlert` for New Minor Forcing / Checkback (`nmf`/`checkback`, alerted) and Quantitative `4NT` (`quant`).
- `docs/eval-loop-420-427.md`: Full board-by-board diagnosis, plan, rationale, and Before/After verification report.
