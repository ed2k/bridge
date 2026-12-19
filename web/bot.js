import { cardRank, cardSuit, DENOMINATION_SHORT, handShape } from "./game.js";
import { actionForBidId } from "./ben_features.js";
import { BenEngine } from "./ben.js";
import { HybridSearchClient, normalizeHybridOptions } from "./hybrid.js";
import {
  DEFAULT_TDSL_SYSTEM_ID,
  TdslBidder,
  annotateAuctionWithTdsl,
  getTdslSystemMeta,
  normalizeTdslSystemId,
} from "./tdsl.js";
import { buildPlayTechniqueExplanation } from "./specialized-deals.js";
import { explainFallbackBid } from "./fallback-explanations.js";
import {
  buildArbitrationCandidates,
  planTdslHybridArbitration,
  selectArbitratedBid,
} from "./bidding-arbiter.js";

function elapsedSince(started) {
  return Math.max(1, Math.round(performance.now() - started));
}

function fallbackMetrics(cards) {
  const hcp = cards.reduce((total, card) => total + ({ 14: 4, 13: 3, 12: 2, 11: 1 }[cardRank(card)] || 0), 0);
  const distribution = handShape(cards).reduce((total, length) => {
    if (length === 0) return total + 3;
    if (length === 1) return total + 2;
    if (length === 2) return total + 1;
    if (length > 4) return total + length - 4;
    return total;
  }, 0);
  return { hcp, distribution };
}

function fallbackBid(cards, context) {
  const { hcp } = fallbackMetrics(cards);
  if (context.currentLevel <= 0) {
    if (hcp < 12) return { type: "pass" };
    const shape = handShape(cards);
    const longestMajor = shape[3] >= shape[2] ? 3 : 2;
    const denomination = shape[longestMajor] >= 5 ? longestMajor : 4;
    const level = hcp >= 20 ? (denomination === 4 ? 3 : 4) : hcp >= 15 ? 2 : 1;
    return { type: "bid", level, denomination };
  }
  if (!context.partnerBid && context.currentLevel >= 4 && hcp >= 11) {
    return { type: "double" };
  }
  const threshold = context.partnerBid ? 10 + context.currentLevel * 2 : 12 + context.currentLevel * 3;
  if (hcp < threshold) return { type: "pass" };
  return { type: "pass" };
}

function playableCards(context) {
  if (!context.trick?.length) return [...context.cards];
  const leadSuit = cardSuit(context.trick[0].card);
  const followers = context.cards.filter((card) => cardSuit(card) === leadSuit);
  return followers.length ? followers : [...context.cards];
}

function fallbackPlay(cards, context) {
  if (context.trick.length === 0) {
    const shape = handShape(cards);
    let leadSuit = 0;
    for (let suit = 1; suit < 4; suit += 1) {
      if (shape[suit] > shape[leadSuit]) leadSuit = suit;
    }
    const suitCards = cards.filter((card) => cardSuit(card) === leadSuit);
    return suitCards[shape[leadSuit] >= 4 ? suitCards.length - 1 : 0];
  }

  const leadSuit = cardSuit(context.trick[0].card);
  const followers = cards.filter((card) => cardSuit(card) === leadSuit);
  const legal = followers.length ? followers : cards;
  const winner = context.winner;
  if (winner % 2 === context.seat % 2) return legal[0];
  return legal[0];
}

function stableSeed(context) {
  const source = JSON.stringify([
    context.seat,
    context.cards,
    context.auctionLog,
    context.contract,
    context.trick,
    context.trickHistory,
  ]);
  let hash = 2166136261;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function visibleInformation(context) {
  const played = [];
  const playedBySeat = [0, 0, 0, 0];
  for (const trick of context.trickHistory || []) {
    for (const play of trick.cards || []) {
      played.push(play.card);
      playedBySeat[play.seat] += 1;
    }
  }
  for (const play of context.trick || []) {
    played.push(play.card);
    playedBySeat[play.seat] += 1;
  }
  const playedSet = new Set(played);
  const initial = context.initialHands;
  const currentHand = (seat) => initial
    ? initial[seat].filter((card) => !playedSet.has(card))
    : null;
  const visibleHands = [null, null, null, null];
  visibleHands[context.seat] = [...context.cards];

  if (context.contract && context.declarer != null && context.dummy != null) {
    const dummyExposed = (context.trickHistory?.length ?? 0) > 0 || (context.trick?.length ?? 0) > 0;
    if (context.seat % 2 === context.declarer % 2) {
      visibleHands[context.declarer] = currentHand(context.declarer) || visibleHands[context.declarer];
      visibleHands[context.dummy] = currentHand(context.dummy) || visibleHands[context.dummy];
    } else if (dummyExposed) {
      visibleHands[context.dummy] = currentHand(context.dummy);
    }
  }

  const handSizes = initial
    ? initial.map((hand, seat) => hand.length - playedBySeat[seat])
    : context.contract
      ? visibleHands.map((hand) => hand?.length ?? 0)
      : Array(4).fill(context.cards.length);
  return { visibleHands, handSizes, playedCards: played };
}

function searchContext(context, phase, tdslTree = null) {
  const { visibleHands, handSizes, playedCards } = visibleInformation(context);
  const rawLog = context.auctionLog || [];
  const auctionLog = tdslTree ? annotateAuctionWithTdsl(tdslTree, rawLog) : rawLog;
  return {
    phase,
    seat: context.seat,
    cards: [...context.cards],
    dealer: context.dealer,
    auctionLog,
    legalBidIds: context.legalBidIds,
    currentLevel: context.currentLevel,
    currentDenomination: context.currentDenomination,
    doubled: context.doubled,
    currentBidder: context.currentBidder,
    partnerBid: context.partnerBid,
    contract: context.contract ? { ...context.contract } : null,
    declarer: context.declarer,
    dummy: context.dummy,
    trick: (context.trick || []).map((play) => ({ ...play })),
    trickHistory: (context.trickHistory || []).map((trick) => ({
      ...trick,
      cards: (trick.cards || []).map((play) => ({ ...play })),
    })),
    visibleHands,
    handSizes,
    playedCards,
    vulnerability: context.vulnerability,
  };
}

export class BridgeBot {
  constructor({ onStatus, onDecision } = {}) {
    this.status = "loading";
    this.exports = null;
    this.memory = null;
    this.neuralFailure = null;
    this.onStatus = onStatus;
    this.onDecision = onDecision;
    this.hybridOptions = normalizeHybridOptions();
    this.hybridStatus = "idle";
    this.hybridDetail = {};
    this.biddingSystem = DEFAULT_TDSL_SYSTEM_ID; // "brill_minus" | "blue_club" | "precision"
    this.tdslStatus = "idle";
    this.tdslDetail = {};
    this.tdsl = new TdslBidder({
      systemId: this.biddingSystem,
      onStatus: (status, detail) => {
        this.tdslStatus = status;
        this.tdslDetail = detail;
        this.refreshStatus();
      },
    });
    this.hybrid = new HybridSearchClient({
      onStatus: (status, detail) => {
        this.hybridStatus = status;
        this.hybridDetail = detail;
        this.refreshStatus();
      },
    });
    this.ben = new BenEngine({
      onStatus: () => this.refreshStatus(),
      onDecision: (decision) => this.emitDecision(decision),
    });
    this.benReady = null;
  }

  refreshStatus() {
    const neuralReady = this.ben.status === "ready";
    const hybridReady = ["ready", "pimc"].includes(this.hybridStatus);
    const searchAvailable = this.hybridOptions.pimc || (this.hybridOptions.dds && this.hybridDetail.dds);
    const hybridActive = this.hybridOptions.enabled && this.hybridOptions.search && searchAvailable;
    if (neuralReady && hybridReady && hybridActive) this.status = "hybrid";
    else if (neuralReady) this.status = "neural";
    else if (this.exports) this.status = "ready";
    else this.status = "fallback";
    this.onStatus?.(this.status, {
      hybrid: this.hybridStatus,
      dds: this.hybridDetail.dds,
      suitc: this.hybridDetail.suitc,
    });
  }

  emitDecision(decision) {
    try {
      this.onDecision?.(decision);
    } catch (error) {
      console.warn("Bridge bot decision log callback failed.", error);
    }
  }

  async init() {
    try {
      const response = await fetch(new URL("assets/bridge_bot.wasm", document.baseURI));
      if (!response.ok) throw new Error(`WASM request failed: ${response.status}`);
      const bytes = await response.arrayBuffer();
      const instantiated = await WebAssembly.instantiate(bytes, {});
      this.exports = instantiated.instance.exports;
      this.memory = new Uint8Array(this.exports.memory.buffer);
    } catch (error) {
      console.warn("WebAssembly bot unavailable; using the JavaScript safety fallback.", error);
      this.exports = null;
    }

    this.benReady = this.ben.init().catch(() => "error");
    this.tdsl.setSystem(this.biddingSystem).catch(() => {});
    if (this.hybridOptions.enabled) this.hybrid.init().catch(() => {});
    this.refreshStatus();
    return this.status;
  }

  getBiddingSystemMeta() {
    return getTdslSystemMeta(this.biddingSystem);
  }

  setBiddingSystem(systemId = DEFAULT_TDSL_SYSTEM_ID) {
    const nextId = normalizeTdslSystemId(systemId);
    this.biddingSystem = nextId;
    this.tdsl.setSystem(nextId).catch(() => {});
    this.refreshStatus();
    return this.biddingSystem;
  }

  setHybridOptions(options = {}) {
    this.hybridOptions = normalizeHybridOptions({ ...this.hybridOptions, ...options });
    this.hybrid.configure(this.hybridOptions);
    this.refreshStatus();
    return this.hybridOptions;
  }

  cancel() {
    this.hybrid.cancel();
  }

  async analyzePostmortem(board) {
    return this.hybrid.analyzePostmortem(board);
  }

  async neuralBidEvaluation(context) {
    await this.benReady;
    if (this.ben.status !== "ready") return null;
    try {
      return await this.ben.bidEvaluation(context);
    } catch (error) {
      this.neuralFailure = error;
      console.warn("BEN bid inference failed; using the bridge heuristic for this call.", error);
      return null;
    }
  }

  async neuralPlayEvaluation(context) {
    await this.benReady;
    if (this.ben.status !== "ready") return null;
    try {
      return await this.ben.playEvaluation(context);
    } catch (error) {
      this.neuralFailure = error;
      console.warn("BEN card inference failed; using the bridge heuristic for this call.", error);
      return null;
    }
  }

  async search(context, evaluation, phase, extraRequest = {}) {
    const options = this.hybridOptions;
    if (!evaluation || !options.enabled || !options.search || (!options.dds && !options.pimc)) return null;
    if (this.hybridStatus === "error") throw this.hybrid.error || new Error("Hybrid worker is unavailable.");
    const candidates = evaluation.ranked;
    const tdslTree = this.tdsl?.tree || null;
    const result = await this.hybrid.evaluate({
      phase,
      seed: stableSeed(context),
      candidates,
      context: searchContext(context, phase, tdslTree),
      ...extraRequest,
    });
    const legal = phase === "bid" ? context.legalBidIds : playableCards(context);
    const selected = phase === "bid" ? result.selected : result.selected;
    if (!legal.includes(selected)) throw new Error("Hybrid search returned an illegal action.");
    return result;
  }

  hybridLabel() {
    const parts = ["BEN"];
    if (this.hybridOptions.dds && this.hybridDetail.dds) parts.push("DDS");
    if (this.hybridOptions.suitc && this.hybridDetail.suitc) parts.push("SuitC");
    if (this.hybridOptions.pimc) parts.push("PIMC");
    if (this.hybridOptions.search) parts.push("search");
    return parts.join(" + ");
  }

  toMemory(cards) {
    const input = Int32Array.from(cards);
    const requiredBytes = input.length * input.BYTES_PER_ELEMENT;
    if (this.memory.length < requiredBytes) {
      this.exports.memory.grow(Math.ceil((requiredBytes - this.memory.length) / 65536));
      this.memory = new Uint8Array(this.exports.memory.buffer);
    }
    new Int32Array(this.memory.buffer, 0, input.length).set(input);
    return 0;
  }

  metrics(cards) {
    if (!this.exports) return fallbackMetrics(cards);
    const pointer = this.toMemory(cards);
    const packed = this.exports.bridge_hand_metrics(pointer, cards.length) >>> 0;
    return { hcp: packed & 255, distribution: (packed >>> 8) & 255 };
  }

  async evaluateBid(context, { emit = true } = {}) {
    const started = performance.now();
    let tdslFallbackNote = "";
    if (this.tdsl) {
      const tdslResult = await this.tdsl.evaluate(context);
      if (tdslResult?.matched) {
        const plan = planTdslHybridArbitration(tdslResult, context);
        if (plan && this.hybridOptions.enabled && this.hybridOptions.search && this.hybridStatus !== "error") {
          try {
            const neural = await this.neuralBidEvaluation(context);
            const arbiterCandidates = buildArbitrationCandidates(plan, neural?.ranked);
            const searchResult = await this.search(
              context,
              { ranked: arbiterCandidates },
              "bid",
              { anchorId: plan.anchorId, restrictedPool: true },
            );
            const arbitrated = selectArbitratedBid({ plan, tdslResult, searchResult, context });
            if (arbitrated?.overridden) {
              const sysLabel = this.getBiddingSystemMeta().label;
              const decision = {
                ...tdslResult.decision,
                engine: "TDSL+Hybrid",
                model: `${sysLabel} + ${this.hybridLabel()}`,
                selected: arbitrated.action,
                candidates: searchResult.candidates.slice(0, 3),
                durationMs: elapsedSince(started),
                stats: searchResult.stats,
                arbiterMode: arbitrated.mode,
                arbiterDeltaImp: arbitrated.deltaImp,
                ...arbitrated.meta,
              };
              if (emit) this.emitDecision(decision);
              return { action: arbitrated.action, decision };
            }
          } catch (error) {
            console.warn("TDSL+Hybrid DDS arbitration skipped; keeping TDSL call.", error);
          }
        }
        const decision = {
          ...tdslResult.decision,
          durationMs: elapsedSince(started),
        };
        if (emit) this.emitDecision(decision);
        return { action: tdslResult.action, decision };
      }
      if (tdslResult?.reason) {
        tdslFallbackNote = `${tdslResult.reason} — continuing with BEN/Hybrid`;
      }
    }

    const attachFallbackExplanation = (rawAction, engineLabel) => {
      const synthesized = explainFallbackBid(rawAction, context.auctionLog, context.seat);
      const enrichedAction = {
        ...rawAction,
        alert: synthesized.alert,
        means: synthesized.means,
        requires: synthesized.requires,
        explanation: synthesized.explanation,
        ruleSet: synthesized.ruleSet,
      };
      const decisionExplanation = tdslFallbackNote
        ? `${synthesized.explanation} (${tdslFallbackNote})`
        : synthesized.explanation;
      return {
        action: enrichedAction,
        meta: {
          alert: synthesized.alert,
          means: synthesized.means,
          requires: synthesized.requires,
          ruleSet: engineLabel ? `${synthesized.ruleSet}:${engineLabel}` : synthesized.ruleSet,
          explanation: decisionExplanation,
        },
      };
    };

    const neural = await this.neuralBidEvaluation(context);
    if (neural) {
      let searchError = null;
      try {
        const result = await this.search(context, neural, "bid");
        if (result) {
          const { action: selected, meta } = attachFallbackExplanation(actionForBidId(result.selected), "hybrid");
          const decision = {
            ...neural.decision,
            engine: "Hybrid",
            model: this.hybridLabel(),
            selected,
            candidates: result.candidates.slice(0, 3),
            durationMs: elapsedSince(started),
            stats: result.stats,
            searchWeight: this.hybridOptions.searchWeight,
            ...meta,
          };
          if (emit) this.emitDecision(decision);
          return { action: selected, decision };
        }
      } catch (error) {
        searchError = error;
        console.warn("Hybrid auction search failed; keeping the BEN bid.", error);
      }
      const { action: neuralAction, meta } = attachFallbackExplanation(neural.action, "ben");
      const decision = {
        ...neural.decision,
        selected: neuralAction,
        durationMs: elapsedSince(started),
        ...meta,
        error: searchError?.message ?? this.neuralFailure?.message ?? this.ben.error?.message,
      };
      if (emit) this.emitDecision(decision);
      return { action: neuralAction, decision };
    }

    let action;
    let engine;
    let model;
    if (!this.exports) {
      action = fallbackBid(context.cards, context);
      engine = "JavaScript";
      model = "heuristic.js";
    } else {
      const pointer = this.toMemory(context.cards);
      const result = this.exports.bridge_bid(
        pointer,
        context.cards.length,
        context.seat,
        context.dealer,
        context.currentLevel,
        context.currentDenomination,
        context.doubled,
        context.currentBidder,
      );
      if (result === 0) action = { type: "pass" };
      else if (result === 1) action = { type: "double" };
      else if (result === 2) action = { type: "redouble" };
      else {
        const level = Math.floor((result - 100) / 5);
        const denomination = (result - 100) % 5;
        action = { type: "bid", level, denomination, label: `${level}${DENOMINATION_SHORT[denomination]}` };
      }
      engine = "WASM";
      model = "bridge_bot.wasm";
    }

    const { action: enrichedFallback, meta } = attachFallbackExplanation(action, engine.toLowerCase());
    const decision = {
      phase: "bid",
      stage: "auction",
      seat: context.seat,
      engine,
      model,
      selected: enrichedFallback,
      candidates: [],
      legalCount: context.legalBidIds?.length ?? 36,
      durationMs: elapsedSince(started),
      ...meta,
      error: this.neuralFailure?.message ?? this.ben.error?.message,
    };
    if (emit) this.emitDecision(decision);
    return { action: enrichedFallback, decision };
  }

  async bid(context) {
    const { action } = await this.evaluateBid(context, { emit: true });
    return action;
  }

  async suggestBid(context) {
    return this.evaluateBid(context, { emit: false });
  }

  async evaluatePlay(context, { emit = true } = {}) {
    const started = performance.now();
    const legal = playableCards(context);
    if (!emit && legal.length === 1) {
      const forcedCard = legal[0];
      return {
        card: forcedCard,
        decision: {
          phase: "play",
          stage: context.trick.length === 0 && (context.trickHistory?.length ?? 0) === 0 ? "opening-lead" : "card-play",
          seat: context.seat,
          engine: "Forced",
          model: "single-legal",
          selected: forcedCard,
          candidates: [{ card: forcedCard, score: 1 }],
          legalCount: 1,
          durationMs: 1,
        },
      };
    }

    const neural = await this.neuralPlayEvaluation(context);
    if (neural) {
      let searchError = null;
      try {
        const result = await this.search(context, neural, "play");
        if (result) {
          const decisionPayload = {
            ...neural.decision,
            engine: "Hybrid",
            model: this.hybridLabel(),
            selected: result.selected,
            candidates: result.candidates.slice(0, 3),
            legalCount: legal.length,
            durationMs: elapsedSince(started),
            stats: result.stats,
            searchWeight: this.hybridOptions.searchWeight,
          };
          const playExplanation = buildPlayTechniqueExplanation({
            decision: decisionPayload,
            context,
            activeDeal: context.activeDeal || null,
          });
          if (playExplanation) decisionPayload.explanation = playExplanation;
          if (emit) this.emitDecision(decisionPayload);
          return { card: result.selected, decision: decisionPayload };
        }
      } catch (error) {
        searchError = error;
        console.warn("Hybrid card search failed; keeping the BEN card.", error);
      }
      const fallbackDecision = {
        ...neural.decision,
        legalCount: legal.length,
        durationMs: elapsedSince(started),
        error: searchError?.message ?? this.neuralFailure?.message ?? this.ben.error?.message,
      };
      const fallbackExplanation = buildPlayTechniqueExplanation({
        decision: fallbackDecision,
        context,
        activeDeal: context.activeDeal || null,
      });
      if (fallbackExplanation) fallbackDecision.explanation = fallbackExplanation;
      if (emit) this.emitDecision(fallbackDecision);
      return { card: neural.card, decision: fallbackDecision };
    }

    let selected;
    let engine;
    let model;
    if (!this.exports) {
      selected = fallbackPlay(context.cards, context);
      engine = "JavaScript";
      model = "heuristic.js";
    } else {
      const cardPointer = this.toMemory(context.cards);
      const trickCards = Int32Array.from(context.trick.map((play) => play.card));
      const trickPlayers = Int32Array.from(context.trick.map((play) => play.seat));
      const totalCards = context.cards.length + trickCards.length + trickPlayers.length;
      const requiredBytes = totalCards * 4;
      if (this.memory.length < requiredBytes) {
        this.exports.memory.grow(Math.ceil((requiredBytes - this.memory.length) / 65536));
        this.memory = new Uint8Array(this.exports.memory.buffer);
      }
      new Int32Array(this.memory.buffer, 0, context.cards.length).set(Int32Array.from(context.cards));
      const trickCardPointer = context.cards.length * 4;
      new Int32Array(this.memory.buffer, trickCardPointer, trickCards.length).set(trickCards);
      const trickPlayerPointer = trickCardPointer + trickCards.length * 4;
      new Int32Array(this.memory.buffer, trickPlayerPointer, trickPlayers.length).set(trickPlayers);

      selected = this.exports.bridge_play(
        cardPointer,
        context.cards.length,
        context.seat,
        context.trick.length,
        trickCardPointer,
        trickPlayerPointer,
        context.denomination,
        context.dummy,
      );
      engine = "WASM";
      model = "bridge_bot.wasm";
    }

    if (!legal.includes(selected)) selected = legal[0];
    const decision = {
      phase: "play",
      stage: context.trick.length === 0 && (context.trickHistory?.length ?? 0) === 0 ? "opening-lead" : "card-play",
      seat: context.seat,
      engine,
      model,
      selected,
      candidates: [],
      legalCount: legal.length,
      durationMs: elapsedSince(started),
      error: this.neuralFailure?.message ?? this.ben.error?.message,
    };
    if (emit) this.emitDecision(decision);
    return { card: selected, decision };
  }

  async play(context) {
    const { card } = await this.evaluatePlay(context, { emit: true });
    return card;
  }

  async suggestPlay(context) {
    return this.evaluatePlay(context, { emit: false });
  }
}
