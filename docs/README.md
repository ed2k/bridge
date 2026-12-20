# Bridge Room — Implementation Summary

This repository implements **Bridge Room**, a private, browser-native contract bridge application where you play South alongside and against hybrid AI bots running locally via WebAssembly and ONNX Runtime Web. It also includes an Express static server for local execution and an `old/` directory containing earlier card-game and browser experiments.

---

## Repository Structure

```text
.
├── server.js                  # Express static server (port 3000) with WASM/MJS/ONNX MIME types
├── package.json               # Node.js scripts and dependencies (express, onnxruntime-web)
├── metadata.json              # App metadata
├── docs/
│   └── README.md              # This implementation summary
├── web/                       # Main Bridge Room web application
│   ├── index.html             # Single-page table, auction controls, research panel, logs, modals
│   ├── styles.css             # Dark-felt table UI and responsive layout
│   ├── app.js                 # UI controller, turn loop, auto-play, session scoring, telemetry
│   ├── game.js                # Contract bridge rules engine, dealing, legality, and scoring
│   ├── bot.js                 # Multi-tier bot orchestrator (Hybrid -> BEN -> WASM -> JS fallback)
│   ├── ben.js                 # Asynchronous ONNX Runtime Web inference engine for BEN models
│   ├── ben_features.js        # Auction, opening-lead, and card-play feature encoders & bid/card mapping
│   ├── hybrid.js              # Main-thread client & option normalization for the hybrid search worker
│   ├── search-worker.js       # Web Worker coordinating world sampling, PIMC, and nested DDS worker
│   ├── hybrid-worker-core.js  # Information-set sampling, exact enumeration, auction/play rollouts, merging
│   ├── dds-worker.js          # Dedicated Web Worker wrapping single-threaded DDS WebAssembly
│   ├── dds-core.js            # Emscripten DDSBridge wrapper, PBN encoding, and solve result caching
│   ├── assets/
│   │   ├── bridge_bot.wasm    # Standalone WebAssembly heuristic bridge bot fallback
│   │   ├── dds/               # Vendored single-threaded DDS WebAssembly build
│   │   ├── models/ben/        # 12 int8-quantized BEN ONNX models (bidding, bidinfo, leads, card play)
│   │   ├── ort/               # Vendored ONNX Runtime Web JS modules (WASM served via onnxruntime-web)
│   │   └── favicon.svg
│   └── licenses/              # GPL-3.0 (BEN), Apache-2.0 (DDS), MIT (DDS wrapper, ORT), third-party notices
└── old/                       # Archived earlier experiments (not part of the active app)
    ├── index.html             # Legacy Bistri WebRTC chat room prototype
    ├── b.html                 # Brython browser-Python experiment loading shengji_80score.py
    └── shengji_80score.py     # Partial Python implementation of Shengji (Tractor / 80-point) card game
```

---

## Core Implemented Systems

### 1. Contract Bridge Rules & Table UI (`web/game.js`, `web/app.js`, `web/index.html`, `web/styles.css`)
- **Full deal lifecycle**: Rotating dealer, Fisher-Yates deck shuffling (using `crypto.getRandomValues` in the UI), sorted 13-card hands, and three phases (`bidding`, `playing`, `complete` / passed out).
- **Auction mechanics**: Full 1♣–7NT bidding, Pass, Double, and Redouble legality checks, automatic contract and declarer determination, and passed-out deal handling.
- **Card play & dummy control**: Follow-suit enforcement, trick winner evaluation (trump vs. led suit), automatic transfer of North's dummy hand to the player when North/South declares, and optional **Auto play South** mode.
- **Scoring & session tracking**: Non-vulnerable duplicate contract scoring (contract points, overtricks, game/part-score bonuses, doubled/redoubled insult bonuses, small/grand slam bonuses, and undertrick penalties) with cumulative N/S and E/W session scores.
- **Interactive diagnostics**: Play-by-play table log, a collapsible **Hybrid engine** research panel for live parameter tuning, a **Bot thinking log** showing model choice, latency, legal move counts, and top candidate scores, plus Rules and Deal Result modals.

### 2. Multi-Tier Bot Architecture (`web/bot.js`)
The bot automatically cascades through four decision tiers so play never stalls:
1. **Hybrid Policy (BEN + DDS + PIMC + Search)**: Uses BEN neural rankings to shortlist top candidates, then re-evaluates them in a Web Worker using information-set sampling, Double Dummy Solver (DDS) evaluations, and constrained PIMC playouts, blending neural priors with search values.
2. **BEN Neural Policy (`web/ben.js`, `web/ben_features.js`)**: Runs 12 int8-quantized ONNX models locally in the browser via single-threaded ONNX Runtime Web (`bidder`, `bidinfo`, `lead_nt`, `lead_suit`, and 8 seat/strain card-play models: `lefty`, `dummy`, `righty`, `decl` for NT and Suit), with strict legal-move masking.
3. **Heuristic WebAssembly Bot (`web/assets/bridge_bot.wasm`)**: Computes hand metrics (HCP and distribution) and provides fast heuristic bidding and play if neural inference is unavailable.
4. **JavaScript Safety Fallback (`web/bot.js`)**: Pure-JS fallback heuristics if WebAssembly instantiation fails.

### 3. Hybrid Search & Double Dummy Solver (`web/hybrid.js`, `web/search-worker.js`, `web/hybrid-worker-core.js`, `web/dds-worker.js`, `web/dds-core.js`)
- **Information-set consistency**: Samples hidden hands strictly from publicly visible information (own hand, exposed dummy, played cards, inferred voids, and auction likelihood weighting) and switches to exact world enumeration when the remaining hidden card combinations are small.
- **Double Dummy Solver (DDS) in WebAssembly**: Runs a single-threaded Emscripten build of `dds-bridge/dds` inside a dedicated nested Web Worker (`dds-worker.js`) with PBN conversion, current-trick encoding, and an LRU-style solve cache (`DDSBridge`).
- **Bounded budgets & PIMC fallback**: Supports configurable sample count, candidate count, time budget, search weight, PIMC mix weight, and playouts per world. If a DDS call times out or is disabled, search degrades cleanly to constrained PIMC rollouts.

### 4. Opponent Team Remote Bot (Brill Seat Robot API) (`web/seat-api.js`, `server.js`)
- **Team selection**: The **Opponent team (East–West)** panel lets you switch East and West between **Our bot (Local)** and any **Remote Seat API** server conforming to the [Brill Seat Robot API](https://brill.aalborgdata.dk/seat-api.html) while North–South continues using your local controls and bot.
- **Full Seat Robot API contract**: Implements `GET /` capability probing (`engine`, `version`, `build`, `playsSystems`, `readsSystems`, `cardings`, `defaults`), `GET /bid`, `GET /lead`, `GET /play`, original 13-card `S.H.D.C` hand formatting, 2-character auction (`ctx`) and play (`played`) encodings, opponents-only `meanings` alerts/explanations, the declarer/dummy convention when East–West declares, `IMP`/`MP` scoring selection, and best-effort board-over notifications.
- **Automatic fallback**: Any network error, timeout, or illegal move from a remote API is logged in the Bot Thinking Log and falls back seamlessly to the local bot so play never stalls.
- **Server proxy & optional token**: `server.js` provides `/api/remote-bot/*` with strict HTTPS/allowlist/public-IP validation and optional server-side `REMOTE_SEAT_API_TOKEN` injection (via `.env.example`), while other user-entered CORS-enabled Seat API servers are called directly from the browser per the Seat API specification.

### 5. Local Server (`server.js`, `package.json`)
- Serves the static `web/` directory on `0.0.0.0:3000`.
- Maps `/assets/ort` to `node_modules/onnxruntime-web/dist` so `ort-wasm-simd-threaded.wasm` and its matching `.mjs` runtime modules are always served cleanly alongside `web/assets/`.
- Sets explicit MIME types for `.wasm` (`application/wasm`), `.js`/`.mjs` (`application/javascript; charset=utf-8`), and `.onnx` (`application/octet-stream`).

---

## Archived Files (`old/`)

The `old/` directory is not served by the active application and preserves earlier prototypes:
- `old/shengji_80score.py`: Early Python data structures and suit/rank logic for the four-player Chinese trick-taking game Shengji (Tractor / 80-score).
- `old/b.html`: Brython HTML page experimenting with running `shengji_80score.py` and AJAX/UI widgets in the browser.
- `old/index.html`: Standalone Bistri WebRTC data-channel chat room example.

---

## Licensing & Attribution

Bridge Room is licensed under the **MIT + NO CLAUDE License (MITNC-1.0)** (`LicenseRef-MITNC-1.0`); see [`LICENSE`](../LICENSE) for the full text.

Third-party attributions and full license texts are kept in `web/licenses/`:
- **BEN** neural models and adapted encoders: GPL-3.0 (`web/licenses/BEN-GPL-3.0.txt`)
- **DDS** Double Dummy Solver: Apache-2.0 (`web/licenses/DDS-APACHE-2.0.txt`) and MIT browser wrapper (`web/licenses/DDS-WRAPPER-MIT.txt`)
- **ONNX Runtime Web**: MIT (`web/licenses/ONNX-RUNTIME-MIT.txt`)
- Consolidated modification notices: `web/licenses/THIRD-PARTY-NOTICES.txt`
