import { RED_SUITS, SUIT_SYMBOLS, cardRank, cardSuit, rankLabel } from "./game.js";
import { extractRequiresFromEntry, parseBrillRequires } from "./explanation-audit.js";

const SUIT_ORDER = [3, 2, 1, 0]; // S, H, D, C
const HONOR_RANKS = [14, 13, 12, 11]; // A, K, Q, J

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

const GENERIC_PASS_NOTES = new Set([
  "pass",
  "pass_open",
  "pass_response",
  "fallback_pass",
  "pass (no further action)",
  "pass (below opening values)",
  "pass (signoff / weak response)",
  "no further action",
]);

function rankHcp(rank) {
  return rank === 14 ? 4 : rank === 13 ? 3 : rank === 12 ? 2 : rank === 11 ? 1 : 0;
}

function cardHcp(cardId) {
  return rankHcp(cardRank(cardId));
}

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

function cloneBounds(b) {
  return {
    hcp: { min: b.hcp.min, max: b.hcp.max },
    suits: b.suits.map((s) => ({ min: s.min, max: s.max })),
    shape: b.shape,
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

function boundsEqual(a, b) {
  if (a.hcp.min !== b.hcp.min || a.hcp.max !== b.hcp.max || a.shape !== b.shape) {
    return false;
  }
  for (let s = 0; s < 4; s += 1) {
    if (a.suits[s].min !== b.suits[s].min || a.suits[s].max !== b.suits[s].max) {
      return false;
    }
  }
  return true;
}

function applyIntervalOp(iv, op, rawValue, lo, hi, negated = false) {
  if (!Number.isFinite(rawValue)) return;
  let effOp = op;
  if (negated) {
    if (op === ">=") effOp = "<";
    else if (op === ">") effOp = "<=";
    else if (op === "<=") effOp = ">";
    else if (op === "<") effOp = ">=";
    else return;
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

/**
 * Fills missing (null) endpoints of `primary` from `supplement` without overriding
 * any explicit bound already present in `primary`.
 */
function fillMissingBounds(primary, supplement) {
  const out = cloneBounds(primary);
  if (!supplement) return out;

  if (out.hcp.min === null && supplement.hcp.min !== null) {
    if (out.hcp.max === null || supplement.hcp.min <= out.hcp.max) {
      out.hcp.min = supplement.hcp.min;
    }
  }
  if (out.hcp.max === null && supplement.hcp.max !== null) {
    if (out.hcp.min === null || supplement.hcp.max >= out.hcp.min) {
      out.hcp.max = supplement.hcp.max;
    }
  }

  for (let s = 0; s < 4; s += 1) {
    const p = out.suits[s];
    const q = supplement.suits[s];
    if (p.min === null && q.min !== null && (p.max === null || q.min <= p.max)) {
      p.min = q.min;
    }
    if (p.max === null && q.max !== null && (p.min === null || q.max >= p.min)) {
      p.max = q.max;
    }
  }

  if (!out.shape && supplement.shape) {
    out.shape = supplement.shape;
  }

  return out;
}

function applyBalancedSuitDefaults(bounds) {
  if (bounds.shape !== "balanced") return;
  for (let s = 0; s < 4; s += 1) {
    if (bounds.suits[s].min === null) bounds.suits[s].min = 2;
    if (bounds.suits[s].max === null) bounds.suits[s].max = 5;
    if (bounds.suits[s].min > bounds.suits[s].max) {
      bounds.suits[s].max = bounds.suits[s].min;
    }
  }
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
      if (!negated) applyBalancedSuitDefaults(out);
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
    } else if (!negated && node.field === "scalar" && Number.isFinite(node.value)) {
      // Implied HCP / suit length floors from common TDSL/Brill scalar predicates
      if (node.prop === "rule20" && (node.op === ">=" || node.op === ">")) {
        const target = node.op === ">" ? node.value + 1 : node.value;
        // Rule of 20/21: hcp + longest + 2nd_longest >= target; typical two longest <= 10-11
        const impliedMin = clamp(Math.ceil(target) - 10, 9, 25);
        out.hcp.min = out.hcp.min === null ? impliedMin : Math.max(out.hcp.min, impliedMin);
      } else if (node.prop === "controls" && (node.op === ">=" || node.op === ">")) {
        const target = node.op === ">" ? node.value + 1 : node.value;
        // Each control requires at least 2 HCP (A=4 for 2 ctrl, K=3 for 1 ctrl)
        const impliedMin = clamp(Math.ceil(target) * 2, 0, 40);
        out.hcp.min = out.hcp.min === null ? impliedMin : Math.max(out.hcp.min, impliedMin);
      } else if (node.prop === "qt" && (node.op === ">=" || node.op === ">")) {
        // 1 QT >= 4 HCP, 1.5 QT >= 6 HCP, 2 QT >= 7 HCP
        const impliedMin = clamp(Math.floor(node.value * 3.5), 0, 40);
        out.hcp.min = out.hcp.min === null ? impliedMin : Math.max(out.hcp.min, impliedMin);
      } else if (node.prop === "longest" && (node.op === "<=" || node.op === "<")) {
        const cap = node.op === "<" ? Math.ceil(node.value) - 1 : Math.floor(node.value);
        const clampedCap = clamp(cap, 0, 13);
        for (let s = 0; s < 4; s += 1) {
          out.suits[s].max = out.suits[s].max === null ? clampedCap : Math.min(out.suits[s].max, clampedCap);
        }
      } else if (node.prop === "voids" && (node.op === "==" || node.op === "=" || node.op === "<=") && node.value === 0) {
        for (let s = 0; s < 4; s += 1) {
          out.suits[s].min = out.suits[s].min === null ? 1 : Math.max(out.suits[s].min, 1);
        }
      }
    }
    return out;
  }
  return createEmptyBounds();
}

/**
 * Extracts explicit suit-quality signals (top2/top3 honors, suit HCP, stoppers)
 * from a Brill/TDSL AST node to inform play-phase honor likelihoods.
 */
function extractSuitQualityFromAst(node, negated = false) {
  const out = [0, 0, 0, 0];
  if (!node || node.kind === "unknown") return out;
  if (node.kind === "not") return extractSuitQualityFromAst(node.expr, !negated);
  if (node.kind === "and") {
    const l = extractSuitQualityFromAst(node.left, negated);
    const r = extractSuitQualityFromAst(node.right, negated);
    return l.map((v, i) => (negated ? Math.min(v, r[i]) : Math.max(v, r[i])));
  }
  if (node.kind === "or") {
    const l = extractSuitQualityFromAst(node.left, negated);
    const r = extractSuitQualityFromAst(node.right, negated);
    // For OR, take conservative average/min if one branch promises honors
    return l.map((v, i) => (negated ? Math.max(v, r[i]) : Math.min(v, r[i])));
  }
  if (node.kind === "cmp" && !negated && Number.isInteger(node.suit) && node.suit >= 0 && node.suit <= 3) {
    if ((node.op === ">=" || node.op === ">" || node.op === "==" || node.op === "=") && node.value >= 1) {
      if (node.field === "suit_top2") out[node.suit] = Math.max(out[node.suit], 0.45 * Math.min(2, node.value));
      else if (node.field === "suit_top3") out[node.suit] = Math.max(out[node.suit], 0.35 * Math.min(2, node.value));
      else if (node.field === "suit_hcp" && node.value >= 2) out[node.suit] = Math.max(out[node.suit], 0.35);
      else if (node.field === "suit_stopper") out[node.suit] = Math.max(out[node.suit], 0.4);
    }
  }
  return out;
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
    if (pm.balancedProb >= 0.85) {
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
    } else if (pm.balancedProb >= 0.7) {
      out.shape = "semibalanced";
    } else if (pm.balancedProb <= 0.15) {
      out.shape = "unbalanced";
    }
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
  else if (/\bbalanced\b/i.test(cleaned)) {
    out.shape = "balanced";
    applyBalancedSuitDefaults(out);
  }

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

function isInvitationalBid(bidEntry) {
  if (!bidEntry || bidEntry.type !== "bid") return false;
  const exp = String(bidEntry.explanation || bidEntry.means || "");
  return /\b(?:invit|limit|invite)\b/i.test(exp);
}

/**
 * Rich contextual bridge inference when a player bids Pass.
 * Returns { bounds, reason } strictly from public auction history.
 */
function inferContextualPassBounds(context, currentAcc) {
  const out = createEmptyBounds();
  const {
    openedBefore,
    openerSeat,
    openingBid,
    partnerSeat,
    seat,
    seatBids,
    seatDoubles,
    partnerBids,
    oppBids,
    lastNonPass,
    lastCall,
    lastBid,
    intervenedSincePartnerActed,
    isBalancingSeat,
  } = context;

  const hasSeatActed = seatBids.length > 0 || seatDoubles;

  // 1. Opening Pass (no contract bid yet)
  if (!openedBefore && !hasSeatActed) {
    out.hcp.max = 11;
    return { bounds: out, reason: "Below opening values" };
  }

  // 2. Pass directly after partner's takeout double
  if (
    lastNonPass?.type === "double" &&
    lastNonPass.seat === partnerSeat &&
    lastBid &&
    lastBid.seat % 2 !== seat % 2 &&
    lastBid.level <= 3
  ) {
    if (!intervenedSincePartnerActed && lastCall?.type === "pass" && lastBid.denomination <= 3) {
      out.hcp.min = 10;
      out.suits[lastBid.denomination].min = 4;
      return { bounds: out, reason: `Penalty pass of ${lastBid.text}` };
    }
    if (intervenedSincePartnerActed) {
      out.hcp.max = lastBid.level >= 2 ? 8 : 7;
      return { bounds: out, reason: `Weak over ${lastNonPass.text || lastBid.text}` };
    }
  }

  // 3. Uncontested responding pass to partner's opening bid
  if (
    openedBefore &&
    openerSeat === partnerSeat &&
    !hasSeatActed &&
    partnerBids.length === 1 &&
    !intervenedSincePartnerActed &&
    lastNonPass?.seat === partnerSeat &&
    openingBid
  ) {
    const { level, denomination, text } = openingBid;
    if (level === 1 && denomination <= 3) {
      out.hcp.max = 5;
      return { bounds: out, reason: `Weak response to ${text}` };
    }
    if (level === 1 && denomination === 4) {
      out.hcp.max = 7;
      out.suits[2].max = 4;
      out.suits[3].max = 4;
      return { bounds: out, reason: "Weak · no 5-card major" };
    }
    if (level === 2 && denomination === 4) {
      out.hcp.max = 4;
      out.suits[2].max = 4;
      out.suits[3].max = 4;
      return { bounds: out, reason: "Weak · no 5-card major" };
    }
    if (level === 2 && denomination >= 1 && denomination <= 3) {
      out.hcp.max = 13;
      return { bounds: out, reason: `Passed weak ${text}` };
    }
    if (level === 3 && denomination <= 3) {
      out.hcp.max = 14;
      return { bounds: out, reason: `Passed preempt ${text}` };
    }
  }

  // 4. Responding pass to partner's opening AFTER opponent intervened
  if (
    openedBefore &&
    openerSeat === partnerSeat &&
    !hasSeatActed &&
    partnerBids.length === 1 &&
    intervenedSincePartnerActed &&
    lastNonPass &&
    lastNonPass.seat % 2 !== seat % 2
  ) {
    if (lastNonPass.type === "double") {
      out.hcp.max = 9;
      return { bounds: out, reason: "No redouble (0–9 HCP)" };
    }
    if (lastBid && lastBid.level === 1) {
      out.hcp.max = 8;
      return { bounds: out, reason: `No action over ${lastBid.text}` };
    }
    if (lastBid && lastBid.level >= 2) {
      out.hcp.max = 9;
      return { bounds: out, reason: `No action over ${lastBid.text}` };
    }
  }

  // 5. Opener passing partner's response / raise / invite
  if (
    openerSeat === seat &&
    seatBids.length === 1 &&
    lastNonPass?.seat === partnerSeat &&
    lastNonPass?.type === "bid" &&
    !intervenedSincePartnerActed &&
    openingBid
  ) {
    const resp = lastNonPass;
    if (openingBid.level === 1 && openingBid.denomination === 4 && resp.level === 2 && resp.denomination === 4) {
      out.hcp.max = 15;
      return { bounds: out, reason: "Minimum 1NT (declined invite)" };
    }
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 3 && resp.denomination === openingBid.denomination) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (declined invite)" };
    }
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 2 && resp.denomination === 4) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (declined invite)" };
    }
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 2 && resp.denomination === openingBid.denomination) {
      out.hcp.max = 15;
      return { bounds: out, reason: "Minimum opener (passed raise)" };
    }
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 1 && resp.denomination === 4) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (passed 1NT)" };
    }
    if (isInvitationalBid(resp) && resp.level <= 3) {
      const cap = currentAcc?.hcp?.min !== null
        ? Math.min(currentAcc.hcp.max ?? 40, currentAcc.hcp.min + 2)
        : 14;
      out.hcp.max = cap;
      return { bounds: out, reason: "Minimum opener (declined invite)" };
    }
  }

  // 6. Responder passing opener's non-forcing rebid or invite
  if (
    openerSeat === partnerSeat &&
    seatBids.length === 1 &&
    partnerBids.length === 2 &&
    lastNonPass?.seat === partnerSeat &&
    lastNonPass?.type === "bid" &&
    !intervenedSincePartnerActed
  ) {
    const myFirst = seatBids[0];
    const rebid = lastNonPass;
    if (
      (myFirst.level === 1 && rebid.level === 3 && rebid.denomination === myFirst.denomination) ||
      (myFirst.level === 1 && rebid.level === 2 && rebid.denomination === 4) ||
      isInvitationalBid(rebid)
    ) {
      out.hcp.max = 8;
      return { bounds: out, reason: "Minimum response (declined invite)" };
    }
    if (myFirst.level === 1 && rebid.level === 2 && rebid.denomination === myFirst.denomination) {
      out.hcp.max = 9;
      return { bounds: out, reason: "Minimum response (passed raise)" };
    }
    if (rebid.level === 1 && rebid.denomination === 4) {
      out.hcp.max = 10;
      return { bounds: out, reason: "Minimum response (passed 1NT)" };
    }
    if (rebid.level === 2 && rebid.denomination <= 3 && myFirst.level === 1) {
      out.hcp.max = 10;
      return { bounds: out, reason: `Signoff in ${rebid.text}` };
    }
  }

  // 7. Any later-round decline of an explicit partner invitation
  if (
    hasSeatActed &&
    lastNonPass?.seat === partnerSeat &&
    lastNonPass?.type === "bid" &&
    !intervenedSincePartnerActed &&
    isInvitationalBid(lastNonPass) &&
    lastNonPass.level <= 3
  ) {
    if (currentAcc?.hcp?.min !== null && currentAcc?.hcp?.max !== null && currentAcc.hcp.max - currentAcc.hcp.min >= 2) {
      out.hcp.max = Math.floor((currentAcc.hcp.min + currentAcc.hcp.max) / 2);
      return { bounds: out, reason: "Minimum (declined invite)" };
    }
    if (currentAcc?.hcp?.min !== null) {
      out.hcp.max = Math.min(40, currentAcc.hcp.min + 2);
      return { bounds: out, reason: "Minimum (declined invite)" };
    }
  }

  // 8. Defender / Overcaller passes when they have never bid
  if (openedBefore && !hasSeatActed) {
    if (isBalancingSeat && lastBid && lastBid.seat % 2 !== seat % 2) {
      if (lastBid.level === 1) {
        out.hcp.max = 11;
        return { bounds: out, reason: `Passed out ${lastBid.text}` };
      }
      if (lastBid.level === 2) {
        out.hcp.max = 13;
        return { bounds: out, reason: `Passed out ${lastBid.text}` };
      }
    }

    if (openerSeat % 2 !== seat % 2 && oppBids.length === 1 && lastNonPass?.seat === openerSeat && openingBid) {
      const { level, denomination, text } = openingBid;
      if (level === 1 && denomination <= 3) {
        out.hcp.max = 14;
        return { bounds: out, reason: `No overcall over ${text}` };
      }
      if (level === 1 && denomination === 4) {
        out.hcp.max = 14;
        return { bounds: out, reason: "No action over 1NT" };
      }
      if (level === 2 && denomination >= 1 && denomination <= 3) {
        out.hcp.max = 14;
        return { bounds: out, reason: `No action over ${text}` };
      }
      if (level === 3 && denomination <= 3) {
        out.hcp.max = 15;
        return { bounds: out, reason: `No action over ${text}` };
      }
    }

    if (openerSeat % 2 !== seat % 2 && partnerBids.length === 0 && lastBid && lastBid.level <= 3) {
      out.hcp.max = 13;
      return { bounds: out, reason: "No competitive action" };
    }
  }

  return { bounds: out, reason: "" };
}

/**
 * Standard bridge structural bounds + suit quality hints for non-pass calls.
 * Always used to fill missing endpoints (e.g., upper HCP cap <= 21 on 1-level openings,
 * negative major inference on 1C/1D openings, rebid/response limits) without overriding
 * tighter explicit TDSL/Brill rules.
 */
function inferStandardBidBounds(entry, context) {
  const out = createEmptyBounds();
  const suitQuality = [0, 0, 0, 0];
  let ntStopperHint = 0;

  if (!entry) return { bounds: out, suitQuality, ntStopperHint };

  const hasSeatActed = context.seatBids.length > 0 || context.seatDoubles;
  const isThirdOrFourthSeat = context.priorCallsCount >= 2;
  const meansLow = String(entry.means || entry.explanation || "").toLowerCase();

  // Doubles
  if (entry.type === "double") {
    const lastBid = context.lastBid;
    if (lastBid && lastBid.seat % 2 !== context.seat % 2) {
      if (
        context.openerSeat === context.partnerSeat &&
        context.partnerBids.length === 1 &&
        !hasSeatActed &&
        lastBid.level <= 3 &&
        lastBid.denomination <= 3
      ) {
        // Negative double
        out.hcp.min = 6;
        out.hcp.max = 20;
      } else if (!hasSeatActed && context.partnerBids.length === 0 && lastBid.level <= 2 && lastBid.denomination <= 3) {
        // Takeout double
        out.hcp.min = 11;
        out.hcp.max = 20;
      }
    }
    return { bounds: out, suitQuality, ntStopperHint };
  }

  if (entry.type !== "bid") {
    return { bounds: out, suitQuality, ntStopperHint };
  }

  const { level, denomination } = entry;
  const isAlert = Boolean(entry.alert);

  // 1. Opening bids (no contract bid yet)
  if (!context.openedBefore) {
    if (level === 1 && denomination === 4) {
      out.hcp.min = 15;
      out.hcp.max = 17;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.25;
    } else if (level === 1 && (denomination === 2 || denomination === 3)) {
      out.hcp.min = isThirdOrFourthSeat ? 10 : 11;
      out.hcp.max = 21;
      out.suits[denomination].min = 5;
      suitQuality[denomination] = 0.55;
    } else if (level === 1 && (denomination === 0 || denomination === 1)) {
      out.hcp.min = isThirdOrFourthSeat ? 10 : 11;
      out.hcp.max = 21;
      out.suits[denomination].min = 3;
      out.suits[2].max = 4; // Did not open 1H
      out.suits[3].max = 4; // Did not open 1S
      suitQuality[denomination] = 0.35;
    } else if (level === 2 && denomination === 0) {
      out.hcp.min = 20;
      ntStopperHint = 0.2;
    } else if (level === 2 && denomination >= 1 && denomination <= 3) {
      out.hcp.min = 5;
      out.hcp.max = 11;
      out.suits[denomination].min = 6;
      suitQuality[denomination] = 0.7;
    } else if (level === 2 && denomination === 4) {
      out.hcp.min = 20;
      out.hcp.max = 21;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.3;
    } else if (level === 3 && denomination >= 0 && denomination <= 3) {
      out.hcp.min = 5;
      out.hcp.max = 10;
      out.suits[denomination].min = 7;
      suitQuality[denomination] = 0.65;
    } else if (level === 3 && denomination === 4) {
      out.hcp.min = 25;
      out.hcp.max = 27;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.35;
    } else if (level === 4 && denomination >= 0 && denomination <= 3) {
      out.hcp.min = 5;
      out.hcp.max = 11;
      out.suits[denomination].min = 7;
      suitQuality[denomination] = 0.6;
    }
    return { bounds: out, suitQuality, ntStopperHint };
  }

  // 2. Direct overcall over opponent's opening
  if (!hasSeatActed && context.openedByOpponent && context.partnerBids.length === 0 && !isAlert) {
    const oppOpen = context.openingBid;
    if (level === 1 && denomination === 4) {
      out.hcp.min = 15;
      out.hcp.max = 18;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.3;
      if (oppOpen && oppOpen.denomination <= 3) {
        suitQuality[oppOpen.denomination] = 0.55; // Promises stopper in opponent's suit
      }
    } else if (level === 1 && denomination >= 1 && denomination <= 3) {
      out.hcp.min = 8;
      out.hcp.max = 17;
      out.suits[denomination].min = 5;
      suitQuality[denomination] = 0.7;
    } else if (level === 2 && denomination <= 3 && context.highestLevel === 1) {
      const isJumpOvercall = oppOpen && oppOpen.level === 1 && denomination > oppOpen.denomination;
      if (isJumpOvercall) {
        out.hcp.min = 5;
        out.hcp.max = 10;
        out.suits[denomination].min = 6;
        suitQuality[denomination] = 0.65;
      } else {
        out.hcp.min = 10;
        out.hcp.max = 17;
        out.suits[denomination].min = 5;
        suitQuality[denomination] = 0.75;
      }
    } else if (level === 3 && denomination <= 3 && context.highestLevel === 1) {
      out.hcp.min = 5;
      out.hcp.max = 10;
      out.suits[denomination].min = 7;
      suitQuality[denomination] = 0.65;
    }
    return { bounds: out, suitQuality, ntStopperHint };
  }

  // 3. Responder's first bid over partner's opening (uncontested)
  if (
    !hasSeatActed &&
    context.openerSeat === context.partnerSeat &&
    context.partnerBids.length === 1 &&
    !context.intervenedSincePartnerActed &&
    context.openingBid
  ) {
    const open = context.openingBid;
    if (open.level === 1 && open.denomination === 4) {
      if (level === 2 && denomination === 0 && (isAlert || meansLow.includes("stayman"))) {
        out.hcp.min = 8;
        out.hcp.max = 20;
      } else if (level === 2 && denomination === 1 && (isAlert || meansLow.includes("transfer"))) {
        out.suits[2].min = 5;
        suitQuality[2] = 0.4;
      } else if (level === 2 && denomination === 2 && (isAlert || meansLow.includes("transfer"))) {
        out.suits[3].min = 5;
        suitQuality[3] = 0.4;
      } else if (!isAlert && level === 2 && denomination === 4) {
        out.hcp.min = 8;
        out.hcp.max = 9;
        out.shape = "balanced";
        applyBalancedSuitDefaults(out);
      } else if (!isAlert && level === 3 && denomination === 4) {
        out.hcp.min = 10;
        out.hcp.max = 15;
      } else if (!isAlert && level === 4 && (denomination === 2 || denomination === 3)) {
        out.hcp.min = 10;
        out.hcp.max = 15;
        out.suits[denomination].min = 6;
        suitQuality[denomination] = 0.5;
      }
      return { bounds: out, suitQuality, ntStopperHint };
    }

    if (open.level === 1 && open.denomination <= 3 && !isAlert) {
      if (level === 1 && denomination <= 3) {
        out.hcp.min = 6;
        out.hcp.max = 19;
        out.suits[denomination].min = 4;
        suitQuality[denomination] = 0.45;
      } else if (level === 1 && denomination === 4) {
        out.hcp.min = 6;
        out.hcp.max = 10;
        if (open.denomination >= 2) {
          out.suits[open.denomination].max = 2;
        } else {
          out.suits[2].max = 3;
          out.suits[3].max = 3;
        }
      } else if (level === 2 && denomination === open.denomination) {
        out.hcp.min = 6;
        out.hcp.max = 10;
        out.suits[denomination].min = denomination >= 2 ? 3 : 4;
      } else if (level === 3 && denomination === open.denomination) {
        out.hcp.min = 10;
        out.hcp.max = 12;
        out.suits[denomination].min = 4;
      } else if (level === 2 && denomination <= 3 && denomination !== open.denomination && denomination < open.denomination) {
        out.hcp.min = 10;
        out.hcp.max = 20;
        out.suits[denomination].min = denomination === 2 ? 5 : 4;
        suitQuality[denomination] = 0.55;
      } else if (level === 2 && denomination === 4) {
        out.hcp.min = 10;
        out.hcp.max = 12;
        out.shape = "balanced";
        applyBalancedSuitDefaults(out);
        ntStopperHint = 0.2;
      } else if (level === 3 && denomination === 4) {
        out.hcp.min = 13;
        out.hcp.max = 15;
        out.shape = "balanced";
        applyBalancedSuitDefaults(out);
        ntStopperHint = 0.25;
      }
      return { bounds: out, suitQuality, ntStopperHint };
    }
  }

  // 4. Opener's rebid (after opening a 1-level suit)
  if (
    context.openerSeat === context.seat &&
    context.seatBids.length === 1 &&
    context.openingBid?.level === 1 &&
    context.openingBid?.denomination <= 3 &&
    !isAlert
  ) {
    const openSuit = context.openingBid.denomination;
    const partnerFirst = context.partnerBids[0] || null;
    if (level === 1 && denomination === 4) {
      out.hcp.min = 12;
      out.hcp.max = 14;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.2;
    } else if (level === 2 && denomination === 4 && partnerFirst?.level === 1) {
      out.hcp.min = 18;
      out.hcp.max = 19;
      out.shape = "balanced";
      applyBalancedSuitDefaults(out);
      ntStopperHint = 0.3;
    } else if (level === 2 && denomination === openSuit) {
      out.hcp.min = 11;
      out.hcp.max = 15;
      out.suits[openSuit].min = 6;
      suitQuality[openSuit] = 0.65;
    } else if (level === 3 && denomination === openSuit && partnerFirst?.level === 1) {
      out.hcp.min = 16;
      out.hcp.max = 18;
      out.suits[openSuit].min = 6;
      suitQuality[openSuit] = 0.75;
    } else if (partnerFirst && partnerFirst.level === 1 && partnerFirst.denomination <= 3 && denomination === partnerFirst.denomination) {
      if (level === 2) {
        out.hcp.min = 11;
        out.hcp.max = 15;
        out.suits[denomination].min = 4;
      } else if (level === 3) {
        out.hcp.min = 16;
        out.hcp.max = 18;
        out.suits[denomination].min = 4;
      } else if (level === 4 && denomination >= 2) {
        out.hcp.min = 18;
        out.hcp.max = 21;
        out.suits[denomination].min = 4;
      }
    } else if (level === 2 && denomination <= 3 && denomination !== openSuit && partnerFirst?.level === 1) {
      if (denomination < openSuit) {
        out.hcp.min = 11;
        out.hcp.max = 16;
        out.suits[denomination].min = 4;
        suitQuality[denomination] = 0.45;
      } else {
        // Reverse
        out.hcp.min = 16;
        out.hcp.max = 21;
        out.suits[denomination].min = 4;
        suitQuality[denomination] = 0.55;
      }
    }
    return { bounds: out, suitQuality, ntStopperHint };
  }

  // 5. Generic natural suit bid quality hint for later bids
  if (!isAlert && denomination <= 3) {
    suitQuality[denomination] = 0.35;
  } else if (!isAlert && denomination === 4) {
    ntStopperHint = 0.15;
  }

  return { bounds: out, suitQuality, ntStopperHint };
}

function extractExplicitEntryBounds(entry) {
  const reqInfo = extractRequiresFromEntry(entry);
  let suitQuality = [0, 0, 0, 0];
  if (reqInfo?.text) {
    const ast = parseBrillRequires(reqInfo.text, { commaAsAnd: reqInfo.commaAsAnd });
    const astBounds = extractBoundsFromAst(ast, false);
    suitQuality = extractSuitQualityFromAst(ast, false);
    if (boundsHasAny(astBounds)) {
      return { bounds: astBounds, source: "requires", suitQuality };
    }
  }

  if (entry?.parsedMeaning) {
    const pmBounds = extractBoundsFromParsedMeaning(entry.parsedMeaning);
    if (boundsHasAny(pmBounds)) {
      return { bounds: pmBounds, source: "parsedMeaning", suitQuality };
    }
  }

  const proseText = entry?.explanation || entry?.means || "";
  if (proseText) {
    const proseBounds = extractBoundsFromProse(proseText);
    if (boundsHasAny(proseBounds)) {
      return { bounds: proseBounds, source: "prose", suitQuality };
    }
  }

  return { bounds: createEmptyBounds(), source: "none", suitQuality };
}

function cleanExplanationForDisplay(entry) {
  const raw = String(entry?.explanation || entry?.means || "").trim();
  if (!raw) return "";
  if (/^[A-Z0-9_]+$/.test(raw)) return "";
  let text = raw.replace(/\s*::\s*[\s\S]*$/, "").trim();
  text = text.replace(/\s*\([^)]*(?:hcp|>=|<=|balanced|semibalanced)[^)]*\)\s*$/i, "").trim();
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
 * Pure auction-only pass for a single seat (no table conservation or play state).
 * Returns raw bounds, suit quality signals, and call metadata.
 */
function estimateSeatAuctionOnly(seat, auctionLog = []) {
  let acc = createEmptyBounds();
  let accStrength = 0; // 0=none, 1=standard/contextual, 2=explicit (requires/parsedMeaning/prose)
  let openedBefore = false;
  let openerSeat = null;
  let openingBid = null;
  let highestLevel = 0;
  let priorCallsCount = 0;

  const partnerSeat = (seat + 2) % 4;
  const seatBids = [];
  let seatDoubles = false;
  const partnerBids = [];
  const oppBids = [];
  let lastNonPass = null;
  let lastCall = null;
  let lastBid = null;
  let trailingPasses = 0;
  let intervenedSincePartnerActed = false;

  const suitQuality = [0, 0, 0, 0];
  let ntStopperHint = 0;

  const seatCalls = [];
  let latestInformative = null;
  let latestCall = null;

  for (const entry of auctionLog || []) {
    if (!entry || !["bid", "pass", "double", "redouble"].includes(entry.type)) continue;

    if (entry.seat === seat) {
      const context = {
        seat,
        partnerSeat,
        openedBefore,
        openerSeat,
        openingBid,
        openedByOpponent: openedBefore && openerSeat !== seat && openerSeat !== partnerSeat,
        highestLevel,
        priorCallsCount,
        seatBids: [...seatBids],
        seatDoubles,
        partnerBids: [...partnerBids],
        oppBids: [...oppBids],
        lastNonPass,
        lastCall,
        lastBid,
        intervenedSincePartnerActed,
        isBalancingSeat: Boolean(lastNonPass && lastNonPass.seat % 2 !== seat % 2 && trailingPasses >= 2),
      };

      const prevAcc = acc;
      let passReason = "";

      if (entry.type === "pass") {
        const explicit = extractExplicitEntryBounds(entry);
        const contextual = inferContextualPassBounds(context, acc);
        passReason = contextual.reason;

        const isGenericFallbackPass =
          entry.means === "PASS_OPEN" ||
          entry.means === "PASS_RESPONSE" ||
          entry.means === "PASS";

        let combinedBounds = createEmptyBounds();
        let stepStrength = 0;

        if (explicit.source !== "none" && boundsHasAny(contextual.bounds)) {
          combinedBounds = intersectBounds(contextual.bounds, explicit.bounds, {
            preferBOnConflict: !isGenericFallbackPass,
          });
          stepStrength = isGenericFallbackPass ? 1 : 2;
        } else if (explicit.source !== "none") {
          combinedBounds = explicit.bounds;
          stepStrength = isGenericFallbackPass ? 1 : 2;
        } else if (boundsHasAny(contextual.bounds)) {
          combinedBounds = contextual.bounds;
          stepStrength = 1;
        }

        if (stepStrength > 0) {
          acc = intersectBounds(acc, combinedBounds, {
            preferBOnConflict: stepStrength >= accStrength,
          });
          accStrength = Math.max(accStrength, stepStrength);
        }
      } else {
        const explicit = extractExplicitEntryBounds(entry);
        const std = inferStandardBidBounds(entry, context);

        for (let s = 0; s < 4; s += 1) {
          suitQuality[s] = Math.max(suitQuality[s], explicit.suitQuality[s], std.suitQuality[s]);
        }
        ntStopperHint = Math.max(ntStopperHint, std.ntStopperHint);

        let bounds = createEmptyBounds();
        let stepStrength = 0;

        if (explicit.source !== "none") {
          // Fill any open/missing bounds (e.g., upper HCP cap <= 21 or unbid major caps)
          // from standard bridge structure without overriding explicit rules.
          bounds = boundsHasAny(std.bounds)
            ? fillMissingBounds(explicit.bounds, std.bounds)
            : explicit.bounds;
          stepStrength = 2;
        } else if (boundsHasAny(std.bounds)) {
          bounds = std.bounds;
          stepStrength = 1;
        }

        if (stepStrength > 0) {
          acc = intersectBounds(acc, bounds, {
            preferBOnConflict: stepStrength >= accStrength,
          });
          accStrength = Math.max(accStrength, stepStrength);
        }
      }

      const callText = entry.type === "pass"
        ? "Pass"
        : entry.type === "double"
          ? "X"
          : entry.type === "redouble"
            ? "XX"
            : `${entry.text || ""}${entry.alert ? "*" : ""}`;

      const rawNote = cleanExplanationForDisplay(entry);
      const isGenericNote = !rawNote || GENERIC_PASS_NOTES.has(rawNote.toLowerCase());
      const note = entry.type === "pass" && passReason && isGenericNote
        ? passReason
        : rawNote || passReason;

      const passNarrowed = entry.type === "pass" && !boundsEqual(prevAcc, acc);

      const record = {
        type: entry.type,
        callText,
        alert: Boolean(entry.alert),
        note,
        rawExplanation: entry.explanation || entry.requires || passReason || "",
        narrowed: passNarrowed,
      };
      seatCalls.push(record);
      latestCall = record;
      if (entry.type !== "pass" || (passNarrowed && passReason)) {
        latestInformative = record;
      }

      if (entry.type === "bid") seatBids.push(entry);
      else if (entry.type === "double") seatDoubles = true;
    } else if (entry.seat === partnerSeat) {
      if (entry.type === "bid") partnerBids.push(entry);
      if (entry.type !== "pass") intervenedSincePartnerActed = false;
    } else {
      if (entry.type === "bid") oppBids.push(entry);
      if (entry.type !== "pass") intervenedSincePartnerActed = true;
    }

    priorCallsCount += 1;
    lastCall = entry;
    if (entry.type === "pass") {
      trailingPasses += 1;
    } else {
      trailingPasses = 0;
      lastNonPass = entry;
    }

    if (entry.type === "bid") {
      lastBid = entry;
      if (!openedBefore) {
        openedBefore = true;
        openerSeat = entry.seat;
        openingBid = entry;
      }
      if (Number.isFinite(entry.level)) {
        highestLevel = Math.max(highestLevel, entry.level);
      }
    }
  }

  return {
    acc,
    suitQuality,
    ntStopperHint,
    seatCalls,
    latestInformative,
    latestCall,
  };
}

/**
 * Extracts strictly public facts from completed and in-progress tricks:
 * played cards per seat, played HCP, played suit counts, show-out voids,
 * and standard honor-carding signals (e.g. K lead suggests Q, Q lead suggests J / denies K).
 */
function analyzePublicPlay(playedTricks = [], visibleInitialHands = null) {
  const seenCards = new Set();
  const playedBySeat = [[], [], [], []];
  const playedHcp = [0, 0, 0, 0];
  const playedSuitCount = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const showedOut = [
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
    [false, false, false, false],
  ];
  // playSignals[seat][suit][rank] = multiplicative odds factor (>1 more likely, <1 less likely)
  const playSignals = Array.from({ length: 4 }, () =>
    Array.from({ length: 4 }, () => ({ 14: 1, 13: 1, 12: 1, 11: 1 })),
  );

  if (Array.isArray(visibleInitialHands)) {
    for (let s = 0; s < 4; s += 1) {
      const cards = visibleInitialHands[s];
      if (!Array.isArray(cards)) continue;
      for (const c of cards) {
        if (Number.isInteger(c) && c >= 0 && c < 52) seenCards.add(c);
      }
    }
  }

  for (const trick of playedTricks || []) {
    if (!Array.isArray(trick) || trick.length === 0) continue;
    const leadPlay = trick[0];
    if (!leadPlay || !Number.isInteger(leadPlay.card)) continue;
    const leadSuit = cardSuit(leadPlay.card);
    const leadRank = cardRank(leadPlay.card);

    // Track cards played in this trick
    let highestSoFar = -1;
    let highestSuit = leadSuit;
    for (let idx = 0; idx < trick.length; idx += 1) {
      const play = trick[idx];
      if (!play || !Number.isInteger(play.card) || !Number.isInteger(play.seat)) continue;
      const { seat, card } = play;
      const suit = cardSuit(card);
      const rank = cardRank(card);

      seenCards.add(card);
      playedBySeat[seat].push(card);
      playedHcp[seat] += rankHcp(rank);
      playedSuitCount[seat][suit] += 1;

      if (idx > 0 && suit !== leadSuit) {
        showedOut[seat][leadSuit] = true;
      }

      // Standard honor-lead signals (first play of trick, early/mid hand)
      if (idx === 0) {
        if (rank === 13) {
          // Leading K: strongly suggests Q (KQ) or A (AK)
          playSignals[seat][suit][12] *= 2.1;
          playSignals[seat][suit][14] *= 1.35;
        } else if (rank === 12) {
          // Leading Q: suggests J (QJ), denies K
          playSignals[seat][suit][11] *= 2.2;
          playSignals[seat][suit][13] *= 0.35;
        } else if (rank === 11) {
          // Leading J: denies Q
          playSignals[seat][suit][12] *= 0.4;
        }
      } else if (suit === leadSuit) {
        // Following suit in 3rd/4th seat: winning with K denies Q; winning with Q denies J
        const beatsCurrent = highestSuit === leadSuit && rank > highestSoFar;
        if (beatsCurrent && idx >= 2) {
          if (rank === 13 && leadRank < 12) {
            playSignals[seat][suit][12] *= 0.45;
          } else if (rank === 12 && leadRank < 11) {
            playSignals[seat][suit][11] *= 0.45;
          } else if (rank === 14 && idx === 3 && highestSoFar < 13) {
            // Winning in 4th seat with Ace when King would have won -> denies King
            playSignals[seat][suit][13] *= 0.35;
          }
        }
      }

      if (idx === 0 || (suit === highestSuit && rank > highestSoFar)) {
        highestSoFar = rank;
        highestSuit = suit;
      }
    }
  }

  return {
    seenCards,
    playedBySeat,
    playedHcp,
    playedSuitCount,
    showedOut,
    playSignals,
  };
}

function tightenHandSuitSums(suits, allowLooseCap = false) {
  const totalMin = suits.reduce((sum, s) => sum + (s.min ?? 0), 0);
  if (totalMin > 0 && totalMin <= 13) {
    for (let s = 0; s < 4; s += 1) {
      const otherMin = totalMin - (suits[s].min ?? 0);
      const maxPossible = 13 - otherMin;
      if (suits[s].max !== null) {
        suits[s].max = Math.min(suits[s].max, maxPossible);
      } else if (allowLooseCap || maxPossible <= 4) {
        suits[s].max = maxPossible;
      }
      if (suits[s].min !== null && suits[s].max !== null && suits[s].min > suits[s].max) {
        suits[s].max = suits[s].min;
      }
    }
  }

  const allHaveMax = suits.every((s) => s.max !== null);
  if (allHaveMax) {
    const totalMax = suits.reduce((sum, s) => sum + s.max, 0);
    for (let s = 0; s < 4; s += 1) {
      const otherMax = totalMax - suits[s].max;
      const minRequired = Math.max(0, 13 - otherMax);
      if (minRequired > 0) {
        suits[s].min = suits[s].min === null ? minRequired : Math.max(suits[s].min, minRequired);
        if (suits[s].min > suits[s].max) suits[s].min = suits[s].max;
      }
    }
  }
}

function computeLikelyHonorsForPair(seat, otherSeat, seatStates, playInfo, unseenBySuit, unseenHcpPool) {
  const h = seatStates[seat];
  const o = seatStates[otherSeat];

  const remHcpMinH = Math.max(0, (h.acc.hcp.min ?? 0) - playInfo.playedHcp[seat]);
  const remHcpMaxH = Math.max(0, (h.acc.hcp.max ?? unseenHcpPool + playInfo.playedHcp[seat]) - playInfo.playedHcp[seat]);
  const remHcpMinO = Math.max(0, (o.acc.hcp.min ?? 0) - playInfo.playedHcp[otherSeat]);
  const remHcpMaxO = Math.max(0, (o.acc.hcp.max ?? unseenHcpPool + playInfo.playedHcp[otherSeat]) - playInfo.playedHcp[otherSeat]);

  const expRemHcpH = (remHcpMinH + Math.min(remHcpMaxH, unseenHcpPool)) / 2;
  const expRemHcpO = (remHcpMinO + Math.min(remHcpMaxO, unseenHcpPool)) / 2;

  const likelyBySuit = [];
  let totalUnseenHonors = 0;

  for (const suit of SUIT_ORDER) {
    const unseenHonors = unseenBySuit[suit].filter((c) => cardRank(c) >= 11).sort((a, b) => cardRank(b) - cardRank(a));
    if (!unseenHonors.length) continue;
    totalUnseenHonors += unseenHonors.length;

    const totalSuitUnseen = unseenBySuit[suit].length;
    const remLenMinH = Math.max(0, (h.acc.suits[suit].min ?? 0) - playInfo.playedSuitCount[seat][suit]);
    const remLenMaxH = Math.min(
      totalSuitUnseen,
      Math.max(0, (h.acc.suits[suit].max ?? (totalSuitUnseen + playInfo.playedSuitCount[seat][suit])) - playInfo.playedSuitCount[seat][suit]),
    );
    const remLenMinO = Math.max(0, (o.acc.suits[suit].min ?? 0) - playInfo.playedSuitCount[otherSeat][suit]);
    const remLenMaxO = Math.min(
      totalSuitUnseen,
      Math.max(0, (o.acc.suits[suit].max ?? (totalSuitUnseen + playInfo.playedSuitCount[otherSeat][suit])) - playInfo.playedSuitCount[otherSeat][suit]),
    );

    const expRemLenH = (remLenMinH + remLenMaxH) / 2;
    const expRemLenO = (remLenMinO + remLenMaxO) / 2;

    const honors = [];
    for (const cardId of unseenHonors) {
      const rank = cardRank(cardId);
      const pts = rankHcp(rank);
      let prob = 0.5;
      let certain = false;

      // 1. Hard void deduction
      if (remLenMaxH === 0 && remLenMaxO > 0) {
        prob = 0;
        certain = true;
      } else if (remLenMaxO === 0 && remLenMaxH > 0) {
        prob = 1;
        certain = true;
      }
      // 2. Hard remaining HCP ceiling / floor deduction
      else if (pts > remHcpMaxH && pts <= remHcpMaxO) {
        prob = 0;
        certain = true;
      } else if (pts > remHcpMaxO && pts <= remHcpMaxH) {
        prob = 1;
        certain = true;
      } else if (unseenHcpPool - pts < remHcpMinH && unseenHcpPool - pts >= remHcpMinO) {
        prob = 1;
        certain = true;
      } else if (unseenHcpPool - pts < remHcpMinO && unseenHcpPool - pts >= remHcpMinH) {
        prob = 0;
        certain = true;
      } else {
        // 3. Probabilistic model: remaining suit length × remaining HCP^alpha × bid quality × play signals
        const alpha = rank === 14 ? 1.05 : rank === 13 ? 0.9 : rank === 12 ? 0.72 : 0.55;
        const honorWeight = rank >= 12 ? 1.0 : 0.55;

        const lenFactorH = Math.max(0.15, expRemLenH);
        const lenFactorO = Math.max(0.15, expRemLenO);

        const hcpFactorH = Math.pow(Math.max(0.2, expRemHcpH + 0.35), alpha);
        const hcpFactorO = Math.pow(Math.max(0.2, expRemHcpO + 0.35), alpha);

        const qualH = 1 + h.suitQuality[suit] * honorWeight + h.ntStopperHint * (rank >= 12 ? 0.65 : 0.2);
        const qualO = 1 + o.suitQuality[suit] * honorWeight + o.ntStopperHint * (rank >= 12 ? 0.65 : 0.2);

        const sigH = playInfo.playSignals[seat][suit][rank] || 1;
        const sigO = playInfo.playSignals[otherSeat][suit][rank] || 1;

        const wH = lenFactorH * hcpFactorH * qualH * sigH;
        const wO = lenFactorO * hcpFactorO * qualO * sigO;
        prob = wH + wO > 0 ? wH / (wH + wO) : 0.5;
      }

      if ((certain && prob === 1) || prob >= 0.62) {
        honors.push({
          cardId,
          rank,
          label: rankLabel(rank),
          prob,
          certain: Boolean(certain && prob === 1),
        });
      }
    }

    if (honors.length > 0) {
      likelyBySuit.push({
        suit,
        symbol: SUIT_SYMBOLS[suit],
        isRed: RED_SUITS.has(suit),
        honors,
      });
    }
  }

  const remainingCards = 13 - playInfo.playedBySeat[seat].length;
  const noHonorsLeft = totalUnseenHonors > 0 && remHcpMaxH === 0 && remainingCards > 0;
  const allCertain = likelyBySuit.length > 0 && likelyBySuit.every((s) => s.honors.every((x) => x.certain));

  const tooltipParts = [];
  for (const s of likelyBySuit) {
    for (const x of s.honors) {
      tooltipParts.push(
        x.certain
          ? `${s.symbol}${x.label} (certain)`
          : `${s.symbol}${x.label} (${Math.round(x.prob * 100)}%)`,
      );
    }
  }

  return {
    likelyHonors: likelyBySuit,
    hasLikelyHonors: likelyBySuit.length > 0,
    allHonorsCertain: allCertain,
    noHonorsLeft,
    honorsTooltip: tooltipParts.length
      ? `${allCertain ? "Deduced honors" : "Likely unseen honors"}: ${tooltipParts.join(", ")}`
      : noHonorsLeft
        ? "Remaining cards hold no A/K/Q/J honors (0 HCP left)"
        : "",
    remainingHcp: { min: remHcpMinH, max: Math.min(remHcpMaxH, unseenHcpPool) },
  };
}

/**
 * Estimates a hidden seat's HCP range, suit lengths, shape, and (during play when
 * two hands are visible) likely/certain unseen honors strictly from public auction
 * calls, visible hands, and played cards. Never inspects hidden cards.
 */
export function estimateSeatFromAuction(seat, auctionLog = [], options = {}) {
  const primary = estimateSeatAuctionOnly(seat, auctionLog);

  if (options.skipTableCap) {
    return buildEstimationOutput(seat, primary.acc, primary, null, false);
  }

  const visibleInitialHands = Array.isArray(options.visibleInitialHands)
    ? options.visibleInitialHands
    : null;
  const visibleHcpBySeat = Array.isArray(options.visibleHcpBySeat)
    ? options.visibleHcpBySeat
    : null;
  const playedTricks = Array.isArray(options.playedTricks) ? options.playedTricks : [];

  // Build baseline auction state for all 4 seats so mutual conservation works cleanly
  const seatStates = [0, 1, 2, 3].map((s) =>
    s === seat ? { ...primary, acc: cloneBounds(primary.acc) } : estimateSeatAuctionOnly(s, auctionLog),
  );

  // Determine which seats have visible hands (from visibleInitialHands or visibleHcpBySeat)
  const visibleSeats = [];
  const hiddenSeats = [];
  const visHcp = [null, null, null, null];
  const visSuitLen = [null, null, null, null];

  for (let s = 0; s < 4; s += 1) {
    const hand = visibleInitialHands?.[s];
    if (Array.isArray(hand) && hand.length > 0) {
      visibleSeats.push(s);
      let h = 0;
      const lens = [0, 0, 0, 0];
      for (const c of hand) {
        h += cardHcp(c);
        lens[cardSuit(c)] += 1;
      }
      visHcp[s] = h;
      visSuitLen[s] = lens;
    } else if (visibleHcpBySeat && Number.isFinite(visibleHcpBySeat[s])) {
      visibleSeats.push(s);
      visHcp[s] = visibleHcpBySeat[s];
    } else {
      hiddenSeats.push(s);
    }
  }

  const playInfo = analyzePublicPlay(playedTricks, visibleInitialHands);
  const hasVisibleHands = visibleSeats.length > 0;
  const hasFullVisibleCards = visibleSeats.length > 0 && visibleSeats.every((s) => Array.isArray(visSuitLen[s]));
  const twoHandsVisible = hasFullVisibleCards && hiddenSeats.length === 2;

  let hasPlayDeductions = false;
  let honorInfo = null;

  // Apply played-card floors and exact show-out counts to every hidden seat
  if (playedTricks.length > 0) {
    for (const h of hiddenSeats) {
      const b = seatStates[h].acc;
      const pHcp = playInfo.playedHcp[h];
      if (pHcp > 0) {
        if (b.hcp.min === null || pHcp > b.hcp.min) {
          b.hcp.min = pHcp;
          if (b.hcp.max !== null && b.hcp.max < b.hcp.min) b.hcp.max = b.hcp.min;
          if (h === seat) hasPlayDeductions = true;
        }
      }
      for (let suit = 0; suit < 4; suit += 1) {
        const playedCnt = playInfo.playedSuitCount[h][suit];
        if (playInfo.showedOut[h][suit]) {
          b.suits[suit].min = playedCnt;
          b.suits[suit].max = playedCnt;
          if (h === seat) hasPlayDeductions = true;
        } else if (playedCnt > 0) {
          if (b.suits[suit].min === null || playedCnt > b.suits[suit].min) {
            b.suits[suit].min = playedCnt;
            if (b.suits[suit].max !== null && b.suits[suit].max < b.suits[suit].min) {
              b.suits[suit].max = b.suits[suit].min;
            }
            if (h === seat) hasPlayDeductions = true;
          }
        }
      }
    }
  }

  // Unseen deck pool (exact when visibleInitialHands are supplied)
  const unseenBySuit = [[], [], [], []];
  const unseenHcpValues = [];
  let unseenHcpPool = 0;
  if (hasFullVisibleCards) {
    for (let c = 0; c < 52; c += 1) {
      if (playInfo.seenCards.has(c)) continue;
      unseenBySuit[cardSuit(c)].push(c);
      const pts = cardHcp(c);
      unseenHcpPool += pts;
      if (pts > 0) unseenHcpValues.push(pts);
    }
    unseenHcpValues.sort((a, b) => b - a);
  }

  const maxUnseenHcpForCards = (count) => {
    let sum = 0;
    const lim = Math.min(count, unseenHcpValues.length);
    for (let i = 0; i < lim; i += 1) sum += unseenHcpValues[i];
    return sum;
  };

  // Fixed-point conservation propagation across hidden seats (both HCP and suit lengths)
  if (hasVisibleHands && hiddenSeats.includes(seat)) {
    const visibleHcpSum = visibleSeats.reduce((sum, s) => sum + (visHcp[s] ?? 0), 0);
    const hiddenTotalHcp = Math.max(0, 40 - visibleHcpSum);
    const hiddenTotalSuit = hasFullVisibleCards
      ? [0, 1, 2, 3].map((suit) => Math.max(0, 13 - visibleSeats.reduce((sum, s) => sum + visSuitLen[s][suit], 0)))
      : null;

    for (let pass = 0; pass < 3; pass += 1) {
      for (const h of hiddenSeats) {
        const b = seatStates[h].acc;
        const others = hiddenSeats.filter((o) => o !== h);

        // 1. HCP conservation (upper AND lower bounds)
        const otherMinHcp = others.reduce((sum, o) => sum + (seatStates[o].acc.hcp.min ?? 0), 0);
        const allOthersHaveMax = others.every((o) => seatStates[o].acc.hcp.max !== null);
        const otherMaxHcp = allOthersHaveMax
          ? others.reduce((sum, o) => sum + seatStates[o].acc.hcp.max, 0)
          : 40;

        let maxPossibleHcp = Math.max(0, hiddenTotalHcp - otherMinHcp);
        if (hasFullVisibleCards) {
          const remCards = Math.max(0, 13 - playInfo.playedBySeat[h].length);
          maxPossibleHcp = Math.min(maxPossibleHcp, playInfo.playedHcp[h] + maxUnseenHcpForCards(remCards));
        }

        const shouldApplyHcpCap = seatStates[h].seatCalls.length > 0 || twoHandsVisible || playedTricks.length > 0;
        if (shouldApplyHcpCap && maxPossibleHcp < 40) {
          if (b.hcp.min === null || maxPossibleHcp >= b.hcp.min) {
            b.hcp.max = b.hcp.max === null ? maxPossibleHcp : Math.min(b.hcp.max, maxPossibleHcp);
          }
        }

        if (shouldApplyHcpCap && allOthersHaveMax) {
          const minPossibleHcp = Math.max(0, hiddenTotalHcp - otherMaxHcp);
          if (minPossibleHcp > 0 && (b.hcp.max === null || minPossibleHcp <= b.hcp.max)) {
            b.hcp.min = b.hcp.min === null ? minPossibleHcp : Math.max(b.hcp.min, minPossibleHcp);
          }
        }

        // 2. Suit length conservation when full visible hands are known
        if (hiddenTotalSuit) {
          for (let suit = 0; suit < 4; suit += 1) {
            const otherMinSuit = others.reduce((sum, o) => sum + (seatStates[o].acc.suits[suit].min ?? 0), 0);
            const maxSuit = Math.max(0, hiddenTotalSuit[suit] - otherMinSuit);

            if (twoHandsVisible || b.suits[suit].max !== null || maxSuit <= 5) {
              if (b.suits[suit].min === null || maxSuit >= b.suits[suit].min) {
                b.suits[suit].max = b.suits[suit].max === null ? maxSuit : Math.min(b.suits[suit].max, maxSuit);
              }
            }

            if (twoHandsVisible) {
              const other = others[0];
              const otherMaxSuit = seatStates[other].acc.suits[suit].max;
              if (otherMaxSuit !== null) {
                const minSuit = Math.max(0, hiddenTotalSuit[suit] - otherMaxSuit);
                if (minSuit > 0 && (b.suits[suit].max === null || minSuit <= b.suits[suit].max)) {
                  b.suits[suit].min = b.suits[suit].min === null ? minSuit : Math.max(b.suits[suit].min, minSuit);
                }
              }
            }
          }
        }

        // 3. Within-hand 13-card cross-suit tightening
        tightenHandSuitSums(b.suits, twoHandsVisible);
      }
    }

    if (twoHandsVisible) {
      hasPlayDeductions = true;
      const otherSeat = hiddenSeats.find((s) => s !== seat);
      if (otherSeat !== undefined) {
        honorInfo = computeLikelyHonorsForPair(seat, otherSeat, seatStates, playInfo, unseenBySuit, unseenHcpPool);
      }
    }
  } else {
    tightenHandSuitSums(seatStates[seat].acc.suits, false);
  }

  const isPlayView = Boolean(options.phase === "playing" || playedTricks.length > 0);
  return buildEstimationOutput(seat, seatStates[seat].acc, primary, honorInfo, hasPlayDeductions, playInfo, isPlayView);
}

function buildEstimationOutput(seat, acc, primary, honorInfo, hasPlayDeductions, playInfo = null, isPlayView = false) {
  const guessedBySuit = new Map();
  if (honorInfo?.likelyHonors) {
    for (const s of honorInfo.likelyHonors) {
      guessedBySuit.set(s.suit, s.honors);
    }
  }

  const playedAll = playInfo?.playedBySeat?.[seat] || [];
  const playedBySuit = [[], [], [], []];
  const playedSeen = new Set();
  for (const cardId of playedAll) {
    if (playedSeen.has(cardId)) continue;
    playedSeen.add(cardId);
    playedBySuit[cardSuit(cardId)].push(cardId);
  }

  const suits = SUIT_ORDER.map((suit) => {
    const iv = acc.suits[suit];
    const constrained = hasInterval(iv);

    const playedCards = playedBySuit[suit]
      .slice()
      .sort((a, b) => cardRank(b) - cardRank(a))
      .map((cardId) => {
        const rank = cardRank(cardId);
        return {
          cardId,
          rank,
          label: rankLabel(rank),
          status: "played",
          certain: true,
          prob: 1,
        };
      });

    const guessedHonors = (guessedBySuit.get(suit) || [])
      .filter((h) => !playedSeen.has(h.cardId))
      .map((h) => ({
        cardId: h.cardId,
        rank: h.rank,
        label: h.label,
        status: h.certain ? "certain" : "likely",
        certain: Boolean(h.certain),
        prob: h.prob,
      }));

    const cards = [...playedCards, ...guessedHonors].sort((a, b) => b.rank - a.rank);
    const playedCount = playedCards.length;
    const showedOut = Boolean(playInfo?.showedOut?.[seat]?.[suit]);
    const remainingMin = Math.max(0, (iv.min ?? 0) - playedCount);
    const remainingMax = iv.max !== null ? Math.max(0, iv.max - playedCount) : null;
    const exhausted = remainingMax === 0 && playedCount > 0;
    const isVoid = iv.max === 0 && playedCount === 0;

    return {
      suit,
      symbol: SUIT_SYMBOLS[suit],
      isRed: RED_SUITS.has(suit),
      min: iv.min,
      max: iv.max,
      constrained,
      text: formatSuitLabel(iv),
      playedCards,
      guessedHonors,
      cards,
      playedCount,
      showedOut,
      remainingMin,
      remainingMax,
      exhausted,
      isVoid,
    };
  });

  const hcpLabel = formatHcpLabel(acc.hcp);
  const shapeLabel = formatShapeLabel(acc.shape);
  const hasSuitBounds = suits.some((s) => s.constrained);
  const hasBounds = Boolean(hcpLabel || shapeLabel || hasSuitBounds);
  const playedCountTotal = playedSeen.size;
  const hasEstimate =
    primary.seatCalls.length > 0 ||
    isPlayView ||
    playedCountTotal > 0 ||
    Boolean(hasPlayDeductions && (hasBounds || honorInfo?.hasLikelyHonors));

  const nonPassCalls = primary.seatCalls.filter((c) => c.type !== "pass").map((c) => c.callText);
  let bidTrail = "";
  if (nonPassCalls.length) {
    const trail = nonPassCalls.slice(-3);
    if (primary.latestCall?.type === "pass" && primary.latestCall.narrowed) {
      trail.push("Pass");
    }
    bidTrail = trail.slice(-3).join(" → ");
  } else if (primary.seatCalls.length > 0) {
    bidTrail = "Passed";
  }

  const headline = primary.latestInformative || primary.latestCall;
  const note = headline?.note || "";
  const tooltipParts = [];
  if (headline?.rawExplanation || note) tooltipParts.push(headline?.rawExplanation || note);
  if (honorInfo?.honorsTooltip) tooltipParts.push(honorInfo.honorsTooltip);
  const tooltip = tooltipParts.join(" · ");

  return {
    hasEstimate,
    hasBounds,
    hasSuitBounds,
    isPlayView,
    playedCount: playedCountTotal,
    playedHcp: playInfo?.playedHcp?.[seat] ?? 0,
    callCount: primary.seatCalls.length,
    hcp: acc.hcp,
    hcpLabel,
    shape: acc.shape,
    shapeLabel,
    suits,
    likelyHonors: honorInfo?.likelyHonors || [],
    hasLikelyHonors: Boolean(honorInfo?.hasLikelyHonors),
    allHonorsCertain: Boolean(honorInfo?.allHonorsCertain),
    noHonorsLeft: Boolean(honorInfo?.noHonorsLeft),
    honorsTooltip: honorInfo?.honorsTooltip || "",
    remainingHcp: honorInfo?.remainingHcp || null,
    bidTrail,
    lastCallText: headline?.callText || "",
    lastAlert: Boolean(headline?.alert),
    note,
    tooltip,
  };
}
