# 8-Board Evaluation Loop Report: Boards #532–#539

**Opponent**: Brill Seat Robot API (`https://brillservice.aalborgdata.dk`)  
**Engine Under Test**: Unified Brill minus + Hybrid DDS (`brill_minus.tdsl`, 7,369 rules / 3,842 nodes + `bidding-arbiter.js`) + BEN Neural + Hybrid DDS/PIMC + SuitC WASM (`hybrid-worker-core.js`)  
**Format**: 8 duplicate IMP boards (`#532–#539`, Open Room = Us NS vs Brill EW; Closed Room = Us EW vs Brill NS).

---

## 1. Executive Summary

| Metric | Baseline (`#532–#539`) | Verified (`#532–#539`) | Delta |
| :--- | :---: | :---: | :---: |
| **Boards `#532–#535`** | `+11 IMP` | **`+30 IMP`** | **`+19 IMP`** |
| **Boards `#536–#539`** | `-1 IMP` | **`0 IMP`** | **`+1 IMP`** |
| **8-Board Total IMP** | `+10 IMP` (`+1.25 IMP/bd`) | **`+30 IMP`** (`+3.75 IMP/bd`) | **`+20 IMP`** |
| **Disclosure Audit Consistency** | `34/34` (`100.0%`) | **`36/36` (`100.0%`)** | **100% Clean** |
| **SuitC WASM Solves** | `136` | **`121`** | Active |

**Updated Cumulative Track Record**: **`+553 IMP over 261 boards (+2.12 IMP/board)`** (up from `+523 IMP over 253 boards`, `+2.07 IMP/board`).

---

## 2. Baseline Results (`#532–#539`)

| Board | Dealer / Vul | Open (Us = NS) | Closed (Us = EW) | Par (NS) | Baseline IMP | Audit | Diagnosis |
| :---: | :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **#532** | W / Both | `3♠X W` (7t, +500) | `2NT N` (9t, +150) | `1NT N (+120 NS)` | `+8` | 4/4 | Strong `+8 IMP` swing from South's disciplined penalty double of `3♠` |
| **#533** | N / NS | `2♥ E` (8t, -110) | `2♥ E` (8t, -110) | `1♠ W (-140 NS)` | `0` | 5/5 | Flat push in `2♥` |
| **#534** | E / EW | `4♥ E` (9t, +100) | `4♠ E` (9t, +100) | `4♠ W (-620 NS)` | **`0`** | 4/4 | **Two compounding Michaels leaks (`+12 IMP` missed)**: (1) `ADV_MHS_2S` used `s_is_best_major == True` (`S >= H`), forcing East (`62.J6`, 2-2 majors) to bid `2♠` instead of cheaper `2♥`, wrong-siding/picking `4♠ E` (9 DD tricks) over cold `4♥ E` (10 DD tricks); (2) `auctionLogLikelihood` treated `E:2H` as a natural 5-card/10+ HCP suit and `rolloutAuction` uncapped passed-hand `E` at 16 HCP, causing a phantom `3♥ -> 4♥ -> 6♥` slam jump in DDS arbitration |
| **#535** | S / Both | `3♠X N` (7t, -500) | `4♥ E` (10t, -620) | `4♥ E (-620 NS)` | **`+3`** | 7/7 | **Missing TDSL subtrees (`+7 IMP` missed)**: (1) `adv_tko_vs_1s` lacked `ON 3D:`/`ON 3C:`/`ON 3H:` follow-ups after invitational jumps, so North (`AKQ842.J6.83.AT4`, vul 6-2-2-3 13-count) fell out to a reckless `3♠` (`-500`) instead of passing `3♦`; (2) `bal_vs_1s -> ON X:` lacked `ON 2S:` after `1♠–P–P–X–2♠`, leaving Closed Room `4♥` dependent on fallback |
| **#536** | W / None | `4♥ W` (11t, -450) | `4♥ W` (11t, -450) | `3NT E (-430 NS)` | `0` | 3/3 | Flat push, but exposed missing Texas Transfer (`1NT–4♦->4♥`) recognition in `auctionLogLikelihood` and `tdsl.js` disclosures |
| **#537** | N / EW | `4♠ E` (11t, -650) | `4♠ E` (11t, -650) | `4♠ E (-650 NS)` | `0` | 5/5 | Clean flat push with zero play mistakes |
| **#538** | E / Both | `Pass` (0t, +0) | `Pass` (0t, +0) | `1NT N (+90 NS)` | `0` | 0/0 | Clean pass-out push |
| **#539** | S / None | `3NT E` (11t, -460) | `3NT E` (10t, -430) | `3NT E (-430 NS)` | `-1` | 6/6 | Overtrick `-1 IMP` in `3NT` (verified cleanly held to 10t for `0 IMP`) |

---

## 3. Root-Cause Analysis, Plan & Rationale

### Fix 1 — Cheaper-Suit Equal-Length Preference & Clean Disclosures for Michaels / Unusual 2NT (`/web/assets/systems/brill_minus.tdsl`, `/web/tdsl.js`) — **`+12 IMP` swing (`#534`)**
- **Root Cause**: `ADV_MHS_2S` checked `s_is_best_major == True` (`spade_len >= heart_len`) and `ADV_U2_3D` checked `d_is_best_minor == True` (`diamond_len >= club_len`), causing advancer with equal length (`2-2`, `3-3`) to bid the higher-ranking suit instead of the cheaper suit. Additionally, `inferBrillMeansAndAlert` matched `node.includes("mich")`, erroneously alerting every natural follow-up bid in Michaels nodes as `"Michaels Cuebid (5-5 two-suiter)"`.
- **Fix**: Switched `ADV_MHS_2S` to `h_is_best_major == False` (`spade_len > heart_len`) and `ADV_U2_3D` / `ADV_U2_5D` to `c_is_best_minor == False` (`diamond_len > club_len`), added `6♠–5♥` correction & minor-competition subtrees under `ON 2H:`/`ON 2S:` in `adv_mich_hs_adv`, and narrowed Michaels alerting in `web/tdsl.js` to actual Michaels cuebids (`id.includes("_mich") && !node.includes("mich")`).

### Fix 2 — Michaels/Unusual 2NT Inference, Passed-Hand HCP Cap & Phantom Slam Guard (`/web/hybrid-worker-core.js`) — **Unlocks `#534` `4♥` (`+12 IMP`)**
- **Root Cause**: In `auctionLogLikelihood`, a forced minimum preference to partner's Michaels cuebid (`1♣ – 2♣ – P – 2♥`) fell into the generic new-suit branch, hallucinating `5+` hearts and `10+` HCP in advancer's hand (`expectedTricks = 11.79`). In `rolloutAuction`, `estimatePartnerHcpFromCalls` ignored original opening passes and estimated a passed partner who raised `3♥ -> 4♥` at `16 HCP`, causing `chooseHeuristicBid` to jump to `6♥` (`+1430`) after `3♥` while stopping in `4♥` after `4♥` — fooling the bidding arbiter into downgrading a 3-loser `4♥` to `3♥` (`+7.5 IMP via DDS`).
- **Fix**: Added Michaels cuebid / Unusual 2NT tracking (`sideTwoSuiterSuits`) and forced minimum-preference inference in `auctionLogLikelihood`; capped `estimatePartnerHcpFromCalls` for originally passed hands (`<= 10.5 HCP`) and forced two-suiter preferences (`6.5` / `9.5 HCP`); and required genuine raw HCP slam strength (`combinedHcp >= 31 && hcp >= 15`) before `chooseHeuristicBid` jumps to the 6-level.

### Fix 3 — Takeout-Double Jump-Response & Balancing-Double Rebid Subtrees (`/web/assets/systems/brill_minus.tdsl`) — **`+7 IMP` swing (`#535`)**
- **Root Cause**: `adv_tko_vs_1s` and `adv_tko_vs_1h` lacked `ON 3H:`/`ON 3D:`/`ON 3C:`/`ON 2S:` follow-up trees after invitational jump responses to a takeout double, and `bal_vs_1s -> ON X:` / `bal_vs_1h -> ON X:` lacked `ON 2S:` / `ON 2H:` after opener rebid their major.
- **Fix**: Added symmetric opener & doubler follow-up trees for `3H`/`3D`/`3C` in `adv_tko_vs_1s` and `2S`/`3D`/`3C` in `adv_tko_vs_1h` (passing flat 6-2-2-3 minimum openings rather than competing vul at the 3-level), plus symmetric `ON 2S:` (`bal_vs_1s -> ON X:`) and `ON 2H:` (`bal_vs_1h -> ON X:`) advancer/balancer trees.
- **Impact**: On `#535`, Open Room NS cleanly passed `3♦ W` (`-150`) while Closed Room EW deterministically bid `4♥ E` (`-620`, Audit `7/7`) — **`+3 IMP` → `+10 IMP` (`+7 IMP`)**.

### Fix 4 — Texas Transfer Recognition in `auctionLogLikelihood` & Disclosures (`/web/hybrid-worker-core.js`, `/web/tdsl.js`)
- **Root Cause**: `auctionLogLikelihood` only recognized Jacoby transfers (`2♦`/`2♥` over `1NT`, `3♦`/`3♥` over `2NT`), treating Texas transfers (`1NT/2NT – 4♦ -> 4♥`, `4♥ -> 4♠`) as natural 4-level diamond/heart bids. `inferBrillMeansAndAlert` also omitted `_tex_` Texas Transfer alerts.
- **Fix**: Added `isTexasTransfer` (`6+` cards in `denom + 1`, `hcp >= 7`) and `isTexasCompletion` in `auctionLogLikelihood`, and added Texas Transfer disclosures in `web/tdsl.js`.

---

## 4. Verified Before / After Comparison (`#532–#539`)

| Board | Baseline IMP | Verified IMP | Delta | Verified Open (Us = NS) | Verified Closed (Us = EW) | Verified Audit |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **#532** | `+8` | **`+8`** | `0` | `3♠X W` (7t, +500) | `2NT N` (9t, +150) | **5/5** |
| **#533** | `0` | **`0`** | `0` | `2♥ E` (8t, -110) | `2♥ E` (8t, -110) | **5/5** |
| **#534** | `0` | **`+12`** | **`+12`** | `4♥ E` (9t, +100) | `4♥ E` (10t, -620) — `1♣–2♣–P–2♥–P–4♥` | **5/5** |
| **#535** | `+3` | **`+10`** | **`+7`** | `3♦ W` (11t, -150) — clean pass | `4♥ E` (10t, -620) — TDSL `bal_vs_1s` | **7/7** |
| **#536** | `0` | **`0`** | `0` | `4♥ W` (11t, -450) | `4♥ W` (11t, -450) | **3/3** |
| **#537** | `0` | **`0`** | `0` | `4♠ E` (11t, -650) | `4♠ E` (11t, -650) | **5/5** |
| **#538** | `0` | **`0`** | `0` | `Pass` (0t, +0) | `Pass` (0t, +0) | **0/0** |
| **#539** | `-1` | **`0`** | **`+1`** | `3NT E` (10t, -430) | `3NT E` (10t, -430) | **6/6** |
| **Total** | **`+10 IMP`** | **`+30 IMP`** | **`+20 IMP`** | — | — | **`36/36` (100%)** |

### Verified Auctions Summary
- **#532**: Open `W:P N:P E:P S:1H W:P N:1NT E:2H S:P W:2NT N:P E:3D S:X W:3S N:P E:P S:X W:P N:P E:P` | Closed `W:P N:P E:P S:1H W:P N:1NT E:P S:2NT W:P N:P E:P`
- **#533**: Open `N:1C E:P S:P W:X N:P E:1H S:P W:2H N:P E:P S:P` | Closed `N:1C E:P S:P W:X N:P E:1H S:P W:2H N:P E:P S:P`
- **#534**: Open `E:P S:1C W:2C N:P E:2H S:3C W:4H N:P E:P S:P` | Closed `E:P S:1C W:2C N:P E:2H S:P W:4H N:P E:P S:P`
- **#535**: Open `S:P W:P N:1S E:X S:P W:3D N:P E:P S:P` | Closed `S:P W:P N:1S E:P S:P W:X N:2S E:3H S:3S W:P N:P E:4H S:P W:P N:P`
- **#536**: Open `W:1NT N:P E:4D S:P W:4H N:P E:P S:P` | Closed `W:1NT N:P E:4D S:P W:4H N:P E:P S:P`
- **#537**: Open `N:P E:1S S:P W:1NT N:P E:4S S:P W:P N:P` | Closed `N:P E:1S S:P W:1NT N:X E:4S S:P W:P N:P`
- **#538**: Open `E:P S:P W:P N:P` | Closed `E:P S:P W:P N:P`
- **#539**: Open `S:2H W:P N:P E:3NT S:P W:P N:P` | Closed `S:2H W:P N:P E:X S:P W:3C N:P E:3NT S:P W:P N:P`
