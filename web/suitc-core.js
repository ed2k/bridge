(function (root) {
  "use strict";

  const RANK_CHARS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function rankToChar(rank) {
    if (!Number.isInteger(rank) || rank < 2 || rank > 14) {
      throw new Error(`Invalid SuitC rank: ${rank}`);
    }
    return RANK_CHARS[rank - 2];
  }

  function formatSuitRanks(ranks) {
    return [...new Set(ranks)]
      .filter((r) => Number.isInteger(r) && r >= 2 && r <= 14)
      .sort((a, b) => b - a)
      .map(rankToChar)
      .join("");
  }

  function parseSuitCOutput(stdout) {
    if (!stdout || typeof stdout !== "string") return null;
    const minMatch = stdout.match(/min number of tricks:\s*(\d+)/i);
    const maxMatch = stdout.match(/max number of tricks:\s*(\d+)/i);
    const playsMatch = stdout.match(/number of plays\s*:\s*(\d+)/i);
    if (!minMatch || !maxMatch) return null;

    const minTricks = Number(minMatch[1]);
    const maxTricks = Number(maxMatch[1]);
    const playsCount = playsMatch ? Number(playsMatch[1]) : 0;

    const optimalIdx = stdout.indexOf("The optimal results");
    const section = optimalIdx >= 0 ? stdout.slice(optimalIdx) : stdout;
    const probsByTricks = {};
    let expTricks = null;

    for (const line of section.split(/\r?\n/)) {
      if (/^The optimum play for:/i.test(line.trim())) break;
      const trickMatch = line.match(/^\s*(\d+)\s+tricks?\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
      if (trickMatch) {
        probsByTricks[Number(trickMatch[1])] = clamp(Number(trickMatch[2]) / 100, 0, 1);
        continue;
      }
      const resMatch = line.match(/^\s*Result\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
      if (resMatch) {
        expTricks = Number(resMatch[1]);
        break;
      }
    }

    if (!Number.isFinite(expTricks)) return null;
    return {
      minTricks,
      maxTricks,
      expTricks,
      probsByTricks,
      playsCount,
    };
  }

  function probAtLeast(parsed, targetTricks) {
    if (!parsed) return 0;
    const t = Math.round(targetTricks);
    if (t <= parsed.minTricks) return 1;
    if (t > parsed.maxTricks) return 0;
    if (Object.prototype.hasOwnProperty.call(parsed.probsByTricks, t)) {
      return parsed.probsByTricks[t];
    }
    return 0;
  }

  /**
   * Maps each rank in `myRanks` to a canonical representative rank within its
   * touching-equivalent group (no intervening card held by partner or opponents).
   */
  function buildEquivalenceMap(myRanks, partnerRanks, missingRanks) {
    const mySet = new Set(myRanks);
    const otherSet = new Set([...partnerRanks, ...missingRanks]);
    const sortedMine = [...mySet].sort((a, b) => b - a);
    const map = new Map();
    if (!sortedMine.length) return map;

    let groupRep = sortedMine[0];
    map.set(groupRep, groupRep);
    for (let i = 1; i < sortedMine.length; i += 1) {
      const prev = sortedMine[i - 1];
      const curr = sortedMine[i];
      let blocked = false;
      for (let r = curr + 1; r < prev; r += 1) {
        if (otherSet.has(r)) {
          blocked = true;
          break;
        }
      }
      if (blocked) groupRep = curr;
      map.set(curr, groupRep);
    }
    return map;
  }

  class SuitCBridge {
    constructor({ factory, wasmBinary, compiledModule, cacheLimit = 512 } = {}) {
      this.factory = factory;
      this.wasmBinary = wasmBinary || null;
      this.compiledModule = compiledModule || null;
      this.cacheLimit = cacheLimit;
      this.cache = new Map();
      this.solveCount = 0;
      this.cacheHits = 0;
      this.error = null;
    }

    async init() {
      if (this.compiledModule) return this.compiledModule;
      if (typeof this.factory !== "function") {
        throw new Error("SuitC module factory is unavailable.");
      }
      if (!this.wasmBinary) {
        throw new Error("SuitC WebAssembly binary is unavailable.");
      }
      this.compiledModule = await WebAssembly.compile(this.wasmBinary);
      return this.compiledModule;
    }

    ensureReady() {
      if (!this.compiledModule || typeof this.factory !== "function") {
        throw new Error("SuitC WebAssembly is not initialized.");
      }
    }

    cacheGet(key) {
      if (!this.cache.has(key)) return undefined;
      const value = this.cache.get(key);
      this.cache.delete(key);
      this.cache.set(key, value);
      this.cacheHits += 1;
      return value;
    }

    cacheSet(key, value) {
      if (this.cache.has(key)) this.cache.delete(key);
      this.cache.set(key, value);
      while (this.cache.size > this.cacheLimit) {
        const oldest = this.cache.keys().next().value;
        this.cache.delete(oldest);
      }
    }

    async runSuitC(args) {
      this.ensureReady();
      const stdout = [];
      const stderr = [];
      const compiled = this.compiledModule;

      const mod = await this.factory({
        noInitialRun: true,
        print: (text) => stdout.push(String(text)),
        printErr: (text) => stderr.push(String(text)),
        instantiateWasm: (imports, successCallback) => {
          WebAssembly.instantiate(compiled, imports).then(
            (instance) => successCallback(instance, compiled),
            (err) => {
              stderr.push(err?.message || String(err));
            },
          );
          return {};
        },
      });

      let rc = 0;
      try {
        rc = mod.callMain(args);
      } catch (err) {
        if (err && typeof err.status === "number") {
          rc = err.status;
        } else {
          throw err;
        }
      }

      return {
        rc,
        stdout: stdout.join("\n"),
        stderr: stderr.join("\n"),
      };
    }

    async solveSingleLead({ northStr, southStr, ewStr, leadChar, westVacant, eastVacant }) {
      const useVacant = Number.isInteger(westVacant)
        && Number.isInteger(eastVacant)
        && westVacant >= 0
        && westVacant <= 13
        && eastVacant >= 0
        && eastVacant <= 13
        && (westVacant + eastVacant) >= ewStr.length
        && (westVacant < 13 || eastVacant < 13);

      const wvKey = useVacant ? westVacant : 13;
      const evKey = useVacant ? eastVacant : 13;
      const cacheKey = `${northStr}|${southStr}|${ewStr}|wv=${wvKey}|ev=${evKey}|L=${leadChar}`;
      const cached = this.cacheGet(cacheKey);
      if (cached !== undefined) return { parsed: cached, solved: false };

      const args = [`-Ls${leadChar}`, "-r"];
      if (useVacant) {
        args.push(`-wv${westVacant}`, `-ev${eastVacant}`);
      }
      args.push(northStr, southStr, ewStr);

      const { rc, stdout } = await this.runSuitC(args);
      this.solveCount += 1;
      if (rc !== 0) {
        this.cacheSet(cacheKey, null);
        return { parsed: null, solved: true };
      }
      const parsed = parseSuitCOutput(stdout);
      this.cacheSet(cacheKey, parsed);
      return { parsed, solved: true };
    }

    async evaluateSuitLeads({
      myRanks,
      partnerRanks,
      missingRanks,
      candidateRanks,
      westVacant,
      eastVacant,
      neededTricks,
      budgetMs = 600,
    }) {
      await this.init();
      const myUnique = [...new Set(myRanks)].filter((r) => Number.isInteger(r) && r >= 2 && r <= 14);
      const partnerUnique = [...new Set(partnerRanks)].filter((r) => Number.isInteger(r) && r >= 2 && r <= 14);
      const missingUnique = [...new Set(missingRanks)].filter((r) => Number.isInteger(r) && r >= 2 && r <= 14);

      if (!myUnique.length || !partnerUnique.length || missingUnique.length < 2 || missingUnique.length > 8) {
        return { results: {}, solves: 0, cacheHits: 0, timedOut: false };
      }

      const northStr = formatSuitRanks(partnerUnique);
      const southStr = formatSuitRanks(myUnique);
      const ewStr = formatSuitRanks(missingUnique);
      const maxPossible = Math.max(myUnique.length, partnerUnique.length);
      const targetTricks = clamp(
        Number.isFinite(Number(neededTricks)) ? Math.round(Number(neededTricks)) : Math.max(1, maxPossible - 1),
        1,
        maxPossible,
      );

      const requested = (candidateRanks && candidateRanks.length ? candidateRanks : myUnique)
        .filter((r) => myUnique.includes(r));
      const eqMap = buildEquivalenceMap(myUnique, partnerUnique, missingUnique);
      const uniqueReps = [...new Set(requested.map((r) => eqMap.get(r) ?? r))];

      const started = performance.now();
      const cacheHitsBefore = this.cacheHits;
      let solves = 0;
      let timedOut = false;
      const repParsed = new Map();

      for (const repRank of uniqueReps) {
        if (repParsed.size > 0 && (performance.now() - started) >= budgetMs) {
          timedOut = true;
          break;
        }
        const leadChar = rankToChar(repRank);
        const { parsed, solved } = await this.solveSingleLead({
          northStr,
          southStr,
          ewStr,
          leadChar,
          westVacant,
          eastVacant,
        });
        if (solved) solves += 1;
        if (parsed) repParsed.set(repRank, parsed);
      }

      const results = {};
      for (const rank of requested) {
        const rep = eqMap.get(rank) ?? rank;
        const parsed = repParsed.get(rep);
        if (!parsed) continue;
        results[rank] = {
          expTricks: parsed.expTricks,
          safetyProb: probAtLeast(parsed, targetTricks),
          targetTricks,
          minTricks: parsed.minTricks,
          maxTricks: parsed.maxTricks,
          probsByTricks: parsed.probsByTricks,
          source: "suitc-wasm",
        };
      }

      return {
        results,
        solves,
        cacheHits: this.cacheHits - cacheHitsBefore,
        timedOut,
      };
    }
  }

  const api = {
    SuitCBridge,
    buildEquivalenceMap,
    formatSuitRanks,
    parseSuitCOutput,
    probAtLeast,
    rankToChar,
  };

  root.SuitCBridgeCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
