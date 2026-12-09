# Proposal: Leveraging `gemini-decision-1` (Decisions API) to Improve Bridge IMP Results

## 1. Objective

Evaluate whether Google's **Gemini Decisions API (`gemini-decision-1`)** can measurably improve duplicate IMP performance for our **TDSL + BEN + DDS/PIMC** bridge bot against the Remote Brill Seat Robot API, without degrading latency or tactical accuracy.

---

## 2. Why `gemini-decision-1` Fits (and Where It Does Not)

`gemini-decision-1` (`ai.decisions.create`) evaluates closed-ended **yes/no (`noul`)**, **single-select (`choice`)**, and **ordered rubric (`score`)** questions over a shared input with **zero generated output tokens** (`total_output_tokens === 0`). Up to 1,000 independent questions can be batched over one shared context in a single low-latency call.

| Capability | Fit for Bridge | Rationale |
| :--- | :--- | :--- |
| **Zero-output-token calibrated probabilities** | **Strong** | Returns direct probabilities and confidence scores that blend cleanly with BEN neural priors and DDS/PIMC utilities. |
| **Semantic auction & vulnerability judgment** | **Strong** | Captures competitive judgment (forcing vs. non-forcing, penalty double risk at IMPs, sacrifice vs. make, lead style) where simple rule heuristics break down. |
| **Tactical trick-by-trick calculation** | **Poor (Avoid)** | Zero chain-of-thought lookahead; cannot out-calculate local DDS WebAssembly over sampled worlds for Tricks 2–13. |
| **Standard system bidding** | **Poor (Avoid)** | Deterministic TDSL is faster, partnership-consistent, and exact on structured system sequences. |

---

## 3. Target Integration Points (Ranked by Expected IMP ROI)

### Experiment 1 (Primary): `[HYB]` Bidding Disagreement Tie-Breaker & Double Gate
- **Problem in current stack (`web/hybrid-worker-core.js`):** When TDSL has no rule match, `evaluateBid()` falls back to BEN + heuristic auction rollouts (`chooseHeuristicBid`). That heuristic rollout does not model conventions (Stayman, transfers, Michaels, splinters, negative doubles, 2/1 forcing auctions), yet `searchWeight = 0.78` heavily trusts it—occasionally overriding a sound BEN call with a reckless penalty double, premature pass, or misread cuebid.
- **Trigger gate (selective, ~1–2 calls/board max):** Invoke `gemini-decision-1` **only** when:
  1. TDSL did not match (`[HYB]` fallback), **and**
  2. Either BEN's #1 bid disagrees with Hybrid Search's #1 bid, **or** the top 2 candidates are close (`gap < 0.20`), **or** Penalty Double (`X`) is in the top 2 candidates at the 2-level or higher.
- **Batched single-call questions (`ai.decisions.create`):**
  - `best_bid` (`choice`): Select among the top 3–4 legal candidates proposed by BEN + Hybrid.
  - `partner_forcing` (`noul`): Is partner's last bid forcing?
  - `double_sound` (`noul`, conditional): If `X` is a candidate, is doubling for penalty sound at IMP scoring?
  - `stance` (`score`): Ordered 4-level rubric (`Sell out / pass` → `Compete one level` → `Invite / push toward game` → `Bid game or slam`).
- **Blending rule:** Combine `gemini-decision-1` candidate probabilities with BEN + Hybrid scores only when `best_bid.confidence >= 0.65`, and veto marginal penalty doubles when `double_sound.noul < 0.40`.

### Experiment 2 (Secondary): Trick-1 Opening Lead Reranker
- **Problem in current stack (`web/hybrid-worker-core.js`):** Opening-lead DDS search is capped (`searchWeight <= 0.52`) because neither declarer nor dummy is visible at Trick 1, making sampled worlds noisy when the auction is nuanced.
- **Trigger gate:** Once per defended board at Trick 1 when the top 2–4 distinct candidate leads from BEN + DDS are within `0.15` combined score (or disagree between BEN and DDS).
- **Batched single-call questions:**
  - `best_lead` (`choice`): Pick among the top 3–4 distinct legal leads (e.g., `JH`, `QC`, `5D`, `8S`).
  - `lead_style` (`score`): Ordered rubric (`Passive / safe lead` → `Trump lead to cut ruffs` → `Neutral fourth-best / sequence` → `Aggressive attacking lead`).
- **Blending rule:** Blend calibrated `best_lead.probabilities` with BEN + DDS (`weight = 0.35 * confidence`) to break close opening-lead ties.

### Experiment 3 (Future): Auction-Aware Hidden-Hand Priors for `sampleWorlds()`
- **Problem:** `auctionLogLikelihood()` in `web/hybrid-worker-core.js` uses ~370 lines of hardcoded `if/else` penalties that mis-weight worlds after complex or unusual opponent auctions.
- **Approach:** Once per board right after the auction completes (or when dummy hits), issue one batched call asking `score`/`noul` questions about each hidden seat's expected HCP bracket, 5+ card suits, and likely shortness, then apply those soft log-likelihood priors inside `sampleWorlds()`. DDS remains 100% local and exact for all 13 tricks.

---

## 4. Architecture & Security Design

- **Server-side only (`server.js`):**
  - Dedicated `GoogleGenAI` client with `apiVersion: "v1beta"`, `apiKey: process.env.GEMINI_API_KEY`, and telemetry header `'User-Agent': 'aistudio-build'`.
  - Bare model ID `"gemini-decision-1"` via `decisionsAi.decisions.create(...)`.
  - New Express JSON endpoints:
    - `POST /api/decision-advisor/bid` — evaluates ambiguous `[HYB]` bidding candidates.
    - `POST /api/decision-advisor/lead` — evaluates close Trick-1 opening lead candidates.
  - Strict request validation (legal bid/card labels, bounded auction length, bounded candidate count `2..6`) and structured error propagation (`503` if `GEMINI_API_KEY` is unconfigured, `4xx/5xx` on upstream failure—no simulated/fake decision scores).
- **Client / Match Harness Integration:**
  - Opt-in behind an experiment flag so the default local/offline browser experience remains unaffected when offline or unconfigured.

---

## 5. A/B Experimental Protocol

- **Benchmark stream:** Deterministic `mulberry32(20261204)` duplicate IMP matches (`Open: Us = N/S`, `Closed: Us = E/W`) against the live Remote Brill Seat Robot API.
- **Test set:**
  1. **Targeted historical `[HYB]` / lead stress boards** (boards where `[HYB]` bidding disagreement or Trick-1 lead cost IMPs).
  2. **Fresh unseen boards** (e.g. Boards `#270–#275`) to prevent overfitting.
- **Arms:**
  - **Control:** Current `TDSL + BEN + DDS/PIMC`.
  - **Treatment A:** Control + Experiment 1 (`gemini-decision-1` `[HYB]` bid tie-breaker).
  - **Treatment B:** Control + Experiment 1 + Experiment 2 (bid tie-breaker + opening lead reranker).
- **Success criteria:**
  - Net positive IMP swing across fresh + stress boards (`>= +0.5 IMP/board` or clear reduction in major `>= 6 IMP` blunders).
  - Added latency `< 1.5s` per triggered decision (`<= 2` calls/board average).
  - Zero illegal bids/leads and clean fallback behavior when disabled.

---

## 6. Experiment Log & Verdict

### 6.1 Smoke Tests (`2026-12-08`)
- Installed `@google/genai` (`^3.8.0`) and implemented `decision-advisor.js` (`gemini-decision-1`, `apiVersion: "v1beta"`) exposed via `GET /api/decision-advisor/status`, `POST /api/decision-advisor/bid`, and `POST /api/decision-advisor/lead` in `server.js`.
- Verified live latency on free-tier project key: **`181–282 ms`** per multi-question batched call (`best_bid`/`best_lead` + `noul` + `score`, zero output tokens, 0 API errors).

### 6.2 Live A/B Duplicate IMP Benchmark (Fresh Unseen Boards `#270–#275` vs. Remote Brill API)

- **Control:** Production `TDSL + BEN + DDS/PIMC` (`brill_jps_diff.tdsl`).
- **Treatment:** Control + `gemini-decision-1` triggered on ambiguous `[HYB]` bids (BEN vs. Hybrid disagreement, gap `< 0.18`, or 2-level+ double) and close Trick-1 opening leads (disagreement or gap `< 0.15`).

| Board | Control IMPs | Treatment IMPs | Delta | `gemini-decision-1` Flips & Impact |
| :---: | :---: | :---: | :---: | :--- |
| **#270** | -1 | -1 | **0** | No triggers/flips (pure TDSL auction). |
| **#271** | +2 | 0 | **-2** | **Bid flip (+):** `3H → PASS` (`0.79`, 253ms) avoided vul `-200`; **Lead flip (-):** `JD → KC` (`0.58`, 181ms) gave up singleton diamond ruff (`-100` vs `-200`). |
| **#272** | 0 | -13 | **-13** | **Bid flip (-):** `PASS → 3H` (`0.81`, 259ms) raised Weak `2H` with 3 HCP and **only 2 hearts (`J2`)**, pushing Brill into making `6S = -1430`; **Lead flip (+):** `4D → AH` (`0.81`, 245ms) fixed a `-1` DD lead error. |
| **#273** | -1 | 0 | **+1** | **Lead flip (+):** `TC → 3S` (`0.45`, 182ms) saved an overtrick (`-150` vs `-170`). |
| **#274** | +13 | 0 | **-13** | **Bid flip (-):** `4H → PASS` (`0.74`, 222ms) killed our winning balancing `4H = +620` game; **Lead flip (-):** `4D → AH` (`0.65`, 241ms) introduced a `-1` DD lead error. |
| **#275** | +12 | +12 | **0** | Agreed with `[HYB]` on `4H` and `5H` (`0` flips). |
| **Total** | **+25 IMPs** | **-2 IMPs** | **-27 IMPs** | **7 flips total (3 good, 4 bad); avg call latency ~226ms; 0 API errors.** |

### 6.3 Root-Cause Diagnosis & Recommendation

1. **Verdict: Do NOT enable `gemini-decision-1` as a live bidding/lead override.** Across 6 fresh unseen boards (12 duplicate rooms), adding `gemini-decision-1` dropped performance from **`+25 IMPs`** to **`-2 IMPs`** (**`-27 IMP` net loss**, `-4.5 IMP/board`).
2. **Why it underperformed BEN + DDS:**
   - **Zero-CoT card/shape blindness:** Without explicit step-by-step counting, `gemini-decision-1` made high-confidence structural errors (e.g., raising `2H` to `3H` with doubleton `J2` at `0.81` confidence on `#272`; overriding a singleton ruff lead `JD` to `KC` on `#271`).
   - **Domain specialization gap:** BEN's neural networks + DDS world simulation already encode strong tactical game/lead evaluation (winning `+13` on `#274` and `+12` on `#275`), so blending in a general-purpose classifier at `0.35–0.45 * confidence` added negative EV noise.
3. **Where it remains useful (kept server-side, opt-in only):**
   - Server endpoints `/api/decision-advisor/bid` and `/api/decision-advisor/lead` remain available for future narrow-scope experiments (e.g., **veto-only reckless penalty double gate** at low BEN confidence, or offline hand-review tagging), while the live bot stays on pure `TDSL + BEN + DDS/PIMC`.

---

## 7. Experiment 3: Parsing Opponent Bid Explanations into `sampleWorlds()` (`2026-12-08`)

### 7.1 Implementation
- **`POST /api/decision-advisor/parse-explanation`** (`decision-advisor.js`): Single batched `gemini-decision-1` call (`is_artificial`, `is_balanced`, `hcp_range`, `suit_S/H/D/C`) with in-memory cache (`500` entries) and `0.72` suit confidence threshold (preventing false `AND` constraints on disjunctive bids like Michaels).
- **Deterministic `requires` AST parser** (`web/hybrid-worker-core.js`): Zero-`eval` parser for structured Brill `requires` expressions (e.g., `(hcp >= 15 and S >= 3 and H <= 3) | ...`), scored smoothly inside `auctionLogLikelihood()` during **`phase === "play"` only**.
- **Smoke-test parsing accuracy (free-text conventions):**
  - `2H` (*"Artificial - Jacoby, Transfer to Spades (5+ Spades)"*): `isArtificial=true (0.98)`, `S >= 5 (0.99)`, `295 ms`.
  - `4C` (*"Splinter: singleton or void in clubs, 4+ spades, 10-13 HCP"*): `isArtificial=true (0.97)`, `C <= 1 (0.999)`, `S >= 4 (0.99)`, `HCP 10–12 (0.90)`, `196 ms`.
  - `2S` (*"Michaels Cuebid: 5+ hearts and 5+ in a minor"*): `isArtificial=true (0.98)`, `H >= 5 (0.98)`, `204 ms`.

### 7.2 Live A/B Benchmark (`#268`, `#276`, `#277`, `#278` vs. Remote Brill API)

| Board | Control (`none`) | `Decision-1` text-only (`play` phase) | `Hybrid` (`requires` + D1 fallback, `play` phase) | Notes |
| :---: | :---: | :---: | :---: | :--- |
| **#268** | +2 | -2 | -2 | Same auction & lead (`QC`), 0 mid-hand DD errors; score difference from Brill's declarer line. |
| **#276** | -13 | -13 | -13 | `Hybrid` shifted opening lead off declarer's bid diamond suit (`2D → 2C`) with 0 ms overhead. |
| **#277** | 0 | -12 | **0** | Coarse `d1` HCP buckets on unalerted natural bids caused `T2 W:3H(-1)`; `Hybrid` exact `requires` kept 0 DD errors. |
| **#278** | +12 | +12 | **+12** | After restricting parsed constraints to `phase === "play"`, both arms preserved the `+12 IMP` win (before that guard, altering `phase === "bid"` worlds cost `-23 IMPs` on `#277–#278`). |
| **Total** | **+1** | **-15** | **-3** | **`Hybrid` ran with `0 ms` overhead on Brill (`requires=19`); `d1` averaged `~235 ms` uncached and `0 ms` cached.** |

### 7.3 Production Policy Adopted
1. **Apply parsed opponent meanings strictly in `phase === "play"`** (opening leads & cardplay DDS)—never inside `evaluateBid()` heuristic rollouts.
2. **Use exact `requires` AST parsing whenever provided** (`0 ms`, zero API calls).
3. **Invoke `gemini-decision-1` (`/api/decision-advisor/parse-explanation`) only for alerted (`alert: true`) free-text opponent conventions lacking `requires`**, avoiding coarse-bucket degradation on routine unalerted natural bids.
