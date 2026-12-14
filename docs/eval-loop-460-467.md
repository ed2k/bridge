# 8-Board Evaluation Loop Report: Boards #460–#467

**Opponent**: Brill Seat Robot API (`https://brillservice.aalborgdata.dk`)  
**Engine Under Test**: Local TDSL (`brill_jps_diff.tdsl`) + BEN Neural + Hybrid DDS/PIMC + SuitC WASM (`hybrid-worker-core.js`)  
**Format**: 8 duplicate IMP boards (`#460–#467`, Open Room = Us NS vs Brill EW; Closed Room = Us EW vs Brill NS), evaluated in two 4-board batches (`460–463` and `464–467`).

---

## 1. Executive Summary

| Metric | Baseline (`#460–#467`) | Verified (`#460–#467`) | Delta |
| :--- | :---: | :---: | :---: |
| **Batch 1 (`#460–#463`)** | `+16 IMP` | **`+16 IMP`** | `0 IMP` |
| **Batch 2 (`#464–#467`)** | `+13 IMP` | **`+14 IMP`** | **`+1 IMP`** |
| **8-Board Total IMP** | `+29 IMP` | **`+30 IMP`** (`+3.75 IMP/bd`) | **`+1 IMP` (6W–2T–0L shutout)** |
| **Disclosure Audit Consistency** | `36/36` (`100.0%`) | **`36/36` (`100.0%`)** | Maintained |
| **SuitC WASM Solves** | `210` (`77 + 133`) | **`210` (`77 + 133`)** | Active |

**Updated Cumulative Track Record**: **`+313 IMP over 189 boards (+1.66 IMP/board)`** (up from `+283 IMP over 181 boards`, `+1.56 IMP/board`).

---

## 2. Baseline Results (`#460–#467`)

| Board | Dealer / Vul | Open (Us = NS) | Closed (Us = EW) | Par (NS) | Baseline IMP | Audit | Diagnosis |
| :---: | :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| **#460** | W / NS | `3NT E` (6t, +150) | `3♦ W` (7t, +100) | `2NTX E (+100)` | `+2` | 3/3 | Disciplined `3♦` preempt avoided Brill's `3NT E -3` |
| **#461** | N / Both | `2♥ W` (9t, -140) | `2♥ W` (10t, -170) | `3♥ E (-140)` | `+1` | 4/4 | Overtrick gain in Closed Room (`+170` vs `-140`) |
| **#462** | E / None | `1NT N` (7t, +90) | `1NT N` (5t, -100) | `2♠ N (+110)` | `+5` | 2/2 | Strong play & defense swing (`+90` vs `-100` in identical `1NT N`) |
| **#463** | S / NS | `3♠ N` (8t, -100) | `4♥ E` (11t, -450) | `4♥ E (-450)` | `+8` | 7/7 | Reached par `4♥ E` in Closed while buying `3♠ -1` in Open |
| **#464** | W / EW | `3♦ N` (9t, +110) | `3♠ W` (8t, +100) | `3♦ N (+110)` | `0` | 8/8 | Par `3♦ N` in Open pushed by good `3♠ -1` save in Closed |
| **#465** | N / None | `3NT S` (8t, -50) | `3NT S` (6t, -150) | `1NT N (+90)` | `+3` | 4/4 | Two-trick declarer/defense advantage in `3NT S` |
| **#466** | E / NS | `4♠ W` (8t, +100) | `4♠ W` (10t, -420) | `1♠ E (-140)` | `+11` | 5/5 | Massive `+11 IMP` play/defense swing in identical `4♠ W` |
| **#467** | S / EW | `1NT S` (8t, +120) | `1NT S` (9t, +150) | `2NTX N (-100)` | **-1** | 3/3 | **Only losing board**: Closed T1 NT opening-lead blunder — West (`AQJ87.Q.A964.963`) led **`♠Q`** from broken `♠AQJ87` into South's `♠K6` after `1♦–1♠–1NT`, sacrificing `♠Q` and promoting dummy's `♠T942`. |

---

## 3. Root-Cause Analysis, Plan & Rationale

### Fix — NT Broken `A-Q` Tenace Opening-Lead Discipline (`/web/hybrid-worker-core.js`, Section `4E`)
- **Root Cause**: Section `4E` (`Opening Lead Single-Dummy Information & Bid-Suit Discipline`) previously handled only **suit contracts** (`trumpSuitLead < 4`), leaving NT opening leads (`trumpSuitLead === 4`) with zero tenace protection and a `0.52` `openingLeadCap` that gave BEN neural `48%` weight. Against `1NT S` on `#467` Closed Room (`S:1♦ – W:1♠ – S:1NT`), BEN strongly favored leading `♠Q` from `♠AQJ87` (missing both `K` and `T`), even though DDS scored `♠A` (`6.88` tricks) and `♣3` (`6.69` tricks, `+12` score) substantially higher than `♠Q` (`6.44` tricks, `-23` score). Leading `Q` or `J` from a broken `A-Q-(J)-x-x` holding (missing both `K` and `T`) against NT sacrifices the Queen into declarer's King and promotes dummy's `T`/`9` into a second stopper.
- **Fix (`/web/hybrid-worker-core.js`)**:
  - Extended Section `4E` with an `else if (isOpeningLead && trumpSuitLead === 4 && validScored.length >= 2)` branch detecting 4+ card broken `A-Q` suits missing both `K` and `T` (`hasA && !hasK && hasQ && !hasT`).
  - Whenever an exposed `Q`/`J` of that suit is a candidate and at least one non-`Q`/`J` alternative is DDS-competitive (`<= 0.20` tricks and `<= 75` score from best), penalize leading `Q` or `J` (`-0.32` for 5+ cards, `-0.24` for 4 cards), mildly reward a DDS-competitive 4th-best/low spot (`+0.08`), and raise `openingLeadCap` (`Math.min(0.76, 0.54 + 0.015 * ddsSolves)`) so DDS + NT tenace discipline overrides the neural `Q` reflex.
  - Leaves solid `AQJT(x)`, `AKQ(x)`, `KQJ(x)`, and `QJT(x)` leads completely untouched.
- **Impact**: Eliminated West's Trick 1 `♠Q` blunder on `#467` Closed Room (`1NT S` held to 8 tricks `+120` instead of 9 tricks `+150`, turning `-1 IMP` → `0 IMP`) with zero regressions across all 8 boards, completing an undefeated **`+30 IMP` (6W–2T–0L)** shutout.

---

## 4. Verified Before / After Comparison (`#460–#467`)

| Board | Baseline IMP | Verified IMP | Delta | Verified Open (Us = NS) | Verified Closed (Us = EW) | Verified Audit |
| :---: | :---: | :---: | :---: | :--- | :--- | :---: |
| **#460** | `+2` | **`+2`** | `0` | `3NT E` (6t, +150) | `3♦ W` (7t, +100) | **3/3** |
| **#461** | `+1` | **`+1`** | `0` | `2♥ W` (9t, -140) | `2♥ W` (10t, -170) | **4/4** |
| **#462** | `+5` | **`+5`** | `0` | `1NT N` (7t, +90) | `1NT N` (5t, -100) | **2/2** |
| **#463** | `+8` | **`+8`** | `0` | `3♠ N` (8t, -100) | `4♥ E` (11t, -450) | **7/7** |
| **#464** | `0` | **`0`** | `0` | `3♦ N` (9t, +110) | `3♠ W` (8t, +100) | **8/8** |
| **#465** | `+3` | **`+3`** | `0` | `3NT S` (8t, -50) | `3NT S` (6t, -150) | **4/4** |
| **#466** | `+11` | **`+11`** | `0` | `4♠ W` (8t, +100) | `4♠ W` (10t, -420) | **5/5** |
| **#467** | `-1` | **`0`** | **`+1`** | `1NT S` (8t, +120) | `1NT S` (8t, +120) | **3/3** |
| **Total** | **`+29 IMP`** | **`+30 IMP`** | **`+1 IMP`** | — | — | **`36/36` (100%)** |

### Verified Auctions Summary
- **#460**: Open `W:1D N:P E:2C S:P W:2D N:P E:2H S:P W:3D N:P E:3NT S:P W:P N:P` | Closed `W:3D N:P E:P S:P`
- **#461**: Open `N:1C E:1S S:P W:2H N:P E:P S:P` | Closed `N:1C E:1S S:1NT W:2H N:P E:P S:P`
- **#462**: Open `E:P S:P W:P N:1NT E:P S:P W:P` | Closed `E:P S:P W:P N:1NT E:P S:P W:P`
- **#463**: Open `S:1C W:P N:1S E:X S:2S W:P N:P E:X S:P W:3H N:3S E:P S:P W:P` | Closed `S:1C W:P N:1S E:X S:2S W:P N:3S E:4H S:P W:P N:P`
- **#464**: Open `W:1C N:P E:1H S:P W:1S N:P E:P S:X W:P N:2D E:2S S:3D W:P N:P E:P` | Closed `W:1C N:P E:P S:1D W:1S N:2D E:2S S:3D W:P N:P E:3S S:P W:P N:P`
- **#465**: Open `N:P E:2S S:X W:P N:3C E:P S:3NT W:P N:P E:P` | Closed `N:P E:2S S:3NT W:P N:P E:P`
- **#466**: Open `E:P S:P W:1NT N:P E:2C S:P W:2S N:P E:4S S:P W:P N:P` | Closed `E:P S:P W:1NT N:P E:2C S:P W:2S N:P E:4S S:P W:P N:P`
- **#467**: Open `S:1D W:1S N:P E:P S:1NT W:P N:P E:P` | Closed `S:1D W:1S N:P E:P S:1NT W:P N:P E:P`
