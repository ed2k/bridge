# Evaluation & Improvement Loop: Boards #573–#580

- **Match**: Hybrid Engine (Ours) vs Brill Seat Robot (`https://brillservice.aalborgdata.dk`)
- **Format**: 8-board duplicate IMP match (`#573–#580`)
- **Baseline**: `+5 IMP` (`+0.63 IMP/bd`), Disclosure Audit `38/38` (`100.0%`)
- **Verified Final**: **`+16 IMP` (`+2.00 IMP/bd`)**, Disclosure Audit **`39/39` (`100.0%`)**
- **Net Gain**: **`+11 IMP`** (5 wins, 1 tie, 2 losses of `-2` and `-1 IMP`)
- **Updated Cumulative Record**: **`+697 IMP` over `301` boards (`+2.32 IMP/board`)**

## Board-by-Board Comparison

| Board | Dealer/Vul | Baseline (Open / Closed) | Base IMP | Final (Open / Closed) | Final IMP | Audit | Par |
| --- | --- | --- | ---: | --- | ---: | :---: | --- |
| #573 | N/Both | 4♥ W 13t / 4♥ W 11t | -2 | 4♥ W 13t / 4♥ W 11t | -2 | 5/5 | 7♥ E (-2210) |
| #574 | E/None | 1NT S 6t / 2NT S 6t | +2 | 1NT S 6t / 2NT S 6t | +2 | 5/5 | 2♥ E (-110) |
| #575 | S/NS | 4♣ S 12t / 4♥ N 10t | -10 | 4♥ N 11t / 4♥ N 10t | **+1** | 6/6 | 6♠X E (+300) |
| #576 | W/EW | 2♣ N 9t / 2♠ N 9t | -1 | 2♣ N 9t / 2♠ N 9t | -1 | 4/4 | 2♠ N (+110) |
| #577 | N/None | 1NT W 7t / 3♠ W 9t | +2 | 1NT W 7t / 3♠ W 9t | +2 | 4/4 | 2♠ E (-140) |
| #578 | E/NS | 3♠ N 9t / 4♥ W 8t | +1 | 3♠ N 9t / 4♥ W 8t | +1 | 7/7 | 3♦ E (-110) |
| #579 | S/EW | 2♦ W 6t / 2♥ E 6t | 0 | 2♦ W 6t / 2♥ E 6t | 0 | 3/3 | 1NT N (+90) |
| #580 | W/Both | 4♥ N 11t / 6♥ N 11t | +13 | 4♥ N 11t / 6♥ N 11t | +13 | 5/5 | 5♥ N (+650) |
| **Total** | — | — | **+5** | — | **+16** | **39/39 (100%)** | — |

## General Engine Improvements Shipped

1. **Rule-of-20 Two-Ace Void 1-Level Suit Openings (`web/assets/systems/brill_minus.tdsl`)**:
   - Added symmetric `OPEN_1{S,H,D,C}_R20_VD9` rules (`hcp >= 9, has_void == True, ace_count >= 2, rule20_total >= 20, losing_trick_count <= 6`) so strong distributional 9-HCP hands with two Aces, a void, and a side 4-card major open at the 1-level rather than preempting at the 3-level.
2. **Sandwich Unusual 2NT Competitive Trees (`web/assets/systems/brill_minus.tdsl`)**:
   - Added reusable `NODE op_sw_1m1h_2nt` and `NODE op_sw_1m1s_2nt` linked from `1♣–P–1♥`, `1♦–P–1♥`, `1♣–P–1♠`, and `1♦–P–1♠` after a Sandwich Unusual `2NT` overcall, covering major raises (`3M`/`4M` with void or strong total points), competitive doubles, and 5-level saves with a void in the opponents' suit.
   - Result: `#575` Open stayed 100% in-system (`6/6` audit) and reached `4♥ N` making 11 tricks (`-10 IMP` → `+1 IMP`, **`+11 IMP`** swing).
