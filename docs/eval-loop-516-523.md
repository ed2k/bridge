# 8-Board Evaluation Loop Report: Boards #516–#523

**Opponent**: Brill Seat Robot API (`https://brillservice.aalborgdata.dk`)  
**Engine Under Test**: Local TDSL (`brill_minus.tdsl`, 6,598 rules / 3,203 nodes) + BEN Neural + Hybrid DDS/PIMC + SuitC WASM (`hybrid-worker-core.js`)  
**Format**: 8 duplicate IMP boards (`#516–#523`, Open Room = Us NS vs Brill EW; Closed Room = Us EW vs Brill NS).

---

## 1. Executive Summary

| Metric | Baseline (`#516–#523`) | Verified (`#516–#523`) | Delta |
| :--- | :---: | :---: | :---: |
| **Boards `#516–#519`** | `+3 IMP` | **`-1 IMP`** | `-4 IMP` (removed illegal 3-card `2♣`) |
| **Boards `#520–#523`** | `+15 IMP` | **`+25 IMP`** | **`+10 IMP`** |
| **8-Board Total IMP** | `+18 IMP` (`+2.25 IMP/bd`) | **`+24 IMP`** (`+3.00 IMP/bd`) | **`+6 IMP`** |
| **Disclosure Audit Consistency** | `33/34` (`97.1%`) | **`36/36` (`100.0%`)** | **`+2.9%` (100% Clean)** |
| **SuitC WASM Solves** | `207` | **`202`** | Active |

**Updated Cumulative Track Record**: **`+501 IMP over 245 boards (+2.04 IMP/board)`** (up from `+477 IMP over 237 boards`, `+2.01 IMP/board`).

---

## 2. Baseline Results (`#516–#523`)

| Board | Dealer / Vul | Open (Us = NS) | Closed (Us = EW) | Par (NS) | Baseline IMP | Audit | Diagnosis |
| :---: | :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **#516** | W / Both | `2NT N` (8t, +120) | `3♦ S` (9t, +110) | `2♦ N (+130 NS)` | `0` | 4/4 | Minor partscore comparison; verified run reached `3♦ S` making 10 tricks (`+130`, `+1 IMP`) |
| **#517** | N / NS | `2♠ N` (6t, -200) | `2♥ E` (10t, -170) | `1♥ E (-140 NS)` | `-1` | 3/3 | Normal `-1 IMP` transfer partscore vs opponent `2♥` overcall |
| **#518** | E / EW | `4♠ N` (11t, +450) | `4♠ N` (12t, +480) | `4♠ N (+420 NS)` | `-1` | 3/3 | Overtrick `-1 IMP` in flat `4♠` game |
| **#519** | S / Both | `2♣ S` (8t, +90) | `1NT E` (8t, -120) | `1♠ E (-140 NS)` | `+5` | **3/4** | **Disclosure Audit failure (`Open S:2C`, `C=3`, expected `>= 4`)**: After `1♦ – (1♥) – P – (P) – 1NT`, `adv_over_1h_oc` had no `ON PASS -> ON 1NT:` reopening rules, so South (`QT3.QJT53.72.KJ6`) fell out to neural `2♣` on a 3-card suit |
| **#520** | W / None | `1NT S` (8t, +120) | `3NT N` (8t, -50) | `1♥ N (+140 NS)` | `+5` | 5/5 | Disciplined stop in `1NT S` (`+120`) while Brill overbid to `3NT -1` |
| **#521** | N / EW | `3♦ E` (11t, -150) | `3NT E` (10t, -630) | `3NT E (-630 NS)` | `+10` | 4/4 | Strong `+10 IMP` swing: competitive `2♣` kept Brill in `3♦` while our EW bid and made `3NT` |
| **#522** | E / Both | `3NT N` (10t, +630) | `3NT N` (10t, +630) | `4♥ N (+620 NS)` | `0` | 5/5 | Flat push in `3NT +1` |
| **#523** | S / None | `3NT W` (11t, -460) | `3NT W` (11t, -460) | `6♣ E (-920 NS)` | `0` | 6/6 | **Missed cold `6♣` slam (`+10 IMP` opportunity)**: After `1♣ – 1♥ – 1NT`, East (`8.A532.A73.AQJ82`, 15 HCP, 5 clubs, singleton `♠8`, 6 controls, 6 LTC) settled for `3NT` because `r3_op_1nt_c1h` lacked a minor-suit slam try (`4♣`) + cuebid + RKCB continuation |

---

## 3. Root-Cause Analysis, Plan & Rationale

### Fix 1 — Overcaller Reopening Discipline After `1x – (1M) – P – (P) – 1NT` (`/web/assets/systems/brill_minus.tdsl`) — **Audit `100%` (`#519`)**
- **Root Cause**: Neither `NODE adv_over_1h_oc` nor `NODE adv_over_1s_oc` defined an `ON PASS -> ON 1NT:` subtree. When opener rebid `1NT` after partner passed the `1♥`/`1♠` overcall, the overcaller fell out of TDSL to neural bids that violated the disclosed `>= 4` suit length guarantee (bidding `2♣` on `KJ6`).
- **Fix**: Added symmetric `ON PASS -> ON 1NT:` reopening rules to both `adv_over_1h_oc` and `adv_over_1s_oc`: overcaller only rebids with a genuine 6-card major or a 5-card side suit (`hcp >= 11`), otherwise `PASS`.
- **Impact**: On `#519` Open Room, South cleanly passed `1NT E` (`1♦ – (1♥) – P – (P) – 1NT – P`, `0 IMP`) with **`3/3` (100%)** disclosure audit, removing the accidental `+5 IMP` from an illegally disclosed 3-card `2♣`.

### Fix 2 — Minor-Suit Slam Try (`4m`), Cuebid & RKCB After `1m – 1M – 1NT` (`/web/assets/systems/brill_minus.tdsl`) — **`+10 IMP` swing (`#523`)**
- **Root Cause**: All four `r3_op_1nt_*` nodes (`1♣–1♥–1NT`, `1♣–1♠–1NT`, `1♦–1♥–1NT`, `1♦–1♠–1NT`) went straight to `3NT` on balanced/semi-balanced `14–16 HCP` hands even with 5+ support for opener's minor, prime controls, and side-suit shortness.
- **Fix**: Added symmetric `4♣` (in `r3_op_1nt_c1h`, `r3_op_1nt_c1s`) and `4♦` (in `r3_op_1nt_d1h`, `r3_op_1nt_d1s`) slam tries (`5+` opened minor, `hcp >= 14, controls >= 6, losing_trick_count <= 6` with singleton/void, or `hcp >= 16, controls >= 6, ltc <= 5`), opener cuebid cooperation (`4+` minor, `hcp >= 13, controls >= 3` → cheapest A/K cuebid, else `5m` signoff), and responder `4NT -> GOTO rkcb_clubs` / `rkcb_diamonds`.
- **Impact**: On `#523` Closed Room, EW bid **`1♣ – 1♥ – 1NT – 4♣ – 4♦ – 4NT – 5♣ – 6♣`** (making 12 tricks `-920` vs Brill's `3NT -460`, Audit `8/8`) — **`0 IMP` → `+10 IMP` (`+10 IMP`)**.

---

## 4. Verified Before / After Comparison (`#516–#523`)

| Board | Baseline IMP | Verified IMP | Delta | Verified Open (Us = NS) | Verified Closed (Us = EW) | Verified Audit |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **#516** | `0` | **`+1`** | **`+1`** | `3♦ S` (10t, +130) | `3♦ S` (9t, +110) | **5/5** |
| **#517** | `-1` | **`-1`** | `0` | `2♠ N` (6t, -200) | `2♥ E` (10t, -170) | **3/3** |
| **#518** | `-1` | **`-1`** | `0` | `4♠ N` (11t, +450) | `4♠ N` (12t, +480) | **3/3** |
| **#519** | `+5` | **`0`** | `-5` | `1NT E` (8t, -120) — `1♦-(1♥)-P-P-1NT-P` | `1NT E` (8t, -120) | **3/3** |
| **#520** | `+5` | **`+5`** | `0` | `1NT S` (8t, +120) | `3NT N` (8t, -50) | **5/5** |
| **#521** | `+10` | **`+10`** | `0` | `3♦ E` (11t, -150) | `3NT E` (10t, -630) | **4/4** |
| **#522** | `0` | **`0`** | `0` | `3NT N` (10t, +630) | `3NT N` (10t, +630) | **5/5** |
| **#523** | `0` | **`+10`** | **`+10`** | `3NT W` (11t, -460) | `6♣ W` (12t, -920) — `1♣-1♥-1NT-4♣-4♦-4NT-5♣-6♣` | **8/8** |
| **Total** | **`+18 IMP`** | **`+24 IMP`** | **`+6 IMP`** | — | — | **`36/36` (100%)** |

### Verified Auctions Summary
- **#516**: Open `W:P N:P E:P S:1D W:X N:1S E:P S:2H W:P N:3D E:P S:P W:P` | Closed `W:P N:P E:P S:1D W:P N:1S E:P S:2H W:P N:2NT E:P S:3D W:P N:P E:P`
- **#517**: Open `N:1NT E:P S:2H W:P N:2S E:P S:P W:P` | Closed `N:1NT E:2H S:P W:P N:P`
- **#518**: Open `E:P S:1C W:P N:4S E:P S:P W:P` | Closed `E:P S:1C W:P N:4S E:P S:P W:P`
- **#519**: Open `S:P W:P N:P E:1D S:1H W:P N:P E:1NT S:P W:P N:P` | Closed `S:P W:P N:P E:1D S:1H W:P N:P E:1NT S:P W:P N:P`
- **#520**: Open `W:P N:1D E:P S:1H W:P N:1S E:P S:1NT W:P N:P E:P` | Closed `W:P N:1D E:P S:1H W:P N:1S E:P S:3D W:P N:3NT E:P S:P W:P`
- **#521**: Open `N:P E:1D S:2C W:3D N:P E:P S:P` | Closed `N:P E:1D S:X W:2D N:P E:3NT S:P W:P N:P`
- **#522**: Open `E:P S:P W:P N:1NT E:P S:2D W:P N:2H E:P S:2NT W:P N:3NT E:P S:P W:P` | Closed `E:P S:P W:P N:1NT E:P S:2D W:P N:2H E:P S:2NT W:P N:3NT E:P S:P W:P`
- **#523**: Open `S:P W:1C N:P E:1H S:P W:1NT N:2D E:3NT S:P W:P N:P` | Closed `S:P W:1C N:P E:1H S:P W:1NT N:P E:4C S:P W:4D N:P E:4NT S:P W:5C N:P E:6C S:P W:P N:P`
