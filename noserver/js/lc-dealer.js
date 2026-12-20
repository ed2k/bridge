import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  SEAT_NAMES,
  SEAT_LETTERS,
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  NT,
  SUIT_ORDER_DESC,
  SUIT_SYMBOLS,
  RANK_CHARS,
  CHAR_TO_RANK,
  cardSuit,
  cardRank,
  makeCard,
  sortHandDesc,
  formatContract,
  parseContractString,
} from "./bridge-core.js";
import { computeLcHandStats, isBalancedHand } from "./lc-eval.js";

const LIBRARY_STORAGE_KEY = "lc_pattern_library_v1";

export const SUIT_PAIRS = [
  { key: "SH", s1: SPADES, s2: HEARTS, label: "♠ vs ♥" },
  { key: "SD", s1: SPADES, s2: DIAMONDS, label: "♠ vs ♦" },
  { key: "SC", s1: SPADES, s2: CLUBS, label: "♠ vs ♣" },
  { key: "HD", s1: HEARTS, s2: DIAMONDS, label: "♥ vs ♦" },
  { key: "HC", s1: HEARTS, s2: CLUBS, label: "♥ vs ♣" },
  { key: "DC", s1: DIAMONDS, s2: CLUBS, label: "♦ vs ♣" },
];

export const REL_OPS = [
  { value: "", label: "Any" },
  { value: ">", label: ">" },
  { value: ">=", label: ">=" },
  { value: "=", label: "=" },
  { value: "<=", label: "<=" },
  { value: "<", label: "<" },
];

export function createDefaultPattern() {
  return {
    excluded: false,
    ruleOf: "none", // none | rule20 | rule22
    hcp: "0-37",
    ltc: "0-12",
    zar: "0-80",
    tp: "0-40",
    kr: "0-40",
    keys: "0-5",
    aces: "0-4",
    kings: "0-4",
    controls: "0-12",
    trump: NT,
    dummyPt: false,
    suits: [
      { len: "0-13", honors: "", always: "", never: "", bidSuit: false }, // C
      { len: "0-13", honors: "", always: "", never: "", bidSuit: false }, // D
      { len: "0-13", honors: "", always: "", never: "", bidSuit: false }, // H
      { len: "0-13", honors: "", always: "", never: "", bidSuit: false }, // S
    ],
    balanced: false,
    bal5422: false,
    balSingHonor: false,
    bal6Minor: false,
    bal5Major: false,
    relLen: { SH: "", SD: "", SC: "", HD: "", HC: "", DC: "" },
    twoSuitHcp: { SH: "", SD: "", SC: "", HD: "", HC: "", DC: "" },
    techContract: "", // e.g. "4H N" for Tech Mode per-pattern North contract
  };
}

export function clonePattern(p) {
  const def = createDefaultPattern();
  if (!p) return def;
  return {
    ...def,
    ...p,
    suits: [0, 1, 2, 3].map((i) => ({
      ...def.suits[i],
      ...(p.suits?.[i] || {}),
    })),
    relLen: { ...def.relLen, ...(p.relLen || {}) },
    twoSuitHcp: { ...def.twoSuitHcp, ...(p.twoSuitHcp || {}) },
  };
}

export function createDefaultSeatConfig(seat) {
  return {
    seat,
    usePatterns: true,
    patternName: "",
    patterns: [createDefaultPattern()],
    fixedCards: [], // array of card IDs (0..51), up to 13
  };
}

export function cloneSeatConfig(cfg) {
  return {
    seat: cfg.seat,
    usePatterns: Boolean(cfg.usePatterns),
    patternName: cfg.patternName || "",
    patterns: (cfg.patterns?.length ? cfg.patterns : [createDefaultPattern()]).map(clonePattern),
    fixedCards: sortHandDesc(cfg.fixedCards || []),
  };
}

/**
 * Parse a range string like "15-17", "12+", "8", or "" into [min, max].
 */
export function parseRange(str, defMin = 0, defMax = 100) {
  const s = String(str ?? "").trim();
  if (!s || s === "-") return [defMin, defMax];
  if (s.endsWith("+")) {
    const lo = Number(s.slice(0, -1));
    return Number.isFinite(lo) ? [lo, defMax] : [defMin, defMax];
  }
  const idx = s.indexOf("-");
  if (idx > 0) {
    const lo = Number(s.slice(0, idx));
    const hi = Number(s.slice(idx + 1));
    if (Number.isFinite(lo) && Number.isFinite(hi)) return [Math.min(lo, hi), Math.max(lo, hi)];
    return [defMin, defMax];
  }
  const exact = Number(s);
  return Number.isFinite(exact) ? [exact, exact] : [defMin, defMax];
}

export function parseSuitCardsString(suit, str) {
  const s = String(str ?? "").toUpperCase().replace(/[^AKQJT2-9]/g, "");
  const out = [];
  const seen = new Set();
  for (const ch of s) {
    const rank = CHAR_TO_RANK[ch];
    if (!rank) continue;
    const cid = makeCard(suit, rank);
    if (!seen.has(cid)) {
      seen.add(cid);
      out.push(cid);
    }
  }
  return out;
}

export function isPatternRandom(p) {
  const def = createDefaultPattern();
  if (p.excluded || p.ruleOf !== "none" || p.balanced || p.techContract) return false;
  for (const k of ["hcp", "ltc", "zar", "tp", "kr", "keys", "aces", "kings", "controls"]) {
    if (String(p[k]).trim() !== def[k]) return false;
  }
  for (let s = 0; s < 4; s += 1) {
    const ps = p.suits[s];
    if (ps.len !== "0-13" || ps.honors || ps.always || ps.never || ps.bidSuit) return false;
  }
  for (const pair of SUIT_PAIRS) {
    if (p.relLen[pair.key] || p.twoSuitHcp[pair.key]) return false;
  }
  return true;
}

export function isSeatRandom(cfg) {
  return cfg.usePatterns && cfg.patterns.length === 1 && isPatternRandom(cfg.patterns[0]);
}

export function formatHandSummary(cfg) {
  if (!cfg.usePatterns) {
    const cards = sortHandDesc(cfg.fixedCards || []);
    if (!cards.length) return "Fixed hand (empty — click Define to deal 13 cards)";
    const parts = SUIT_ORDER_DESC.map((s) => {
      const ranks = cards
        .filter((c) => cardSuit(c) === s)
        .sort((a, b) => cardRank(b) - cardRank(a))
        .map((c) => RANK_CHARS[c % 13])
        .join("");
      return `${SUIT_SYMBOLS[s]}${ranks || "—"}`;
    });
    return `${parts.join(" ")} (${cards.length}/13)`;
  }

  if (isSeatRandom(cfg)) return "Totally Random";
  if (cfg.patternName) return cfg.patternName;
  if (cfg.patterns.length > 1) return `${cfg.patterns.length} Patterns`;

  const p = cfg.patterns[0];
  const def = createDefaultPattern();
  const bits = [];
  if (p.excluded) bits.push("EXCL");
  if (p.ruleOf === "rule20") bits.push("Rule of 20");
  if (p.ruleOf === "rule22") bits.push("Rule of 22");
  if (p.hcp !== def.hcp) bits.push(`${p.hcp} HCP`);
  if (p.tp !== def.tp) bits.push(`${p.tp} ${p.dummyPt ? "Dummy" : "Decl"} TP`);
  if (p.kr !== def.kr) bits.push(`${p.kr} KR`);
  if (p.ltc !== def.ltc) bits.push(`${p.ltc} LTC`);
  if (p.zar !== def.zar) bits.push(`${p.zar} Zar`);
  if (p.keys !== def.keys) bits.push(`${p.keys} Keys`);
  if (p.aces !== def.aces) bits.push(`${p.aces} Aces`);
  if (p.kings !== def.kings) bits.push(`${p.kings} Kings`);
  if (p.controls !== def.controls) bits.push(`${p.controls} Ctrls`);
  if (p.balanced) {
    const mods = [];
    if (p.bal5422) mods.push("5422");
    if (p.balSingHonor) mods.push("stiff H");
    if (p.bal6Minor) mods.push("6m");
    if (p.bal5Major) mods.push("5M");
    bits.push(mods.length ? `Bal (${mods.join(", ")})` : "Balanced");
  }
  for (const s of SUIT_ORDER_DESC) {
    const ps = p.suits[s];
    if (ps.len !== "0-13" || ps.honors || ps.always || ps.never || ps.bidSuit) {
      let t = SUIT_SYMBOLS[s];
      if (ps.len !== "0-13") t += ps.len;
      if (ps.honors) t += `[${ps.honors}]`;
      if (ps.always) t += `+${ps.always.toUpperCase()}`;
      if (ps.never) t += `-${ps.never.toUpperCase()}`;
      if (ps.bidSuit) t += "✓";
      bits.push(t);
    }
  }
  for (const pair of SUIT_PAIRS) {
    if (p.relLen[pair.key]) {
      bits.push(`${SUIT_SYMBOLS[pair.s1]}${p.relLen[pair.key]}${SUIT_SYMBOLS[pair.s2]}`);
    }
    if (p.twoSuitHcp[pair.key]) {
      bits.push(`${SUIT_SYMBOLS[pair.s1]}${SUIT_SYMBOLS[pair.s2]}:${p.twoSuitHcp[pair.key]} HCP`);
    }
  }
  if (p.techContract) bits.push(`→ ${p.techContract}`);
  return bits.length ? bits.join(", ") : "Totally Random";
}

/**
 * Compile a pattern into fast numeric bounds for hot-loop checking.
 */
function compilePattern(p, keyTrump = NT) {
  const def = createDefaultPattern();
  const hcp = parseRange(p.hcp, 0, 37);
  const ltc = parseRange(p.ltc, 0, 12);
  const zar = parseRange(p.zar, 0, 80);
  const tp = parseRange(p.tp, 0, 40);
  const kr = parseRange(p.kr, 0, 40);
  const keys = parseRange(p.keys, 0, 5);
  const aces = parseRange(p.aces, 0, 4);
  const kings = parseRange(p.kings, 0, 4);
  const controls = parseRange(p.controls, 0, 12);
  const suitLen = [0, 1, 2, 3].map((s) => parseRange(p.suits[s].len, 0, 13));
  const suitAlways = [0, 1, 2, 3].flatMap((s) => parseSuitCardsString(s, p.suits[s].always));
  const suitNever = [0, 1, 2, 3].flatMap((s) => parseSuitCardsString(s, p.suits[s].never));

  // Suit honor quality: LeadCaptain uses 2-digit NM where N=min honors in top M (e.g. 23 = 2 of top 3),
  // or also allow simple "N-M" HCP range if user writes e.g. "3-6".
  const suitHonors = [0, 1, 2, 3].map((s) => {
    const raw = String(p.suits[s].honors || "").trim();
    if (!raw) return null;
    if (/^[1-5][1-5]$/.test(raw)) {
      const need = Number(raw[0]);
      const topN = Number(raw[1]);
      if (need <= topN) return { kind: "top", need, topN };
    }
    const [lo, hi] = parseRange(raw, 0, 10);
    return { kind: "hcp", lo, hi };
  });

  const relLen = SUIT_PAIRS
    .filter((pair) => p.relLen[pair.key])
    .map((pair) => ({ s1: pair.s1, s2: pair.s2, op: p.relLen[pair.key] }));

  const twoSuitHcp = SUIT_PAIRS
    .filter((pair) => p.twoSuitHcp[pair.key])
    .map((pair) => {
      const [lo, hi] = parseRange(p.twoSuitHcp[pair.key], 0, 20);
      return { s1: pair.s1, s2: pair.s2, lo, hi };
    });

  return {
    raw: p,
    excluded: Boolean(p.excluded),
    isRandom: isPatternRandom(p),
    ruleOf: p.ruleOf,
    hcp,
    checkHcp: p.hcp !== def.hcp,
    ltc,
    checkLtc: p.ltc !== def.ltc,
    zar,
    checkZar: p.zar !== def.zar,
    tp,
    checkTp: p.tp !== def.tp,
    kr,
    checkKr: p.kr !== def.kr,
    keys,
    checkKeys: p.keys !== def.keys,
    aces,
    checkAces: p.aces !== def.aces,
    kings,
    checkKings: p.kings !== def.kings,
    controls,
    checkControls: p.controls !== def.controls,
    trump: p.trump ?? NT,
    dummyPt: Boolean(p.dummyPt),
    keyTrump,
    suitLen,
    suitAlways,
    suitNever,
    suitHonors,
    balanced: Boolean(p.balanced),
    balOpts: {
      allow5422: Boolean(p.bal5422),
      allowSingHonor: Boolean(p.balSingHonor),
      allow6Minor: Boolean(p.bal6Minor),
      allow5Major: Boolean(p.bal5Major),
    },
    relLen,
    twoSuitHcp,
  };
}

function matchesCompiledPattern(cards, cp, adjustments) {
  if (cp.isRandom) return true;

  // Fast suit-length & always/never check before full stats
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < cards.length; i += 1) {
    counts[cardSuit(cards[i])] += 1;
  }
  for (let s = 0; s < 4; s += 1) {
    const len = counts[s];
    if (len < cp.suitLen[s][0] || len > cp.suitLen[s][1]) return false;
  }
  for (const c of cp.suitAlways) {
    if (!cards.includes(c)) return false;
  }
  for (const c of cp.suitNever) {
    if (cards.includes(c)) return false;
  }
  for (const rl of cp.relLen) {
    const a = counts[rl.s1];
    const b = counts[rl.s2];
    if (rl.op === ">" && !(a > b)) return false;
    if (rl.op === ">=" && !(a >= b)) return false;
    if (rl.op === "=" && !(a === b)) return false;
    if (rl.op === "<=" && !(a <= b)) return false;
    if (rl.op === "<" && !(a < b)) return false;
  }

  const stats = computeLcHandStats(cards, {
    trump: cp.trump,
    dummyPt: cp.dummyPt,
    adjustments,
  });

  if (cp.checkHcp && (stats.hcp < cp.hcp[0] || stats.hcp > cp.hcp[1])) return false;
  if (cp.checkTp && (stats.tp < cp.tp[0] || stats.tp > cp.tp[1])) return false;
  if (cp.checkKr && (stats.kr < cp.kr[0] || stats.kr > cp.kr[1])) return false;
  if (cp.checkLtc && (stats.ltc < cp.ltc[0] || stats.ltc > cp.ltc[1])) return false;
  if (cp.checkZar && (stats.zar < cp.zar[0] || stats.zar > cp.zar[1])) return false;
  if (cp.checkAces && (stats.aces < cp.aces[0] || stats.aces > cp.aces[1])) return false;
  if (cp.checkKings && (stats.kings < cp.kings[0] || stats.kings > cp.kings[1])) return false;
  if (cp.checkControls && (stats.controls < cp.controls[0] || stats.controls > cp.controls[1])) return false;
  if (cp.checkKeys) {
    const kc = stats.keyCardsFor(cp.keyTrump !== NT ? cp.keyTrump : cp.trump);
    if (kc < cp.keys[0] || kc > cp.keys[1]) return false;
  }
  if (cp.ruleOf === "rule20" && !stats.rule20) return false;
  if (cp.ruleOf === "rule22" && !stats.rule22) return false;
  if (cp.balanced && !isBalancedHand(stats, cp.balOpts)) return false;

  for (let s = 0; s < 4; s += 1) {
    const sh = cp.suitHonors[s];
    if (!sh) continue;
    if (sh.kind === "top") {
      // Count how many of the top `topN` cards (14 down to 14-topN+1) are held
      const threshold = 15 - sh.topN;
      let held = 0;
      for (const r of stats.suits[s]) {
        if (r >= threshold) held += 1;
      }
      if (held < sh.need) return false;
    } else {
      const val = stats.suitHcp[s];
      if (val < sh.lo || val > sh.hi) return false;
    }
  }

  for (const tsh of cp.twoSuitHcp) {
    const tot = stats.suitHcp[tsh.s1] + stats.suitHcp[tsh.s2];
    if (tot < tsh.lo || tot > tsh.hi) return false;
  }

  return true;
}

/**
 * Check if a hand satisfies a seat's compiled include/exclude patterns.
 * Returns the matched included pattern index (0..n-1) or -1 if failed.
 */
function matchSeatPatterns(cards, compiledSeat, adjustments) {
  if (!compiledSeat.usePatterns) return 0;
  // Must NOT match any excluded pattern
  for (const cp of compiledSeat.excluded) {
    if (matchesCompiledPattern(cards, cp, adjustments)) return -1;
  }
  // Must match at least one included pattern
  for (let i = 0; i < compiledSeat.included.length; i += 1) {
    if (matchesCompiledPattern(cards, compiledSeat.included[i], adjustments)) {
      return compiledSeat.included[i].origIndex;
    }
  }
  return -1;
}

/**
 * Validate 4-seat hand configurations before dealing.
 * Returns { ok: boolean, error?: string }.
 */
export function validateHandsConfig(seatConfigs, { mode = "bidding" } = {}) {
  const fixedOwners = new Map();

  for (let s = 0; s < 4; s += 1) {
    const cfg = seatConfigs[s];
    if (mode === "lead" && s === SOUTH && cfg.usePatterns) {
      return { ok: false, error: "South must be a fixed 13-card hand when simulating Opening Leads." };
    }
    if (!cfg.usePatterns) {
      if ((cfg.fixedCards?.length || 0) !== 13) {
        return { ok: false, error: `${SEAT_NAMES[s]} must have exactly 13 cards (currently ${cfg.fixedCards?.length || 0}).` };
      }
      for (const cid of cfg.fixedCards) {
        if (fixedOwners.has(cid)) {
          return {
            ok: false,
            error: `Duplicate card dealt to both ${SEAT_NAMES[fixedOwners.get(cid)]} and ${SEAT_NAMES[s]}.`,
          };
        }
        fixedOwners.set(cid, s);
      }
    } else {
      const hasIncluded = (cfg.patterns || []).some((p) => !p.excluded);
      if (!hasIncluded) {
        return { ok: false, error: `${SEAT_NAMES[s]} must have at least one Included pattern.` };
      }
      // Check always vs never conflict within same pattern
      for (let i = 0; i < cfg.patterns.length; i += 1) {
        const p = cfg.patterns[i];
        let minSum = 0;
        let maxSum = 0;
        for (let suit = 0; suit < 4; suit += 1) {
          const [lo, hi] = parseRange(p.suits[suit].len, 0, 13);
          minSum += lo;
          maxSum += hi;
          const alw = parseSuitCardsString(suit, p.suits[suit].always);
          const nev = new Set(parseSuitCardsString(suit, p.suits[suit].never));
          for (const c of alw) {
            if (nev.has(c)) {
              return { ok: false, error: `${SEAT_NAMES[s]} Pattern #${i + 1}: same card in Always and Never.` };
            }
            if (!p.excluded && fixedOwners.has(c) && cfg.patterns.filter((x) => !x.excluded).length === 1) {
              return {
                ok: false,
                error: `${SEAT_NAMES[s]} Always-Have card is already fixed in ${SEAT_NAMES[fixedOwners.get(c)]}.`,
              };
            }
          }
        }
        if (minSum > 13) {
          return { ok: false, error: `${SEAT_NAMES[s]} Pattern #${i + 1}: minimum suit lengths sum to ${minSum} (> 13).` };
        }
        if (maxSum < 13) {
          return { ok: false, error: `${SEAT_NAMES[s]} Pattern #${i + 1}: maximum suit lengths sum to ${maxSum} (< 13).` };
        }
      }
    }
  }

  // Cross-seat min/max suit length feasibility
  for (let suit = 0; suit < 4; suit += 1) {
    let minTotal = 0;
    let maxTotal = 0;
    for (let s = 0; s < 4; s += 1) {
      const cfg = seatConfigs[s];
      if (!cfg.usePatterns) {
        const cnt = cfg.fixedCards.filter((c) => cardSuit(c) === suit).length;
        minTotal += cnt;
        maxTotal += cnt;
      } else {
        const inc = cfg.patterns.filter((p) => !p.excluded);
        let lo = 13;
        let hi = 0;
        for (const p of inc) {
          const [pl, ph] = parseRange(p.suits[suit].len, 0, 13);
          if (pl < lo) lo = pl;
          if (ph > hi) hi = ph;
        }
        minTotal += lo;
        maxTotal += hi;
      }
    }
    if (minTotal > 13) {
      return { ok: false, error: `Minimum ${SUIT_SYMBOLS[suit]} lengths across all 4 seats exceed 13 (${minTotal}).` };
    }
    if (maxTotal < 13) {
      return { ok: false, error: `Maximum ${SUIT_SYMBOLS[suit]} lengths across all 4 seats are under 13 (${maxTotal}).` };
    }
  }

  return { ok: true };
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Generate `count` deals matching all 4 seat configs asynchronously (yielding periodically so UI stays responsive).
 */
export async function generateConstrainedDeals({
  seatConfigs,
  count = 50,
  adjustments,
  keyTrump = NT,
  bruteForce = false,
  maxAttempts = 2000000,
  signal = null,
  onProgress = null,
}) {
  const startTime = performance.now();

  // Compile patterns per seat
  const compiled = seatConfigs.map((cfg) => {
    const included = [];
    const excluded = [];
    if (cfg.usePatterns) {
      cfg.patterns.forEach((p, idx) => {
        const cp = compilePattern(p, keyTrump);
        cp.origIndex = idx;
        if (cp.excluded) excluded.push(cp);
        else included.push(cp);
      });
    }
    return {
      seat: cfg.seat,
      usePatterns: cfg.usePatterns,
      fixedCards: cfg.usePatterns ? [] : [...cfg.fixedCards],
      included,
      excluded,
    };
  });

  // Pre-deal fixed hands and (if not bruteForce) guaranteed Always-Have cards when a seat has 1 included pattern
  const preDealt = [[], [], [], []];
  const preUsed = new Set();
  for (let s = 0; s < 4; s += 1) {
    if (!compiled[s].usePatterns) {
      preDealt[s] = [...compiled[s].fixedCards];
      for (const c of preDealt[s]) preUsed.add(c);
    } else if (!bruteForce && compiled[s].included.length === 1) {
      const alw = compiled[s].included[0].suitAlways;
      for (const c of alw) {
        if (!preUsed.has(c)) {
          preDealt[s].push(c);
          preUsed.add(c);
        }
      }
    }
  }

  const remainingDeck = [];
  for (let c = 0; c < 52; c += 1) {
    if (!preUsed.has(c)) remainingDeck.push(c);
  }
  const needCount = [0, 1, 2, 3].map((s) => 13 - preDealt[s].length);

  const deals = [];
  let attempts = 0;
  let lastYield = performance.now();
  const deckCopy = [...remainingDeck];

  while (deals.length < count && attempts < maxAttempts) {
    if (signal?.aborted) break;
    attempts += 1;

    shuffleInPlace(deckCopy);
    let offset = 0;
    const hands = [[], [], [], []];
    let ok = true;
    const patNos = [0, 0, 0, 0];

    for (let s = 0; s < 4; s += 1) {
      const need = needCount[s];
      if (need === 0) {
        hands[s] = preDealt[s];
      } else {
        const h = preDealt[s].length ? [...preDealt[s]] : [];
        for (let k = 0; k < need; k += 1) {
          h.push(deckCopy[offset + k]);
        }
        offset += need;
        hands[s] = h;
      }
      if (compiled[s].usePatterns) {
        const matchedIdx = matchSeatPatterns(hands[s], compiled[s], adjustments);
        if (matchedIdx < 0) {
          ok = false;
          break;
        }
        patNos[s] = matchedIdx;
      }
    }

    if (ok) {
      deals.push({
        hands: hands.map((h) => sortHandDesc(h)),
        patNos,
      });
    }

    if ((attempts & 1023) === 0) {
      const now = performance.now();
      if (now - lastYield > 40) {
        onProgress?.({
          matched: deals.length,
          target: count,
          attempts,
          elapsedMs: now - startTime,
        });
        await new Promise((r) => setTimeout(r, 0));
        lastYield = performance.now();
      }
    }
  }

  const elapsedMs = performance.now() - startTime;
  return {
    deals,
    attempts,
    elapsedMs,
    aborted: Boolean(signal?.aborted),
    maxedOut: deals.length < count && attempts >= maxAttempts,
  };
}

/**
 * Built-in Pattern Library presets + localStorage user library.
 */
export function getBuiltinPatternPresets() {
  const make = (name, overrides) => {
    const p = createDefaultPattern();
    Object.assign(p, overrides);
    if (overrides.suits) {
      for (let s = 0; s < 4; s += 1) {
        if (overrides.suits[s]) p.suits[s] = { ...p.suits[s], ...overrides.suits[s] };
      }
    }
    return { name, builtin: true, patterns: [p] };
  };

  return [
    make("Totally Random", {}),
    make("1NT Opener (15-17 Bal)", { hcp: "15-17", balanced: true, bal5Major: true }),
    make("2NT Opener (20-21 Bal)", { hcp: "20-21", balanced: true, bal5Major: true }),
    make("1♠ Opener (12-20, 5+♠)", {
      hcp: "12-20",
      suits: { [SPADES]: { len: "5-13" } },
    }),
    make("1♥ Opener (12-20, 5+♥)", {
      hcp: "12-20",
      suits: { [HEARTS]: { len: "5-13" } },
    }),
    make("Weak 2♠ (5-10, 6♠)", {
      hcp: "5-10",
      suits: { [SPADES]: { len: "6-6", honors: "23" }, [HEARTS]: { len: "0-3" } },
    }),
    make("Weak 2♥ (5-10, 6♥)", {
      hcp: "5-10",
      suits: { [HEARTS]: { len: "6-6", honors: "23" }, [SPADES]: { len: "0-3" } },
    }),
    make("Strong 2♣ (22+ HCP)", { hcp: "22-37" }),
    make("Limit Raise in ♠ (10-12 TP, 3+♠)", {
      tp: "10-12",
      trump: SPADES,
      dummyPt: true,
      suits: { [SPADES]: { len: "3-5" } },
    }),
    make("Limit Raise in ♥ (10-12 TP, 3+♥)", {
      tp: "10-12",
      trump: HEARTS,
      dummyPt: true,
      suits: { [HEARTS]: { len: "3-5" } },
    }),
    make("Invitational NT Resp (8-9 HCP, Bal)", { hcp: "8-9", balanced: true }),
    make("Rule of 20 Opener", { ruleOf: "rule20", hcp: "10-21" }),
    make("3-Level Preempt (5-9 HCP, 7-card suit)", {
      hcp: "5-9",
      suits: { [SPADES]: { len: "7-7" } },
    }),
  ];
}

export function loadUserPatternLibrary() {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveUserPatternPreset(name, patterns) {
  const trimmed = String(name || "").trim();
  if (!trimmed) return false;
  const list = loadUserPatternLibrary().filter((item) => item.name !== trimmed);
  list.push({
    name: trimmed,
    builtin: false,
    patterns: patterns.map(clonePattern),
  });
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(list));
  return true;
}

export function deleteUserPatternPreset(name) {
  const list = loadUserPatternLibrary().filter((item) => item.name !== name);
  localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(list));
}

export function parseTechContract(str) {
  const s = String(str || "").trim().toUpperCase();
  if (!s) return null;
  const m = s.match(/^([1-7](?:NT|N|S|H|D|C)(?:XX|X)?)\s*([NESW])$/);
  if (!m) return null;
  const contract = parseContractString(m[1]);
  const declarer = SEAT_LETTERS.indexOf(m[2]);
  if (!contract || declarer < 0) return null;
  return { contract, declarer, label: formatContract(contract, declarer) };
}
