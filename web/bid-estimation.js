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
      // Penalty conversion pass of partner's takeout double (e.g. 1H - X - P - Pass)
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
      out.suits[2].max = 4; // No 5+ hearts (would Jacoby transfer)
      out.suits[3].max = 4; // No 5+ spades (would Jacoby transfer)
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
    // 1NT - 2NT - Pass (declined invite -> minimum 15)
    if (openingBid.level === 1 && openingBid.denomination === 4 && resp.level === 2 && resp.denomination === 4) {
      out.hcp.max = 15;
      return { bounds: out, reason: "Minimum 1NT (declined invite)" };
    }
    // 1x - 3x limit raise - Pass (declined invite -> minimum 12-14)
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 3 && resp.denomination === openingBid.denomination) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (declined invite)" };
    }
    // 1x - 2NT invite - Pass (declined invite -> minimum 12-14)
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 2 && resp.denomination === 4) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (declined invite)" };
    }
    // 1x - 2x simple raise - Pass (not enough to invite -> 12-15)
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 2 && resp.denomination === openingBid.denomination) {
      out.hcp.max = 15;
      return { bounds: out, reason: "Minimum opener (passed raise)" };
    }
    // 1x - 1NT - Pass (minimum balanced/semi-balanced -> 12-14)
    if (openingBid.level === 1 && openingBid.denomination <= 3 && resp.level === 1 && resp.denomination === 4) {
      out.hcp.max = 14;
      return { bounds: out, reason: "Minimum opener (passed 1NT)" };
    }
    // Generic explicit invitation from partner declined by opener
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
    // Opener made a jump raise (e.g. 1C - 1S - 3S - Pass) or 2NT invite
    if (
      (myFirst.level === 1 && rebid.level === 3 && rebid.denomination === myFirst.denomination) ||
      (myFirst.level === 1 && rebid.level === 2 && rebid.denomination === 4) ||
      isInvitationalBid(rebid)
    ) {
      out.hcp.max = 8;
      return { bounds: out, reason: "Minimum response (declined invite)" };
    }
    // Opener made a simple raise of responder's 1-level suit (e.g. 1D - 1S - 2S - Pass)
    if (myFirst.level === 1 && rebid.level === 2 && rebid.denomination === myFirst.denomination) {
      out.hcp.max = 9;
      return { bounds: out, reason: "Minimum response (passed raise)" };
    }
    // Opener rebid 1NT (12-14) -> responder passed
    if (rebid.level === 1 && rebid.denomination === 4) {
      out.hcp.max = 10;
      return { bounds: out, reason: "Minimum response (passed 1NT)" };
    }
    // Opener made a non-forcing 2-level suit rebid -> responder passed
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
    // Balancing seat pass out of opponents' low contract (e.g. 1S - P - P - Pass)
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

    // Direct seat pass over opponent's opening bid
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

    // Quiet defender passing over opponents' continuing partscore auction
    if (openerSeat % 2 !== seat % 2 && partnerBids.length === 0 && lastBid && lastBid.level <= 3) {
      out.hcp.max = 13;
      return { bounds: out, reason: "No competitive action" };
    }
  }

  return { bounds: out, reason: "" };
}

function inferStandardNonPassFallbackBounds(entry, context) {
  const out = createEmptyBounds();
  if (!entry || entry.type !== "bid") return out;

  const { level, denomination } = entry;
  const hasSeatActed = context.seatBids.length > 0 || context.seatDoubles;

  if (!context.openedBefore) {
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

  if (!hasSeatActed && context.openedByOpponent && context.partnerBids.length === 0) {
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

function extractExplicitEntryBounds(entry) {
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

  return { bounds: createEmptyBounds(), source: "none" };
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
 * Estimates a hidden seat's HCP range, suit lengths, and shape strictly from
 * public auction calls in `auctionLog` (and optionally public visible hands' HCP
 * via `options.visibleHcpBySeat`). Never inspects hidden cards.
 */
export function estimateSeatFromAuction(seat, auctionLog = [], options = {}) {
  let acc = createEmptyBounds();
  let accStrength = 0; // 0=none, 1=standard/contextual, 2=explicit (requires/parsedMeaning/prose)
  let openedBefore = false;
  let openerSeat = null;
  let openingBid = null;
  let highestLevel = 0;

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
        // Combine explicit pass metadata (if any) with rich contextual bridge pass inference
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
          // Explicit TDSL/Brill rule wins on conflicts; generic fallback pass lets tighter
          // contextual inference refine loose audit caps (e.g., <=13 -> <=11, <=10 -> <=5).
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
        let bounds = explicit.bounds;
        let stepStrength = explicit.source === "none" ? 0 : 2;

        if (stepStrength === 0) {
          const stdBounds = inferStandardNonPassFallbackBounds(entry, context);
          if (boundsHasAny(stdBounds)) {
            bounds = stdBounds;
            stepStrength = 1;
          }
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

  // Public 40-HCP conservation cap using ONLY visible hands + other hidden seats' public bid minimums.
  if (seatCalls.length > 0 && !options.skipTableCap && options.visibleHcpBySeat) {
    let accountedMinHcp = 0;
    for (let other = 0; other < 4; other += 1) {
      if (other === seat) continue;
      const visHcp = options.visibleHcpBySeat[other];
      if (Number.isFinite(visHcp)) {
        accountedMinHcp += visHcp;
      } else {
        const otherEst = estimateSeatFromAuction(other, auctionLog, { skipTableCap: true });
        if (otherEst.hcp.min !== null) {
          accountedMinHcp += otherEst.hcp.min;
        }
      }
    }
    const maxPossibleHcp = Math.max(0, 40 - accountedMinHcp);
    if (maxPossibleHcp < 40 && (acc.hcp.min === null || maxPossibleHcp >= acc.hcp.min)) {
      acc.hcp.max = acc.hcp.max === null ? maxPossibleHcp : Math.min(acc.hcp.max, maxPossibleHcp);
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

  // Compact bid sequence: include non-pass bids, and append "Pass" when a final Pass narrowed the hand
  const nonPassCalls = seatCalls.filter((c) => c.type !== "pass").map((c) => c.callText);
  let bidTrail = "";
  if (nonPassCalls.length) {
    const trail = nonPassCalls.slice(-3);
    if (latestCall?.type === "pass" && latestCall.narrowed) {
      trail.push("Pass");
    }
    bidTrail = trail.slice(-3).join(" → ");
  } else if (seatCalls.length > 0) {
    bidTrail = "Passed";
  }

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
