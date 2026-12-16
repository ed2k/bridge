export const DEFAULT_HYBRID_OPTIONS = Object.freeze({
  enabled: true,
  dds: true,
  suitc: true,
  pimc: true,
  search: true,
  samples: 20,
  candidateCount: 6,
  timeBudgetMs: 1200,
  searchWeight: 0.78,
  pimcWeight: 0.1,
  playouts: 1,
  maxExactWorlds: 1024,
});

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

export function normalizeHybridOptions(options = {}) {
  return {
    enabled: options.enabled !== false,
    dds: options.dds !== false,
    suitc: options.suitc !== false,
    pimc: options.pimc !== false,
    search: options.search !== false,
    samples: clamp(Math.round(Number(options.samples) || DEFAULT_HYBRID_OPTIONS.samples), 1, 32),
    candidateCount: clamp(Math.round(Number(options.candidateCount) || DEFAULT_HYBRID_OPTIONS.candidateCount), 1, 12),
    timeBudgetMs: clamp(Math.round(Number(options.timeBudgetMs) || DEFAULT_HYBRID_OPTIONS.timeBudgetMs), 50, 10000),
    searchWeight: clamp(
      Number.isFinite(Number(options.searchWeight)) ? Number(options.searchWeight) : DEFAULT_HYBRID_OPTIONS.searchWeight,
      0,
      1,
    ),
    pimcWeight: clamp(
      Number.isFinite(Number(options.pimcWeight)) ? Number(options.pimcWeight) : DEFAULT_HYBRID_OPTIONS.pimcWeight,
      0,
      1,
    ),
    playouts: clamp(Math.round(Number(options.playouts) || DEFAULT_HYBRID_OPTIONS.playouts), 1, 4),
    maxExactWorlds: clamp(Math.round(Number(options.maxExactWorlds) || DEFAULT_HYBRID_OPTIONS.maxExactWorlds), 1, 4096),
  };
}

export class HybridSearchClient {
  constructor({ onStatus } = {}) {
    this.options = { ...DEFAULT_HYBRID_OPTIONS };
    this.status = "idle";
    this.ddsAvailable = false;
    this.suitcAvailable = false;
    this.error = null;
    this.suitcError = null;
    this.worker = null;
    this.readyPromise = null;
    this.initTimeout = null;
    this.cancelInit = null;
    this.pending = new Map();
    this.nextId = 1;
    this.onStatus = onStatus;
  }

  emitStatus(status = this.status, detail = {}) {
    this.status = status;
    try {
      this.onStatus?.(status, {
        dds: this.ddsAvailable,
        suitc: this.suitcAvailable,
        error: this.error,
        suitcError: this.suitcError,
        ...detail,
      });
    } catch (error) {
      console.warn("Hybrid status callback failed.", error);
    }
  }

  configure(options = {}) {
    this.options = normalizeHybridOptions({ ...this.options, ...options });
    if (this.options.enabled && !this.worker) {
      this.init().catch(() => {});
    } else if (!this.options.enabled) {
      this.emitStatus("idle");
    }
    return this.options;
  }

  init() {
    if (this.readyPromise) return this.readyPromise;
    if (!this.options.enabled) return Promise.reject(new Error("Hybrid search is disabled."));
    if (typeof Worker === "undefined") {
      this.error = new Error("Web Workers are unavailable.");
      this.emitStatus("error");
      return Promise.reject(this.error);
    }

    this.error = null;
    this.suitcError = null;
    this.emitStatus("loading");
    this.readyPromise = new Promise((resolve, reject) => {
      let settled = false;
      let worker = null;

      const finish = () => {
        if (this.initTimeout) {
          clearTimeout(this.initTimeout);
          this.initTimeout = null;
        }
        this.cancelInit = null;
      };

      this.cancelInit = (reason) => {
        if (settled) return;
        settled = true;
        finish();
        reject(reason || new Error("Hybrid worker initialization cancelled."));
      };

      this.initTimeout = setTimeout(() => {
        if (settled || this.worker !== worker) return;
        settled = true;
        finish();
        this.error = new Error("DDS worker initialization timed out.");
        this.emitStatus("error");
        this.terminate();
        reject(this.error);
      }, 20000);

      try {
        worker = new Worker(new URL("./search-worker.js", import.meta.url));
        this.worker = worker;
      } catch (error) {
        settled = true;
        finish();
        this.error = error;
        this.emitStatus("error");
        reject(error);
        return;
      }

      worker.onmessage = (event) => {
        if (this.worker !== worker) return;
        const message = event.data || {};
        if (message.type === "status") {
          this.ddsAvailable = Boolean(message.dds);
          this.suitcAvailable = Boolean(message.suitc);
          this.error = message.error ? new Error(message.error) : null;
          this.suitcError = message.suitcError ? new Error(message.suitcError) : null;
          this.emitStatus(this.ddsAvailable ? "ready" : "pimc");
          return;
        }
        if (message.type === "ready") {
          if (settled) return;
          settled = true;
          finish();
          this.ddsAvailable = Boolean(message.dds);
          this.suitcAvailable = Boolean(message.suitc);
          this.error = message.error ? new Error(message.error) : null;
          this.suitcError = message.suitcError ? new Error(message.suitcError) : null;
          this.emitStatus(this.ddsAvailable ? "ready" : "pimc");
          resolve({ dds: this.ddsAvailable, suitc: this.suitcAvailable, error: this.error });
          return;
        }
        if (message.type === "progress") {
          const pending = this.pending.get(message.id);
          if (pending?.onProgress) {
            try {
              pending.onProgress(message.progress);
            } catch {
              // Ignore progress listener errors
            }
          }
          return;
        }
        if (message.type === "result") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.resolve(message.result);
          return;
        }
        if (message.type === "error") {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          clearTimeout(pending.timeout);
          pending.reject(new Error(message.message || "Hybrid worker failed."));
        }
      };
      worker.onerror = (event) => {
        if (this.worker !== worker) return;
        event?.preventDefault?.();
        const error = new Error(event?.message || "Hybrid worker failed.");
        if (!settled) {
          settled = true;
          finish();
          this.error = error;
          this.emitStatus("error");
          this.terminate();
          reject(error);
          return;
        }
        this.failPending(error);
      };
      worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }

  terminate(reason = null) {
    if (this.initTimeout) {
      clearTimeout(this.initTimeout);
      this.initTimeout = null;
    }
    const cancelInit = this.cancelInit;
    this.cancelInit = null;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.readyPromise = null;
    if (cancelInit) {
      cancelInit(reason || new Error("Hybrid worker terminated."));
    }
  }

  cancel() {
    if (this.pending.size === 0) return;
    const error = new Error("Hybrid search cancelled.");
    this.failPending(error);
    this.terminate(error);
    if (this.options.enabled) {
      this.init().catch(() => {});
    } else {
      this.emitStatus("idle");
    }
  }

  async evaluate(request) {
    if (!this.options.enabled) throw new Error("Hybrid search is disabled.");
    await this.init();
    const id = this.nextId++;
    const timeoutMs = this.options.timeBudgetMs + 2500;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(`Hybrid search timed out after ${timeoutMs} ms.`);
        this.error = error;
        this.emitStatus("error");
        this.failPending(error);
        this.terminate();
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({
        type: "evaluate",
        id,
        request: { ...request, options: { ...this.options } },
      });
    });
  }

  async analyzePostmortem(board, timeoutMs = 30000) {
    if (!this.worker && !this.options.enabled) {
      // Allow on-demand postmortem even if live hybrid search was toggled off.
      const prev = this.options.enabled;
      this.options.enabled = true;
      try {
        await this.init();
      } finally {
        this.options.enabled = prev;
      }
    } else {
      await this.init();
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Postmortem analysis timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({
        type: "postmortem",
        id,
        board,
      });
    });
  }

  async estimateContractOdds(request, { onProgress, timeoutMs = 45000 } = {}) {
    if (!this.worker && !this.options.enabled) {
      const prev = this.options.enabled;
      this.options.enabled = true;
      try {
        await this.init();
      } finally {
        this.options.enabled = prev;
      }
    } else {
      await this.init();
    }
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.worker?.postMessage({ type: "cancel-odds", id });
        reject(new Error(`Odds calculation timed out after ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout, onProgress });
      this.worker.postMessage({
        type: "estimate-odds",
        id,
        request,
      });
    });
    return {
      id,
      promise,
      cancel: () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        clearTimeout(pending.timeout);
        this.worker?.postMessage({ type: "cancel-odds", id });
        pending.reject(new Error("Odds calculation cancelled."));
      },
    };
  }

  async analyzeSuitCombination(request, { timeoutMs = 15000 } = {}) {
    if (!this.worker && !this.options.enabled) {
      const prev = this.options.enabled;
      this.options.enabled = true;
      try {
        await this.init();
      } finally {
        this.options.enabled = prev;
      }
    } else {
      await this.init();
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`SuitC analysis timed out after ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs + 1000);
      this.pending.set(id, { resolve, reject, timeout });
      this.worker.postMessage({
        type: "analyze-suitc",
        id,
        request,
        timeoutMs,
      });
    });
  }
}
