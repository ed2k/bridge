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

  function parsePlayTreeSection(lines) {
    const matrixLines = [];
    const branchLines = [];
    let seenPlay = false;

    for (const rawLine of lines) {
      if (!rawLine.trim()) continue;
      if (/\bns=/.test(rawLine) || /^\s*[NESW]:/.test(rawLine)) {
        seenPlay = true;
      }
      if (!seenPlay) {
        matrixLines.push(rawLine);
      } else {
        branchLines.push(rawLine);
      }
    }

    const compactTreeLines = branchLines.map((line) => {
      const nsIdx = line.indexOf("ns=");
      return (nsIdx >= 0 ? line.slice(0, nsIdx) : line).replace(/\s+$/, "");
    });

    // Extract clean opening play summary from first non-empty branch line
    let openingLead = null;
    if (compactTreeLines.length > 0) {
      const firstMatch = compactTreeLines[0].trim().match(/^([NESW]):([AKQJT98765432])/);
      if (firstMatch) {
        openingLead = {
          seat: firstMatch[1],
          card: firstMatch[2],
        };
      }
    }

    return {
      matrixLines,
      branchLines,
      compactTreeLines,
      openingLead,
    };
  }

  function formatGoalsLabel(goals = []) {
    if (!goals.length) return "Optimal play";
    const hasMax = goals.includes("MAX");
    const trickGoals = goals
      .filter((g) => /^N\d+$/i.test(g))
      .map((g) => Number(g.slice(1)))
      .sort((a, b) => b - a);
    const parts = [];
    if (hasMax) parts.push("Max avg tricks");
    for (const n of trickGoals) {
      parts.push(`≥ ${n} trick${n === 1 ? "" : "s"}`);
    }
    return parts.join(" · ");
  }

  function parseFullSuitCReport(stdout) {
    const base = parseSuitCOutput(stdout);
    if (!base) return null;

    const northMatch = stdout.match(/^\s*North\s*:\s*([^\r\n]+)/im);
    const southMatch = stdout.match(/^\s*South\s*:\s*([^\r\n]+)/im);
    const westMatch = stdout.match(/^\s*West\s*:\s*([^\r\n]+)/im);
    const eastMatch = stdout.match(/^\s*East\s*:\s*([^\r\n]+)/im);

    const constraints = [];
    const headerEnd = stdout.indexOf("The optimal results");
    const headerBlock = headerEnd >= 0 ? stdout.slice(0, headerEnd) : "";
    for (const line of headerBlock.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (/^(North|South|West|East|min number|max number|number of plays|Copyright)/i.test(trimmed)) {
        continue;
      }
      constraints.push(trimmed.replace(/\s+/g, " "));
    }

    // Build complete cumulative table from maxTricks down to minTricks
    const cumulativeByTricks = {};
    for (let t = base.maxTricks; t >= base.minTricks; t -= 1) {
      cumulativeByTricks[t] = probAtLeast(base, t);
    }

    // Parse each "The optimum play for: ..." section
    const plays = [];
    const sectionRe = /The optimum play for:\s*([^\r\n]+)\r?\n=+\r?\n([\s\S]*?)(?=\r?\nThe optimum play for:|\s*$)/gi;
    let match;
    while ((match = sectionRe.exec(stdout)) !== null) {
      const goalsRaw = match[1].trim().split(/\s+/).filter(Boolean);
      const bodyLines = match[2].split(/\r?\n/);
      const exactProbs = {};
      let expTricks = null;
      let treeStartIdx = bodyLines.length;

      for (let i = 0; i < bodyLines.length; i += 1) {
        const line = bodyLines[i];
        const tMatch = line.match(/^\s*(\d+)\s+tricks?\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
        if (tMatch) {
          exactProbs[Number(tMatch[1])] = clamp(Number(tMatch[2]) / 100, 0, 1);
          continue;
        }
        const rMatch = line.match(/^\s*Result\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
        if (rMatch) {
          expTricks = Number(rMatch[1]);
          treeStartIdx = i + 1;
          break;
        }
      }

      const playCumProbs = {};
      let running = 0;
      for (let t = base.maxTricks; t >= base.minTricks; t -= 1) {
        running += exactProbs[t] || 0;
        playCumProbs[t] = clamp(running, 0, 1);
      }

      const tree = parsePlayTreeSection(bodyLines.slice(treeStartIdx));
      plays.push({
        id: goalsRaw.join("_"),
        goals: goalsRaw,
        label: formatGoalsLabel(goalsRaw),
        expTricks: Number.isFinite(expTricks) ? expTricks : base.expTricks,
        exactProbs,
        cumulativeProbs: playCumProbs,
        openingLead: tree.openingLead,
        compactTree: tree.compactTreeLines.join("\n"),
        fullTree: [...tree.matrixLines, ...tree.branchLines].join("\n"),
      });
    }

    return {
      north: northMatch ? northMatch[1].trim() : "",
      south: southMatch ? southMatch[1].trim() : "",
      west: westMatch ? westMatch[1].trim() : "",
      east: eastMatch ? eastMatch[1].trim() : "",
      minTricks: base.minTricks,
      maxTricks: base.maxTricks,
      expTricks: base.expTricks,
      playsCount: base.playsCount,
      probsByTricks: cumulativeByTricks,
      constraints,
      plays,
    };
  }

  function sanitizeRankChars(str) {
    const cleaned = String(str || "")
      .toUpperCase()
      .replaceAll("10", "T")
      .replace(/[^AKQJT98765432]/g, "");
    const seen = new Set();
    const out = [];
    for (const ch of "AKQJT98765432") {
      if (cleaned.includes(ch) && !seen.has(ch)) {
        seen.add(ch);
        out.push(ch);
      }
    }
    return out.join("");
  }

  function buildCombinationArgs(options = {}) {
    const north = sanitizeRankChars(options.north);
    const south = sanitizeRankChars(options.south);
    const ew = sanitizeRankChars(options.ew);

    if (!north && !south) {
      throw new Error("Enter at least one card in North or South.");
    }
    if (!ew) {
      throw new Error("At least one opponent (E/W) card is required for SuitC analysis.");
    }
    const overlapCheck = new Set();
    for (const ch of north + south + ew) {
      if (overlapCheck.has(ch)) {
        throw new Error(`Duplicate card "${ch}" across North, South, and E/W.`);
      }
      overlapCheck.add(ch);
    }

    const args = ["-pS"];

    if (options.leadHand === "n" || options.leadHand === "s") {
      const leadCard = sanitizeRankChars(options.leadCard).slice(0, 1);
      const validLeadCard =
        leadCard &&
        ((options.leadHand === "n" && north.includes(leadCard)) ||
          (options.leadHand === "s" && south.includes(leadCard)))
          ? leadCard
          : "";
      args.push(`-L${options.leadHand}${validLeadCard}`);
    }

    const entriesN = Number(options.entriesNorth);
    if (options.entriesNorth !== "" && options.entriesNorth !== null && options.entriesNorth !== undefined && Number.isInteger(entriesN) && entriesN >= 0 && entriesN <= 13) {
      args.push(`-ln${entriesN}`);
    }
    const entriesS = Number(options.entriesSouth);
    if (options.entriesSouth !== "" && options.entriesSouth !== null && options.entriesSouth !== undefined && Number.isInteger(entriesS) && entriesS >= 0 && entriesS <= 13) {
      args.push(`-ls${entriesS}`);
    }

    const wv = Number(options.westVacant);
    if (Number.isInteger(wv) && wv >= 0 && wv < 13) {
      args.push(`-wv${wv}`);
    }
    const ev = Number(options.eastVacant);
    if (Number.isInteger(ev) && ev >= 0 && ev < 13) {
      args.push(`-ev${ev}`);
    }

    const wm = Number(options.westMin);
    if (Number.isInteger(wm) && wm > 0 && wm <= ew.length) {
      args.push(`-wm${wm}`);
    }
    const em = Number(options.eastMin);
    if (Number.isInteger(em) && em > 0 && em <= ew.length) {
      args.push(`-em${em}`);
    }

    const westKnown = sanitizeRankChars(options.westKnown);
    const eastKnown = sanitizeRankChars(options.eastKnown);
    for (const ch of westKnown) {
      if (!ew.includes(ch)) throw new Error(`Known West card "${ch}" must be in the missing E/W cards.`);
      if (eastKnown.includes(ch)) throw new Error(`Card "${ch}" cannot be fixed in both West and East.`);
    }
    for (const ch of eastKnown) {
      if (!ew.includes(ch)) throw new Error(`Known East card "${ch}" must be in the missing E/W cards.`);
    }
    if (westKnown) args.push(`-W${westKnown}`);
    if (eastKnown) args.push(`-E${eastKnown}`);

    const maxTricks = Number(options.maxTricks);
    if (options.maxTricks !== "" && options.maxTricks !== null && options.maxTricks !== undefined && Number.isInteger(maxTricks) && maxTricks >= 1 && maxTricks <= 13) {
      args.push(`-t${maxTricks}`);
    }

    if (options.preferSuitEntries) {
      args.push("-u");
    }

    args.push(north || ".", south || ".", ew);
    return args;
  }

  SuitCBridge.prototype.analyzeSuitCombination = async function analyzeSuitCombination(options = {}) {
    await this.init();
    const args = buildCombinationArgs(options);
    const cacheKey = `full|${args.join(" ")}`;
    const cached = this.cacheGet(cacheKey);
    if (cached !== undefined) {
      return { ...cached, cached: true };
    }

    const started = performance.now();
    const { rc, stdout, stderr } = await this.runSuitC(args);
    const elapsedMs = Math.round(performance.now() - started);
    this.solveCount += 1;

    if (rc !== 0) {
      const msg = (stderr || stdout || `SuitC exited with code ${rc}`).trim();
      throw new Error(msg.split(/\r?\n/)[0] || "SuitC could not solve this combination.");
    }

    const report = parseFullSuitCReport(stdout);
    if (!report) {
      throw new Error("Could not parse SuitC solver output for this combination.");
    }

    const result = {
      ok: true,
      args,
      elapsedMs,
      report,
      rawOutput: stdout,
      cached: false,
    };
    this.cacheSet(cacheKey, result);
    return result;
  };

  const api = {
    SuitCBridge,
    buildCombinationArgs,
    buildEquivalenceMap,
    formatSuitRanks,
    parseFullSuitCReport,
    parseSuitCOutput,
    probAtLeast,
    rankToChar,
    sanitizeRankChars,
  };

  root.SuitCBridgeCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
