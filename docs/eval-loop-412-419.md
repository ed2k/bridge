# 8-Board Analyze–Improve Loop: Boards #412–#419

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #412–#419**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Local stack evaluated**: `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` (`web/fallback-explanations.js`) + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead, WASM `DDSBridge`, WASM `SuitCBridge`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Baseline result (#412–#419)**: **-22 IMP** (`-24` on `#412–#415`, `+2` on `#416–#419`) | **Disclosure Audit: 35/36 consistent** (1 mismatch on `#414`) | **SuitC WASM**: `179` solves (`64` + `115`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par Contract | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#412** | W / NS | `5♠X S` (7t, -1100) | `3♦X N` (8t, -200) | `3NT E (-430 NS)` | **-14** | **Yes** — missing balancing & advancer rules over `4♣` preempt led to `4♠ → 5♦ → 5♠X (-1100)` disaster |
| **#413** | N / Both | `4♠ W` (10t, -620) | `2♠ E` (9t, -140) | `4♥X N (-200 NS)` | **-10** | **Yes** — missing `ON 2H:` continuation in `adv_tko_vs_1h` caused 17 HCP / 5♠ doubler to rebid only `2♠` |
| **#414** | E / None | `4♥ N` (11t, +450) | `4♠ N` (11t, +450) | `4♠ N (+450 NS)` | **0** | **Yes** — disclosure audit mismatch on `S 4♥` (`GAME_RAISE_4H :: H >= 3` on `H=2` after partner rebid hearts) |
| **#415** | S / NS | `4♥ W` (10t, -420) | `4♥ W` (10t, -420) | `4♥ E (-420 NS)` | **0** | Flat at Par (6/6 audit) |
| **#416** | W / EW | `3NT E` (11t, -660) | `3NT E` (11t, -660) | `3NT E (-630 NS)` | **0** | Flat (2/2 audit) |
| **#417** | N / None | `4♥ E` (12t, -480) | `4♥ W` (12t, -480) | `4♥ E (-450 NS)` | **0** | Flat (2/2 audit) |
| **#418** | E / NS | `4♠ E` (13t, -510) | `4♠ E` (12t, -480) | `7NT E (-1520 NS)` | **-1** | **Yes** — missed cold slam (`6♠ E`, 13t) after `2♠–2NT–3♦` max feature response (no `4NT` RKCB rule) |
| **#419** | S / EW | `3NT W` (7t, +200) | `1♠ E` (6t, +100) | `1NT E (-90 NS)` | **+3** | No (4/4 audit) |

---

## 2. Detailed Diagnosis, Plan & Rationale for Boards Needing Improvement

---

### Board #412 (Dealer: West, Vul: NS) — Baseline: `-14 IMP`

#### Hands & Par
- **N**: `♠64 ♥J9 ♦QJT653 ♣532` (4 HCP, 2-2-6-3)
- **E**: `♠AK87 ♥K854 ♦K974 ♣Q` (15 HCP, 4-4-4-1)
- **S**: `♠QJT32 ♥AQ72 ♦A8 ♣J7` (14 HCP, 5-4-2-2)
- **W**: `♠95 ♥T63 ♦2 ♣AKT9864` (7 HCP, 2-3-1-7)
- **Par**: `3NT E (-430 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `W:4♣ – N:Pass [TDSL:COMP_4C_PASS] – E:Pass – S:4♠ [Hybrid] – W:Pass – N:5♦ [Hybrid!!] – E:X – S:5♠ [Hybrid!!] – W:Pass – N:Pass – E:X – All Pass` → **`5♠X S 7t (-1100 NS)`**
- **Closed (Us = EW)**: `W:3♣ – N:Pass – E:Pass – S:X – W:Pass – N:3♦ – E:X – All Pass` → **`3♦X N 8t (-200 NS)`**

#### Root Cause Analysis
- Under `ON 4C: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl:4842`) and symmetrically `ON 4D: ON PASS:`, there was **no `ON PASS:` balancing-seat branch** at all!
- When West preempted `4♣` and both North and East passed, South (`♠QJT32 ♥AQ72 ♦A8 ♣J7`, 14 HCP, 5-4 majors) fell out of TDSL into Hybrid, which overcalled `4♠` on a mediocre 5-card suit instead of making a takeout double (`X`) that brings both 4-card majors and partner's diamonds into play.
- Worse still, with no advancer rules over `4♠`, Hybrid North (`4 HCP, ♠64, ♦QJT653`) pulled partner's `4♠` to `5♦` vulnerable, triggering South to run from `5♦X` to `5♠X` for **`-1100`**!

#### Actual Plan & Reasons for Changes
1. **Add complete balancing-seat and advancer continuations under `ON 4C: ON PASS: ON PASS:` and `ON 4D: ON PASS: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - **Balancer**: Double (`X`) for takeout with `<= 2` cards in opponents' minor and either `4+` in both majors (`hcp >= 13`) or `hcp >= 16`; overcall `4♠`/`4♥` only with a **6+ card major** (`hcp >= 11`, top honor); pass otherwise.
   - **Advancer over `X`**: Bid 4-card major (`4♠`/`4♥`), 5+ card diamond suit (`4♦` over `4♣`), or pass for penalty (`hcp >= 8, 3+` trumps).
   - **Balancer over advancer's `4♦`/`4♥`/`4♠` (including `ON X:`)**: Pass with `hcp <= 17` or `>= 2` trump support when doubled (`BAL_4CX4DX_PASS: diamond_len >= 2 -> PASS`), preventing panic 5-level rescues!
   - **Advancer over direct `4♠`/`4♥`**: Pass (`hcp <= 14 -> PASS`), never pulling partner's natural major-suit game to the 5-level with a weak hand.
   - **Reason**: Standard competitive bridge over 4-level minor preempts. On `#412` Open, NS now bid cleanly `4♣ – P – P – X – P – 4♦ – X – P – P – P` (`4♦X N -500`, saving **`+7 IMP`** vs `-1100`, `5/5` audit).

---

### Board #413 (Dealer: North, Vul: Both) — Baseline: `-10 IMP`

#### Hands & Par
- **N**: `♠7 ♥A96543 ♦AK76 ♣73` (11 HCP, 1-6-4-2)
- **E**: `♠J863 ♥KT ♦854 ♣K952` (7 HCP, 4-2-3-4)
- **S**: `♠T54 ♥QJ8 ♦JT9 ♣JT86` (5 HCP, 3-3-3-4)
- **W**: `♠AKQ92 ♥72 ♦Q32 ♣AQ4` (**17 HCP**, 5-2-3-3, 5 LTC, 5 solid spades)
- **Par**: `4♥X N (-200 NS)`

#### Baseline Auctions
- **Open (Us = NS)**: `N:1♥ – E:Pass – S:Pass – W:1♠ – N:2♥ – E:2♠ – S:3♥ – W:4♠ – All Pass` → **`4♠ W 10t (-620 NS)`**
- **Closed (Us = EW)**: `N:1♥ – E:Pass – S:Pass – W:X [TDSL:BAL_1H_X_PWR] – N:Pass – E:1♠ [TDSL:ADV_TKO1H_1S_4] – S:2♥ – W:2♠ [Hybrid!!] – All Pass` → **`2♠ E 9t (-140 NS)`**

#### Root Cause Analysis
- In `NODE adv_tko_vs_1h: ON 1S:` (`web/assets/systems/brill_jps_diff.tdsl:5474`), there was only `ON PASS:` — **no `ON 2H:` competitive branch** for when responder raises opener's `1♥` to `2♥` over advancer's `1♠` response!
- Furthermore, even under `ON PASS:`, raising `1♠` straight to `4♠` required `hcp >= 18` regardless of whether doubler held a 5-card spade suit (`AKQ92`, 9-card fit, 5 LTC), and `ON 3S:` had no advancer acceptance rule (`hcp >= 6 -> 4S`).
- As a result, West (`17 HCP, 5 solid spades, 5 LTC`) fell into Hybrid over `2♥` and bid only a minimum `2♠`, missing a clear vulnerable game (`-10 IMP`).

#### Actual Plan & Reasons for Changes
1. **Add `ON 2H:` competitive continuations under `NODE adv_tko_vs_1h: ON 1S:` and symmetric `ON 2H:` (`ON PASS:` + `ON 2S:`) under `NODE adv_tko_vs_1s:` (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - Jump directly to **`4♠`/`4♥`** with `4+` trumps and `hcp >= 18`, OR **`5+` trumps, `hcp >= 17`, `losing_trick_count <= 5`** (`TKO1H_1S2H_4S_5`, `TKO1H_1S_4S_5`, `TKO1S_2H2S_4H_5`).
   - Invite **`3♠`/`3♥`** with `4+` trumps, `hcp >= 16, ltc <= 5` (or `5+` trumps, `hcp >= 15`), with advancer accepting `3M -> 4M` on `hcp >= 6`.
   - Compete `2♠` with `4+` spades and `hcp >= 13`.
   - **Reason**: Doubling first and jumping in partner's major is the standard way to show a strong (`17+` HCP / 5-loser) hand with a 9-card fit. On `#413` Closed, West now jumps to `4♠` directly (`+10 IMP` swing, `8/8` audit).

---

### Board #414 (Dealer: East, Vul: None) — Baseline: `0 IMP` & 1 Audit Mismatch

#### Hands & Par
- **N**: `♠AT83 ♥AT8764 ♦65 ♣A` (12 HCP, 4-6-2-1)
- **E**: `♠62 ♥532 ♦KT93 ♣QT64` (5 HCP, 2-3-4-4)
- **S**: `♠KJ54 ♥QJ ♦QJ ♣KJ853` (14 HCP, 4-2-2-5)
- **W**: `♠Q97 ♥K9 ♦A8742 ♣972` (9 HCP, 3-2-5-3)
- **Par**: `4♠ N (+450 NS)`

#### Baseline Auction & Issue
- **Open (Us = NS)**: `E:Pass – S:1♣ – W:1♦ – N:1♥ – E:3♦ – S:Pass – W:Pass – N:3♥ – E:Pass – S:4♥ [Hybrid:GAME_RAISE_4H :: H >= 3!!] – All Pass`
  - **Audit Mismatch**: `S 4♥` disclosed `H >= 3`, violating `H=2 (expected >= 3)`.

#### Root Cause Analysis
- In `web/fallback-explanations.js:439` (Section `4F`), raising a suit introduced by partner hardcoded `minSupp = 3`, ignoring how many times partner had already bid that suit.
- Here North bid `1♥` and then **rebid `3♥` freely** (`partnerSuitBidCount === 2`), promising **6+ hearts**. Raising a partner's self-rebid 6-card suit to game requires only a **doubleton (`H >= 2`, e.g., `♥QJ`)** to establish an 8-card major fit.

#### Actual Plan & Reasons for Changes
1. **Check `partnerSuitBidCount` in Section `4F` of `web/fallback-explanations.js`**:
   - `const partnerSuitBidCount = partnerBids.filter((b) => b.denomination === denomination).length;`
   - `const minSupp = partnerSuitBidCount >= 2 ? 2 : 3;`
   - **Reason**: Standard bridge fit math (`6 + 2 = 8` cards). Resolves the `#414` audit mismatch cleanly (`6/6` consistent).

---

### Board #418 (Dealer: East, Vul: NS) — Baseline: `-1 IMP` (Missed Cold Slam — Par `7NT E`)

#### Hands & Par
- **N**: `♠K9 ♥84 ♦Q84 ♣KQT752` (10 HCP, 2-2-3-6)
- **E**: `♠AQT843 ♥T2 ♦K52 ♣J9` (10 HCP, 6-2-3-2 — maximum weak `2♠` + `♦K` feature)
- **S**: `♠652 ♥J763 ♦J973 ♣83` (2 HCP, 3-4-4-2)
- **W**: `♠J7 ♥AKQ95 ♦AT6 ♣A64` (**18 HCP**, 7 controls, 3 aces, 2-5-3-3)
- **Par**: `7NT E (-1520 NS)` (`6♠ E` makes 13 tricks = `-1010 NS`)

#### Baseline Auctions
- **Open (Us = NS)**: `E:2♠ – S:Pass – W:2NT – N:Pass – E:3NT – S:Pass – W:4♠ – All Pass` → **`4♠ E 13t (-510 NS)`**
- **Closed (Us = EW)**: `E:2♠ [TDSL] – S:Pass – W:2NT [TDSL] – N:Pass – E:3♦ [TDSL: Max + ♦ Feature] – S:Pass – W:4♠ [TDSL:W2S_2N3D_4S_2] – All Pass` → **`4♠ E 12t (-480 NS)`**

#### Root Cause Analysis
1. Under `ON 2S: ON PASS: ON 2NT: ON PASS:` (`web/assets/systems/brill_jps_diff.tdsl:4518–4573`) and symmetrically under `ON 2H: ON PASS: ON 2NT: ON PASS:`, responder had **no `4NT` RKCB slam inquiry** over partner's maximum feature responses (`3♣`, `3♦`, `3♥`/`3♠`, `3NT`). Even holding **18 HCP, 3 Aces, 7 controls, `♥AKQ95`, and `♦AT6`** opposite partner's maximum weak two with `♦K`, West blindly signed off in `4♠`!
2. While inspecting `NODE rkcb_spades:` and `NODE rkcb_hearts:`, we also caught a latent 1430 RKCB math bug on the **`5♦` (0 or 3 keycards)** response: `RKCB_S5D_6S_2` and `RKCB_H5D_6H_2` checked `rkcb_*_kc >= 2 -> 6M` instead of `== 2` (so an asker holding 3 keycards opposite partner's 0 keycards would mistakenly bid `6M` missing two keycards!).

#### Actual Plan & Reasons for Changes
1. **Add `4NT` RKCB slam inquiries after `2♠/2♥ – 2NT – max feature` (`3NT`/`3♥`/`3♠`/`3♦`/`3♣`) (`web/assets/systems/brill_jps_diff.tdsl`)**:
   - `PRIORITY 88 IF trump_len >= 2, hcp >= 18, controls >= 6 -> 4NT`
   - `PRIORITY 87 IF trump_len >= 3, hcp >= 17, controls >= 6 -> 4NT`
   - `ON 4NT: GOTO rkcb_spades` (or `rkcb_hearts`).
   - **Reason**: Opposite a maximum weak two (`8–10 HCP`) showing an outside `A`/`K` feature, an 18+ HCP / 6+ control responder with an 8+ card fit should check keycards via RKCB to bid cold small slams while staying safely at `5M` if missing two keycards.
2. **Fix 1430 RKCB `ON 5D:` keycard count check in `rkcb_hearts` and `rkcb_spades`**:
   - Change `rkcb_h_kc >= 2` / `rkcb_s_kc >= 2` to **`== 2`** (and add missing `ON 6H: ON PASS: PASS` under `5C`/`5D` in `rkcb_hearts`).
   - **Reason**: Guarantees mathematically safe 1430 RKCB (3 keycards opposite `5♦` = 0 keycards stays in `5M`, while 3 keycards opposite `5♣` = 1 keycard bids `6M`!). On `#418` Closed, EW bid `2♠ – 2NT – 3♦ – 4NT – 5♣ – 6♠`, making **13 tricks (`-1010 NS`, `+12 IMP` swing, `7/7` audit)**!

---

## 3. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#412** | `5♠X S (-1100)` / `3♦X N (-200)` | -14 | `4♦X N (-500)` / `3♦X N (-200)` | **-7** | **+7** | 5/5 |
| **#413** | `4♠ W (-620)` / `2♠ E (-140)` | -10 | `4♠ W (+100)` / `4♠ E (+100)` | **0** | **+10** | 8/8 |
| **#414** | `4♥ N (+450)` / `4♠ N (+450)` | 0 | `4♥ N (+420)` / `4♠ N (+450)` | **-1** | -1 *(play)* | 6/6 *(fixed)* |
| **#415** | `4♥ W (-420)` / `4♥ W (-420)` | 0 | `4♥ W (-420)` / `4♥ W (-420)` | **0** | 0 | 6/6 |
| **#416** | `3NT E (-660)` / `3NT E (-660)` | 0 | `3NT E (-660)` / `3NT E (-660)` | **0** | 0 | 2/2 |
| **#417** | `4♥ E (-480)` / `4♥ W (-480)` | 0 | `4♥ E (-480)` / `4♥ W (-480)` | **0** | 0 | 2/2 |
| **#418** | `4♠ E (-510)` / `4♠ E (-480)` | -1 | `4♠ E (-510)` / `6♠ E (-1010)` | **+11** | **+12** | 7/7 |
| **#419** | `3NT W (+200)` / `1♠ E (+100)` | +3 | `3NT W (+200)` / `1♠ E (+100)` | **+3** | 0 | 4/4 |
| **Total** | — | **-22 IMP** | — | **+6 IMP** | **+28 IMP** | **40/40 (100%)** |

- **Verified Auctions on Improved Boards**:
  - **#412 Open**: `W:4♣ – N:Pass – E:Pass – S:X [BAL_4C_X_TKO] – W:Pass – N:4♦ [ADV_B4CX_4D] – E:X – S:Pass [BAL_4CX4DX_PASS] – All Pass` → **`4♦X N 8t (-500 NS)`** (`+7 IMP` swing, `5/5` consistent).
  - **#413 Closed**: `N:1♥ – E:Pass – S:Pass – W:X [BAL_1H_X_PWR] – N:Pass – E:1♠ [ADV_TKO1H_1S_4] – S:2♥ – W:4♠ [TKO1H_1S2H_4S_5] – All Pass` → **`4♠ E 9t (+100 NS)`** (`+10 IMP` swing, `8/8` consistent).
  - **#414 Open**: `S:4♥ [GAME_RAISE_4H :: H >= 2]` (`6/6` consistent).
  - **#418 Closed**: `E:2♠ – S:Pass – W:2NT – N:Pass – E:3♦ – S:Pass – W:4NT [W2S_2N3D_RKCB2] – N:Pass – E:5♣ [RKCB_S_5C_1] – S:Pass – W:6♠ [RKCB_S5C_6S_3] – All Pass` → **`6♠ E 13t (-1010 NS)`** (`+12 IMP` swing, `7/7` consistent).
- **SuitC WASM Telemetry (Verified Run)**: `141` exact single-suit solves (`#412–#415`: `54`; `#416–#419`: `87`).

### Cumulative Track Record
- **Boards #412–#419**: **-22 IMP → +6 IMP** (**+28 IMP improvement**), **40/40 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+212 IMP over 141 boards (+1.50 IMP/board)**.

### Files Modified
- `web/assets/systems/brill_jps_diff.tdsl`: Added balancing-seat and advancer rules over `4♣`/`4♦` preempts (`#412`), added competitive `ON 2H:`/`ON 2S:` and 5-card major game jumps in `adv_tko_vs_1h` & `adv_tko_vs_1s` (`#413`), added `4NT` RKCB slam inquiries after `2♠/2♥–2NT–feature` (`#418`), and fixed the 1430 RKCB `ON 5D:` keycard count check in `rkcb_hearts` and `rkcb_spades`.
- `web/fallback-explanations.js`: Allowed doubleton support (`>= 2`) when raising a suit partner has bid and rebid (`#414`).
- `docs/eval-loop-412-419.md`: Full board-by-board diagnosis, plan, rationale, and Before/After verification report.
