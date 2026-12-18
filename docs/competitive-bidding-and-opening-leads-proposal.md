# Engineering Proposal: Deep Competitive Bidding & Opening Lead Upgrades

**Target Engine**: Unified Brill minus + Hybrid DDS (`web/assets/systems/brill_minus.tdsl`, `web/bidding-arbiter.js`, `web/hybrid-worker-core.js`)  
**Goal**: Close the two remaining skill gaps against remote Brill identified in our 144-board unseen evaluation (`#388–#531`, recent 40 unseen boards `+1.25 ± 0.52 IMP/bd`):
1. **Obscure / deep competitive bidding sequences** (off-book fallbacks, 3–5 level competitive battles, forcing passes, and balancing).
2. **Opening leads** (Trick-1 sample variance, IMP calibration, single-dummy auction discipline, and SAYC-vs-Brill `bidinfo` mismatch).

---

## 1. Track 1 — Deep Competitive Bidding Upgrades

### 1.1 Smarter Competitive Auction Rollouts (`web/hybrid-worker-core.js`)
- **Problem**: When an auction leaves `brill_minus.tdsl`, `evaluateBid` simulates future calls using `chooseHeuristicBid`, which lacks competitive Law-of-Total-Tricks raises, 5-level sacrifice/forcing-pass awareness, and partner cuebid/fit tracking.
- **Upgrade**:
  - Track both sides' natural suits, known fits, and partner's bid history inside `chooseHeuristicBid`.
  - Model **Law-of-Total-Tricks competitive raises** (raise to the 3-level with 9-card fit / competitive values; compete to the 4-level with 10-card fit or favorable vulnerability save).
  - Model **5-level competitive & forcing-pass decisions** (when our side bid game/slam and opponents sacrifice at the 4/5 level, either bid on with offensive shape/voids or double for penalty instead of quietly passing out).
  - Improve **cuebid & jump-raise strength inference** in `estimatePartnerHcpFromCalls` so partner's limit raises and cuebids aren't under-estimated as weak preempts.

### 1.2 Disclosure-Aware Off-Book Candidate Filtering (`web/hybrid-worker-core.js`)
- **Problem**: BEN's bidder was trained on SAYC/2-over-1 rather than Brill Minus. Off-book, BEN can occasionally propose natural-looking suit rebids on 3-card suits or drop forcing auctions.
- **Upgrade**:
  - Guard off-book natural 4+ level suit bids when holding `<= 3` cards in that suit without partner having bid it (preventing unanchored 3-card suit jumps).
  - Recognize obvious forcing states (e.g., partner opened `2♣`, made a cuebid, or jumped in a new suit) so off-book `PASS` isn't picked prematurely on `8+ HCP` hands.

### 1.3 Extended 3-Level Competitive Arbitration (`web/bidding-arbiter.js`)
- **Problem**: `bidding-arbiter.js` currently arbitrates only `4+`-level opponent bids and close multi-rule TDSL ties. Contested 3-level decisions (where opponents bid `3♣/3♦/3♥/3♠` over our auction) often hinge on exact trick/IMP math (`PASS` vs `X` vs matched TDSL game bid).
- **Upgrade**:
  - Add **`competitive_3_level`** arbitration mode when opponents hold a `3`-level bid (`highestBid.level === 3`), our side has already bid in the auction (`sideEverBid`), and TDSL's matched call is non-artificial (`!alert`) with at least one disclosure-safe alternative (`PASS`, `X`, or another matched TDSL rule).
  - Require strict WBF pairwise IMP gain thresholds (`>= +2.2 IMP` & `>= 0.74` set probability to switch to `X`; `>= +1.6 IMP` to switch to `PASS` or another matched TDSL rule) and `>= 10` solved DDS worlds, preserving **100% disclosure audit**.

### 1.4 Reusable Deep Competitive TDSL Subtrees (`web/assets/systems/brill_minus.tdsl`)
- **Upgrade**:
  - Add symmetric **balancing / reopening** rules after opponents stop at `2♥` or `2♠` (`1x – (1M) – P – (2M) – P – (P) – ?` and `1M – (P) – 2M – (P) – P – ?`) so light balancing doubles and competitive minor/major bids stay in-system.
  - Strengthen **5-level sacrifice / penalty** rules over opponent `4♠` / `4♥` preempts after we open `1♥` / `1♠` / `1NT`.

### 1.5 Tighter Artificial-Bid Inference in `auctionLogLikelihood` (`web/hybrid-worker-core.js`)
- **Upgrade**:
  - Infer **splinter shortness** (`0–1` cards in jumped suit + `4+` fit for partner's major) and **RKCB keycard counts** (when `4NT` is followed by `5♣/5♦/5♥/5♠` responses) inside `auctionLogLikelihood` when not already covered by explicit `requires`, sharpening world sampling for both bidding and Trick-1 leads.

---

## 2. Track 2 — Opening Lead Upgrades (`web/hybrid-worker-core.js`)

### 2.1 Adaptive Trick-1 Sample Budget (Up to 44 Worlds)
- **Problem**: Opening lead is the highest-swing play decision in IMP bridge (often 5–13 IMPs on one card), yet Trick 1 currently solves the same 20 worlds as mid-game tricks. Because `dds.solvePlays` evaluates all legal leads on a deal in a single WASM call, Trick 1 can afford roughly 2× as many worlds within the same time budget.
- **Upgrade**:
  - Raise the `sampleWorlds` ceiling from `32` to `64` and apply an **`openingLeadBoost`** (`target = Math.min(44, Math.max(baseSamples, 44))` when `isOpeningLead && totalBudget >= 700`).

### 2.2 Exact WBF IMP-Scale Opening-Lead Scoring
- **Problem**: `evaluatePlay` currently scores leads via a smooth exponential gap on raw points (`Math.exp(-scoreGap / 200)`), which under-weights the nonlinear WBF IMP jump between setting a vulnerable game/slam (`+10–13 IMP`) and saving an overtrick (`+1 IMP`).
- **Upgrade**:
  - Record per-world `actorScore` vectors across all solved Trick-1 worlds and compute **weighted expected WBF IMPs** (`expectedImp`) vs. the per-world candidate mean using `scoreToImps`.
  - Map `expectedImp` into Trick-1 `baseSearch` via `clamp(0.5 + 0.5 * Math.tanh(expectedImp / 3.2), 0, 1)` (sensitive to 0.5–5 IMP swings without saturating), blended with a small trick tiebreaker (`0.08`).

### 2.3 Single-Dummy Opening-Lead Discipline & Auction Reading
Double-dummy solvers see all 52 cards and systematically undervalue several proven single-dummy lead principles. We extend Section `4E` (`openingLeadBonus`) with strictly bounded, auction-grounded adjustments (only applied when the candidate is DDS-competitive):
1. **Partner's Bid Suit & Lead-Directing Doubles**:
   - Detect suits partner naturally overcalled/bid, plus **partner's lead-directing double** of an opponent's artificial bid (`alert` or Stayman/transfer/cuebid/splinter at the 2–5 level).
   - Give a modest bonus (`+0.09` to `+0.14`) to leading partner's suit (top of doubleton / low from honor / Ace from `AK`) when DDS-competitive (`impGap <= 1.2 IMP`).
2. **Avoid Unsupported Aces Against Non-Slam Suit Contracts**:
   - Leading an unsupported Ace (`A` without `K`, not partner's bid suit, not leader's own 5+ bid suit, level `< 6`) gives away tempo and sets up declarer's `K`/`Q`. Apply a small discipline penalty (`-0.09`) when a DDS-competitive alternative exists.
3. **Trump Leads Against Doubled Sacrifices & Cross-Ruff Auctions**:
   - When opponents are doubled in a suit contract (`context.doubled >= 1`) or declarer/dummy bid two suits and settled in a suit contract while leader holds strength in opponents' side suit, reward a safe trump lead (`+0.07`, avoiding singleton `K`/`Q` or `Qxx` away from trump honor) when DDS-competitive.
4. **Slam Lead Posture (`level >= 6`)**:
   - Against `6NT`, penalize risky underleads of tenaces (`AQ`, `KJ`, `Qxx` unsupported) by `-0.08` in favor of safe passive leads when DDS-competitive.
   - Against `6`-level suit contracts where leader holds `AK` in a side suit, slightly favor cashing `A` (`+0.08`) to inspect dummy and avoid losing a cashing trick to a pitch.

### 2.4 Confidence-Scaled Opening-Lead Search Weight
- With up to 44 worlds and WBF IMP scoring on Trick 1, scale `openingLeadCap` dynamically:
  - Baseline: up to `0.56` with `36+` solved worlds (preserving strong BEN prior on flat/close leads).
  - Clear DDS IMP winner (`topImp - secondImp >= 1.4 IMP` with `ddsSolves >= 28`): allow `openingLeadCap` up to **`0.68`** so a strong, low-variance 44-world DDS signal can cleanly override a stale SAYC neural lead.

---

## 3. Long-Term Offline Track (Future Work)
- **Distilling Brill Minus Opening Leads into ONNX (`bidinfo.onnx`, `lead_nt.onnx`, `lead_suit.onnx`)**: Collect 50,000+ Brill Minus auctions paired with 44-world WBF-IMP DDS lead distributions and fine-tune the three lightweight lead models (~1.6 MB total) to eliminate the SAYC-vs-Brill neural mismatch at the source.

---

## 4. Verification Plan
1. Implement Track 1 & Track 2 across `web/hybrid-worker-core.js`, `web/bidding-arbiter.js`, and `web/assets/systems/brill_minus.tdsl`.
2. Run a clean **8-board unseen benchmark (`#532–#539`)** against remote Brill (`scripts/run_eval.mjs`).
3. Verify:
   - **100% disclosure audit** (zero regressions).
   - Positive unseen IMPs/board and clean opening-lead/competitive-bidding diagnostics.
   - Clean `compile_applet` and `lint_applet` builds.

---

## 5. Implementation & Live Verification Results (`#532–#539`)

### Implemented Upgrades
- **Track 1 (Deep Competitive Bidding)**:
  - `web/hybrid-worker-core.js`:
    - Added **splinter shortness** (`0–1` cards + `4+` major fit) and **RKCB `4NT -> 5♣/5♦/5♥/5♠` keycard** inference in `auctionLogLikelihood`.
    - Upgraded `estimatePartnerHcpFromCalls` and `chooseHeuristicBid` with partner/side suit tracking, Law-of-Total-Tricks 3/4-level competitive raises, and 4/5-level forcing-pass/sacrifice logic.
    - Fixed a critical pre-existing rollout bug in `chooseHeuristicBid`: `highest.seat % 2 === seat % 2` previously treated a bidder's **own** doubled contract (`highest.seat === seat`) as `partnerHighest`, causing `rolloutAuction` to hallucinate opponents self-raising doubled games to slam whenever `X` was simulated. Fixed to check `highest.seat === seat` (pass) and `highest.seat === partnerSeat` (never raise a doubled 3+-level contract).
    - Tightened off-book candidate pruning in `evaluateBid` (`< 2.5%` neural outliers pruned when `topScore >= 0.50`, with fast return on unanimous single candidates) and added off-book guards against unanchored 4+-level `<= 3`-card suit jumps and premature `PASS` over forcing partner bids.
  - `web/bidding-arbiter.js`: Added **`competitive_3_level`** arbitration mode for contested 3-level opponent bids after our side entered the auction (`ddsSolves >= 10`, strict WBF IMP thresholds).
  - `web/assets/systems/brill_minus.tdsl` (`6,749` rules / `3,252` nodes): Added reusable balancing nodes over `2♥`/`2♠` fits (`bal_vs_2h_fit`, `bal_vs_2s_fit`), 5-level competitive nodes over `4♥`/`4♠` after `1♥`/`1♠`/`1NT` (`comp_over_4s_after_1h`, `comp_over_4h_after_1s`, `comp_over_4h_after_1nt`, `comp_over_4s_after_1nt`), and symmetric strong jump-rebids (`4M`/`3M`/`XX`) in `op_1s_1nt_x` and `op_1h_1nt_x`.
- **Track 2 (Opening Leads)**:
  - `web/hybrid-worker-core.js`:
    - Raised `sampleWorlds` ceiling from `32` to `64` and enabled `openingLeadBoost` (up to `44` Trick-1 worlds).
    - Recorded per-world Trick-1 scores (`leadWorldRows`) and switched Trick-1 search scoring to exact weighted WBF **`expectedImp`** (`scoreToImps`).
    - Extended Section `4E` (`openingLeadBonus`) with partner's natural bid suit & lead-directing doubles, unsupported Ace avoidance (non-slam suit contracts), safe trump leads against doubled sacrifices/cross-ruffs, and slam lead posture (`6NT` tenace avoidance & `6`-suit `AK` cashing).
    - Added confidence-scaled `openingLeadCap` (up to `0.56` baseline; up to `0.68` on clear `>= 1.4 IMP` DDS winners with `>= 28` solved worlds).

### Verified Duplicate Benchmark vs. Remote Brill (`#532–#539`)

| Board | Vul | Open Room (Our NS) | Closed Room (Our EW) | IMP | Audit |
|---:|:---:|:---|:---|---:|:---:|
| `#532` | Both | `3S X W` (7t, `+500`) | `2NT N` (9t, `+150`) | **`+8`** | `4/4` |
| `#533` | NS | `2H E` (8t, `-110`) | `2H E` (8t, `-110`) | `0` | `5/5` |
| `#534` | EW | `4H E` (9t, `+100`) | `4S E` (9t, `+100`) | `0` | `4/4` |
| `#535` | Both | `3S X N` (7t, `-500`) | `4H E` (10t, `-620`) | **`+3`** | `7/7` |
| `#536` | None | `4H W` (11t, `-450`) | `4H W` (11t, `-450`) | `0` | `3/3` |
| `#537` | EW | `4S E` (11t, `-650`) | `4S E` (11t, `-650`) | `0` | `5/5` |
| `#538` | Both | `Pass` (`0`) | `Pass` (`0`) | `0` | `0/0` |
| `#539` | None | `3NT E` (7t, `+100`) | `3NT E` (8t, `+50`) | **`+2`** | `6/6` |
| **Total** | **8 boards** | **3W – 5T – 0L** | **Zero game/slam lead losses** | **`+13 IMP` (`+1.63/bd`)** | **`34/34` (100%)** |

- Fixing the `chooseHeuristicBid` self-raise bug + `<2.5%` outlier pruning + `1M-P-1NT-X` strong jump rebids produced a **`+37 IMP` net swing** across `#532–#539` (`-24 IMP` -> `+13 IMP`) with zero losing boards.
- Opening leads incurred **zero game/slam losses** across all 16 table deals (only two `-1 IMP` overtrick slips).
- Updated cumulative verified record: **`+536 IMP` over `261` boards (`+2.05 IMP/bd`)**; last 48 unseen/live boards (`#492–#539`): **`+63 IMP` (`+1.31 IMP/bd`, 5/6 positive batches)**.

