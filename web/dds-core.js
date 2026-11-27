(function (root) {
  "use strict";

  const SUIT_ORDER = [3, 2, 1, 0];
  const RANK_LABELS = ["A", "K", "Q", "J", "T", "9", "8", "7", "6", "5", "4", "3", "2"];
  const DENOMINATION_TO_DDS = [3, 2, 1, 0, 4];

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2;
  }

  function cardFromDds(suit, rank) {
    return SUIT_ORDER[suit] * 13 + (rank - 2);
  }

  function toPbn(hands) {
    if (!Array.isArray(hands) || hands.length !== 4) {
      throw new Error("DDS requires four hands.");
    }
    const holdings = hands.map((hand) => {
      if (!Array.isArray(hand)) throw new Error("Invalid DDS hand.");
      return SUIT_ORDER.map((suit) => hand
        .filter((card) => cardSuit(card) === suit)
        .sort((left, right) => cardRank(right) - cardRank(left))
        .map((card) => RANK_LABELS[14 - cardRank(card)])
        .join("")).join(".");
    });
    return `N:${holdings.join(" ")}`;
  }

  class DDSBridge {
    constructor({ factory, wasmBinary, module, cacheLimit = 256 } = {}) {
      this.factory = factory;
      this.wasmBinary = wasmBinary;
      this.module = module ?? null;
      this.cacheLimit = cacheLimit;
      this.cache = new Map();
      this.solveCount = 0;
      this.cacheHits = 0;
      this.error = null;
    }

    async init() {
      if (this.module) return this.module;
      if (typeof this.factory !== "function") throw new Error("DDS module factory is unavailable.");
      this.module = await this.factory({ wasmBinary: this.wasmBinary });
      return this.module;
    }

    ensureReady() {
      if (!this.module) throw new Error("DDS WebAssembly is not initialized.");
      return this.module;
    }

    toPbn(hands) {
      return toPbn(hands);
    }

    cached(key, compute) {
      if (this.cache.has(key)) {
        this.cacheHits += 1;
        return this.cache.get(key);
      }
      const value = compute();
      this.cache.set(key, value);
      if (this.cache.size > this.cacheLimit) {
        this.cache.delete(this.cache.keys().next().value);
      }
      return value;
    }

    calcTable(pbn) {
      const module = this.ensureReady();
      return this.cached(`table:${pbn}`, () => {
        const pointer = module._malloc(20 * 4);
        try {
          const result = module.ccall("dds_web_calc_table", "number", ["string", "number"], [pbn, pointer]);
          if (result !== 1) throw new Error(`DDS table solve failed (${result}).`);
          this.solveCount += 1;
          return Array.from({ length: 20 }, (_, index) => module.getValue(pointer + index * 4, "i32"));
        } finally {
          module._free(pointer);
        }
      });
    }

    solvePlays({ pbn, trump, first, trick = [] }) {
      const module = this.ensureReady();
      if (!Array.isArray(trick) || trick.length > 3) throw new Error("DDS current trick must contain 0–3 cards.");
      const trickCards = trick.map((entry) => typeof entry === "number" ? entry : entry.card);
      const key = `plays:${pbn}:${trump}:${first}:${trickCards.join(",")}`;
      return this.cached(key, () => {
        const pointer = module._malloc((1 + 13 * 3) * 4);
        const slots = [0, 1, 2].map((index) => {
          const card = trickCards[index];
          return card == null ? [0, 0] : [DENOMINATION_TO_DDS[cardSuit(card)], cardRank(card)];
        });
        try {
          const result = module.ccall(
            "dds_web_solve_plays",
            "number",
            ["string", "number", "number", "number", "number", "number", "number", "number", "number", "number"],
            [pbn, trump, first, ...slots.flat(), pointer],
          );
          if (result !== 1) throw new Error(`DDS play solve failed (${result}).`);
          const count = module.getValue(pointer, "i32");
          if (count < 0 || count > 13) throw new Error(`DDS returned ${count} play candidates.`);
          const scores = {};
          for (let index = 0; index < count; index += 1) {
            const offset = pointer + 4 + index * 12;
            const suit = module.getValue(offset, "i32");
            const rank = module.getValue(offset + 4, "i32");
            const score = module.getValue(offset + 8, "i32");
            scores[cardFromDds(suit, rank)] = score;
          }
          this.solveCount += 1;
          return scores;
        } finally {
          module._free(pointer);
        }
      });
    }
  }

  const api = {
    DDSBridge,
    DENOMINATION_TO_DDS,
    SUIT_ORDER,
    cardFromDds,
    cardRank,
    cardSuit,
    toPbn,
  };
  root.DDSBridgeCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
