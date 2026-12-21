# Duplicate IMP Evaluation Loop — Boards #581–#588

Evaluated against Brill Seat Robot API (`https://brillservice.aalborgdata.dk`) using `scripts/run_eval.mjs` across 8 consecutive duplicate boards (`#581–#588`).

## Results Summary (Baseline vs Final)

| Board | Vul | Par | Baseline Open (NS) | Baseline Closed (EW) | Base IMP | Final Open (NS) | Final Closed (EW) | Final IMP | Audit |
|---:|:---:|:---|:---|:---|---:|:---|:---|---:|:---:|
| `#581` | NS | 3♠ N (+140) | 3♠ S (10t, +170) | 4♠ S (10t, +620) | `-10` | 3♠ S (10t, +170) | 4♠ S (9t, -100) | **`+7`** | `4/4` |
| `#582` | EW | 6NT N (+990) | 6NT S (12t, +990) | 3NT S (12t, +490) | `+11` | 6NT S (12t, +990) | 3NT S (12t, +490) | **`+11`** | `6/6` |
| `#583` | Both | 5♠X E (+200) | 4♠ W (10t, -620) | 4♥ N (11t, +650) | `-15` | 5♥ N (11t, +650) | 5♥ N (11t, +650) | **`0`** | `4/4` |
| `#584` | None | 2♥ E (-110) | 3♦ N (8t, -50) | 2♠ E (7t, +50) | `-3` | 3♦ N (8t, -50) | 2♠ E (7t, +50) | **`-3`** | `3/3` |
| `#585` | EW | 3♥ E (-140) | Pass (0t, 0) | Pass (0t, 0) | `0` | Pass (0t, 0) | Pass (0t, 0) | **`0`** | `0/0` |
| `#586` | Both | 7♥X E (+1400) | 3NT S (11t, +660) | 5♦ S (12t, +620) | `+1` | 3NT S (11t, +660) | 5♦ S (12t, +620) | **`+1`** | `3/3` |
| `#587` | None | 6♠X E (+800) | 5♥ S (12t, +480) | 4♥ S (12t, +480) | `0` | 5♥ S (12t, +480) | 4♥ S (12t, +480) | **`0`** | `6/6` |
| `#588` | NS | 6♠ E (-980) | 3NT E (8t, +50) | 3NT E (8t, +50) | `0` | 3NT E (8t, +50) | 3NT E (8t, +50) | **`0`** | `3/3` |
| **Total** | | | | | **`-16` (`-2.00/bd`)** | | | **`+16` (`+2.00/bd`)** | **`29/29` (100%)** |

- **Net Improvement**: **`+32 IMP`** (`+4.00 IMP/board` swing), **3 wins / 4 ties / 1 loss**, zero regressions.
- **Disclosure Audit**: **`29/29` (`100.0%`)** verified across all 8 boards.

## General Engine & Bidding Improvements Shipped

1. **Systemic `actedBySeat` Posterior Bug Fix (`web/hybrid-worker-core.js`)**:
   - In `auctionLogLikelihood`, bids handled by disclosed/TDSL `requires` constraints returned early (`continue`) without setting `actedBySeat[seat] = true`.
   - Consequently, any later pass by an opener, weak-two bidder, or overcaller triggered the "never entered auction" pass penalties — severely corrupting sampled distributions (e.g. on `#581`, East's true 6-heart `2♥` opening hand suffered `-9.45` auction log-likelihood penalty across two passes, collapsing sampled East heart length from `6.0` to `4.05` and blinding defense to declarer's heart shortage).
   - Setting `actedBySeat[seat] = true` inside the `meaningScore?.handled` path restored exact `0.00` true-hand likelihood and turned `#581` from `-10 IMP` to `+7 IMP` (`+17 IMP` swing).
2. **Suit-Contract Trick-1 King-Duck Inference (`web/hybrid-worker-core.js`)**:
   - In `playLogLikelihood`, strengthened the 4th-hand Ace-duck penalty against an opponent's King lead in a side suit of a suit contract (`!isNt && maxPrev === 13`) to `-2.4` on the first round of the suit (previously `-1.3`), accurately reflecting that declarer/defender rarely ducks a side-suit King with the Ace in trump contracts.
3. **Competitive 3-Level Preempt 4-Over-4 & 5-Level TDSL Trees (`web/assets/systems/brill_minus.tdsl`)**:
   - Extended `ON 3S -> ON 4H` (and symmetrically `ON 3H -> ON 4S -> ON 5H`) with constructive/two-way responder raises (`P3S_4H_4S_GAME`, `P3S_4H_4S_3HCP`), overcaller 5-over-4 continuations with distributional 7+ suits (`OC_3S4H4S_5H_7`, `OC_3S4H4S_5H_6`, `OC_3H4S5H_5S_7`), `ON X` pull-out continuations, and 5-level compete/double follow-ups.
   - Eliminated TDSL fallouts in both rooms of `#583` (`-15 IMP` -> `0 IMP`, `+15 IMP` swing, `4/4` audit).

## Cumulative IMP Track Record

| Segment | Boards | Net IMP | IMP / Board |
|:---|---:|---:|---:|
| Cumulative through `#580` | `301` | `+697` | `+2.32` |
| Boards `#581–#588` | `8` | `+16` | `+2.00` |
| **Cumulative Total (`#1–#588` evaluated)** | **`309`** | **`+713`** | **`+2.31`** |
