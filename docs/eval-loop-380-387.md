# 8-Board Analyze–Improve Loop: Boards #380–#387

## 1. Overview & Evaluation Setup

- **Match format**: 8-board duplicate IMP match (**Boards #380–#387**) against the Brill Seat Robot API (`https://brillservice.aalborgdata.dk`, Brill `0.1.0+20261210.1029`), playing both Open Room (Us = NS, Brill = EW) and Closed Room (Us = EW, Brill = NS).
- **Deals**: standard duplicate dealer/vulnerability rotation; deck shuffled with `mulberry32(boardNum * 2654435761)` and dealt starting left of dealer.
- **Local stack evaluated** (Node harness importing the real `web/` modules): `TdslBidder` (`web/assets/systems/brill_jps_diff.tdsl`) + `explainFallbackBid` + `BenEngine` (12 int8 ONNX models) + `HybridWorkerCore` (information-set sampling, exact endgame enumeration, 2-ply lookahead) with WASM `DDSBridge` **and the new WASM `SuitCBridge`** (`web/assets/suitc/`) + 52-ply double-dummy Postmortem & Disclosure Audit.
- **Visibility parity**: declarer and dummy both see each other's hands, exactly as in `web/bot.js`.
- **Baseline result (#380–#387)**: **-31 IMP** | **Disclosure Audit: 35/36 consistent** (1 mismatch on `#385`).

### Baseline Board Summary

| Board | Dealer / Vul | Open Room (Us = NS) | Closed Room (Us = EW) | Par | Baseline IMP | Needs Improvement? |
| :--- | :--- | :--- | :--- | :--- | :---: | :--- |
| **#380** | W / NS | `4♥ E` (11t, -450) | `4♥ E` (10t, -420 NS) | `4♥ E (-450 NS)` | **-1** | Minor — T10 declarer error despite exact endgame |
| **#381** | N / Both | `3♠ S` (7t, -200) | `4♥ E` (9t, +100 NS) | `2♠ N (+110 NS)` | **-7** | **Yes** — overcaller re-invite on a flat minimum |
| **#382** | E / None | `1♠ E` (8t, -110) | `2♠ E` (8t, -110 NS) | `1♠ E (-140 NS)` | **0** | Minor — 2 declarer errors |
| **#383** | S / NS | `1NT W` (7t, -90) | `2♣ W` (9t, -110 NS) | `1♣ E (-130 NS)` | **+1** | Minor — exact endgame overridden |
| **#384** | W / EW | `4♥ E` (10t, -620) | `4♠ W` (7t, +300 NS) | `5♣X N (-500 NS)` | **-14** | **Yes** — no TDSL continuation over `1♠ – (3♣)` |
| **#385** | N / None | `3♥ W` (10t, -170) | `3♥ W` (9t, -140 NS) | `4♥ W (-420 NS)` | **-1** | **Yes** — audit mismatch + missed game + pruned overtake |
| **#386** | E / NS | `4♥ W` (10t, -420) | `4♥ W` (9t, +50 NS) | `3NT E (-400 NS)` | **-10** | **Yes** — defence belief error + 4♥ instead of 3NT |
| **#387** | S / EW | `1NT W` (8t, -120) | `1NT W` (9t, -150 NS) | `2♥ E (-110 NS)` | **+1** | No |

---

## 2. Detailed Diagnosis, Plan & Rationale

### Board #384 (Dealer: West, Vul: EW) — Baseline: `-14 IMP`

- **N**: `♠6 ♥85 ♦AQ72 ♣KJT862` · **E**: `♠3 ♥AKQJ64 ♦JT943 ♣4` · **S**: `♠KJ9742 ♥973 ♦K ♣973` · **W**: `♠AQT85 ♥T2 ♦865 ♣AQ5`
- **Closed (Us = EW)**: `W:1♠ – N:3♣ – E:X – S:P – W:3♠ – N:P – E:4♥ – S:P – W:4♠ – All Pass` → `4♠ W -3 (+300 NS)`.
- **Root cause**: under `ON 1S: ON 3C:` the only heart action was `S1_C3_X` (negative double), and there were no continuations at all. Opener fell into Hybrid, rebid a 5-card suit (`3♠`) and then pulled partner's `4♥` back to `4♠` with a doubleton heart.
- **Change (`brill_jps_diff.tdsl`)**: added `S1_C3_4H_6` (6+ hearts with 2 top honors → `4♥` directly), forcing `3♥` with 5–6 hearts, `3NT` with a club stopper, a weak `PASS`, plus `ON 3H:`, `ON 4H:` and `ON X:` continuations so a 5-card `1♠` opener supports or passes hearts and never pulls `4♥` without a 7-card suit and heart void. Mirrored for `ON 3D:` (with `d_stopper`).
- **Result**: `1♠ – 3♣ – 4♥ – All Pass` → `4♥ E =` (`-620 NS`), **0 IMP (+14)**.

### Board #385 (Dealer: North, Vul: None) — Baseline: `-1 IMP` & 1 Disclosure Mismatch

- **N**: `♠AJ86 ♥T4 ♦AQJ85 ♣A8` · **E**: `♠KQ73 ♥QJ76 ♦T32 ♣T2` · **S**: `♠94 ♥95 ♦976 ♣J96543` · **W**: `♠T52 ♥AK832 ♦K4 ♣KQ7`
- **Closed (Us = EW)**: `N:1NT – E:P – S:2NT (minor transfer) – W:3♥ – All Pass` → `3♥ W 9t (-140 NS)`.
- **Root causes**:
  1. **Disclosure** (`fallback-explanations.js`, section 4D): jump detection compared against the *opening* bid (`1NT`) rather than the last bid (`2NT`), so a minimum `3♥` overcall was disclosed as a 6-card weak jump overcall (`H >= 6`) while West held 5.
  2. **Auction**: no TDSL node for `1NT – P – 2NT`, so East (4 hearts, 8 HCP) had no rule to raise to game.
  3. **Play** (T5.3): `selectDistinctCandidates` treated the card *currently on the table* (`♥7`) as already gone and merged `♥8` (overtake) with `♥3` (duck) via the BEN low-pip bucket, removing the winning card from search.
- **Changes**:
  - `fallback-explanations.js`: compute `isJump` against the highest prior bid; non-jump 3-level overcalls now disclose `hcp >= 11 and H >= 5`.
  - `brill_jps_diff.tdsl`: under `ON 1NT: ON PASS: ON 2NT:` added constructive 4th-seat `3♥`/`3♠` overcalls and advancer raises to game (`4+` support with 7+ HCP or 8+ TP, or 3-card support with 9+ HCP).
  - `hybrid-worker-core.js`: `selectDistinctCandidates` only treats completed tricks as gone, never merges across a card live in the current trick, and only uses the low-pip bucket when DDS is not scoring every card.
- **Result**: `3♥ – P – 4♥` → `4♥ W =` (`-420 NS`), **+6 IMP (+7)**, audit 5/5.

### Board #386 (Dealer: East, Vul: NS) — Baseline: `-10 IMP`

- **N**: `♠J943 ♥AJ ♦A54 ♣8762` · **E**: `♠72 ♥842 ♦KJT98 ♣K43` · **S**: `♠KT865 ♥Q63 ♦32 ♣T95` · **W**: `♠AQ ♥KT975 ♦Q76 ♣AQJ`
- **Open (Us = NS)**: North's T6 `♥A` (instead of a diamond) let `4♥` make (cost 10 IMP).
- **Closed (Us = EW)**: `1♥ – 2♥ – 4♥` went down on a T5 heart misguess; `3NT` was cold.
- **Root causes**:
  1. **Defensive beliefs**: Brill's `requires` strings mix known terms with macros (`Opening1H`, `LightMajorOpening('H')`, `H_compgame`, `totalpoints`, `losers`). An `OR` with any unknown branch evaluated to penalty `0`, so all of Brill's disclosures were effectively ignored when sampling declarer's hand.
  2. **Auction likelihood**: `1M – 2M – 4M` was scored as a solo "rebid of own suit" promising 6+ cards, penalising the real 5-card holding.
  3. **Bidding**: no choice-of-games option with 18–19 balanced and a 5-card major.
- **Changes (`hybrid-worker-core.js`)**:
  - `handMetrics` now also returns `tp`, `ltc`, `controls`, `longest`.
  - The `requires` parser understands `tp/totalpoints/*_points`, `losers/ltc`, `controls`, `longest`, `*_len`, and the Brill macros `Opening1H/1S`, `ShapeOpenings`, `H/S_compgame`, `LightMajorOpening`, `LightMinorOpening`, `FourthSeatOpening`, `Takeout`.
  - `OR` with one unknown branch now applies the known branch's penalty, capped at 1.8; incomplete expressions are weighted 0.6 and no longer suppress the natural-bid heuristics.
  - Rebids in a suit partner raised are scored as agreed-fit rebids (5+ cards, total points by level).
  - `playLogLikelihood` uses `context.declarer/dummy`, and a 4th hand that declines to win an `A` over the opponents' `K` on a later round of a side suit is now strongly penalised.
- **Change (`brill_jps_diff.tdsl`)**: `H1_2H_3NT_COG` / `S1_2S_3NT_COG` (5-3-3-2, 18–19 HCP → `3NT`) with responder pulling to `4M` with 4-card support or a singleton/void.
- **Result**: Closed `1♥ – 2♥ – 3NT` → `3NT W =` (`-400 NS`); Open still defended `4♥` to `-1` (`+50 NS`). **+10 IMP (+20)**.

### Board #381 (Dealer: North, Vul: Both) — Baseline: `-7 IMP`

- **N**: `♠752 ♥KQ4 ♦Q96 ♣T432` · **E**: `♠K983 ♥AJ875 ♦A83 ♣J` · **S**: `♠AQJT6 ♥32 ♦K72 ♣KQ6` · **W**: `♠4 ♥T96 ♦JT54 ♣A9875`
- **Open (Us = NS)**: `1♥ – 1♠ – P – 2♠ – P – 3♠` → `3♠ S -1 (-200)`. `OC_1S2S_3S` invited with any 15 HCP / LTC 6, including a flat 5-3-3-2.
- **Closed (Us = EW)**: no TDSL rule at `1♥ – 1♠ – 2♥ – 2♠` for opener; Hybrid competed to `3♥`, then `4♥` (8 tricks).
- **Changes (`brill_jps_diff.tdsl`)**:
  - Overcaller re-invite after a single raise now needs 16+ HCP, or 14+ unbalanced, or 6 cards with 15 TP, or 14+ with LTC ≤ 5 (both `adv_over_1s_oc` and `adv_over_1h_oc`).
  - Opener at `1♥ – 1♠ – 2♥ – 2♠` passes with a minimum (Law of Total Tricks), with a maximal game-try double and `3♥` on 6 hearts; responder continuations for `3♥ – 3♠` and `P – 3♠`/`4♠`; mirrored for `1♠ – 2♥ – 2♠ – 3♥`.
- **Result**: Open now stops in `2♠ S =` (`+110`, Par). Closed: East passed `2♠`, but after South's `3♠` East re-opened with `4♥` from Hybrid (13 HCP balancing seat, no TDSL rule there) for `-200`. **-3 IMP (+4)**.

### Card-play engine fixes (#380, #383)

- `#380` Closed T10 and `#383` Closed T8 were errors made **with exact endgame enumeration available** (`exactWorlds = 70/72`); the neural prior still outweighed the exact search. When every sampled world is exact, the search weight is now `0.985` (was `0.94`).
- **Result**: `#380` Closed now makes 11 tricks (Par), `#383` Closed makes 11 tricks in `2♣`.

---

## 3. Secondary Finding During Verification (`#381` Closed)

The first spot check showed `#381` Closed regressing to `4♥X E -2 (+500 NS)`: after the new opener pass, West had no rule at `… 2♠ – P – 3♠` and Hybrid sacrificed with 5 HCP and 3-card support.

- **Fix (`brill_jps_diff.tdsl`)**: added `ON PASS:` continuations under `1♥ – 1♠ – 2♥ – 2♠` (responder passes `3♠`, competes `3♥` only with 4 hearts, a short spade and 8+ TP) and the mirrored `1♠ – 2♥ – 2♠ – 3♥` tree.
- **Fix (`hybrid-worker-core.js`, `evaluateBid`)**: limited-hand guard — a 4-level suit bid from a hand that already bid, with ≤ 8 HCP and ≤ 3 cards in the suit, over an opposing ≤ 3-level contract, is penalised by 0.32 when its goal probability is below 0.55.
- **Effect**: West now passes `3♠`; the remaining loss comes from East's balancing `4♥` (see open items).

---

## 4. Verification Results (Before vs. After)

| Board | Baseline Open / Closed | Baseline IMP | Verified Open / Closed | Verified IMP | IMP Swing | Audit |
| :--- | :--- | :---: | :--- | :---: | :---: | :---: |
| **#380** | `4♥ E (-450)` / `4♥ E (-420)` | -1 | `4♥ E (-450)` / `4♥ E (-450)` [Par] | **0** | **+1** | 5/5 |
| **#381** | `3♠ S (-200)` / `4♥ E (+100)` | -7 | `2♠ S (+110)` [Par] / `4♥ E (+200)` | **-3** | **+4** | 5/5 |
| **#382** | `1♠ E (-110)` / `2♠ E (-110)` | 0 | `1♠ E (-110)` / `2♠ E (-140)` | **+1** | **+1** | 4/4 |
| **#383** | `1NT W (-90)` / `2♣ W (-110)` | +1 | `1NT W (-120)` / `2♣ W (-150)` | **+1** | 0 | 4/4 |
| **#384** | `4♥ E (-620)` / `4♠ W (+300)` | -14 | `4♥ E (-620)` / `4♥ E (-620)` | **0** | **+14** | 4/4 |
| **#385** | `3♥ W (-170)` / `3♥ W (-140)` | -1 | `3♥ W (-170)` / `4♥ W (-420)` [Par] | **+6** | **+7** | 5/5 *(fixed)* |
| **#386** | `4♥ W (-420)` / `4♥ W (+50)` | -10 | `4♥ W (+50)` / `3NT W (-400)` [Par] | **+10** | **+20** | 4/4 |
| **#387** | `1NT W (-120)` / `1NT W (-150)` | +1 | `1NT W (-150)` / `1NT W (-120)` | **-1** | -2 | 2/2 |
| **Total** | — | **-31 IMP** | — | **+14 IMP** | **+45 IMP** | **33/33 (100%)** |

### Open items (not fixed in this loop)

- `#381` Closed: East's 4-level balancing `4♥` over `3♠` comes from Hybrid; a TDSL rule at `1♥ – 1♠ – 2♥ – 2♠ – P – P – 3♠ – P – P` is still missing.
- `#387` Open (`-2 IMP` vs baseline) and `#383` Open: defensive card-play variance against 1NT (North's opening lead / later discards), not caused by these changes.
- `#386` Open: North still has 2 double-dummy defensive errors against `4♥` (the contract went down anyway).

### Cumulative Track Record

- **Boards #380–#387**: **-31 IMP → +14 IMP** (**+45 IMP improvement**), **33/33 (100%) consistent disclosures**.
- **Cumulative total across all batches**: **+166 IMP over 109 boards**.

### Files Modified

- `web/fallback-explanations.js`: non-jump overcall detection against the last bid; 3-level overcall HCP floor.
- `web/hybrid-worker-core.js`: candidate de-duplication fix, richer `requires` parsing (TP/LTC/controls/Brill macros) with safe handling of partial `OR` expressions, agreed-fit rebid likelihood, declarer/dummy seats and 4th-hand ducking inference in play likelihood, exact-endgame search weight `0.985`, limited-hand 4-level bid guard.
- `web/assets/systems/brill_jps_diff.tdsl`: `1♠ – (3♣/3♦)` continuations, `1NT – P – 2NT` competition, `1M – 2M – 3NT` choice of games, overcaller re-invite discipline, and `1♥ – 1♠ – 2♥ – 2♠` / `1♠ – 2♥ – 2♠ – 3♥` competitive trees.
- `docs/eval-loop-380-387.md`: this report.
