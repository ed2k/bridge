# Evaluation Loop Report: Boards #711–#734

## Summary
- **Block `#711–#718`**: Baseline `-6 IMP` (`33/33`) → Post-Fix **`+11 IMP` (`+17 IMP` gain)**, Audit `35/35 (100%)`
- **Block `#719–#726`**: Baseline `+2 IMP` (`24/24`) → Post-Fix **`+14 IMP` (`+12 IMP` gain)**, Audit `26/26 (100%)`
- **Block `#727–#734`**: Baseline `-32 IMP` (`29/29`) → Post-Fix **`-13 IMP` (`+19 IMP` gain)**, Audit `32/32 (100%)`
- **Combined (`#711–#734`, 24 boards)**: Baseline `-36 IMP` → Post-Fix **`+12 IMP` (`+48 IMP` gain)**, Disclosure Audit **`93/93 (100%)`**
- **TDSL Lint**: `0 issues` (`3752` nodes)
- **Cumulative Record (`453` boards)**: **`+916 IMP` (`+2.02 IMP/bd`)**, `100%` Disclosure Audit

## Block `#727–#734` Board-by-Board Results

| Board | Dealer / Vul | Open Room (NS = Ours) | Closed Room (EW = Ours) | Baseline IMP | Post-Fix IMP | Audit |
|---:|---|---|---|---:|---:|---:|
| #727 | S / Both | 3S S (9t, +140) | 2S S (10t, +170) *(was 4S S 10t +620)* | -10 | **-1** | 4/4 |
| #728 | W / None | 3D E (10t, -130) | 3D E (10t, -130) | 0 | 0 | 4/4 |
| #729 | N / EW | 4S E (10t, -620) | 5D X N (10t, -100) *(was 5D N 10t -50)* | -11 | -11 | 3/3 |
| #730 | E / Both | 3NT E (8t, +100) | 3NT E (7t, +200) | -3 | -3 | 4/4 |
| #731 | S / None | 3C S (11t, +150) | 2NT N (6t, -100) | +6 | +6 | 3/3 |
| #732 | W / NS | 3NT N (7t, -200) *(was 2C N 11t +150)* | 3NT N (7t, -200) *(was 3NT N 10t +630)* | -10 | **0** | 5/5 |
| #733 | N / Both | 3NT N (11t, +660) | 3NT N (11t, +660) | 0 | 0 | 4/4 |
| #734 | E / None | 1NT W (7t, -90) | 1NT W (6t, +50) | -4 | -4 | 5/5 |
| **Total** | **8 Boards** | | | **-32** | **-13 (+19)** | **32/32** |

## Root-Cause Fixes Applied

1. **Major-Suit Game & 5-Card Checkback Over `2NT` (18–19 Balanced) Rebid (`#712`, `-11` → `0 IMP`)**:
   - Added `R3_2N_4S`/`R3_2N_4H` (6+ major, `6–11 HCP`) and `R3_2N_3S`/`R3_2N_3H` (5-card major checkback) with Opener continuations in `NODE r3_op_2nt_18`.
2. **3-Level Jump Threshold Over Takeout Doubles of `1S`/`1H` (`#716`, `-4` → `+2 IMP`)**:
   - Required `10–11 HCP` for 4-card 3-level jumps (`3H`/`3D`/`3C`) and `9–10 HCP` for 5+ card suits in `adv_tko_vs_1s` and `adv_tko_vs_1h`.
3. **Strong `2C - 2D - 2S/2H` RKCB & Game Continuations (`#724`, `-13` → `-1 IMP`)**:
   - Added full symmetric RKCB (`GOTO rkcb_hearts` / `rkcb_spades`), game, and pass continuations under `2C - 2D - 2S` and `2C - 2D - 2H`, plus closing `PASS` nodes after RKCB Queen-Ask king-showing responses.
4. **Sandwich-Seat 2-Level Minor Overcalls After `1M - P - 1NT` (`#727`, `-10` → `-1 IMP`)**:
   - Replaced flat `11+ HCP` 5-card `2D`/`2C` overcalls in `1S - P - 1NT` and `1H - P - 1NT` with vulnerability-aware sandwich-seat rules matching `SW_1C1H_2D` (`13+ HCP`, `LTC <= 6`, `top2 >= 1` for vulnerable 5-card minors).
5. **Root `ON 4H:` and `ON 4S:` Preempt Defense/Competition Subtrees (`#729`, Audit `1/1` → `3/3`)**:
   - Added missing `ON 4H:` and `ON 4S:` subtrees under `root`, enabling penalty doubles over `4NT` unusual minors and `5C`/`5D` sacrifices.
6. **Single Minor-Raise Cap (`C1_2C`/`D1_2D`) & NT Rank-10 Opening-Lead Inference (`#732`, `-10` → `0 IMP`)**:
   - Capped `C1_2C` and `D1_2D` at `hcp <= 9` and added `C1_1D_GF` so game-forcing `13+ HCP` semi-balanced hands no longer fall into non-forcing single raises.
   - Refined `rank === 10` NT opening-lead inference in `/web/hybrid-worker-core.js` to properly reward `T98x`/`T9xxx` 4+/5+ card sequence leads, fixing Trick-2 `♠A` continuation defense against `3NT`.
7. **Restored Prior Verified General Fixes (`#668–#710`)**:
   - Restored `OPEN_1S_55_11`/`OPEN_1H_55_11`, 2/1 `4-3-3-3` `3NT` preference, `r3_1m_rebid_2x` `2NT`/`3NT` & `r3_1m_rebid_3x` 5-card major forcing rebids, `adv_tko_vs_1s` `1NT` + `ADV_TKO1S_2H_3`, `adv_tko_vs_2d` `2NT`/`PEN_STR`, `adv_over_1M_oc` `3M` shortness/`ON X:`, `adv_over_2c_oc` parity, and `playLogLikelihood` `leadingIntoDummy` + losing-honor drop inferences.
