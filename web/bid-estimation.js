import { RED_SUITS, SUIT_SYMBOLS } from "./game.js";
import { extractRequiresFromEntry, parseBrillRequires } from "./explanation-audit.js";

const SUIT_ORDER = [3, 2, 1, 0]; // S, H, D, C

const SUIT_WORD_MAP = {
  "♠": 3,
  s: 3,
  spade: 3,
  spades: 3,
  "♥": 2,
  h: 2,
  heart: 2,
  hearts: 2,
  "♦": 1,
  d: 1,
  diamond: 1,
  diamonds: 1,
  "♣": 0,
  c: 0,
  club: 0,
  clubs: 0,
};

function createEmptyBounds() {
  return {
    hcp: { min: null, max: null },
    suits: [
      { min: null, max: null },
      { min: null, max: null },
      { min: null, max: null },
      { min: null, max: null },
    ],
    shape: null, // "balanced" | "semibalanced" | "unbalanced" | null
  };
}

function clamp(val, lo, hi) {
  return Math.max(lo, Math.min(hi, val));
}

function hasInterval(iv) {
  return iv && (iv.min !== null || iv.max !== null);
}

function boundsHasAny(b) {
  if (!b) return false;
  if (hasInterval(b.hcp)) return true;
  if (b.shape) return true;
  return b.suits.some((s) => hasInterval(s));
}

function applyIntervalOp(iv, op, rawValue, lo, hi, negated = false) {
  if (!Number.isFinite(rawValue)) return;
  let effOp = op;
  if (negated) {
    if (op === ">=") effOp = "<";
    else if (op === ">") effOp = "<=";
    else if (op === "<=") effOp = ">";
    else if (op === "<") effOp = ">=";
    else return; // !(x == v) cannot be represented cleanly as a single interval
  }

  let nextMin = iv.min;
  let nextMax = iv.max;
  if (effOp === ">=") {
    const v = clamp(Math.ceil(rawValue), lo, hi);
    nextMin = nextMin === null ? v : Math.max(nextMin, v);
  } else if (effOp === ">") {
    const v = clamp(Math.floor(rawValue) + 1, lo, hi);
    nextMin = nextMin === null ? v : Math.max(nextMin, v);
  } else if (effOp === "<=") {
    const v = clamp(Math.floor(rawValue), lo, hi);
    nextMax = nextMax === null ? v : Math.min(nextMax, v);
  } else if (effOp === "<") {
    const v = clamp(Math.ceil(rawValue) - 1, lo, hi);
    nextMax = nextMax === null ? v : Math.min(nextMax, v);
  } else if (effOp === "==" || effOp === "=") {
    const v = clamp(Math.round(rawValue), lo, hi);
    nextMin = nextMin === null ? v : Math.max(nextMin, v);
    nextMax = nextMax === null ? v : Math.min(nextMax, v);
  }

  iv.min = nextMin;
  iv.max = nextMax;
}

function intersectInterval(a, b, { preferBOnConflict = false } = {}) {
  const min = a.min === null ? b.min : b.min === null ? a.min : Math.max(a.min, b.min);
  const max = a.max === null ? b.max : b.max === null ? a.max : Math.min(a.max, b.max);
  if (min !== null && max !== null && min > max) {
    return preferBOnConflict
      ? { min: b.min, max: b.max }
      : { min: a.min, max: a.max };
  }
  return { min, max };
}

function unionInterval(a, b) {
  const min = a.min !== null && b.min !== null ? Math.min(a.min, b.min) : null;
  const max = a.max !== null && b.max !== null ? Math.max(a.max, b.max) : null;
  return { min, max };
}

function intersectShape(a, b, { preferBOnConflict = false } = {}) {
  if (!a) return b;
  if (!b) return a;
  if (a === b) return a;
  if ((a === "balanced" && b === "semibalanced") || (a === "semibalanced" && b === "balanced")) {
    return "balanced";
  }
  // Conflict between balanced/semibalanced and unbalanced
  return preferBOnConflict ? b : a;
}

function unionShape(a, b) {
  if (!a || !b) return null;
  if (a === b) return a;
  if ((a === "balanced" && b === "semibalanced") || (a === "semibalanced" && b === "balanced")) {
    return "semibalanced";
  }
  return null;
}

function intersectBounds(a, b, opts = {}) {
  const out = createEmptyBounds();
  out.hcp = intersectInterval(a.hcp, b.hcp, opts);
  for (let s = 0; s < 4; s += 1) {
    out.suits[s] = intersectInterval(a.suits[s], b.suits[s], opts);
  }
  out.shape = intersectShape(a.shape, b.shape, opts);
  return out;
}

function unionBounds(a, b) {
  const out = createEmptyBounds();
  out.hcp = unionInterval(a.hcp, b.hcp);
  for (let s = 0; s < 4; s += 1) {
    out.suits[s] = unionInterval(a.suits[s], b.suits[s]);
  }
  out.shape = unionShape(a.shape, b.shape);
  return out;
}

function extractBoundsFromAst(node, negated = false) {
  if (!node || node.kind === "unknown") {
    return createEmptyBounds();
  }
  if (node.kind === "not") {
    return extractBoundsFromAst(node.expr, !negated);
  }
  if (node.kind === "and") {
    const left = extractBoundsFromAst(node.left, negated);
    const right = extractBoundsFromAst(node.right, negated);
    return negated ? unionBounds(left, right) : intersectBounds(left, right);
  }
  if (node.kind === "or") {
    const left = extractBoundsFromAst(node.left, negated);
    const right = extractBoundsFromAst(node.right, negated);
    return negated ? intersectBounds(left, right) : unionBounds(left, right);
  }
  if (node.kind === "flag") {
    const out = createEmptyBounds();
    if (node.flag === "balanced") {
      out.shape = negated ? "unbalanced" : "balanced";
    } else if (node.flag === "semibalanced") {
      out.shape = negated ? "unbalanced" : "semibalanced";
    }
    return out;
  }
  if (node.kind === "cmp") {
    const out = createEmptyBounds();
    if (node.field === "hcp") {
      applyIntervalOp(out.hcp, node.op, node.value, 0, 40, negated);
    } else if (node.field === "suit" && Number.isInteger(node.suit) && node.suit >= 0 && node.suit <= 3) {
      applyIntervalOp(out.suits[node.suit], node.op, node.value, 0, 13, negated);
    }
    return out;
  }
  return createEmptyBounds();
}

function extractBoundsFromParsedMeaning(pm) {
  const out = createEmptyBounds();
  if (!pm || typeof pm !== "object") return out;
  if (Number.isFinite(pm.hcpMin)) out.hcp.min = clamp(Math.round(pm.hcpMin), 0, 40);
  if (Number.isFinite(pm.hcpMax)) out.hcp.max = clamp(Math.round(pm.hcpMax), 0, 40);
  if (out.hcp.min !== null && out.hcp.max !== null && out.hcp.min > out.hcp.max) {
    out.hcp.max = out.hcp.min;
  }
  if (Number.isFinite(pm.balancedProb)) {
    if (pm.balancedProb >= 0.85) out.shape = "balanced";
    else if (pm.balancedProb >= 0.7) out.shape = "semibalanced";
    else if (pm.balancedProb <= 0.15) out.shape = "unbalanced";
  }
  if (pm.suits && typeof pm.suits === "object") {
    for (let s = 0; s < 4; s += 1) {
      const sc = pm.suits[s] ?? pm.suits[String(s)];
      if (!sc || typeof sc !== "object") continue;
      if (Number.isFinite(sc.min)) out.suits[s].min = clamp(Math.round(sc.min), 0, 13);
      if (Number.isFinite(sc.max)) out.suits[s].max = clamp(Math.round(sc.max), 0, 13);
      if (out.suits[s].min !== null && out.suits[s].max !== null && out.suits[s].min > out.suits[s].max) {
        out.suits[s].max = out.suits[s].min;
      }
    }
  }
  return out;
}

function extractBoundsFromProse(text) {
  const out = createEmptyBounds();
  const raw = String(text || "").trim();
  if (!raw) return out;
  // Remove parenthetical raw formulas to avoid double-matching
  const cleaned = raw.replace(/::.*$/, "").trim();
  if (!cleaned) return out;

  const rangeMatch = cleaned.match(/\b(\d{1,2})\s*[-–]\s*(\d{1,2})\s*(?:hcp|pts?|points?)\b/i);
  if (rangeMatch) {
    const lo = clamp(Number(rangeMatch[1]), 0, 40);
    const hi = clamp(Number(rangeMatch[2]), 0, 40);
    if (lo <= hi) {
      out.hcp.min = lo;
      out.hcp.max = hi;
    }
  } else {
    const plusMatch = cleaned.match(/\b(\d{1,2})\+\s*(?:hcp|pts?|points?)\b/i);
    if (plusMatch) {
      out.hcp.min = clamp(Number(plusMatch[1]), 0, 40);
    }
    const maxMatch = cleaned.match(/(?:<=|≤|up to|max)\s*(\d{1,2})\s*(?:hcp|pts?|points?)\b/i);
    if (maxMatch) {
      out.hcp.max = clamp(Number(maxMatch[1]), 0, 40);
    }
  }

  if (/\bunbalanced\b/i.test(cleaned)) out.shape = "unbalanced";
  else if (/\bsemi-?balanced\b/i.test(cleaned)) out.shape = "semibalanced";
  else if (/\bbalanced\b/i.test(cleaned)) out.shape = "balanced";

  const suitRangeRe = /\b(\d)\s*[-–]\s*(\d)\s*(♠|♥|♦|♣|spades?|hearts?|diamonds?|clubs?)\b/gi;
  for (const m of cleaned.matchAll(suitRangeRe)) {
    const suit = SUIT_WORD_MAP[m[3].toLowerCase()];
    if (suit === undefined) continue;
    const lo = clamp(Number(m[1]), 0, 13);
    const hi = clamp(Number(m[2]), 0, 13);
    if (lo <= hi) {
      out.suits[suit] = intersectInterval(out.suits[suit], { min: lo, max: hi });
    }
  }

  const suitPlusRe = /\b(\d)\+\s*(♠|♥|♦|♣|spades?|hearts?|diamonds?|clubs?)\b/gi;
  for (const m of cleaned.matchAll(suitPlusRe)) {
    const suit = SUIT_WORD_MAP[m[2].toLowerCase()];
    if (suit === undefined) continue;
    const lo = clamp(Number(m[1]), 0, 13);
    out.suits[suit] = intersectInterval(out.suits[suit], { min: lo, max: null });
  }

  return out;
}

function inferStandardFallbackBounds(entry, context) {
  const out = createEmptyBounds();
  if (!entry) return out;

  if (entry.type === "pass") {
    if (!context.openedBefore && !context.seatActedBefore) {
      // Passed as opener (1st–4th seat)
      out.hcp.max = 11;
    } else if (
      context.partnerOpenedOneLevel &&
      !context.intervenedBefore &&
      !context.seatActedBefore
    ) {
      // Passed partner's 1-level opening without interference
      out.hcp.max = 5;
    }
    return out;
  }

  if (entry.type !== "bid") return out;

  const { level, denomination } = entry;
  if (!context.openedBefore) {
    // Opening bid
    if (level === 1 && denomination === 4) {
      out.hcp.min = 15;
      out.hcp.max = 17;
      out.shape = "balanced";
    } else if (level === 1 && (denomination === 2 || denomination === 3)) {
      out.hcp.min = 12;
      out.suits[denomination].min = 5;
    } else if (level === 1 && (denomination === 0 || denomination === 1)) {
      out.hcp.min = 12;
      out.suits[denomination].min = 3;
    } else if (level === 2 && denomination === 0) {
      out.hcp.min = 22;
    } else if (level === 2 && denomination >= 1 && denomination <= 3) {
      out.hcp.min = 5;
      out.hcp.max = 11;
      out.suits[denomination].min = 6;
    } else if (level === 2 && denomination === 4) {
      out.hcp.min = 20;
      out.hcp.max = 21;
      out.shape = "balanced";
    } else if (level === 3 && denomination >= 0 && denomination <= 3) {
      out.hcp.min = 5;
      out.hcp.max = 10;
      out.suits[denomination].min = 7;
    } else if (level === 3 && denomination === 4) {
      out.hcp.min = 25;
      out.hcp.max = 27;
      out.shape = "balanced";
    } else if (level === 4 && denomination >= 0 && denomination <= 3) {
      out.suits[denomination].min = 7;
    }
    return out;
  }

  if (!context.seatActedBefore && context.openedByOpponent && !context.partnerActedBefore) {
    // Simple direct overcall
    if (level === 1 && denomination === 4) {
      out.hcp.min = 15;
      out.hcp.max = 18;
      out.shape = "balanced";
    } else if (level === 1 && denomination >= 1 && denomination <= 3) {
      out.hcp.min = 8;
      out.suits[denomination].min = 5;
    } else if (level === 2 && denomination >= 0 && denomination <= 3 && context.highestLevel === 1) {
      out.hcp.min = 10;
      out.suits[denomination].min = 5;
    }
  }

  return out;
}

function extractEntryBounds(entry, context) {
  const reqInfo = extractRequiresFromEntry(entry);
  if (reqInfo?.text) {
    const ast = parseBrillRequires(reqInfo.text, { commaAsAnd: reqInfo.commaAsAnd });
    const astBounds = extractBoundsFromAst(ast, false);
    if (boundsHasAny(astBounds)) {
      return { bounds: astBounds, source: "requires" };
    }
  }

  if (entry?.parsedMeaning) {
    const pmBounds = extractBoundsFromParsedMeaning(entry.parsedMeaning);
    if (boundsHasAny(pmBounds)) {
      return { bounds: pmBounds, source: "parsedMeaning" };
    }
  }

  const proseText = entry?.explanation || entry?.means || "";
  if (proseText) {
    const proseBounds = extractBoundsFromProse(proseText);
    if (boundsHasAny(proseBounds)) {
      return { bounds: proseBounds, source: "prose" };
    }
  }

  const stdBounds = inferStandardFallbackBounds(entry, context);
  if (boundsHasAny(stdBounds)) {
    return { bounds: stdBounds, source: "standard" };
  }

  return { bounds: createEmptyBounds(), source: "none" };
}

function cleanExplanationForDisplay(entry) {
  const raw = String(entry?.explanation || entry?.means || "").trim();
  if (!raw) return "";
  // Strip `:: (hcp >= ...)` formula suffix when human text precedes it
  let text = raw.replace(/\s*::\s*[\s\S]*$/, "").trim();
  // Strip parenthesized formula fragments at the end, e.g. `(hcp >= 12, S >= 5)`
  text = text.replace(/\s*\([^)]*(?:hcp|>=|<=|balanced|semibalanced)[^)]*\)\s*$/i, "").trim();
  // If the remaining text is purely a raw formula, omit it (already visualized in structured grid)
  if (!text || /^(?:\(?\s*(?:hcp|[shdc]|balanced|semibalanced|not|and|or)\b.*(?:>=|<=|>|<|==))/i.test(text)) {
    return "";
  }
  return text;
}

function formatHcpLabel(iv) {
  if (!iv) return "";
  if (iv.min !== null && iv.max !== null) {
    return iv.min === iv.max ? `${iv.min} HCP` : `${iv.min}–${iv.max} HCP`;
  }
  if (iv.min !== null) return `${iv.min}+ HCP`;
  if (iv.max !== null) return iv.max === 0 ? "0 HCP" : `0–${iv.max} HCP`;
  return "";
}

function formatSuitLabel(iv) {
  if (!iv) return "—";
  if (iv.min !== null && iv.max !== null) {
    return iv.min === iv.max ? `${iv.min}` : `${iv.min}–${iv.max}`;
  }
  if (iv.min !== null) return `${iv.min}+`;
  if (iv.max !== null) return iv.max === 0 ? "0" : `≤${iv.max}`;
  return "—";
}

function formatShapeLabel(shape) {
  if (shape === "balanced") return "Balanced";
  if (shape === "semibalanced") return "Semi-bal";
  if (shape === "unbalanced") return "Unbalanced";
  return "";
}

/**
 * Estimates a hidden seat's HCP range, suit lengths, and shape strictly from
 * public auction calls in `auctionLog`. Never inspects hidden cards.
 */
export function estimateSeatFromAuction(seat, auctionLog = []) {
  let acc = createEmptyBounds();
  let accStrength = 0; // 0=none, 1=standard, 2=explicit (requires/parsedMeaning/prose)
  let openedBefore = false;
  let openerSeat = null;
  let openingLevel = null;
  let highestLevel = 0;
  let seatActedBefore = false;
  let partnerActedBefore = false;
  let intervenedAfterPartnerOpen = false;

  const partnerSeat = (seat + 2) % 4;
  const seatCalls = [];
  let latestInformative = null;
  let latestCall = null;

  for (const entry of auctionLog || []) {
    if (!entry || !["bid", "pass", "double", "redouble"].includes(entry.type)) continue;

    if (entry.seat === seat) {
      const context = {
        openedBefore,
        seatActedBefore,
        partnerActedBefore,
        openedByOpponent: openedBefore && openerSeat !== seat && openerSeat !== partnerSeat,
        partnerOpenedOneLevel: openedBefore && openerSeat === partnerSeat && openingLevel === 1,
        intervenedBefore: intervenedAfterPartnerOpen,
        highestLevel,
      };

      const { bounds, source } = extractEntryBounds(entry, context);
      const stepStrength = source === "none" ? 0 : source === "standard" ? 1 : 2;
      if (stepStrength > 0) {
        acc = intersectBounds(acc, bounds, {
          preferBOnConflict: stepStrength >= accStrength,
        });
        accStrength = Math.max(accStrength, stepStrength);
      }

      const callText = entry.type === "pass"
        ? "Pass"
        : entry.type === "double"
          ? "X"
          : entry.type === "redouble"
            ? "XX"
            : `${entry.text || ""}${entry.alert ? "*" : ""}`;

      const note = cleanExplanationForDisplay(entry);
      const record = {
        type: entry.type,
        callText,
        alert: Boolean(entry.alert),
        note,
        rawExplanation: entry.explanation || entry.requires || "",
      };
      seatCalls.push(record);
      latestCall = record;
      if (entry.type !== "pass") {
        latestInformative = record;
      }

      if (entry.type !== "pass") {
        seatActedBefore = true;
      }
    } else if (entry.seat === partnerSeat) {
      if (entry.type !== "pass") partnerActedBefore = true;
    } else {
      // Opponent acted
      if (openedBefore && openerSeat === partnerSeat && entry.type !== "pass") {
        intervenedAfterPartnerOpen = true;
      }
    }

    if (entry.type === "bid") {
      if (!openedBefore) {
        openedBefore = true;
        openerSeat = entry.seat;
        openingLevel = entry.level ?? null;
      }
      if (Number.isFinite(entry.level)) {
        highestLevel = Math.max(highestLevel, entry.level);
      }
    }
  }

  // Soft 13-card cross-suit tightening: if known minimums sum high enough to pin
  // another suit to <= 4 cards, tighten its upper bound without cluttering loose suits.
  const totalMin = acc.suits.reduce((sum, s) => sum + (s.min ?? 0), 0);
  if (totalMin > 0 && totalMin <= 13) {
    for (let s = 0; s < 4; s += 1) {
      const otherMin = totalMin - (acc.suits[s].min ?? 0);
      const maxPossible = 13 - otherMin;
      if (acc.suits[s].max !== null) {
        acc.suits[s].max = Math.min(acc.suits[s].max, maxPossible);
        if (acc.suits[s].min !== null && acc.suits[s].min > acc.suits[s].max) {
          acc.suits[s].max = acc.suits[s].min;
        }
      } else if (maxPossible <= 4) {
        acc.suits[s].max = maxPossible;
      }
    }
  }

  const suits = SUIT_ORDER.map((suit) => {
    const iv = acc.suits[suit];
    const constrained = hasInterval(iv);
    return {
      suit,
      symbol: SUIT_SYMBOLS[suit],
      isRed: RED_SUITS.has(suit),
      min: iv.min,
      max: iv.max,
      constrained,
      text: formatSuitLabel(iv),
    };
  });

  const hcpLabel = formatHcpLabel(acc.hcp);
  const shapeLabel = formatShapeLabel(acc.shape);
  const hasSuitBounds = suits.some((s) => s.constrained);
  const hasBounds = Boolean(hcpLabel || shapeLabel || hasSuitBounds);
  const hasEstimate = seatCalls.length > 0;

  // Compact bid sequence for non-pass calls (or "Passed" if only passes)
  const nonPassCalls = seatCalls.filter((c) => c.type !== "pass").map((c) => c.callText);
  const bidTrail = nonPassCalls.length
    ? nonPassCalls.slice(-3).join(" → ")
    : seatCalls.length > 0
      ? "Passed"
      : "";

  const headline = latestInformative || latestCall;
  const note = headline?.note || "";
  const tooltip = headline?.rawExplanation || note || "";

  return {
    hasEstimate,
    hasBounds,
    hasSuitBounds,
    callCount: seatCalls.length,
    hcp: acc.hcp,
    hcpLabel,
    shape: acc.shape,
    shapeLabel,
    suits,
    bidTrail,
    lastCallText: headline?.callText || "",
    lastAlert: Boolean(headline?.alert),
    note,
    tooltip,
  };
}
