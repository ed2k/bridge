const loadedScripts = new Set();

async function importScriptWithRetry(relativePath, attempts = 4) {
  if (loadedScripts.has(relativePath)) return;
  const resolvedUrl = new URL(relativePath, self.location.href).href;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const url = attempt === 1
        ? resolvedUrl
        : `${resolvedUrl}${resolvedUrl.includes("?") ? "&" : "?"}retry=${attempt}&t=${Date.now()}`;
      importScripts(url);
      loadedScripts.add(relativePath);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
  }
  throw lastError || new Error(`Failed to load worker script: ${relativePath}`);
}

let coreScriptsPromise = null;
function ensureCoreScripts() {
  if (!coreScriptsPromise) {
    coreScriptsPromise = (async () => {
      await importScriptWithRetry("./dds-core.js");
      await importScriptWithRetry("./belief-state-core.js");
      await importScriptWithRetry("./mb-finesse-core.js");
      await importScriptWithRetry("./hybrid-worker-core.js");
    })().catch((error) => {
      coreScriptsPromise = null;
      throw error;
    });
  }
  return coreScriptsPromise;
}

let postmortemScriptPromise = null;
function ensurePostmortemScript() {
  if (!postmortemScriptPromise) {
    postmortemScriptPromise = importScriptWithRetry("./postmortem-core.js").catch((error) => {
      postmortemScriptPromise = null;
      throw error;
    });
  }
  return postmortemScriptPromise;
}

class DdsWorkerClient {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus;
    this.worker = null;
    this.readyPromise = null;
    this.initTimer = null;
    this.pending = new Map();
    this.nextId = 1;
    this.available = false;
    this.attempted = false;
    this.error = null;
    this.cacheHits = 0;
  }

  emitStatus(available, error = null) {
    this.onStatus?.(available, error);
  }

  beginEvaluation() {
    if (!this.available) {
      this.attempted = false;
      this.error = null;
    }
  }

  terminate() {
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.available = false;
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  init(timeoutMs = 10000) {
    if (this.available) return Promise.resolve(true);
    if (this.readyPromise) return this.readyPromise;
    if (this.attempted) return Promise.reject(this.error || new Error("DDS worker is unavailable."));

    this.attempted = true;
    this.error = null;
    this.readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      let worker = null;
      const clearTimer = () => {
        if (this.initTimer) {
          clearTimeout(this.initTimer);
          this.initTimer = null;
        }
      };
      this.initTimer = setTimeout(() => {
        if (settled || this.worker !== worker) return;
        settled = true;
        clearTimer();
        this.error = new Error("DDS worker initialization timed out.");
        this.emitStatus(false, this.error);
        this.terminate();
        reject(this.error);
      }, timeoutMs);

      try {
        worker = new Worker(new URL("./dds-worker.js", self.location.href));
        this.worker = worker;
      } catch (error) {
        settled = true;
        clearTimer();
        this.error = error;
        this.emitStatus(false, error);
        this.terminate();
        reject(error);
        return;
      }

      worker.onmessage = (event) => {
        if (this.worker !== worker) return;
        const message = event.data || {};
        if (message.type === "ready") {
          if (settled) return;
          settled = true;
          clearTimer();
          if (message.dds) {
            this.available = true;
            this.error = null;
            this.emitStatus(true);
            resolve(true);
          } else {
            this.error = new Error(message.error || "DDS worker is unavailable.");
            this.emitStatus(false, this.error);
            this.terminate();
            reject(this.error);
          }
          return;
        }
        if (message.type === "result") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.resolve({ value: message.value, cacheHits: message.cacheHits || 0 });
          return;
        }
        if (message.type === "error") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.reject(new Error(message.message || "DDS solve failed."));
        }
      };

      worker.onerror = (event) => {
        if (this.worker !== worker) return;
        const error = new Error(event.message || "DDS worker failed.");
        if (!settled) {
          settled = true;
          clearTimer();
          this.error = error;
          this.emitStatus(false, error);
          this.terminate();
          reject(error);
          return;
        }
        this.error = error;
        this.failPending(error);
        this.emitStatus(false, error);
        this.terminate();
      };

      worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  async request(type, payload, timeoutMs) {
    if (!this.available) await this.init();
    if (!this.available) throw this.error || new Error("DDS worker is unavailable.");

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error("DDS solve exceeded its time budget.");
        this.error = error;
        this.emitStatus(false, error);
        this.terminate();
        reject(error);
      }, Math.max(50, timeoutMs));
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({ type, id, ...payload });
    });
  }

  toPbn(hands) {
    return DDSBridgeCore.toPbn(hands);
  }

  async calcTable(pbn, timeoutMs) {
    const result = await this.request("calc-table", { pbn }, timeoutMs);
    this.cacheHits += result.cacheHits;
    return result.value;
  }

  async solvePlays(position, timeoutMs) {
    const result = await this.request("solve-plays", { position }, timeoutMs);
    this.cacheHits += result.cacheHits;
    return result.value;
  }
}

class SuitCWorkerClient {
  constructor({ onStatus } = {}) {
    this.onStatus = onStatus;
    this.worker = null;
    this.readyPromise = null;
    this.initTimer = null;
    this.pending = new Map();
    this.nextId = 1;
    this.available = false;
    this.attempted = false;
    this.error = null;
    this.cacheHits = 0;
  }

  emitStatus(available, error = null) {
    this.onStatus?.(available, error);
  }

  beginEvaluation() {
    if (!this.available) {
      this.attempted = false;
      this.error = null;
    }
  }

  terminate() {
    if (this.initTimer) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
    this.worker?.terminate();
    this.worker = null;
    this.readyPromise = null;
    this.available = false;
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  init(timeoutMs = 6000) {
    if (this.available) return Promise.resolve(true);
    if (this.readyPromise) return this.readyPromise;
    if (this.attempted) return Promise.reject(this.error || new Error("SuitC worker is unavailable."));

    this.attempted = true;
    this.error = null;
    this.readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      let worker = null;
      const clearTimer = () => {
        if (this.initTimer) {
          clearTimeout(this.initTimer);
          this.initTimer = null;
        }
      };
      this.initTimer = setTimeout(() => {
        if (settled || this.worker !== worker) return;
        settled = true;
        clearTimer();
        this.error = new Error("SuitC worker initialization timed out.");
        this.emitStatus(false, this.error);
        this.terminate();
        reject(this.error);
      }, timeoutMs);

      try {
        worker = new Worker(new URL("./suitc-worker.js", self.location.href));
        this.worker = worker;
      } catch (error) {
        settled = true;
        clearTimer();
        this.error = error;
        this.emitStatus(false, error);
        this.terminate();
        reject(error);
        return;
      }

      worker.onmessage = (event) => {
        if (this.worker !== worker) return;
        const message = event.data || {};
        if (message.type === "ready") {
          if (settled) return;
          settled = true;
          clearTimer();
          if (message.suitc) {
            this.available = true;
            this.error = null;
            this.emitStatus(true);
            resolve(true);
          } else {
            this.error = new Error(message.error || "SuitC worker is unavailable.");
            this.emitStatus(false, this.error);
            this.terminate();
            reject(this.error);
          }
          return;
        }
        if (message.type === "result") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.resolve({ value: message.value, cacheHits: message.cacheHits || 0 });
          return;
        }
        if (message.type === "error") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.reject(new Error(message.message || "SuitC solve failed."));
        }
      };

      worker.onerror = (event) => {
        if (this.worker !== worker) return;
        const error = new Error(event.message || "SuitC worker failed.");
        if (!settled) {
          settled = true;
          clearTimer();
          this.error = error;
          this.emitStatus(false, error);
          this.terminate();
          reject(error);
          return;
        }
        this.error = error;
        this.failPending(error);
        this.emitStatus(false, error);
        this.terminate();
      };

      worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  async evaluateSuitLeads(payload, timeoutMs = 900) {
    if (!this.available) await this.init();
    if (!this.available) throw this.error || new Error("SuitC worker is unavailable.");

    const id = this.nextId++;
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error("SuitC solve exceeded its time budget.");
        this.error = error;
        this.emitStatus(false, error);
        this.terminate();
        reject(error);
      }, Math.max(120, timeoutMs));
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({ type: "evaluate-leads", id, payload });
    });
    this.cacheHits += result.cacheHits || 0;
    return result.value;
  }

  async analyzeSuitCombination(payload, timeoutMs = 15000) {
    if (!this.available) await this.init();
    if (!this.available) throw this.error || new Error("SuitC worker is unavailable.");

    const id = this.nextId++;
    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error("SuitC combination analysis timed out. Try fewer missing cards or tighter constraints.");
        this.error = error;
        this.emitStatus(false, error);
        this.terminate();
        reject(error);
      }, Math.max(1000, timeoutMs));
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({ type: "analyze-combination", id, payload });
    });
    this.cacheHits += result.cacheHits || 0;
    return result.value;
  }
}

function postCombinedStatus() {
  self.postMessage({
    type: "status",
    dds: ddsClient.available,
    suitc: suitcClient.available,
    error: ddsClient.error?.message || null,
    suitcError: suitcClient.error?.message || null,
  });
}

const ddsClient = new DdsWorkerClient({
  onStatus: () => postCombinedStatus(),
});

const suitcClient = new SuitCWorkerClient({
  onStatus: () => postCombinedStatus(),
});

async function initialize() {
  await ensureCoreScripts();
  await Promise.allSettled([ddsClient.init(), suitcClient.init()]);
  return {
    dds: ddsClient.available,
    suitc: suitcClient.available,
    error: ddsClient.available ? null : (ddsClient.error?.message || "DDS worker is unavailable."),
    suitcError: suitcClient.available ? null : (suitcClient.error?.message || null),
  };
}

const cancelledOddsIds = new Set();

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type === "init") {
    try {
      const status = await initialize();
      self.postMessage({ type: "ready", ...status });
    } catch (error) {
      self.postMessage({
        type: "ready",
        dds: false,
        suitc: false,
        error: error?.message || String(error),
      });
    }
    return;
  }
  if (message.type === "ping") {
    self.postMessage({ type: "pong", id: message.id });
    return;
  }
  if (message.type === "cancel-odds") {
    if (message.id != null) cancelledOddsIds.add(message.id);
    return;
  }
  if (message.type === "estimate-odds") {
    const reqId = message.id;
    try {
      await initialize();
      ddsClient.beginEvaluation();
      const dds = ddsClient.available ? ddsClient : null;
      const result = await HybridWorkerCore.estimateContractOdds(message.request, dds, {
        onProgress: (progress) => {
          self.postMessage({ type: "progress", id: reqId, progress });
        },
        isCancelled: () => cancelledOddsIds.has(reqId),
      });
      cancelledOddsIds.delete(reqId);
      self.postMessage({ type: "result", id: reqId, result });
    } catch (error) {
      cancelledOddsIds.delete(reqId);
      self.postMessage({ type: "error", id: reqId, message: error?.message || String(error) });
    }
    return;
  }
  if (message.type === "analyze-suitc") {
    try {
      await initialize();
      suitcClient.beginEvaluation();
      if (!suitcClient.available) {
        await suitcClient.init();
      }
      if (!suitcClient.available) {
        throw suitcClient.error || new Error("SuitC WebAssembly solver is unavailable.");
      }
      const result = await suitcClient.analyzeSuitCombination(message.request || {}, message.timeoutMs || 15000);
      self.postMessage({ type: "result", id: message.id, result });
    } catch (error) {
      self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
    }
    return;
  }
  if (message.type === "postmortem") {
    try {
      await Promise.all([initialize(), ensurePostmortemScript()]);
      ddsClient.beginEvaluation();
      if (!ddsClient.available) {
        throw ddsClient.error || new Error("DDS WebAssembly solver is unavailable for postmortem analysis.");
      }
      const result = await PostmortemCore.analyzeBoard(message.board, ddsClient, {
        estimateContractOdds: HybridWorkerCore.estimateContractOdds,
      });
      self.postMessage({ type: "result", id: message.id, result });
    } catch (error) {
      self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
    }
    return;
  }
  if (message.type !== "evaluate") return;

  try {
    await initialize();
    ddsClient.beginEvaluation();
    if (message.request?.options?.suitc !== false) {
      suitcClient.beginEvaluation();
    }
    const cacheHitsBefore = ddsClient.cacheHits;
    const suitcCacheHitsBefore = suitcClient.cacheHits;
    const reqContext = message.request?.context || {};
    const reqOptions = message.request?.options || {};
    const isPlayPhase = message.request?.phase === "play" && reqContext.declarer != null && reqContext.contract;
    const finesseCore = (isPlayPhase && typeof MicroBridgeFinesseCore !== "undefined") ? MicroBridgeFinesseCore : null;
    const playLevel = reqOptions.playLevel != null ? Number(reqOptions.playLevel) : 4;
    let specialFinesseRewrites = 0;
    let noMajorFitPenalties = 0;
    const twoWayFinesseKeys = new Set();

    // Wrap DDS client during play: @CHK_SPECIAL_HAND anti-peeking rewrite + @SET_BOTH_FINESS_INFO key tracking
    const effectiveDdsClient = finesseCore ? {
      get available() { return ddsClient.available; },
      get cacheHits() { return ddsClient.cacheHits; },
      get error() { return ddsClient.error; },
      beginEvaluation() { return ddsClient.beginEvaluation(); },
      toPbn(hands) {
        const bfKey = finesseCore.buildFinesseCacheKey(hands, reqContext.declarer, reqContext.contract?.denomination, {
          leadSuit: reqContext.trick?.length ? Math.floor(reqContext.trick[0].card / 13) : null,
        });
        if (bfKey) twoWayFinesseKeys.add(bfKey);
        const rewritten = finesseCore.neutralizeSpecialFinesseInWorld(hands, {
          declarer: reqContext.declarer,
          trick: reqContext.trick,
          playLevel,
        });
        if (rewritten.applied) specialFinesseRewrites += 1;
        return ddsClient.toPbn(rewritten.hands);
      },
      calcTable(pbn, timeoutMs) { return ddsClient.calcTable(pbn, timeoutMs); },
      solvePlays(position, timeoutMs) { return ddsClient.solvePlays(position, timeoutMs); },
    } : ddsClient;

    // Temporarily wrap BeliefStateCore.beliefStateLogLikelihood to inject asmHgenp "no 8-card major fit" inference
    const origLogL = (finesseCore && typeof BeliefStateCore !== "undefined")
      ? BeliefStateCore.beliefStateLogLikelihood
      : null;
    if (origLogL) {
      BeliefStateCore.beliefStateLogLikelihood = (fullWorld, constraints, seats, opts) => {
        const base = origLogL(fullWorld, constraints, seats, opts);
        const check = finesseCore.hasNoEightCardMajorFitViolation(fullWorld, {
          declarer: reqContext.declarer,
          contract: reqContext.contract,
          seat: reqContext.seat,
          auctionLog: reqContext.auctionLog,
        });
        if (check.violated) {
          noMajorFitPenalties += 1;
          return base + check.penalty;
        }
        return base;
      };
    }

    let result;
    try {
      result = await HybridWorkerCore.evaluateDecision(message.request, effectiveDdsClient, suitcClient);
    } finally {
      if (origLogL) BeliefStateCore.beliefStateLogLikelihood = origLogL;
    }

    // Apply asmStrat.pas @A6_5 (defer broken finesse) & @A6_10 (hold last trump) strictly on DDS-tied declarer leads
    let endgameTieBreaker = "";
    if (finesseCore && Array.isArray(result?.candidates) && result.candidates.length >= 2) {
      const tiePick = finesseCore.applyEndgameTieBreakers(result.candidates, {
        seat: reqContext.seat,
        declarer: reqContext.declarer,
        contract: reqContext.contract,
        trick: reqContext.trick,
        currentHands: reqContext.visibleHands || [],
        playedCards: reqContext.playedCards,
        trickHistory: reqContext.trickHistory,
      });
      if (tiePick?.note && tiePick.card != null && tiePick.card !== result.selected) {
        const idx = result.candidates.findIndex((c) => c.card === tiePick.card);
        if (idx > 0) {
          const picked = result.candidates[idx];
          result.candidates = [picked, ...result.candidates.slice(0, idx), ...result.candidates.slice(idx + 1)];
          result.selected = picked.card;
          endgameTieBreaker = tiePick.note;
        }
      }
    }

    result.stats.cacheHits = ddsClient.cacheHits - cacheHitsBefore;
    result.stats.ddsAvailable = ddsClient.available;
    result.stats.suitcAvailable = suitcClient.available;
    result.stats.suitcCacheHits = suitcClient.cacheHits - suitcCacheHitsBefore;
    if (finesseCore) {
      result.stats.specialFinesseRewrites = specialFinesseRewrites;
      result.stats.noMajorFitPenalties = noMajorFitPenalties;
      result.stats.twoWayFinesseKeys = [...twoWayFinesseKeys];
      if (endgameTieBreaker) result.stats.endgameTieBreaker = endgameTieBreaker;
    }
    self.postMessage({ type: "result", id: message.id, result });
  } catch (error) {
    self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
  }
};
