/*
 * BEN neural policy for Bridge Room.
 *
 * Derived from BEN by Lars Serker (lorserker), GPL-3.0:
 * https://github.com/lorserker/ben
 * Pinned revision: 91e06e634612fc1667427772c47b749473281cfb
 *
 * Modified for Bridge Room on 2026-11-23: asynchronous ONNX Runtime Web
 * inference, int8 models, legal-move filtering, and a heuristic fallback.
 * Evaluation methods expose ranked legal candidates to the hybrid search layer.
 * See ./licenses/THIRD-PARTY-NOTICES.txt and ./licenses/BEN-GPL-3.0.txt.
 */

import * as ort from "./assets/ort/ort.wasm.min.mjs";
import {
  BID_PASS,
  auctionFromLog,
  encodeAuction,
  encodeBidInfoAuction,
  encodeOpeningLead,
  encodePlayer,
  playerModelName,
  rankCardCandidates,
  selectBid,
} from "./ben_features.js";

const BASE_MODELS = ["bidder", "bidinfo", "lead_nt", "lead_suit"];
const PLAYER_MODELS = [
  "lefty_nt", "dummy_nt", "righty_nt", "decl_nt",
  "lefty_suit", "dummy_suit", "righty_suit", "decl_suit",
];
const MODEL_NAMES = new Set([...BASE_MODELS, ...PLAYER_MODELS]);

function elapsedSince(started) {
  return Math.max(1, Math.round(performance.now() - started));
}

function copyOutput(output) {
  return output.data instanceof Float32Array
    ? output.data.slice()
    : Float32Array.from(output.data);
}

export class BenEngine {
  constructor({ baseURL = globalThis.document?.baseURI ?? ".", onStatus, onDecision } = {}) {
    this.baseURL = baseURL;
    this.onStatus = onStatus;
    this.onDecision = onDecision;
    this.status = "idle";
    this.error = null;
    this.sessions = new Map();
    this.loading = new Map();
    this.readyPromise = null;
    this.inferenceCount = 0;
    this.runQueue = Promise.resolve();
  }

  setStatus(status, error = null) {
    this.status = status;
    this.error = error;
    this.onStatus?.(status, error);
  }

  emitDecision(decision) {
    try {
      this.onDecision?.(decision);
    } catch (error) {
      console.warn("BEN decision log callback failed.", error);
    }
  }

  configureRuntime() {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = {
      mjs: new URL("assets/ort/ort-wasm-simd-threaded.mjs", this.baseURL).href,
      wasm: new URL("assets/ort/ort-wasm-simd-threaded.wasm", this.baseURL).href,
    };
    ort.env.logLevel = "error";
  }

  async init() {
    if (this.readyPromise) return this.readyPromise;
    this.configureRuntime();
    this.readyPromise = (async () => {
      this.setStatus("loading");
      try {
        for (const name of BASE_MODELS) await this.loadModel(name);
        this.setStatus("ready");
      } catch (error) {
        console.warn("BEN neural models unavailable; using the bridge heuristic.", error);
        this.setStatus("error", error);
        throw error;
      }
      return this.status;
    })();
    return this.readyPromise;
  }

  async loadModel(name) {
    if (!MODEL_NAMES.has(name)) throw new RangeError(`Unknown BEN model: ${name}`);
    if (this.sessions.has(name)) return this.sessions.get(name);
    if (this.loading.has(name)) return this.loading.get(name);

    const pending = (async () => {
      const response = await fetch(new URL(`assets/models/ben/${name}.onnx`, this.baseURL));
      if (!response.ok) throw new Error(`BEN model ${name} request failed: ${response.status}`);
      const bytes = await response.arrayBuffer();
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      this.sessions.set(name, session);
      return session;
    })();

    this.loading.set(name, pending);
    try {
      return await pending;
    } finally {
      this.loading.delete(name);
    }
  }

  async run(name, inputs) {
    const task = async () => {
      const session = await this.loadModel(name);
      const feeds = {};
      for (const [inputName, encoded] of Object.entries(inputs)) {
        feeds[inputName] = new ort.Tensor("float32", encoded.data, encoded.dims);
      }
      const outputs = await session.run(feeds);
      this.inferenceCount += 1;
      return { session, outputs };
    };
    const next = this.runQueue.then(task, task);
    this.runQueue = next.then(() => {}, () => {});
    return next;
  }

  async bidEvaluation(context) {
    const started = performance.now();
    await this.init();
    const auction = context.auction ?? auctionFromLog(context.dealer, context.auctionLog);
    const encoded = encodeAuction({
      cards: context.cards,
      seat: context.seat,
      auction,
      vulnerability: context.vulnerability,
    });
    const { session, outputs } = await this.run("bidder", { input: encoded });
    const allScores = copyOutput(outputs[session.outputNames[0]]);
    const steps = encoded.dims[1];
    const scores = allScores.length >= steps * 40
      ? allScores.subarray((steps - 1) * 40, steps * 40)
      : allScores;
    const legalBidIds = context.legalBidIds ?? [BID_PASS, ...Array.from({ length: 35 }, (_, index) => index + 5)];
    const selected = selectBid(scores, legalBidIds);
    const ranked = legalBidIds.map((id) => ({ id, score: scores[id] ?? 0 }))
      .sort((left, right) => right.score - left.score);
    return {
      action: selected,
      ranked,
      decision: {
        phase: "bid",
        stage: "auction",
        seat: context.seat,
        engine: "BEN",
        model: "bidder",
        selected,
        candidates: ranked.slice(0, 3),
        legalCount: legalBidIds.length,
        durationMs: elapsedSince(started),
      },
    };
  }

  async bid(context) {
    const evaluation = await this.bidEvaluation(context);
    this.emitDecision(evaluation.decision);
    return evaluation.action;
  }

  async openingLeadEvaluation(context) {
    const started = performance.now();
    await this.init();
    const auction = context.auction ?? auctionFromLog(context.dealer, context.auctionLog);
    const leader = (context.declarer + 1) % 4;
    const bidInfoInput = encodeBidInfoAuction({
      cards: context.cards,
      leader,
      auction,
      vulnerability: context.vulnerability,
    });
    const bidInfo = await this.run("bidinfo", { input: bidInfoInput });
    const hcp = copyOutput(bidInfo.outputs[bidInfo.session.outputNames[0]]);
    const shape = copyOutput(bidInfo.outputs[bidInfo.session.outputNames[1]]);
    const steps = bidInfoInput.dims[1];
    const bidInfoFeatures = new Float32Array(15);
    bidInfoFeatures.set(hcp.subarray((steps - 1) * 3, steps * 3), 0);
    bidInfoFeatures.set(shape.subarray((steps - 1) * 12, steps * 12), 3);

    const leadInput = encodeOpeningLead({
      cards: context.cards,
      level: context.contract.level,
      denomination: context.contract.denomination,
      doubled: context.doubled,
    });
    const model = context.contract.denomination === 4 ? "lead_nt" : "lead_suit";
    const result = await this.run(model, {
      X_input: leadInput,
      B_input: { data: bidInfoFeatures, dims: [1, 15] },
    });
    const scores = copyOutput(result.outputs[result.session.outputNames[0]]);
    const ranked = rankCardCandidates(scores, context.cards);
    const selected = ranked[0].card;
    return {
      card: selected,
      ranked,
      decision: {
        phase: "play",
        stage: "opening-lead",
        seat: context.seat,
        engine: "BEN",
        model,
        auxiliaryModel: "bidinfo",
        selected,
        candidates: ranked.slice(0, 3),
        legalCount: context.cards.length,
        durationMs: elapsedSince(started),
      },
    };
  }

  async openingLead(context) {
    const evaluation = await this.openingLeadEvaluation(context);
    this.emitDecision(evaluation.decision);
    return evaluation.card;
  }

  async playEvaluation(context) {
    if (context.trickHistory.length === 0 && context.trick.length === 0) {
      return this.openingLeadEvaluation(context);
    }
    const started = performance.now();
    await this.init();
    const encoded = encodePlayer({
      cards: context.cards,
      seat: context.seat,
      declarer: context.declarer,
      dummy: context.dummy,
      denomination: context.contract.denomination,
      level: context.contract.level,
      trickHistory: context.trickHistory,
      trick: context.trick,
      initialHands: context.initialHands,
    });
    const model = playerModelName(context.contract.denomination, encoded.playerIndex);
    const { session, outputs } = await this.run(model, { input: encoded });
    const allScores = copyOutput(outputs[session.outputNames[0]]);
    const steps = encoded.dims[1];
    const scores = allScores.length >= steps * 32
      ? allScores.subarray((steps - 1) * 32, steps * 32)
      : allScores;
    const leadSuit = context.trick?.length ? Math.floor(context.trick[0].card / 13) : null;
    const followers = leadSuit == null
      ? context.cards
      : context.cards.filter((card) => Math.floor(card / 13) === leadSuit);
    const legalCards = followers.length ? followers : context.cards;
    const ranked = rankCardCandidates(scores, legalCards, {
      trick: context.trick,
      trickHistory: context.trickHistory,
    });
    const selected = ranked[0].card;
    return {
      card: selected,
      ranked,
      decision: {
        phase: "play",
        stage: "card-play",
        seat: context.seat,
        engine: "BEN",
        model,
        selected,
        candidates: ranked.slice(0, 3),
        legalCount: legalCards.length,
        durationMs: elapsedSince(started),
      },
    };
  }

  async play(context) {
    const evaluation = await this.playEvaluation(context);
    this.emitDecision(evaluation.decision);
    return evaluation.card;
  }

  async dispose() {
    await Promise.all([...this.sessions.values()].map((session) => session.release()));
    this.sessions.clear();
  }
}

