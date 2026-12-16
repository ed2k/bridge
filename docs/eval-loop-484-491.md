# 8-Board Evaluation Loop Report: Boards #484–#491

**Opponent**: Brill Seat Robot API (`https://brillservice.aalborgdata.dk`)  
**Engine Under Test**: Local TDSL (`brill_jps_diff.tdsl`) + BEN Neural + Hybrid DDS/PIMC + SuitC WASM (`hybrid-worker-core.js`)  
**Format**: 8 duplicate IMP boards (`#484–#491`, Open Room = Us NS vs Brill EW; Closed Room = Us EW vs Brill NS).

---

## 1. Executive Summary

| Metric | Baseline (`#484–#491`) | Verified (`#484–#491`) | Delta |
| :--- | :---: | :---: | :---: |
| **Boards `#484–#487`** | `-27 IMP` | **`-3 IMP`** | **`+24 IMP`** |
| **Boards `#488–#491`** | `+6 IMP` | **`+9 IMP`** | **`+3 IMP`** |
| **8-Board Total IMP** | `-21 IMP` | **`+6 IMP`** (`+0.75 IMP/bd`) | **`+27 IMP`** |
| **Disclosure Audit Consistency** | `39/40` (`97.5%`) | **`39/39` (`100.0%`)** | **`+2.5%` (100% Restored)** |
| **SuitC WASM Solves** | `255` | **`229`** | Active |

**Updated Cumulative Track Record**: **`+360 IMP over 213 boards (+1.69 IMP/board)`** (up from `+354 IMP over 205 boards`, `+1.73 IMP/board`).

---

## 2. Baseline Results (`#484–#491`)

| Board | Dealer / Vul | Open (Us = NS) | Closed (Us = EW) | Par (NS) | Baseline IMP | Audit | Diagnosis |
| :---: | :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **#484** | W / Both | `4♥ S` (12t, +680) | `4♥ S` (12t, +680) | `6♥ N (+1430 NS)` | `0` | 6/6 | Flat push |
| **#485** | N / NS | `5♣X N` (7t, -1100) | `2♥ E` (7t, +50) | `2♥ W (-110 NS)` | **-15** | 5/5 | **Missing `ON 2H/3H` & passout rules in `1♣ – (1♥) – 1♠`**: After `N:1♣ – E:1♥ – S:1♠ – W:2♥`, minimum balanced North (`Q2.AQ54.J62.AT76`, 13 HCP) fell out of TDSL to a neural `3NT` → South `5♣X -4` (`-1100`), whereas passing `2♥` matched Closed Room (`2♥ E`). |
| **#486** | E / EW | `2♠ N` (7t, -50) | `1NT W` (8t, -120) | `2NT E (-120 NS)` | `+2` | 2/2 | Clean `+2 IMP` part-score compete |
| **#487** | S / Both | `4♠ E` (11t, -650) | `5♦ E` (8t, +300) | `4♠ E (-620 NS)` | **-14** | 5/5 | **Missing WJO `ON 2S` & `adv_wjo_2h -> ON 3H` passout rules**: After `W:1♣ – N:2♥ – E:P – S:3♥`, West (`18 HCP`) and East (`KJT983..J865.832`, 6♠ + ♥ void) fell out of TDSL, causing East to balance `4♦` on 4 cards instead of `3♠` → `5♦ -3` (`+300`) instead of cold `4♠ E`. |
| **#488** | W / None | `6♠ W` (10t, +100) | `4♠ W` (11t, -450) | `6♠ E (-980 NS)` | `+11` | 5/5 | Strong `+11 IMP` discipline stopping in `4♠` while Brill overbid `6♠` down |
| **#489** | N / EW | `2♠ S` (6t, -100) | `3♥ W` (8t, +100) | `3♣X N (-100 NS)` | **-5** | 5/5 | **Missing `ON PASS -> ON 2S` passout rule in `adv_over_2h_oc`**: After `S:1♠ – W:2♥ – N:P – E:P – S:2♠`, West (`AJ96.AK632.J53.2`, 4♠ behind declarer, 5♥) fell out of TDSL to a unilateral `3♥ -1` instead of defending `2♠`. |
| **#490** | E / Both | `4♦ W` (11t, -150) | `2NT E` (9t, -150) | `2NT E (-120 NS)` | `0` | 5/5 | Flat push |
| **#491** | S / None | `6♠ E` (12t, -980) | `6♠ W` (12t, -980) | `7NT E (-1520 NS)` | `0` | **6/7** | **Audit failure (`Closed W:5S`, expected `S >= 5`) + missing `1NT–2♥–2♠–3NT–4♠` RKCB node**: (1) `1NT` transfer `3NT -> 4M` lacked `ON 4M -> ON 4NT: GOTO rkcb_spades/rkcb_hearts`, dropping EW into neural `4NT – 5♠`; (2) `fallback-explanations.js` mislabeled a `5♠` RKCB response after partner's `4NT` as a natural 5-card suit rebid (`S >= 5`). |

---

## 3. Root-Cause Analysis, Plan & Rationale

### Fix 1 — Opener & Passout Continuations After `1m – (1♥) – 1♠ – (2♥/3♥)` (`/web/assets/systems/brill_jps_diff.tdsl`) — **`+11 IMP` swing (`#485`)**
- **Root Cause**: Under both `1♣ -> ON 1H -> ON 1S` and `1♦ -> ON 1H -> ON 1S`, `ON 2H:` and `ON 3H:` were absent (and `1♣ -> ON 1D -> ON 1H/1S -> ON 2D/3D` lacked `PASS` fallbacks), causing minimum balanced openers and weak responders to fall out to wild neural `3♣`/`3NT` overbids.
- **Fix**: Added symmetric `ON 2H:` (with `ON PASS -> ON PASS` responder balancing requiring `6+♠`, `5+` minor with shortness, or `11+ HCP`, else `PASS`, plus opener `PASS` over a passout `3m`) and `ON 3H:` under `1♣/1♦ -> ON 1H -> ON 1S`, plus `PASS` fallbacks under `1♣ -> ON 1D -> ON 1H/1S -> ON 2D/3D`.
- **Impact**: On `#485` Open Room, NS bid identically to Closed Room (`1♣ – 1♥ – 1♠ – 2♥ – P – P – P`, Audit `4/4`) — **`-15 IMP` → `-4 IMP` (`+11 IMP`)**.

### Fix 2 — Weak Jump Overcall `1m – (2♥)` `2♠` Continuations & `adv_wjo_2h -> ON 3H` Passout Balancing (`/web/assets/systems/brill_jps_diff.tdsl`) — **`+13 IMP` swing (`#487`)**
- **Root Cause**: `1♣/1♦ -> ON 2H` lacked `ON 2S` opener continuations and `NODE adv_wjo_2h` lacked `ON 3H` passout handling, causing responder with `6♠` and a heart void to fall out and balance `4♦` on a 4-card minor.
- **Fix**: Added distributional `2♠` and full `ON 2S` (`PASS`/`3H`/`4H`) opener continuations under `1♣/1♦ -> ON 2H`, and added `ON 3H:` under `NODE adv_wjo_2h` so opener passes/doubles cleanly and responder balances `3♠` with `6+♠` and heart shortness, raising to `4♠` with fit and extras.
- **Impact**: On `#487` Closed Room, EW bid `1♣ – (2♥) – P – (3♥) – P – (P) – 3♠ – (P) – 4♠` (making `4♠ E`, Audit `5/5`) — **`-14 IMP` → `-1 IMP` (`+13 IMP`)**.

### Fix 3 — Disciplined Passout Over Opener's `2♠` Rebid in `NODE adv_over_2h_oc` (`/web/assets/systems/brill_jps_diff.tdsl`) — **`+3 IMP` swing (`#489`)**
- **Root Cause**: `NODE adv_over_2h_oc` lacked `RULE ADV_2H_PASS` and `ON PASS -> ON 2S`, causing a 5-card `2♥` overcaller holding 4 spades behind declarer to fall out and bid `3♥ -1`.
- **Fix**: Added `ADV_2H_PASS` and `ON PASS -> ON 2S` competing only with `7+♥` (or strong `6+♥` with `♠<=1`) or takeout shape with short spades, passing otherwise.
- **Impact**: On `#489` Closed Room, West cleanly passed `2♠ S` (`-50`, Audit `4/4`) — **`-5 IMP` → `-2 IMP` (`+3 IMP`)**.

### Fix 4 — `1NT` Transfer `3NT -> 4M` RKCB Routing & Fallback RKCB Response Disclosure (`/web/assets/systems/brill_jps_diff.tdsl`, `/web/fallback-explanations.js`) — **Audit `6/7` → `8/8` (`100%`, `#491`)**
- **Root Cause**: (1) `1NT -> ON 2H/2D -> ON 2S/2H -> ON 3NT -> ON PASS` lacked `ON 4S`/`ON 4H` RKCB continuations, dropping slam-going hands out of TDSL; (2) `explainFallbackBid` lacked recognition for `5♣/5♦/5♥/5♠` RKCB responses after partner's `4NT`, mislabeling `5♠` as a natural 5-card rebid (`S >= 5`).
- **Fix**: Added symmetric `ON 4S -> ON PASS -> 4NT (GOTO rkcb_spades)` and `ON 4H -> ON PASS -> 4NT (GOTO rkcb_hearts)` for prime `15+ HCP / 5+ controls` or `13+ HCP / <=5 LTC / 5+ controls` hands, and added `RKCB_RESP_5X` / `RKCB_5NT_KING_ASK` handling to `fallback-explanations.js`.
- **Impact**: On `#491` Closed Room, EW bid **`1NT – 2♥ – 2♠ – 3NT – 4♠ – 4NT – 5♥ – 6♠`** (12t `-980`, Audit **`8/8`**).

---

## 4. Verified Before / After Comparison (`#484–#491`)

| Board | Baseline IMP | Verified IMP | Delta | Verified Open (Us = NS) | Verified Closed (Us = EW) | Verified Audit |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **#484** | `0` | **`0`** | `0` | `4♥ S` (12t, +680) | `4♥ S` (12t, +680) | **6/6** |
| **#485** | `-15` | **`-4`** | **`+11`** | `2♥ E` (8t, -110) — disciplined pass | `2♥ E` (7t, +50) | **4/4** |
| **#486** | `+2` | **`+2`** | `0` | `2♠ N` (7t, -50) | `1NT W` (8t, -120) | **2/2** |
| **#487** | `-14` | **`-1`** | **`+13`** | `4♠ E` (11t, -650) | `4♠ E` (10t, -620) — `3♠` balance → `4♠` | **5/5** |
| **#488** | `+11` | **`+11`** | `0` | `6♠ W` (11t, +50) | `4♠ W` (11t, -450) | **5/5** |
| **#489** | `-5` | **`-2`** | **`+3`** | `2♠ S` (6t, -100) | `2♠ S` (7t, -50) — disciplined pass | **4/4** |
| **#490** | `0` | **`0`** | `0` | `4♦ W` (11t, -150) | `2NT E` (9t, -150) | **5/5** |
| **#491** | `0` | **`0`** | `0` | `6♠ E` (12t, -980) | `6♠ W` (12t, -980) — `4NT-5♥-6♠` RKCB | **8/8** |
| **Total** | **`-21 IMP`** | **`+6 IMP`** | **`+27 IMP`** | — | — | **`39/39` (100%)** |

### Verified Auctions Summary
- **#484**: Open `W:P N:1D E:P S:1H W:P N:1S E:P S:2H W:P N:4H E:P S:P W:P` | Closed `W:P N:1D E:P S:1H W:P N:2NT E:P S:4H W:P N:P E:P`
- **#485**: Open `N:1C E:1H S:1S W:2H N:P E:P S:P` | Closed `N:1C E:1H S:1S W:2H N:P E:P S:P`
- **#486**: Open `E:P S:P W:1NT N:2S E:P S:P W:P` | Closed `E:P S:P W:1NT N:P E:P S:P`
- **#487**: Open `S:P W:1C N:2H E:2S S:4H W:4S N:P E:P S:P` | Closed `S:P W:1C N:2H E:P S:3H W:P N:P E:3S S:P W:4S N:P E:P S:P`
- **#488**: Open `W:2NT N:P E:3H S:P W:3S N:P E:4C S:P W:4S N:P E:4NT S:P W:5H N:P E:6S S:P W:P N:P` | Closed `W:2NT N:P E:3H S:P W:3S N:P E:3NT S:P W:4S N:P E:P S:P`
- **#489**: Open `N:P E:P S:1S W:P N:1NT E:P S:2S W:P N:P E:P` | Closed `N:P E:P S:1S W:2H N:P E:P S:2S W:P N:P E:P`
- **#490**: Open `E:P S:P W:1D N:P E:1S S:P W:2D N:P E:3D S:P W:4D N:P E:P S:P` | Closed `E:P S:P W:1D N:P E:1S S:P W:2D N:P E:2NT S:P W:P N:P`
- **#491**: Open `S:P W:1NT N:P E:2H S:P W:3C N:P E:4NT S:P W:5H N:P E:6S S:P W:P N:P` | Closed `S:P W:1NT N:P E:2H S:P W:2S N:P E:3NT S:P W:4S N:P E:4NT S:P W:5H N:P E:6S S:P W:P N:P`
