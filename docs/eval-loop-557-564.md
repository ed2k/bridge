# Evaluation & Improvement Loop: Boards #557–#564

- **Match**: Hybrid Engine (Ours) vs Brill Seat Robot (`https://brillservice.aalborgdata.dk`)
- **Format**: 8-board duplicate IMP match (`#557–#564`; `#556` skipped due to Brill server API timeout)
- **Baseline**: `+28 IMP` (`+3.50 IMP/bd`), Disclosure Audit `38/38` (`100.0%`)
- **Verified Final**: **`+40 IMP` (`+5.00 IMP/bd`)**, Disclosure Audit **`40/40` (`100.0%`)**
- **Net Gain**: **`+12 IMP`** (5 wins, 2 ties, 1 loss of `-4 IMP`)
- **Updated Cumulative Record**: **`+641 IMP` over `285` boards (`+2.25 IMP/board`)**

## Board-by-Board Comparison

| Board | Dealer/Vul | Baseline (Open / Closed) | Base IMP | Final (Open / Closed) | Final IMP | Audit | Par |
| --- | --- | --- | ---: | --- | ---: | :---: | --- |
| #557 | N/Both | 4♥ E 11t / 4♥ E 11t | 0 | 4♥ E 11t / 4♥ E 11t | 0 | 5/5 | 4♥ E (-650) |
| #558 | E/None | 2♥ W 7t / 2♠ E 8t | +4 | 2♥ W 7t / 2♠ E 8t | +4 | 5/5 | 4♦X N (-100) |
| #559 | S/NS | 3NT N 8t / 3NT N 6t | +5 | 3NT N 8t / 3NT N 6t | +5 | 4/4 | 4♠ N (+620) |
| #560 | W/EW | 4♠ N 13t / 4♠ N 13t | 0 | 6♠ N 13t / 4♠ N 13t | **+11** | 9/9 | 7♠ N (+1510) |
| #561 | N/None | 4♥ N 10t / 1NT W 7t | +11 | 4♥ N 10t / 1NT W 7t | +11 | 5/5 | 4♠X E (+300) |
| #562 | E/NS | 2♥ W 8t / 2♥ E 8t | 0 | 2♥ W 8t / 2♥ E 8t | 0 | 4/4 | 3♥X E (+100) |
| #563 | S/EW | 2♣ S 6t / 2♣ S 8t | -5 | 2♣ S 7t / 2♣ S 8t | **-4** | 4/4 | 2♣ N (+90) |
| #564 | W/Both | 6♥ S 13t / 3NT N 11t | +13 | 6♥ S 13t / 3NT N 11t | +13 | 4/4 | 7♥ N (+2210) |
| **Total** | — | — | **+28** | — | **+40** | **40/40 (100%)** | — |

## General Engine Improvements Shipped

1. **Unbiased Posterior Subsampling in Exact Endgame Enumeration (`web/hybrid-worker-core.js`)**:
   - Diagnosed a systemic sampling bug in `sampleWorlds`: when exact endgame enumeration generated > `cap` worlds (e.g., 924 worlds at 6 cards left), `enumerateWorlds` emitted worlds in lexicographical card-index order (clubs first into `seats[0]`) and `scored.sort(...).slice(0, cap)` stably truncated tied `maxLogL` worlds, producing 100%/0% card-placement skew (on `#563` T8, `W_♣J` was sampled `0/72` times instead of `~49%`).
   - Replaced prefix slicing with seeded Fisher-Yates shuffling followed by systematic weighted resampling with multiplicity aggregation so every world's expected weight matches its true Boltzmann posterior without lexicographical bias.
2. **Defensive Trump-Honor Lead & Flat Pass Inferences (`web/hybrid-worker-core.js`)**:
   - Added fresh-suit defensive trump-honor lead inference (`leadSuit === trump`, Tricks 2–6: leading trump `Q` favors `QJ` over `KQ`/bare `Qx`; leading trump `K` favors `KQ`/`AK`).
   - Added `flatNoCallPass` (`passHcpCap = 15`) in `auctionLogLikelihood` for balanced 13–14 HCP hands holding 3 cards in RHO's 1-level opening suit and no 5-card suit to overcall.
   - Result: `#563` eliminated the T11 `♦9->♦K` endgame error (`-5` → `-4 IMP`) and restored unbiased posterior probabilities across all Trick 8–9 exact endgames.
3. **Opener Void + Controls RKCB Slam Try After Negative-Double Jump Raise (`web/assets/systems/brill_minus.tdsl`)**:
   - Added `OP_NEGX3S4S_RKCB` and symmetric `OP_NEGX3H4H_RKCB` (`hcp >= 15, has_void == True, controls >= 5, losing_trick_count <= 5 -> 4NT`, linking to `rkcb_spades` / `rkcb_hearts`) in `NODE resp_negx_3s` and `NODE resp_negx_3h`.
   - Result: `#560` Open cleanly reached `6♠ N` (`13t, +1010`, `9/9` audit) for a **`+11 IMP`** swing.
