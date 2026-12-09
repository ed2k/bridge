import { SEAT_LETTERS, cardRank, cardSuit } from "./game.js";

const SUIT_MAP = {
  c: 0,
  clubs: 0,
  club_len: 0,
  d: 1,
  diamonds: 1,
  diamond_len: 1,
  h: 2,
  hearts: 2,
  heart_len: 2,
  s: 3,
  spades: 3,
  spade_len: 3,
};

const SUIT_NAMES = ["C", "D", "H", "S"];
const SUIT_HCP_MAP = { c_hcp: 0, club_hcp: 0, d_hcp: 1, diamond_hcp: 1, h_hcp: 2, heart_hcp: 2, s_hcp: 3, spade_hcp: 3 };
const SUIT_TOP2_MAP = { c_top2: 0, c_top2_honors: 0, d_top2: 1, d_top2_honors: 1, h_top2: 2, h_top2_honors: 2, s_top2: 3, s_top2_honors: 3 };
const SUIT_TOP3_MAP = { c_top3: 0, c_top3_honors: 0, d_top3: 1, d_top3_honors: 1, h_top3: 2, h_top3_honors: 2, s_top3: 3, s_top3_honors: 3 };
const SUIT_STOPPER_MAP = { c_stopper: 0, d_stopper: 1, h_stopper: 2, s_stopper: 3 };

const AST_CACHE = new Map();

export function computeHandAuditMetrics(cards) {
  const suits = [[], [], [], []];
  for (const card of cards || []) {
    const s = cardSuit(card);
    if (s >= 0 && s < 4) suits[s].push(cardRank(card));
  }
  const hcpForRank = (r) => (r === 14 ? 4 : r === 13 ? 3 : r === 12 ? 2 : r === 11 ? 1 : 0);
  const stats = suits.map((ranks) => {
    let hcp = 0;
    let controls = 0;
    let hasA = false;
    let hasK = false;
    let hasQ = false;
    let hasJ = false;
    let hasT = false;
    for (const r of ranks) {
      hcp += hcpForRank(r);
      if (r === 14) { hasA = true; controls += 2; }
      else if (r === 13) { hasK = true; controls += 1; }
      else if (r === 12) hasQ = true;
      else if (r === 11) hasJ = true;
      else if (r === 10) hasT = true;
    }
    const len = ranks.length;
    const top2 = (hasA ? 1 : 0) + (hasK ? 1 : 0);
    const top3 = top2 + (hasQ ? 1 : 0);
    let stopper = 0;
    if (hasA) stopper = 2;
    else if (hasK && len >= 2) stopper = 2;
    else if (hasQ && len >= 3) stopper = 1;
    else if (hasJ && hasT && len >= 3) stopper = 1;
    let ltc = 0;
    if (len === 1) { if (!hasA) ltc += 1; }
    else if (len === 2) { if (!hasA) ltc += 1; if (!hasK) ltc += 1; }
    else if (len >= 3) { if (!hasA) ltc += 1; if (!hasK) ltc += 1; if (!hasQ) ltc += 1; }
    let qt = 0;
    if (hasA && hasK) qt = 2.0;
    else if (hasA && hasQ) qt = 1.5;
    else if (hasA) qt = 1.0;
    else if (hasK && hasQ) qt = 1.0;
    else if (hasK && len >= 2) qt = 0.5;
    const dist = len === 0 ? 3 : len === 1 ? 2 : len === 2 ? 1 : 0;
    const shortHon = len < 3 && (hasA || hasK || hasQ || hasJ) ? 1 : 0;
    return { len, hcp, controls, top2, top3, stopper, ltc, qt, dist, shortHon, hasA, hasK, hasQ, hasJ };
  });

  const shape = stats.map((st) => st.len); // 0=C, 1=D, 2=H, 3=S
  const sortedDesc = [...shape].sort((a, b) => b - a);
  const shapeKey = sortedDesc.join("");
  const balanced = shapeKey === "4333" || shapeKey === "4432" || shapeKey === "5332";
  const semiBalanced = balanced || shapeKey === "5422" || shapeKey === "6322";
  const hcp = stats.reduce((s, st) => s + st.hcp, 0);
  const controls = stats.reduce((s, st) => s + st.controls, 0);
  const ltc = stats.reduce((s, st) => s + st.ltc, 0);
  const qt = stats.reduce((s, st) => s + st.qt, 0);
  const tp = hcp + stats.reduce((s, st) => s + st.dist - st.shortHon, 0);
  const aces = stats.reduce((s, st) => s + (st.hasA ? 1 : 0), 0);
  const kings = stats.reduce((s, st) => s + (st.hasK ? 1 : 0), 0);
  const queens = stats.reduce((s, st) => s + (st.hasQ ? 1 : 0), 0);
  const voids = shape.filter((n) => n === 0).length;
  const singletons = shape.filter((n) => n === 1).length;
  const doubletons = shape.filter((n) => n === 2).length;
  const longest = sortedDesc[0];
  const secondLongest = sortedDesc[1];
  const shortest = sortedDesc[3];

  return {
    hcp,
    shape,
    stats,
    balanced,
    semiBalanced,
    controls,
    ltc,
    qt,
    tp,
    aces,
    kings,
    queens,
    voids,
    singletons,
    doubletons,
    longest,
    secondLongest,
    shortest,
    rule20: hcp + longest + secondLongest,
    majorHcp: stats[2].hcp + stats[3].hcp,
    minorHcp: stats[0].hcp + stats[1].hcp,
    rkcbH: aces + (stats[2].hasK ? 1 : 0),
    rkcbS: aces + (stats[3].hasK ? 1 : 0),
    summary: `${hcp} HCP · ${shape[3]}-${shape[2]}-${shape[1]}-${shape[0]}`,
  };
}

function tokenizeBrillFormula(source, { commaAsAnd = false } = {}) {
  const tokens = [];
  const text = String(source || "");
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: ch, value: ch });
      i += 1;
      continue;
    }
    if (ch === ",") {
      if (commaAsAnd) tokens.push({ type: "AND", value: "," });
      else tokens.push({ type: ",", value: "," });
      i += 1;
      continue;
    }
    if (ch === "|" || ch === "&") {
      if (text[i + 1] === ch) i += 2; else i += 1;
      tokens.push({ type: ch === "|" ? "OR" : "AND", value: ch });
      continue;
    }
    if (ch === ">" || ch === "<" || ch === "=" || ch === "!") {
      const two = text.slice(i, i + 2);
      if (two === ">=" || two === "<=" || two === "==" || two === "!=") {
        tokens.push({ type: "OP", value: two });
        i += 2;
      } else if (ch === "!") {
        tokens.push({ type: "NOT", value: "!" });
        i += 1;
      } else {
        tokens.push({ type: "OP", value: ch === "=" ? "==" : ch });
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === "\"") {
      const quote = ch;
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += 1;
      tokens.push({ type: "STR", value: text.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < text.length && /[0-9.]/.test(text[j])) j += 1;
      tokens.push({ type: "NUM", value: Number(text.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < text.length && /[A-Za-z0-9_]/.test(text[j])) j += 1;
      const word = text.slice(i, j);
      const low = word.toLowerCase();
      if (low === "and") tokens.push({ type: "AND", value: "and" });
      else if (low === "or") tokens.push({ type: "OR", value: "or" });
      else if (low === "not") tokens.push({ type: "NOT", value: "not" });
      else tokens.push({ type: "IDENT", value: word });
      i = j;
      continue;
    }
    i += 1;
  }
  return tokens;
}

function resolveNumericField(name) {
  if (name === "hcp") return { field: "hcp", label: "HCP" };
  if (Object.prototype.hasOwnProperty.call(SUIT_MAP, name)) {
    const suit = SUIT_MAP[name];
    return { field: "suit", suit, label: SUIT_NAMES[suit] };
  }
  if (Object.prototype.hasOwnProperty.call(SUIT_HCP_MAP, name)) {
    const suit = SUIT_HCP_MAP[name];
    return { field: "suit_hcp", suit, label: `${SUIT_NAMES[suit]}_hcp` };
  }
  if (Object.prototype.hasOwnProperty.call(SUIT_TOP2_MAP, name)) {
    const suit = SUIT_TOP2_MAP[name];
    return { field: "suit_top2", suit, label: `${SUIT_NAMES[suit]}_top2` };
  }
  if (Object.prototype.hasOwnProperty.call(SUIT_TOP3_MAP, name)) {
    const suit = SUIT_TOP3_MAP[name];
    return { field: "suit_top3", suit, label: `${SUIT_NAMES[suit]}_top3` };
  }
  if (Object.prototype.hasOwnProperty.call(SUIT_STOPPER_MAP, name)) {
    const suit = SUIT_STOPPER_MAP[name];
    return { field: "suit_stopper", suit, label: `${SUIT_NAMES[suit]}_stopper` };
  }
  const scalars = {
    controls: ["controls", "controls"],
    ltc: ["ltc", "LTC"],
    losing_trick_count: ["ltc", "LTC"],
    tp: ["tp", "TP"],
    total_points: ["tp", "TP"],
    qt: ["qt", "QT"],
    quick_tricks: ["qt", "QT"],
    aces: ["aces", "aces"],
    ace_count: ["aces", "aces"],
    kings: ["kings", "kings"],
    king_count: ["kings", "kings"],
    queens: ["queens", "queens"],
    queen_count: ["queens", "queens"],
    voids: ["voids", "voids"],
    void_count: ["voids", "voids"],
    singletons: ["singletons", "singletons"],
    singleton_count: ["singletons", "singletons"],
    doubletons: ["doubletons", "doubletons"],
    doubleton_count: ["doubletons", "doubletons"],
    longest: ["longest", "longest"],
    longest_suit_len: ["longest", "longest"],
    second_longest: ["secondLongest", "2nd_longest"],
    second_longest_len: ["secondLongest", "2nd_longest"],
    shortest: ["shortest", "shortest"],
    shortest_suit_len: ["shortest", "shortest"],
    rule20: ["rule20", "rule20"],
    rule20_total: ["rule20", "rule20"],
    major_hcp: ["majorHcp", "major_hcp"],
    minor_hcp: ["minorHcp", "minor_hcp"],
    rkcb_h: ["rkcbH", "rkcb_H"],
    rkcb_h_kc: ["rkcbH", "rkcb_H"],
    rkcb_s: ["rkcbS", "rkcb_S"],
    rkcb_s_kc: ["rkcbS", "rkcb_S"],
  };
  if (Object.prototype.hasOwnProperty.call(scalars, name)) {
    return { field: "scalar", prop: scalars[name][0], label: scalars[name][1] };
  }
  return null;
}

export function parseBrillRequires(source, { commaAsAnd = false } = {}) {
  const key = `${commaAsAnd ? "C|" : "R|"}${String(source || "").trim()}`;
  if (key.length <= 2) return null;
  if (AST_CACHE.has(key)) return AST_CACHE.get(key);
  const tokens = tokenizeBrillFormula(source, { commaAsAnd });
  if (!tokens.length) return null;
  let pos = 0;
  const peek = () => tokens[pos] || null;
  const next = () => tokens[pos++] || null;

  function parseOr() {
    let left = parseAnd();
    while (peek()?.type === "OR") {
      next();
      const right = parseAnd();
      left = { kind: "or", left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parseUnary();
    while (peek()?.type === "AND") {
      next();
      const right = parseUnary();
      left = { kind: "and", left, right };
    }
    return left;
  }

  function parseUnary() {
    if (peek()?.type === "NOT") {
      next();
      return { kind: "not", expr: parseUnary() };
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) return { kind: "unknown" };
    if (tok.type === "(") {
      next();
      const inner = parseOr();
      if (peek()?.type === ")") next();
      return inner;
    }
    if (tok.type === "IDENT") {
      next();
      const name = tok.value.toLowerCase();
      if (peek()?.type === "(") {
        let depth = 0;
        do {
          const t = next();
          if (t?.type === "(") depth += 1;
          else if (t?.type === ")") depth -= 1;
        } while (peek() && depth > 0);
        return { kind: "unknown", name };
      }
      if (peek()?.type === "OP") {
        const op = next().value;
        const rhs = next();
        if (rhs?.type === "NUM" && Number.isFinite(rhs.value)) {
          const spec = resolveNumericField(name);
          if (spec) return { kind: "cmp", ...spec, op, value: rhs.value };
        }
        return { kind: "unknown", name };
      }
      if (name === "balanced" || name === "semibalanced" || name === "is_balanced" || name === "is_semi_balanced") {
        return { kind: "flag", flag: name.includes("semi") ? "semibalanced" : "balanced" };
      }
      if (name === "unbalanced" || name === "is_unbalanced") {
        return { kind: "not", expr: { kind: "flag", flag: "semibalanced" } };
      }
      return { kind: "unknown", name };
    }
    next();
    return { kind: "unknown" };
  }

  let ast = null;
  try {
    ast = parseOr();
  } catch {
    ast = null;
  }
  if (AST_CACHE.size > 500) AST_CACHE.clear();
  AST_CACHE.set(key, ast);
  return ast;
}

function astHasKnownPredicate(node) {
  if (!node) return false;
  if (node.kind === "cmp" || node.kind === "flag") return true;
  if (node.kind === "not") return astHasKnownPredicate(node.expr);
  if (node.kind === "and" || node.kind === "or") {
    return astHasKnownPredicate(node.left) || astHasKnownPredicate(node.right);
  }
  return false;
}

function readActualNumeric(node, metrics) {
  if (node.field === "hcp") return metrics.hcp;
  if (node.field === "suit") return metrics.shape[node.suit];
  if (node.field === "suit_hcp") return metrics.stats[node.suit].hcp;
  if (node.field === "suit_top2") return metrics.stats[node.suit].top2;
  if (node.field === "suit_top3") return metrics.stats[node.suit].top3;
  if (node.field === "suit_stopper") return metrics.stats[node.suit].stopper;
  if (node.field === "scalar") return metrics[node.prop];
  return null;
}

function evalAstWithViolations(node, metrics) {
  if (!node || node.kind === "unknown") {
    return { satisfied: true, cost: 0, violations: [], unknownOnly: true };
  }
  if (node.kind === "or") {
    const left = evalAstWithViolations(node.left, metrics);
    const right = evalAstWithViolations(node.right, metrics);
    if (left.satisfied && !left.unknownOnly) return left;
    if (right.satisfied && !right.unknownOnly) return right;
    if (left.satisfied || right.satisfied) {
      // Unknown branch like DoubleThenOvercall('C') could explain the bid; treat conservatively as satisfied
      return { satisfied: true, cost: 0, violations: [], unknownOnly: left.unknownOnly && right.unknownOnly };
    }
    return left.cost <= right.cost ? left : right;
  }
  if (node.kind === "and") {
    const left = evalAstWithViolations(node.left, metrics);
    const right = evalAstWithViolations(node.right, metrics);
    return {
      satisfied: left.satisfied && right.satisfied,
      cost: left.cost + right.cost,
      violations: [...left.violations, ...right.violations],
      unknownOnly: left.unknownOnly && right.unknownOnly,
    };
  }
  if (node.kind === "not") {
    const inner = evalAstWithViolations(node.expr, metrics);
    if (inner.unknownOnly) return { satisfied: true, cost: 0, violations: [], unknownOnly: true };
    if (!inner.satisfied) return { satisfied: true, cost: 0, violations: [], unknownOnly: false };
    const desc = node.expr?.kind === "flag"
      ? `expected not ${node.expr.flag === "balanced" ? "Balanced" : "SemiBalanced"}`
      : "negated constraint failed";
    return { satisfied: false, cost: 2, violations: [desc], unknownOnly: false };
  }
  if (node.kind === "flag") {
    if (node.flag === "balanced") {
      if (metrics.balanced) return { satisfied: true, cost: 0, violations: [], unknownOnly: false };
      return {
        satisfied: false,
        cost: metrics.semiBalanced ? 1 : 2.5,
        violations: [`shape ${metrics.shape[3]}-${metrics.shape[2]}-${metrics.shape[1]}-${metrics.shape[0]} (expected Balanced)`],
        unknownOnly: false,
      };
    }
    if (node.flag === "semibalanced") {
      if (metrics.semiBalanced) return { satisfied: true, cost: 0, violations: [], unknownOnly: false };
      return {
        satisfied: false,
        cost: 2,
        violations: [`shape ${metrics.shape[3]}-${metrics.shape[2]}-${metrics.shape[1]}-${metrics.shape[0]} (expected SemiBalanced)`],
        unknownOnly: false,
      };
    }
  }
  if (node.kind === "cmp") {
    const actual = readActualNumeric(node, metrics);
    if (actual == null) return { satisfied: true, cost: 0, violations: [], unknownOnly: true };
    const v = node.value;
    let ok = true;
    let dist = 0;
    if (node.op === ">=") { ok = actual >= v; dist = Math.max(0, v - actual); }
    else if (node.op === ">") { ok = actual > v; dist = Math.max(0, v + 1 - actual); }
    else if (node.op === "<=") { ok = actual <= v; dist = Math.max(0, actual - v); }
    else if (node.op === "<") { ok = actual < v; dist = Math.max(0, actual - (v - 1)); }
    else if (node.op === "==") { ok = actual === v; dist = Math.abs(actual - v); }
    else if (node.op === "!=") { ok = actual !== v; dist = ok ? 0 : 1; }
    if (ok) return { satisfied: true, cost: 0, violations: [], unknownOnly: false };
    const scale = node.field === "hcp" ? 0.55 : 1.4;
    const opDisp = node.op === "==" ? "=" : node.op;
    return {
      satisfied: false,
      cost: Math.max(0.5, dist * scale),
      violations: [`${node.label}=${actual} (expected ${opDisp} ${v})`],
      unknownOnly: false,
    };
  }
  return { satisfied: true, cost: 0, violations: [], unknownOnly: true };
}

export function extractRequiresFromEntry(entry) {
  if (typeof entry?.requires === "string" && entry.requires.trim()) {
    return { text: entry.requires.trim(), commaAsAnd: false, source: "requires" };
  }
  const exp = typeof entry?.explanation === "string" ? entry.explanation.trim() : "";
  if (!exp) return null;
  const sepIdx = exp.indexOf("::");
  if (sepIdx !== -1) {
    const rhs = exp.slice(sepIdx + 2).trim();
    if (rhs) return { text: rhs, commaAsAnd: true, source: "explanation" };
  }
  if (/\b(?:HCP|hcp|[SHDC])\s*(?:>=|<=|==|=|>|<)\s*\d+/.test(exp)) {
    return { text: exp, commaAsAnd: true, source: "explanation" };
  }
  return null;
}

export function checkBidConsistency(entry, cards) {
  const metrics = computeHandAuditMetrics(cards);
  const extracted = extractRequiresFromEntry(entry);
  if (extracted) {
    const ast = parseBrillRequires(extracted.text, { commaAsAnd: extracted.commaAsAnd });
    if (ast && astHasKnownPredicate(ast)) {
      const verdict = evalAstWithViolations(ast, metrics);
      return {
        status: verdict.satisfied ? "consistent" : "inconsistent",
        source: extracted.source,
        violations: verdict.violations,
        actualSummary: metrics.summary,
      };
    }
  }

  const pm = entry?.parsedMeaning;
  if (pm && typeof pm === "object") {
    const violations = [];
    let checked = false;
    const hasMin = Number.isFinite(pm.hcpMin);
    const hasMax = Number.isFinite(pm.hcpMax);
    if (hasMin && hasMax) {
      checked = true;
      if (metrics.hcp < pm.hcpMin || metrics.hcp > pm.hcpMax) {
        violations.push(`HCP=${metrics.hcp} (expected ${pm.hcpMin}–${pm.hcpMax})`);
      }
    } else if (hasMin) {
      checked = true;
      if (metrics.hcp < pm.hcpMin) {
        violations.push(`HCP=${metrics.hcp} (expected >= ${pm.hcpMin})`);
      }
    } else if (hasMax) {
      checked = true;
      if (metrics.hcp > pm.hcpMax) {
        violations.push(`HCP=${metrics.hcp} (expected <= ${pm.hcpMax})`);
      }
    }
    if (Number.isFinite(pm.balancedProb) && pm.balancedProb >= 0.75) {
      checked = true;
      if (!metrics.semiBalanced) {
        violations.push(`shape ${metrics.shape[3]}-${metrics.shape[2]}-${metrics.shape[1]}-${metrics.shape[0]} (expected balanced)`);
      }
    }
    if (pm.suits && typeof pm.suits === "object") {
      for (let s = 0; s < 4; s += 1) {
        const sc = pm.suits[s] ?? pm.suits[String(s)];
        if (!sc || typeof sc !== "object") continue;
        checked = true;
        const actual = metrics.shape[s];
        if (Number.isFinite(sc.min) && actual < sc.min) {
          violations.push(`${SUIT_NAMES[s]}=${actual} (expected >= ${sc.min})`);
        } else if (Number.isFinite(sc.max) && actual > sc.max) {
          violations.push(`${SUIT_NAMES[s]}=${actual} (expected <= ${sc.max})`);
        }
      }
    }
    if (checked) {
      return {
        status: violations.length ? "inconsistent" : "consistent",
        source: "parsedMeaning",
        violations,
        actualSummary: metrics.summary,
      };
    }
  }

  return {
    status: "unverified",
    source: "none",
    violations: [],
    actualSummary: metrics.summary,
  };
}

export function auditAuctionExplanations(auctionLog = [], initialHands = null, knownSeats = []) {
  const knownSet = new Set(knownSeats);
  const items = [];
  const byAuctionIndex = new Map();
  let consistentCount = 0;
  let inconsistentCount = 0;
  let unverifiedCount = 0;

  if (!Array.isArray(initialHands)) {
    return { items, checkedCount: 0, consistentCount: 0, inconsistentCount: 0, unverifiedCount: 0, byAuctionIndex };
  }

  for (let i = 0; i < auctionLog.length; i += 1) {
    const entry = auctionLog[i];
    if (!entry || !["bid", "pass", "double", "redouble"].includes(entry.type)) continue;
    if (!knownSet.has(entry.seat)) continue;
    const hasExplanation = Boolean(entry.requires || entry.explanation || entry.parsedMeaning);
    if (!hasExplanation) continue;
    const cards = initialHands[entry.seat];
    if (!Array.isArray(cards) || cards.length !== 13) continue;

    const result = checkBidConsistency(entry, cards);
    const item = {
      index: i,
      seat: entry.seat,
      seatLetter: SEAT_LETTERS[entry.seat] || "?",
      callText: entry.text || entry.type,
      text: entry.text || entry.type,
      explanation: entry.explanation || entry.requires || "",
      requires: entry.requires || "",
      alert: Boolean(entry.alert),
      ...result,
    };
    items.push(item);
    byAuctionIndex.set(i, item);
    if (result.status === "consistent") consistentCount += 1;
    else if (result.status === "inconsistent") inconsistentCount += 1;
    else unverifiedCount += 1;
  }

  return {
    items,
    checkedCount: consistentCount + inconsistentCount,
    consistentCount,
    inconsistentCount,
    unverifiedCount,
    byAuctionIndex,
  };
}
