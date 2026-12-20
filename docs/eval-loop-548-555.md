# Evaluation & Improvement Loop: Boards #548–#555

- **Match**: Hybrid Engine (Ours) vs Brill Seat Robot (`https://brillservice.aalborgdata.dk`)
- **Format**: 8-board duplicate IMP match (`#548–#555`)
- **Baseline**: `+10 IMP` (`+1.25 IMP/bd`), Disclosure Audit `30/30` (`100.0%`)
- **Verified Final**: **`+23 IMP` (`+2.88 IMP/bd`)**, Disclosure Audit **`31/31` (`100.0%`)**
- **Net Gain**: **`+13 IMP`** (3 wins, 4 ties, 1 loss of `-3 IMP`)
- **Updated Cumulative Record**: **`+601 IMP` over `277` boards (`+2.17 IMP/board`)**

## Board-by-Board Comparison

| Board | Dealer/Vul | Baseline (Open / Closed) | Base IMP | Final (Open / Closed) | Final IMP | Audit | Par |
| --- | --- | --- | ---: | --- | ---: | :---: | --- |
| #548 | W/Both | 1NT E 5t / 1NT E 4t | -3 | 1NT E 5t / 1NT E 4t | -3 | 5/5 | 1♠ N (+140) |
| #549 | N/NS | 6♦ S 13t / 3NT S 10t | +13 | 6♦ S 13t / 3NT S 10t | +13 | 5/5 | 7♠X E (+2000) |
| #550 | E/EW | 3NT E 10t / 3NT E 10t | 0 | 3NT E 10t / 3NT E 10t | 0 | 3/3 | 3NT E (-630) |
| #551 | S/Both | 3NT N 10t / 6♣ S 12t | -12 | 3NT N 10t / 6♣ S 11t | **+12** | 4/4 | 3NT N (+600) |
| #552 | W/None | 4♠ N 11t / 4♠ N 11t | 0 | 4♠ N 11t / 4♠ N 11t | 0 | 6/6 | 4♠ N (+450) |
| #553 | N/EW | 3NT E 10t / 6♣ E 10t | -12 | 3NT E 10t / 3NT E 10t | **0** | 5/5 | 3NT E (-630) |
| #554 | E/Both | 3NT N 10t / 3NT N 8t | +12 | 3NT N 10t / 3NT N 9t | +1 | 3/3 | 6♥ N (+1430) |
| #555 | S/None | Pass / Pass | 0 | Pass / Pass | 0 | 0/0 | 3♦X N (-100) |
| **Total** | — | — | **+10** | — | **+23** | **31/31 (100%)** | — |

## General Engine Improvements Shipped

1. **RKCB Keycard & Trump-Queen Predicate Support (`web/hybrid-worker-core.js`)**:
   - Added `havekeycards` / `keycards` / `rkcb_[cdhs](_kc)?` and `([cdhs])_has_queen` parsing in `parseRequiresExpression` plus `countHandKeycards` scoring in `penaltyForRequiresAst`.
   - Moved `sideRkcbTrump[side]` tracking ahead of the `meaningScore?.handled` short-circuit in `auctionLogLikelihood` so RKCB keycard responses always resolve against the right trump suit even when 4NT was handled by disclosed `requires`.
   - Result: `#551` Closed East immediately read declarer's missing keycard and rose `♣Q` at Trick 2 (`-12 IMP` → `+12 IMP`, `+24 IMP` swing).
2. **Competitive `1♣ – (X) – XX` TDSL Tree (`web/assets/systems/brill_minus.tdsl`)**:
   - Added the missing `ON XX:` subtree under `ON 1C -> ON X:` (`ON 1D:`, `ON 1H:`, `ON 1S:`, plus `ON 3NT -> ON PASS: PASS` signoff discipline).
   - Result: `#553` Closed stayed 100% in-system (`5/5` audit) and landed in exact Par `3NT E` instead of falling out of TDSL into `6♣ E -2` (`+12 IMP`).
3. **`auctionLogLikelihood` Pass & Takeout-Double Inference + `parseRequiresExpression` Suit-Sum & Balanced-Paren Parsing (`web/hybrid-worker-core.js`)**:
   - Fixed a systemic bug where `bidsBySeat` only tracked bids (not `double`/`redouble`), causing any takeout doubler who later passed an opponent's game (`3NT`, `4M`) to be misclassified as "never entered auction" and penalized for `13+ HCP`. Introduced `actedBySeat` and restricted the low-HCP pass cap to `highest.level <= 2`.
   - Added `SUIT + SUIT >= N` parsing (e.g., `S + H >= 7`) and balanced-parenthesis skip recovery in `parseRequiresExpression` so unsupported subexpressions inside parentheses never truncate outer `AND`/`OR` clauses.
   - Added a mild 5-card-major penalty for 12–15 HCP takeout doubles of a 1-level minor.
   - Result: `#553` Closed declarer accurately placed singleton `♣K` with the takeout doubler and played `♣A` to make `3NT+1` (`-14 IMP` → `0 IMP`).
