importScripts("./dds-core.js");
importScripts("./hybrid-worker-core.js");
importScripts("./postmortem-core.js");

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
  await Promise.allSettled([ddsClient.init(), suitcClient.init()]);
  return {
    dds: ddsClient.available,
    suitc: suitcClient.available,
    error: ddsClient.available ? null : (ddsClient.error?.message || "DDS worker is unavailable."),
    suitcError: suitcClient.available ? null : (suitcClient.error?.message || null),
  };
}

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type === "init") {
    const status = await initialize();
    self.postMessage({ type: "ready", ...status });
    return;
  }
  if (message.type === "ping") {
    self.postMessage({ type: "pong", id: message.id });
    return;
  }
  if (message.type === "postmortem") {
    try {
      await initialize();
      ddsClient.beginEvaluation();
      if (!ddsClient.available) {
        throw ddsClient.error || new Error("DDS WebAssembly solver is unavailable for postmortem analysis.");
      }
      const result = await PostmortemCore.analyzeBoard(message.board, ddsClient);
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
    const result = await HybridWorkerCore.evaluateDecision(message.request, ddsClient, suitcClient);
    result.stats.cacheHits = ddsClient.cacheHits - cacheHitsBefore;
    result.stats.ddsAvailable = ddsClient.available;
    result.stats.suitcAvailable = suitcClient.available;
    result.stats.suitcCacheHits = suitcClient.cacheHits - suitcCacheHitsBefore;
    self.postMessage({ type: "result", id: message.id, result });
  } catch (error) {
    self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
  }
};
