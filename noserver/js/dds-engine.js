import {
  NORTH,
  DENOM_TO_DDS,
  handsToPbn,
  computePar,
} from "./bridge-core.js";

export class DDSEngine {
  constructor() {
    this.worker = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.nextId = 1;
    this.status = "idle"; // idle | loading | ready | error
    this.error = null;
  }

  async init() {
    if (this.readyPromise) return this.readyPromise;
    this.status = "loading";
    this.readyPromise = new Promise((resolve, reject) => {
      try {
        this.worker = new Worker("./js/dds-worker.js");
      } catch (err) {
        this.status = "error";
        this.error = err;
        reject(err);
        return;
      }

      const timer = setTimeout(() => {
        this.status = "error";
        this.error = new Error("DDS WebAssembly worker timed out.");
        reject(this.error);
      }, 15000);

      this.worker.onmessage = (event) => {
        const msg = event.data || {};
        if (msg.type === "ready") {
          clearTimeout(timer);
          if (msg.ok) {
            this.status = "ready";
            resolve(true);
          } else {
            this.status = "error";
            this.error = new Error(msg.error || "DDS WASM init failed.");
            reject(this.error);
          }
          return;
        }
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.type === "result") entry.resolve(msg.value);
        else entry.reject(new Error(msg.message || "DDS solve error"));
      };

      this.worker.onerror = (event) => {
        clearTimeout(timer);
        const err = new Error(event.message || "DDS worker crashed.");
        this.status = "error";
        this.error = err;
        for (const entry of this.pending.values()) entry.reject(err);
        this.pending.clear();
        reject(err);
      };

      this.worker.postMessage({ type: "init" });
    });
    return this.readyPromise;
  }

  async request(type, payload) {
    if (this.status !== "ready") await this.init();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type, id, ...payload });
    });
  }

  async calcTable(hands, vulnerability = "None") {
    const pbn = handsToPbn(hands, NORTH);
    const table = await this.request("calc-table", { pbn });
    const par = computePar(table, vulnerability);
    return { table, par };
  }

  async solvePlays({ hands, denomination, first, trick = [] }) {
    const pbn = handsToPbn(hands, NORTH);
    const trump = DENOM_TO_DDS[denomination];
    return this.request("solve-plays", {
      position: { pbn, trump, first, trick },
    });
  }
}
