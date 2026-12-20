/* Dedicated Web Worker for standalone DoubleDummySolver WASM */
importScripts("../assets/dds/dds_web_wasm.js");

const SUIT_ORDER = [3, 2, 1, 0];
const DENOM_TO_DDS = [3, 2, 1, 0, 4];

let mod = null;
const cache = new Map();
const CACHE_LIMIT = 512;

function cardSuit(c) { return Math.floor(c / 13); }
function cardRank(c) { return (c % 13) + 2; }
function cardFromDds(suit, rank) { return SUIT_ORDER[suit] * 13 + (rank - 2); }

function cached(key, fn) {
  if (cache.has(key)) {
    const val = cache.get(key);
    cache.delete(key);
    cache.set(key, val);
    return val;
  }
  const val = fn();
  cache.set(key, val);
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value);
  }
  return val;
}

async function ensureInit() {
  if (mod) return mod;
  const resp = await fetch(new URL("../assets/dds/dds_web_wasm.wasm", self.location.href));
  if (!resp.ok) throw new Error(`Failed to fetch DDS WASM (${resp.status})`);
  const wasmBinary = await resp.arrayBuffer();
  mod = await createDdsModule({ wasmBinary });
  return mod;
}

function calcTable(pbn) {
  return cached(`table:${pbn}`, () => {
    const ptr = mod._malloc(20 * 4);
    try {
      const rc = mod.ccall("dds_web_calc_table", "number", ["string", "number"], [pbn, ptr]);
      if (rc !== 1) throw new Error(`DDS calcTable failed (${rc})`);
      return Array.from({ length: 20 }, (_, i) => mod.getValue(ptr + i * 4, "i32"));
    } finally {
      mod._free(ptr);
    }
  });
}

function solvePlays({ pbn, trump, first, trick = [] }) {
  const trickCards = trick.map((t) => (typeof t === "number" ? t : t.card));
  const key = `plays:${pbn}:${trump}:${first}:${trickCards.join(",")}`;
  return cached(key, () => {
    const ptr = mod._malloc((1 + 13 * 3) * 4);
    const slots = [0, 1, 2].map((i) => {
      const c = trickCards[i];
      return c == null ? [0, 0] : [DENOM_TO_DDS[cardSuit(c)], cardRank(c)];
    });
    try {
      const rc = mod.ccall(
        "dds_web_solve_plays",
        "number",
        ["string", "number", "number", "number", "number", "number", "number", "number", "number", "number"],
        [pbn, trump, first, ...slots.flat(), ptr],
      );
      if (rc !== 1) throw new Error(`DDS solvePlays failed (${rc})`);
      const count = mod.getValue(ptr, "i32");
      const scores = {};
      for (let i = 0; i < count; i += 1) {
        const off = ptr + 4 + i * 12;
        const s = mod.getValue(off, "i32");
        const r = mod.getValue(off + 4, "i32");
        const sc = mod.getValue(off + 8, "i32");
        scores[cardFromDds(s, r)] = sc;
      }
      return scores;
    } finally {
      mod._free(ptr);
    }
  });
}

self.onmessage = async (event) => {
  const msg = event.data || {};
  try {
    await ensureInit();
    if (msg.type === "init") {
      self.postMessage({ type: "ready", ok: true });
      return;
    }
    if (msg.type === "calc-table") {
      const value = calcTable(msg.pbn);
      self.postMessage({ type: "result", id: msg.id, value });
      return;
    }
    if (msg.type === "solve-plays") {
      const value = solvePlays(msg.position);
      self.postMessage({ type: "result", id: msg.id, value });
      return;
    }
  } catch (err) {
    if (msg.type === "init") {
      self.postMessage({ type: "ready", ok: false, error: err?.message || String(err) });
    } else {
      self.postMessage({ type: "error", id: msg.id, message: err?.message || String(err) });
    }
  }
};
