/* MicroBridge Web — Single-Dummy Card Play Client
 * Reuses the repository's existing DDS WASM + SuitC WASM + JS single-dummy
 * PIMC / belief-state engine (search-worker.js -> HybridWorkerCore).
 */

import { cardRank, cardSuit, legalCards } from "./mb-core.js";
import { DEFAULT_CONVENTIONS, rankCandidatesMicroBridge } from "./mb-strategy.js";

// Map MicroBridge Play Level (0..10) to search parameters
export function optionsForPlayLevel(playLevel = 4, { useSuitC = true } = {}) {
  const lvl = Math.max(0, Math.min(10, Math.round(Number(playLevel) || 4)));
  const samplesTable = [2, 6, 8, 12, 16, 20, 24, 28, 32, 32, 32];
  const budgetTable = [150, 350, 500, 750, 1000, 1300, 1600, 2000, 2500, 3200, 4200];
  return {
    enabled: true,
    dds: true,
    suitc: Boolean(useSuitC && lvl >= 1),
    pimc: true,
    search: true,
    playLevel: lvl,
    samples: samplesTable[lvl],
    candidateCount: 13,
    timeBudgetMs: budgetTable[lvl],
    searchWeight: 0.85,
    pimcWeight: 0.1,
    playouts: 1,
    maxExactWorlds: lvl >= 6 ? 2048 : 1024,
  };
}

function buildBaselineCandidates(hand, trick, contract) {
  const legal = legalCards(hand, trick);
  const trump = contract?.denomination ?? 4;
  return legal.map((card, i) => {
    const isTrump = trump < 4 && cardSuit(card) === trump;
    const rankScore = (15 - cardRank(card)) * 0.001 + (isTrump ? -0.005 : 0);
    return {
      id: card,
      card,
      score: Math.max(0.01, 0.5 + rankScore - i * 0.0001),
      probability: 1 / Math.max(1, legal.length),
      source: "legal",
    };
  });
}

function buildPlayContext({ seat, initialHands, currentHands, auctionLog, dealer, vulnerability, contract, declarer, trick, trickHistory }) {
  const playedCards = [];
  for (const t of trickHistory || []) {
    for (const pl of t.cards || []) playedCards.push(pl.card);
  }
  for (const pl of trick || []) playedCards.push(pl.card);

  const dummy = declarer != null ? (declarer + 2) % 4 : null;
  const dummyExposed = (trickHistory?.length ?? 0) > 0 || (trick?.length ?? 0) > 0;
  const visibleHands = [null, null, null, null];
  visibleHands[seat] = [...currentHands[seat]];
  if (contract && declarer != null && dummy != null) {
    if (seat % 2 === declarer % 2) {
      visibleHands[declarer] = [...currentHands[declarer]];
      visibleHands[dummy] = [...currentHands[dummy]];
    } else if (dummyExposed) {
      visibleHands[dummy] = [...currentHands[dummy]];
    }
  }

  return {
    phase: "play",
    seat,
    cards: [...currentHands[seat]],
    dealer,
    auctionLog: (auctionLog || []).map((c, idx) => ({
      seat: c.seat ?? ((dealer + idx) % 4),
      type: c.type,
      ...(c.type === "bid" ? { level: c.level, denomination: c.denomination } : {}),
    })),
    contract: contract ? { ...contract } : null,
    declarer,
    dummy,
    trick: (trick || []).map((pl) => ({ seat: pl.seat, card: pl.card })),
    trickHistory: (trickHistory || []).map((t) => ({
      winner: t.winner,
      cards: (t.cards || []).map((pl) => ({ seat: pl.seat, card: pl.card })),
    })),
    visibleHands,
    handSizes: currentHands.map((h) => h.length),
    playedCards,
    vulnerability,
  };
}

export class MicroBridgePlayClient {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus;
    this.worker = null;
    this.readyPromise = null;
    this.ddsAvailable = false;
    this.suitcAvailable = false;
    this.error = null;
    this.pending = new Map();
    this.nextId = 1;
  }

  emitStatus() {
    this.onStatus?.({
      dds: this.ddsAvailable,
      suitc: this.suitcAvailable,
      error: this.error?.message || null,
    });
  }

  init() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = new Promise((resolve, reject) => {
      try {
        this.worker = new Worker(new URL("./search-worker.js", import.meta.url));
      } catch (err) {
        this.error = err;
        this.emitStatus();
        reject(err);
        return;
      }

      const timeout = setTimeout(() => {
        this.error = new Error("Single-dummy worker initialization timed out.");
        this.emitStatus();
        reject(this.error);
      }, 20000);

      let settled = false;
      this.worker.onmessage = (event) => {
        const msg = event.data || {};
        if (msg.type === "status") {
          this.ddsAvailable = Boolean(msg.dds);
          this.suitcAvailable = Boolean(msg.suitc);
          this.error = msg.error ? new Error(msg.error) : null;
          this.emitStatus();
          return;
        }
        if (msg.type === "ready") {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            this.ddsAvailable = Boolean(msg.dds);
            this.suitcAvailable = Boolean(msg.suitc);
            this.error = msg.error ? new Error(msg.error) : null;
            this.emitStatus();
            resolve({ dds: this.ddsAvailable, suitc: this.suitcAvailable });
          }
          return;
        }
        if (msg.type === "result") {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          p.resolve(msg.result);
          return;
        }
        if (msg.type === "error") {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          clearTimeout(p.timer);
          p.reject(new Error(msg.message || "Search worker error."));
        }
      };

      this.worker.onerror = (event) => {
        const err = new Error(event?.message || "Search worker crashed.");
        this.error = err;
        this.emitStatus();
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(err);
        }
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(err);
        }
        this.pending.clear();
      };

      this.worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  async chooseCard(state, { playLevel = 4, useSuitC = true, conventions = DEFAULT_CONVENTIONS } = {}) {
    const { seat, currentHands, trick, contract } = state;
    const legal = legalCards(currentHands[seat], trick);
    if (!legal.length) throw new Error("No legal cards available.");
    if (legal.length === 1) {
      return {
        card: legal[0],
        source: "forced",
        strategyNote: "",
        signals: {},
        stats: { forced: true },
        candidates: [{ card: legal[0], score: 1 }],
      };
    }

    await this.init();
    const options = optionsForPlayLevel(playLevel, { useSuitC });
    const context = buildPlayContext(state);
    const candidates = buildBaselineCandidates(currentHands[seat], trick, contract);
    const id = this.nextId++;
    const timeoutMs = options.timeBudgetMs + 4000;

    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Card evaluation timed out."));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({
        type: "evaluate",
        id,
        request: {
          phase: "play",
          seed: ((state.seed || 12345) * 31 + (state.trickHistory?.length || 0) * 17 + seat) >>> 0,
          candidates,
          context,
          options,
        },
      });
    });

    const rawCandidates = result.candidates || result.ranked || [];
    const strat = rankCandidatesMicroBridge(rawCandidates, state, {
      ...DEFAULT_CONVENTIONS,
      ...conventions,
      teamMode: state.teamMode ?? conventions?.teamMode ?? 1,
    });
    const chosen = legal.includes(strat.selected)
      ? strat.selected
      : (legal.includes(result.selected) ? result.selected : legal[0]);
    const baseSource = result.stats?.ddsAvailable
      ? (result.stats?.suitcAvailable ? "DDS+SuitC+PIMC" : "DDS+PIMC")
      : "PIMC";
    return {
      card: chosen,
      source: strat.strategyNote ? `${baseSource} (${strat.strategyNote})` : baseSource,
      strategyNote: strat.strategyNote,
      signals: strat.signals,
      stats: result.stats || {},
      candidates: strat.candidates.length ? strat.candidates : rawCandidates,
    };
  }
}
