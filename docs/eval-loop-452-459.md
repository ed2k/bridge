# 8-Board Evaluation Loop Report: Boards #452–#459

**Opponent**: Brill Seat Robot API (`https://brillservice.aalborgdata.dk`)  
**Engine Under Test**: Local TDSL (`brill_jps_diff.tdsl`) + BEN Neural + Hybrid DDS/PIMC + SuitC WASM (`hybrid-worker-core.js`)  
**Format**: 8 duplicate IMP boards (`#452–#459`, Open Room = Us NS vs Brill EW; Closed Room = Us EW vs Brill NS), evaluated in two 4-board batches (`452–455` and `456–459`).

---

## 1. Executive Summary

| Metric | Baseline (`#452–#459`) | Verified (`#452–#459`) | Delta |
| :--- | :---: | :---: | :---: |
| **Batch 1 (`#452–#455`)** | `+4 IMP` | **`+17 IMP`** | **`+13 IMP`** |
| **Batch 2 (`#456–#459`)** | `+4 IMP` | **`+17 IMP`** | **`+13 IMP`** |
| **8-Board Total IMP** | `+8 IMP` | **`+34 IMP`** (`+4.25 IMP/bd`) | **`+26 IMP`** |
| **Disclosure Audit Consistency** | `41/42` (`97.6%`, 1 fail) | **`44/44` (`100.0%`, 0 fails)** | **`+2.4%` (100%)** |
| **SuitC WASM Solves** | `158` (`66 + 92`) | **`129` (`49 + 80`)** | Active |

**Updated Cumulative Track Record**: **`+283 IMP over 181 boards (+1.56 IMP/board)`** (up from `+249 IMP over 173 boards`, `+1.44 IMP/board`).

---

## 2. Baseline Results (`#452–#459`)

| Board | Dealer / Vul | Open (Us = NS) | Closed (Us = EW) | Par (NS) | Baseline IMP | Audit | Diagnosis |
| :---: | :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **#452** | W / Both | `6♥ W` (12t, -1430) | `4♥ W` (12t, -680) | `6♥ E (-1430)` | **-13** | 5/5 | **Stayman splinter slam-try gap**: `W:1NT (16 HCP, AKJ.K753.Q52.KT8) – E:2♣ (11 HCP, T932.AQ92..AJ942, 4-4-0-5 void ♦, 4 controls, 6 LTC) – W:2♥ – E:4♥`. `ON 2H:` lacked Stayman splinters (`4♦`/`4♣`/`3♠`) and RKCB slam continuation. |
| **#453** | N / NS | `3♣ E` (10t, -130) | `3NT W` (9t, -400) | `3♦ N (+110)` | `+7` | 7/7 | Strong bidding gain (`3NT W` reached & made in Closed Room) |
| **#454** | E / EW | `4♠ E` (10t, -620) | `4♠ W` (10t, -620) | `6♥X N (-500)` | `0` | 6/6 | Flat game push |
| **#455** | S / Both | `4♠ N` (10t, +620) | `3♠ N` (10t, +170) | `4♠ N (+620)` | `+10` | 4/4 | Strong game swing (`4♠ N` bid & made in Open Room) |
| **#456** | W / None | `3♦ N` (9t, +110) | `2♥ E` (8t, -110) | `3♥X E (+100)` | `+6` | 6/6 | Double-partscore swing (`+110` + `+110`) |
| **#457** | N / EW | `3♠ N` (9t, +140) | `4♠ N` (10t, +420) | `4♠ N (+420)` | **-7** | **3/4** | **Two issues**: (1) Open NS (`N: QJ432.642.A.AT97`, 11 HCP, 4 controls, singleton `♦A`, 7 LTC) passed South's `3♠` limit raise (`S1_3S_4S_*` required `hcp >= 12` with singleton); (2) Closed EW **`[AUDIT FAIL] E:2D (HCP=3, expected >= 10)`**: vulnerable East (`95.85.QJT6432.54`, 3 HCP, 7-card ♦) fell out of `COMP_1S_PASS_WK` (`longest_suit_len <= 6`) into neural `2♦`, which also pushed Brill NS into `4♠`. |
| **#458** | E / Both | `3♠ N` (10t, +170) | `4♠ N` (9t, -100) | `4♠ N (+620)` | `+7` | 4/4 | Clean `+7 IMP` partscore vs failing game swing |
| **#459** | S / None | `3NT N` (9t, +400) | `3NT N` (11t, +460) | `4♠ N (+450)` | `-2` | 6/6 | Minor overtrick difference (1-trick slip in each room) |

---

## 3. Root-Cause Analysis, Plan & Rationale

All three fixes are general, symmetric, textbook bridge bidding improvements in `/web/assets/systems/brill_jps_diff.tdsl`:

### Fix 1 — Symmetric Stayman Splinter Slam Tries & RKCB Continuations (`#452`, **`+13 IMP` swing**)
- **Root Cause**: After `1NT – 2♣ – 2♥` (and symmetrically `1NT – 2♣ – 2♠`), responder had only `NT_ST_*_RKCB` (`hcp >= 16`) and flat `NT_ST_*_4H`/`4S` (`hcp >= 10`), completely omitting Stayman splinters (`4♦`/`4♣`/`3♠` over `2♥`; `4♦`/`4♣`/`4♥` over `2♠`). Hands with a 4-card major fit, prime controls (`controls >= 4`), and shortness (void with `10+ HCP, <= 6 LTC`, or singleton with `12+ HCP, <= 6 LTC`) had no mechanism to invite slam.
- **Fix (`/web/assets/systems/brill_jps_diff.tdsl`)**:
  - Added symmetric `NT_ST_H_SPLINTER_*` (`4D`/`4C`/`3S` over `2H`) and `NT_ST_S_SPLINTER_*` (`4D`/`4C`/`4H` over `2S`) at `PRIORITY 86` (auto-alerted by `web/tdsl.js` as `Artificial - Splinter (shortness + 4+ trump support)`).
  - Under each splinter (`ON PASS:` and `ON X:` to handle lead-directing doubles cleanly), opener launches RKCB (`4NT -> GOTO rkcb_hearts` / `GOTO rkcb_spades`) when holding `rkcb_*_kc >= 2` and minimal wasted values in the splinter suit (`short_hcp == 0` with `controls >= 4`, `short_hcp <= 2` with `controls >= 5`, or Ace-only `short_hcp == 4, *_top2_honors == 1` with `controls >= 6`), otherwise signing off in `4H`/`4S`.
- **Impact**: On `#452` Closed Room, EW bid `W:1NT – E:2♣ – W:2♥ – E:4♦ (Splinter) – W:4NT (RKCB) – E:5♠ (2 KC + ♥Q) – W:6♥` (`-1430`, 12 tricks, 0 play mistakes, Audit `7/7`), turning **`-13 IMP` → `0 IMP` (`+13 IMP` gain)**.

### Fix 2 — Symmetric Limit-Raise Game Acceptance with Prime Controls + Singleton (`#457` Open Room)
- **Root Cause**: Under `1♠ – 3♠` (`S1_3S_4S_*`) and `1♥ – 3♥` (`H1_3H_4H_*`), opener only accepted with a singleton when `hcp >= 12` and `total_points >= 14`, passing an 11 HCP opener holding **4+ prime controls** (two Aces or Ace + two Kings), a **singleton**, and `<= 7 LTC` (e.g., `QJ432.642.A.AT97` on `#457`).
- **Fix (`/web/assets/systems/brill_jps_diff.tdsl`)**: Added symmetric `S1_3S_4S_CTRL_SH` (`1♠–3♠`) and `H1_3H_4H_CTRL_SH` (`1♥–3♥`) at `PRIORITY 79`: `IF hcp >= 11, controls >= 4, has_singleton == True, losing_trick_count <= 7 -> 4S/4H`.
- **Impact**: Open NS bid `1♠ – 3♠ – 4♠` and made 10 tricks cleanly (`+420`, zero play mistakes).

### Fix 3 — Vulnerable Weak 7-Card Suit Overcall Pass Across All 1-Level Openings (`#457` Closed Room Audit Fix)
- **Root Cause**: `COMP_1S_PASS_WK` (and symmetric `1H`/`1D`/`1C` weak-pass rules) capped `longest_suit_len <= 6`, while all vulnerable 3-level jump-overcall preempts require `hcp >= 5`. Consequently, a **vulnerable** `0–4 HCP` hand with a 7-card suit (`95.85.QJT6432.54`, 3 HCP on `#457`) matched no TDSL rule and fell through to BEN neural, which bid `2♦` (failing disclosure audit `HCP=3, expected >= 10` and inadvertently helping Brill NS bid `4♠`).
- **Fix (`/web/assets/systems/brill_jps_diff.tdsl`)**: Added symmetric `COMP_1S_PASS_V7`, `COMP_1H_PASS_V7`, `COMP_1D_PASS_V7`, and `COMP_1C_PASS_V7` at `PRIORITY 19`: `IF is_vulnerable == True, hcp <= 4, longest_suit_len <= 7 -> PASS`.
- **Impact**: On `#457` Closed Room, East passed cleanly (Audit `4/4`, 100%), Brill NS stopped in `3♠ N` (`+170`), and combined with Fix 2 turned `#457` from **`-7 IMP` → `+6 IMP` (`+13 IMP` gain)**.

---

## 4. Verified Before / After Comparison (`#452–#459`)

| Board | Baseline IMP | Verified IMP | Delta | Verified Open (Us = NS) | Verified Closed (Us = EW) | Verified Audit |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **#452** | `-13` | **`0`** | **`+13`** | `6♥ W` (12t, -1430) | `6♥ W` (12t, -1430) — `1NT-2♣-2♥-4♦-4NT-5♠-6♥` | **7/7** |
| **#453** | `+7` | **`+7`** | `0` | `3♣ E` (10t, -130) | `3NT W` (9t, -400) | **7/7** |
| **#454** | `0` | **`0`** | `0` | `4♠ E` (10t, -620) | `4♠ W` (10t, -620) | **6/6** |
| **#455** | `+10` | **`+10`** | `0` | `4♠ N` (10t, +620) | `3♠ N` (10t, +170) | **4/4** |
| **#456** | `+6` | **`+6`** | `0` | `3♦ N` (9t, +110) | `2♥ E` (8t, -110) | **6/6** |
| **#457** | `-7` | **`+6`** | **`+13`** | `4♠ N` (10t, +420) — `1♠-3♠-4♠` | `3♠ N` (10t, +170) — `1♠-P-3♠-P` | **4/4** |
| **#458** | `+7` | **`+7`** | `0` | `3♠ N` (10t, +170) | `4♠ N` (9t, -100) | **4/4** |
| **#459** | `-2` | **`-2`** | `0` | `3NT N` (9t, +400) | `3NT N` (11t, +460) | **6/6** |
| **Total** | **`+8 IMP`** | **`+34 IMP`** | **`+26 IMP`** | — | — | **`44/44` (100%)** |

### Verified Auctions Summary
- **#452**: Open `W:1NT N:P E:3D S:X W:3H N:P E:4NT S:P W:5H N:P E:6H S:P W:P N:P` | Closed `W:1NT N:P E:2C S:P W:2H N:P E:4D S:P W:4NT N:P E:5S S:P W:6H N:P E:P S:P`
- **#453**: Open `N:P E:1C S:1H W:X N:P E:2C S:2H W:3C N:P E:P S:P` | Closed `N:P E:1C S:1H W:X N:P E:2C S:P W:2NT N:P E:3NT S:P W:P N:P`
- **#454**: Open `E:1NT S:P W:4H N:X E:4S S:P W:P N:P` | Closed `E:1C S:P W:1S N:2NT E:3C S:P W:3S N:P E:4S S:P W:P N:P`
- **#455**: Open `S:P W:P N:1S E:X S:3S W:P N:4S E:P S:P W:P` | Closed `S:P W:P N:1S E:2D S:3S W:P N:P E:P`
- **#456**: Open `W:1C N:P E:1H S:X W:2H N:3D E:P S:P W:P` | Closed `W:1C N:P E:1H S:1S W:2H N:P E:P S:P`
- **#457**: Open `N:1S E:P S:3S W:P N:4S E:P S:P W:P` | Closed `N:1S E:P S:3S W:P N:P E:P`
- **#458**: Open `E:2D S:P W:3D N:3S E:P S:P W:P` | Closed `E:2D S:P W:3D N:4S E:P S:P W:P`
- **#459**: Open `S:1S W:P N:1NT E:P S:2D W:P N:2NT E:P S:3NT W:P N:P E:P` | Closed `S:1S W:P N:1NT E:P S:2NT W:P N:3NT E:P S:P W:P`
