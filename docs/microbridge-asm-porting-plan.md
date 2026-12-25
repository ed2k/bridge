# MicroBridge ASM Porting Plan

Source repository: `ed2k/Micro-bridge` (`vendor/MicroBridge_SourceCode/asm/`, MIT License, © 2026 Japan Contract Bridge League, Inc.).

Our `microbridge/` web app already runs a full double-dummy and single-suit WebAssembly play stack (`DDS WASM + SuitC WASM + BeliefStateCore + HybridWorkerCore`). Rather than porting ~54,000 lines of inline 80386 assembly that exist primarily to replace double-dummy search, we port only compact, high-value algorithms that complement our WASM solvers and attack classic single-dummy failure modes.

---

## 1. Already Ported (Previous Batches)

| Upstream File | JS Module | What Was Ported |
| --- | --- | --- |
| `BIDTBL00..48.SAY` + `alert.json` + `asmSertbl.pas` / `asmSerbid.pas` | `microbridge/js/mb-bidding.js` | Binary SAYC bidding table decoder and matcher with alerts |
| `asmClhdp.pas`, `asmSheval.pas`, `asmHeval.pas`, `asmPlytrk.pas` | `microbridge/js/mb-hand-eval.js` | 13-bit suit masks, HCP deductions, DP/TP, controls, suit strength |
| `asmNtwlcl.pas` | `microbridge/js/mb-claim.js` | Exact compressed suit winner/loser run-length analysis (`ntw[0..2]`, `ntl[0..2]`) |
| `asmClaim.pas` | `microbridge/js/mb-claim.js` | Guaranteed declarer claim and concede verification (with exact quick-winner/loser slot indexing and no double-trump overcounting) |
| `asmStrat.pas` (leads & carding) | `microbridge/js/mb-strategy.js` | `LEADAK_` (K vs. A from AK), `LENLEADN_`/`LENLEADT_` (4th best vs. 3rd/low), attitude/count/UDCA signaling (`COUNTSG_`, `UPDWNA_`, `UPDWNC_`, `TRSTSIGN_`) |
| `asmMCloopNoThread.pas` (ranking) | `microbridge/js/mb-strategy.js` | `TEAMMODE_` (IMP vs. Matchpoint candidate weighting), `FREQP_` rank weights, part-score `X` factor, `USEINFO_` 15/16 dominance check |

---

## 2. Will Be Ported (This Batch)

These four items directly reduce double-dummy "peeking" and sharpen single-dummy world sampling and endgame tie-breaking, with small, auditable code footprints:

| # | Upstream Routine & File | Target Module(s) | Purpose & Integration |
| --- | --- | --- | --- |
| 1 | `@CHK_SPECIAL_HAND` (`asmMCloopNoThread.pas`, lines 963–1063) | `microbridge/js/mb-finesse-core.js`, `microbridge/js/search-worker.js` | On 3rd-hand declarer play in two-way finesse patterns (`Axx`/`A9x` vs. `KJx`/`KJ9` or `Kxx`/`K9x` vs. `AJx`/`AJ9` when defenders hold `Tx` opposite `Qxx+`), swaps the `10` with the 4th-hand defender's lowest spot card before solving in DDS WASM so the solver cannot peek at the `10`'s location. Skipped when `playLevel === 0`. |
| 2 | `@A6_5` & `@A6_10` (`asmStrat.pas`, lines 538–780) | `microbridge/js/mb-finesse-core.js`, `microbridge/js/mb-strategy.js` | Endgame declarer-lead tie-breakers strictly within DDS-tied candidates: (a) defer initiating a broken finesse suit (`AQ` or `AJT/KJT` with defenders holding enough cards) when an equal-value safe suit exists; (b) in the last 3 tricks, avoid leading the sole remaining trump when an equal-value side-suit play exists. |
| 3 | `@SET_BOTH_FINESS_INFO` (`asmMCloopNoThread.pas`, lines 775–936) | `microbridge/js/mb-finesse-core.js`, `microbridge/js/search-worker.js` | Detects Type 1 (`AJ–KT`, `AT–KJ`, `AJT–Kx`, `Ax–KJT`), Type 2 (`KT–Q9`, `K9–QT`, `KT9–Qx`, `Kx–QT9`), and Type 3 (`Q9–J8`, `Q8–J9`, `Q98–Jx`, `Qx–J98`) two-way finesse suits (when declarer holds 2+ in both hands / 5+ combined and defenders hold 1+ in both hands / 4+ combined). Computes the `BFKSIDE_` keycard-holder signature (`Q/J/T`, mask `0x1C`) and appends it to DDS cache/diagnostic keys so opposite honor placements are never conflated. |
| 4 | Negative inference: "No 8-card major fit" (`asmHgenp.pas`, lines 364–395) | `microbridge/js/mb-finesse-core.js`, `microbridge/js/search-worker.js` | When defending a Notrump or minor contract (and no major fit was agreed in the auction), detects/penalizes sampled worlds where declarer + dummy hold an unbid 8+ card major fit (`len(decl,M) + len(dummy,M) >= 8`). Exposed as a reusable constraint helper and wired into `BeliefStateCore` sampling in the `microbridge/` worker only (leaving `web/` untouched). |

---

## 3. Good Ideas That Will NOT Be Ported (and Why)

These algorithms are well-engineered in the original Windows engine, but porting them into `microbridge/` would add complexity or duplicate capabilities we already handle better:

| Upstream File / Routine | Why It Is Good | Why We Will NOT Port It |
| --- | --- | --- |
| Two-stage MC pruning (`asmMCloopNoThread.pas`, lines 642–710) | Cuts weak candidates after 25% (`FREQP < max/4`) and 50% (`< 3×max/8`) of samples to free budget for close contenders. | `hybrid-worker-core.js` already runs adaptive multi-wave sampling, exact endgame enumeration, and strict time budgets; injecting mid-loop pruning would require forking the shared 5.6k-line `hybrid-worker-core.js` away from `web/`. |
| Second-pass `USEINFO_ = 0` safety retry (`asmStrat.pas`, lines 150–160) | Re-runs search with weakened bid/signal constraints when one play dominates `≥ 15/16` of early samples, guarding against deceptive opponents. | We keep the dominance detector (`shouldRelaxInfoForSafety` in `mb-strategy.js`) as a helper, but running a full second DDS search pass doubles worst-case play latency in single-threaded/browser-worker mode. |
| `asmDcard.pas` (542 lines) | Clean static rules for no-lose discards ("never discard from a solid suit", protect partner's short honor). | Our DDS WASM solver already evaluates exact discards on every sampled world, and `hybrid-worker-core.js` already has an off-suit/trump conservation tie-breaker for DDS ties. |
| `asmDeal.pas` (551 lines) | Compact constrained deal generator supporting HCP, DP, TP, suit length, and honor/top-honor filters. | `microbridge/` already provides deterministic seeded deals (`dealFromSeed`), and the main `web/` app already has full custom-dealer tooling. Adding a filtered practice-deal generator is a separate UI feature, not a play-engine improvement. |
| `asmExpect.pas` (3,173 lines) & `asmWltabl.pas` (627 lines) | Rich heuristic winner/loser and entry-factor accounting. | Designed specifically to avoid running full double-dummy search in 1990s/2000s CPUs; superseded by DDS WASM and SuitC WASM. |
| `asmCmp2.pas` (18,331 lines), `asmSplay.pas` (5,304), `asmHplay.pas` (5,219), `asmExa/b/c.pas` (~2,900), `asmHgenb.pas` (1,335) | The core heuristic `PLE-table` evaluator and search comparator that made MicroBridge competitive without DDS. | Extremely large, register-level 80386 assembly with heavy global mutable state; lower tactical accuracy than DDS+SuitC+PIMC and very high maintenance cost. |

---

## 4. Scope Boundary

- All changes in this batch stay strictly inside `/microbridge/` and `/docs/microbridge-asm-porting-plan.md`.
- `/web/` and `/server.js` are **not** modified.
- Verification uses `node microbridge/test/verify.mjs` (plus syntax checks, `compile_applet`, and `lint_applet`).
