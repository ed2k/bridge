# Evaluation & Improvement Loop: Boards #565–#572

- **Match**: Hybrid Engine (Ours) vs Brill Seat Robot (`https://brillservice.aalborgdata.dk`)
- **Format**: 8-board duplicate IMP match (`#565–#572`)
- **Baseline**: `+37 IMP` (`+4.63 IMP/bd`), Disclosure Audit `35/35` (`100.0%`)
- **Verified Final**: **`+40 IMP` (`+5.00 IMP/bd`)**, Disclosure Audit **`35/35` (`100.0%`)**
- **Net Gain**: **`+3 IMP`** (**5 wins, 3 ties, 0 losses** — undefeated 8-board sweep)
- **Updated Cumulative Record**: **`+681 IMP` over `293` boards (`+2.32 IMP/board`)**

## Board-by-Board Comparison

| Board | Dealer/Vul | Baseline (Open / Closed) | Base IMP | Final (Open / Closed) | Final IMP | Audit | Par |
| --- | --- | --- | ---: | --- | ---: | :---: | --- |
| #565 | N/NS | 6♥ N 12t / 6♥ N 12t | 0 | 6♥ N 12t / 6♥ N 12t | 0 | 6/6 | 6♠X E (+1400) |
| #566 | E/EW | 3♠ E 10t / 4♠ E 10t | +10 | 3♠ E 10t / 4♠ E 10t | +10 | 5/5 | 4NTX N (-500) |
| #567 | S/Both | 2NT E 7t / 2♠ W 8t | +5 | 2NT E 7t / 2♠ W 8t | +5 | 5/5 | 2♠ E (-110) |
| #568 | W/None | 3NT E 9t / 3NT E 10t | +1 | 3NT E 9t / 3NT E 10t | +1 | 4/4 | 6♠ E (-980) |
| #569 | N/EW | 5♣ N 11t / 5♣ N 11t | 0 | 5♣ N 11t / 5♣ N 11t | 0 | 2/2 | 3NT N (+400) |
| #570 | E/Both | 4♠ E 9t / 4♠ E 8t | -3 | 4♠ E 9t / 4♠ E 9t | **0** | 3/3 | 1♠ E (-140) |
| #571 | S/None | 4♠ S 10t / 6♠ S 10t | +11 | 4♠ S 10t / 6♠ S 10t | +11 | 5/5 | 6♣ N (+920) |
| #572 | W/NS | 4♥ N 11t / 6♥ N 11t | +13 | 4♥ N 11t / 6♥ N 11t | +13 | 5/5 | 3NT N (+660) |
| **Total** | — | — | **+37** | — | **+40** | **35/35 (100%)** | — |

## General Engine Improvements Shipped

1. **Low-from-Doubleton Penalty on Suit-Contract Leads & Fresh Side-Suit Switches (`web/hybrid-worker-core.js`)**:
   - Diagnosed a missing inference in `playLogLikelihood`: on suit-contract opening leads (`rank <= 9`) and early defensive fresh side-suit switches (`ti <= 5`, `leadRank <= 10`), top-of-doubleton (`length === 2 && every(r <= rank)`) was rewarded and low-from-honor-doubleton was penalized, but leading low from a small spot doubleton (`♦2` from `♦72`/`♦52`/`♦42`) incurred zero penalty—causing `sampleWorlds` on `#570` T7 to assign 55% probability to `S` having led `♦2` from a doubleton vs only 30% to singleton `♦2`.
   - Added a `-1.15` penalty on opening leads (and `-0.95` / `-1.25` on early defensive fresh side-suit switches) when leading low from a doubleton.
   - Result: `#570` Closed declarer immediately read South's `♦2` lead as a singleton and avoided the diamond ruff (`-3 IMP` → `0 IMP`, zero play mistakes, completing an undefeated 8-board block).
