(function (root) {
  "use strict";

  const ALL_CARDS = Array.from({ length: 52 }, (_, index) => index);
  const RANK_POINTS = { 14: 4, 13: 3, 12: 2, 11: 1 };
  const DENOMINATION_TO_DDS = [3, 2, 1, 0, 4];

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function mean(values) {
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
  }

  function mulberry32(seed) {
    let state = seed >>> 0;
    return () => {
      state += 0x6d2b79f5;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function shuffled(values, random) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [result[index], result[other]] = [result[other], result[index]];
    }
    return result;
  }

  function handMetrics(hand) {
    const shape = [0, 0, 0, 0];
    const hasAce = [false, false, false, false];
    const hasKing = [false, false, false, false];
    const hasQueen = [false, false, false, false];
    let hcp = 0;
    let controls = 0;
    for (const card of hand) {
      const s = cardSuit(card);
      const r = cardRank(card);
      shape[s] += 1;
      hcp += RANK_POINTS[r] || 0;
      if (r === 14) { hasAce[s] = true; controls += 2; }
      else if (r === 13) { hasKing[s] = true; controls += 1; }
      else if (r === 12) { hasQueen[s] = true; }
    }
    let distPoints = 0;
    let ltc = 0;
    for (let s = 0; s < 4; s += 1) {
      const len = shape[s];
      if (len === 0) distPoints += 3;
      else if (len === 1) {
        distPoints += 2;
        if (!hasAce[s]) ltc += 1;
      } else if (len === 2) {
        distPoints += 1;
        if (!hasAce[s]) ltc += 1;
        if (!hasKing[s]) ltc += 1;
      } else {
        if (!hasAce[s]) ltc += 1;
        if (!hasKing[s]) ltc += 1;
        if (!hasQueen[s]) ltc += 1;
      }
    }
    return {
      hcp,
      shape,
      tp: hcp + distPoints,
      ltc,
      controls,
      longest: Math.max(...shape),
    };
  }

  function publicPlayedCards(context) {
    const cards = [];
    for (const trick of context.trickHistory || []) {
      for (const play of trick.cards || []) cards.push(play.card);
    }
    for (const play of context.trick || []) cards.push(play.card);
    return cards;
  }

  function playedCardsBySeat(context) {
    const bySeat = [[], [], [], []];
    for (const trick of context.trickHistory || []) {
      for (const play of trick.cards || []) bySeat[play.seat].push(play.card);
    }
    for (const play of context.trick || []) bySeat[play.seat].push(play.card);
    return bySeat;
  }

  function inferVoids(context) {
    const voids = Array.from({ length: 4 }, () => new Set());
    const tricks = [...(context.trickHistory || []), ...(context.trick?.length ? [{ cards: context.trick }] : [])];
    for (const trick of tricks) {
      if (!trick.cards?.length) continue;
      const leadSuit = cardSuit(trick.cards[0].card);
      for (const play of trick.cards.slice(1)) {
        if (cardSuit(play.card) !== leadSuit) voids[play.seat].add(leadSuit);
      }
    }
    return voids.map((suits) => [...suits]);
  }

  const REQUIRES_AST_CACHE = new Map();
  const REQUIRES_SUIT_MAP = {
    c: 0, clubs: 0, club_len: 0,
    d: 1, diamonds: 1, diamond_len: 1,
    h: 2, hearts: 2, heart_len: 2,
    s: 3, spades: 3, spade_len: 3,
  };

  function tokenizeRequires(source, { commaAsAnd = false } = {}) {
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
        tokens.push({ type: commaAsAnd ? "AND" : ",", value: ch });
        i += 1;
        continue;
      }
      if (ch === "+" ) {
        tokens.push({ type: "PLUS", value: "+" });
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

  function parseRequiresExpression(source, { commaAsAnd = false } = {}) {
    const raw = String(source || "").trim();
    if (!raw) return null;
    const key = `${commaAsAnd ? "C|" : "R|"}${raw}`;
    if (REQUIRES_AST_CACHE.has(key)) return REQUIRES_AST_CACHE.get(key);
    const tokens = tokenizeRequires(raw, { commaAsAnd });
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
        if (peek()?.type === ")") {
          next();
        } else {
          // Consume any remaining unsupported tokens up to matching ')' so outer AND/OR clauses stay intact.
          let depth = 1;
          while (peek() && depth > 0) {
            const t = next();
            if (t?.type === "(") depth += 1;
            else if (t?.type === ")") depth -= 1;
          }
        }
        return inner;
      }
      if (tok.type === "IDENT") {
        next();
        const name = tok.value.toLowerCase();
        if (peek()?.type === "PLUS" && Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, name)) {
          next();
          const tok2 = peek();
          if (tok2?.type === "IDENT" && Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, tok2.value.toLowerCase())) {
            next();
            const name2 = tok2.value.toLowerCase();
            if (peek()?.type === "OP") {
              const op = next().value;
              const rhs = next();
              if (rhs?.type === "NUM" && Number.isFinite(rhs.value)) {
                return {
                  kind: "cmp",
                  field: "suit_sum",
                  suit: REQUIRES_SUIT_MAP[name],
                  suit2: REQUIRES_SUIT_MAP[name2],
                  op,
                  value: rhs.value,
                };
              }
            }
          }
          return { kind: "unknown", name };
        }
        if (peek()?.type === "(") {
          // Consume function call args like doublethenovercall('C') or lightmajoropening('H')
          let depth = 0;
          let firstStr = null;
          do {
            const t = next();
            if (t?.type === "(") depth += 1;
            else if (t?.type === ")") depth -= 1;
            else if (t?.type === "STR" && firstStr == null) firstStr = t.value.toLowerCase();
          } while (peek() && depth > 0);
          const sIdx = firstStr != null && Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, firstStr)
            ? REQUIRES_SUIT_MAP[firstStr]
            : null;
          if (sIdx != null) {
            if (name === "stopper") {
              return { kind: "stopper", suit: sIdx };
            }
            if (name === "lightmajoropening" || name === "fourthseatopening") {
              return {
                kind: "and",
                left: { kind: "cmp", field: "suit", suit: sIdx, op: ">=", value: 5 },
                right: { kind: "cmp", field: "hcp", op: ">=", value: 10 },
              };
            }
            if (name === "lightminoropening") {
              return {
                kind: "and",
                left: { kind: "cmp", field: "suit", suit: sIdx, op: ">=", value: 3 },
                right: { kind: "cmp", field: "hcp", op: ">=", value: 10 },
              };
            }
            if (name === "takeout") {
              return {
                kind: "and",
                left: { kind: "cmp", field: "suit", suit: sIdx, op: "<=", value: 2 },
                right: { kind: "cmp", field: "hcp", op: ">=", value: 11 },
              };
            }
          }
          return { kind: "unknown", name };
        }
        if (peek()?.type === "OP") {
          const op = next().value;
          const rhs = next();
          if (rhs?.type === "NUM" && Number.isFinite(rhs.value)) {
            if (name === "hcp") return { kind: "cmp", field: "hcp", op, value: rhs.value };
            if (Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, name)) {
              return { kind: "cmp", field: "suit", suit: REQUIRES_SUIT_MAP[name], op, value: rhs.value };
            }
            const ptsMatch = /^([cdhs])_points$/.exec(name);
            if (ptsMatch && Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, ptsMatch[1])) {
              return { kind: "cmp", field: "suit_points", suit: REQUIRES_SUIT_MAP[ptsMatch[1]], op, value: rhs.value };
            }
            if (name === "tp" || name === "totalpoints" || name === "total_points") {
              return { kind: "cmp", field: "tp", op, value: rhs.value };
            }
            if (name === "losers" || name === "ltc" || name === "losing_trick_count") {
              return { kind: "cmp", field: "ltc", op, value: rhs.value };
            }
            if (name === "controls") {
              return { kind: "cmp", field: "controls", op, value: rhs.value };
            }
            if (name === "longest" || name === "longest_suit_len") {
              return { kind: "cmp", field: "longest", op, value: rhs.value };
            }
            if (name === "havekeycards" || name === "keycards") {
              return { kind: "cmp", field: "keycards", suit: null, op, value: rhs.value };
            }
            const rkcbMatch = /^rkcb_([cdhs])(?:_kc)?$/.exec(name);
            if (rkcbMatch && Object.prototype.hasOwnProperty.call(REQUIRES_SUIT_MAP, rkcbMatch[1])) {
              return { kind: "cmp", field: "keycards", suit: REQUIRES_SUIT_MAP[rkcbMatch[1]], op, value: rhs.value };
            }
          }
          if (rhs?.type === "IDENT") {
            const rv = rhs.value.toLowerCase();
            const qMatch = /^([cdhs])_has_queen$/.exec(name);
            if (qMatch && (rv === "true" || rv === "false")) {
              return {
                kind: "has_queen",
                suit: REQUIRES_SUIT_MAP[qMatch[1]],
                want: (op === "==" || op === "=") ? rv === "true" : rv !== "true",
              };
            }
          }
          return { kind: "unknown", name };
        }
        if (name === "balanced" || name === "semibalanced" || name === "balish") {
          return { kind: "flag", flag: name === "balish" ? "semibalanced" : name };
        }
        if (name === "clublongest") return { kind: "longest_suit", suit: 0 };
        if (name === "diamondlongest") return { kind: "longest_suit", suit: 1 };
        if (name === "heartlongest") return { kind: "longest_suit", suit: 2 };
        if (name === "spadelongest") return { kind: "longest_suit", suit: 3 };
        if (name === "opening1h") return { kind: "cmp", field: "suit", suit: 2, op: ">=", value: 5 };
        if (name === "opening1s") return { kind: "cmp", field: "suit", suit: 3, op: ">=", value: 5 };
        if (name === "shapeopenings") return { kind: "cmp", field: "tp", op: ">=", value: 12 };
        if (name === "h_compgame" || name === "heartgame") return { kind: "cmp", field: "tp", op: ">=", value: 16 };
        if (name === "s_compgame" || name === "spadegame") return { kind: "cmp", field: "tp", op: ">=", value: 16 };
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
    if (REQUIRES_AST_CACHE.size > 400) REQUIRES_AST_CACHE.clear();
    REQUIRES_AST_CACHE.set(key, ast);
    return ast;
  }

  function hasKnownPredicate(node) {
    if (!node) return false;
    if (node.kind === "cmp" || node.kind === "flag" || node.kind === "stopper" || node.kind === "longest_suit" || node.kind === "has_queen") return true;
    if (node.kind === "not") return hasKnownPredicate(node.expr);
    if (node.kind === "and" || node.kind === "or") {
      return hasKnownPredicate(node.left) || hasKnownPredicate(node.right);
    }
    return false;
  }

  // An OR expression with any purely-unknown branch (e.g. `... | lightminoropening('D')`)
  // carries an unparsed fallback branch; it must NOT mark the call as `handled`
  // and suppress auctionLogLikelihood's bridge priors.
  function hasEffectiveConstraint(node) {
    if (!node || node.kind === "unknown") return false;
    if (node.kind === "cmp" || node.kind === "flag" || node.kind === "stopper" || node.kind === "longest_suit" || node.kind === "has_queen") return true;
    if (node.kind === "not") return hasEffectiveConstraint(node.expr);
    if (node.kind === "and") {
      return hasEffectiveConstraint(node.left) || hasEffectiveConstraint(node.right);
    }
    if (node.kind === "or") {
      return hasEffectiveConstraint(node.left) && hasEffectiveConstraint(node.right);
    }
    return false;
  }

  function suitSupportPoints(metrics, trumpSuit) {
    let shortPts = 0;
    for (let s = 0; s < 4; s += 1) {
      if (s === trumpSuit) continue;
      const len = metrics.shape[s];
      if (len === 0) shortPts += 3;
      else if (len === 1) shortPts += 2;
      else if (len === 2) shortPts += 1;
    }
    return metrics.hcp + shortPts;
  }

  function totalLengthPoints(metrics) {
    let lenPts = 0;
    for (let s = 0; s < 4; s += 1) {
      if (metrics.shape[s] >= 5) lenPts += metrics.shape[s] - 4;
    }
    return metrics.hcp + lenPts;
  }
  function hasHandSuitStopper(cards, suit) {
    if (!cards || !cards.length) return false;
    const ranks = cards.filter((c) => cardSuit(c) === suit).map((c) => cardRank(c));
    return ranks.includes(14)
      || (ranks.includes(13) && ranks.length >= 2)
      || (ranks.includes(12) && ranks.length >= 3)
      || (ranks.includes(11) && ranks.length >= 4);
  }

  function countHandKeycards(cards, trumpSuit) {
    if (!cards || !cards.length) return 0;
    let kc = 0;
    for (const c of cards) {
      const r = cardRank(c);
      if (r === 14 || (trumpSuit != null && trumpSuit >= 0 && trumpSuit < 4 && r === 13 && cardSuit(c) === trumpSuit)) {
        kc += 1;
      }
    }
    return kc;
  }

  function penaltyForRequiresAst(node, metrics, balanced, semiBalanced, handCards, rkcbTrump) {
    if (!node || node.kind === "unknown") return 0;
    if (node.kind === "or") {
      const leftKnown = hasKnownPredicate(node.left);
      const rightKnown = hasKnownPredicate(node.right);
      if (leftKnown && rightKnown) {
        return Math.min(
          penaltyForRequiresAst(node.left, metrics, balanced, semiBalanced, handCards, rkcbTrump),
          penaltyForRequiresAst(node.right, metrics, balanced, semiBalanced, handCards, rkcbTrump),
        );
      }
      if (leftKnown) {
        return Math.min(penaltyForRequiresAst(node.left, metrics, balanced, semiBalanced, handCards, rkcbTrump), 1.8);
      }
      if (rightKnown) {
        return Math.min(penaltyForRequiresAst(node.right, metrics, balanced, semiBalanced, handCards, rkcbTrump), 1.8);
      }
      return 0;
    }
    if (node.kind === "and") {
      return (
        penaltyForRequiresAst(node.left, metrics, balanced, semiBalanced, handCards, rkcbTrump)
        + penaltyForRequiresAst(node.right, metrics, balanced, semiBalanced, handCards, rkcbTrump)
      );
    }
    if (node.kind === "not") {
      const inner = penaltyForRequiresAst(node.expr, metrics, balanced, semiBalanced, handCards, rkcbTrump);
      return inner === 0 && hasKnownPredicate(node.expr) ? 1.8 : 0;
    }
    if (node.kind === "stopper") {
      return hasHandSuitStopper(handCards, node.suit) ? 0 : 1.7;
    }
    if (node.kind === "longest_suit") {
      const len = metrics.shape[node.suit];
      return len >= metrics.longest ? 0 : (metrics.longest - len) * 1.3;
    }
    if (node.kind === "has_queen") {
      const hasQ = (handCards || []).some((c) => cardSuit(c) === node.suit && cardRank(c) === 12);
      return hasQ === node.want ? 0 : 2.2;
    }
    if (node.kind === "flag") {
      if (node.flag === "balanced") return balanced ? 0 : semiBalanced ? 1.0 : 2.4;
      if (node.flag === "semibalanced") return semiBalanced ? 0 : 1.8;
      return 0;
    }
    if (node.kind === "cmp") {
      let actual;
      let scale;
      if (node.field === "hcp") {
        actual = metrics.hcp;
        scale = 0.55;
      } else if (node.field === "suit_points") {
        actual = suitSupportPoints(metrics, node.suit);
        scale = 0.5;
      } else if (node.field === "tp") {
        actual = metrics.tp ?? totalLengthPoints(metrics);
        scale = 0.5;
      } else if (node.field === "ltc") {
        actual = metrics.ltc;
        scale = 0.75;
      } else if (node.field === "controls") {
        actual = metrics.controls;
        scale = 0.7;
      } else if (node.field === "longest") {
        actual = metrics.longest;
        scale = 1.6;
      } else if (node.field === "keycards") {
        const trumpForKc = node.suit != null ? node.suit : rkcbTrump;
        if (trumpForKc == null || trumpForKc < 0 || trumpForKc >= 4 || !handCards?.length) return 0;
        actual = countHandKeycards(handCards, trumpForKc);
        scale = 3.2;
      } else if (node.field === "suit_sum") {
        actual = metrics.shape[node.suit] + metrics.shape[node.suit2];
        scale = 1.6;
      } else {
        actual = metrics.shape[node.suit];
        scale = 2.4;
      }
      const v = node.value;
      if (node.op === ">=") return actual >= v ? 0 : (v - actual) * scale;
      if (node.op === ">") return actual > v ? 0 : (v + 1 - actual) * scale;
      if (node.op === "<=") return actual <= v ? 0 : (actual - v) * scale;
      if (node.op === "<") return actual < v ? 0 : (actual - (v - 1)) * scale;
      if (node.op === "==") return actual === v ? 0 : Math.abs(actual - v) * scale;
      if (node.op === "!=") return actual !== v ? 0 : scale;
    }
    return 0;
  }

  function extractStructuredRequires(call) {
    if (typeof call?.requires === "string" && call.requires.trim()) {
      return { text: call.requires.trim(), commaAsAnd: false };
    }
    if (typeof call?.parsedMeaning?.requires === "string" && call.parsedMeaning.requires.trim()) {
      return { text: call.parsedMeaning.requires.trim(), commaAsAnd: false };
    }
    const exp = typeof call?.explanation === "string" ? call.explanation.trim() : "";
    if (!exp) return null;
    const sepIdx = exp.indexOf("::");
    if (sepIdx !== -1) {
      const rhs = exp.slice(sepIdx + 2).trim();
      if (rhs) return { text: rhs, commaAsAnd: true };
    }
    if (/\b(?:HCP|hcp|[SHDC])\s*(?:>=|<=|==|=|>|<)\s*\d+/.test(exp)) {
      return { text: exp, commaAsAnd: true };
    }
    return null;
  }

  function scoreParsedMeaning(call, metrics, balanced, semiBalanced, handCards, rkcbTrump) {
    let delta = 0;
    let handled = false;
    const extracted = extractStructuredRequires(call);
    if (extracted) {
      const ast = parseRequiresExpression(extracted.text, { commaAsAnd: extracted.commaAsAnd });
      if (ast && hasKnownPredicate(ast)) {
        const complete = hasEffectiveConstraint(ast);
        const isArt = Boolean(call?.alert || call?.parsedMeaning?.isArtificial);
        const pen = penaltyForRequiresAst(ast, metrics, balanced, semiBalanced, handCards, rkcbTrump);
        const weight = (complete || isArt) ? 1.0 : 0.6;
        delta -= Math.min(7.0, pen * weight);
        handled = complete || isArt;
        return { delta, handled, isArtificial: isArt };
      }
    }

    const pm = call?.parsedMeaning;
    if (!pm || typeof pm !== "object") return { delta: 0, handled: false, isArtificial: false };

    let appliedAny = false;
    if (Number.isFinite(pm.hcpMin) && Number.isFinite(pm.hcpMax)) {
      const w = clamp(Number(pm.hcpConfidence ?? 0.7), 0.35, 1.0);
      if (metrics.hcp < pm.hcpMin) delta -= (pm.hcpMin - metrics.hcp) * 0.5 * w;
      else if (metrics.hcp > pm.hcpMax) delta -= (metrics.hcp - pm.hcpMax) * 0.5 * w;
      else delta += 0.2 * w;
      appliedAny = true;
    }
    if (Number.isFinite(pm.balancedProb) && pm.balancedProb >= 0.72) {
      const w = clamp((pm.balancedProb - 0.5) * 2, 0.3, 1.0);
      if (!balanced) delta -= (semiBalanced ? 0.9 : 2.1) * w;
      appliedAny = true;
    }
    if (pm.suits && typeof pm.suits === "object") {
      for (let s = 0; s < 4; s += 1) {
        const sc = pm.suits[s] ?? pm.suits[String(s)];
        if (!sc || typeof sc !== "object") continue;
        const w = clamp(Number(sc.confidence ?? 0.7), 0.35, 1.0);
        if (Number.isFinite(sc.min) && metrics.shape[s] < sc.min) {
          delta -= (sc.min - metrics.shape[s]) * 1.4 * w;
        }
        if (Number.isFinite(sc.max) && metrics.shape[s] > sc.max) {
          delta -= (metrics.shape[s] - sc.max) * 1.35 * w;
        }
        appliedAny = true;
      }
    }
    const isArtificial = Boolean(pm.isArtificial || (call?.alert && appliedAny));
    handled = appliedAny && (isArtificial || pm.source === "decision-1");
    return { delta: clamp(delta, -7.0, 1.5), handled, isArtificial };
  }

  function auctionLogLikelihood(world, context) {
    let logL = 0;
    let highest = null;
    let passes = 0;
    const metrics = world.map((hand) => handMetrics(hand));
    const bidsBySeat = [[], [], [], []];
    const actedBySeat = [false, false, false, false];
    const partnerSuitBySide = [null, null];
    const sideDoubled = [false, false];
    const sideNaturalSuits = [[], []];
    const sideTransferSuit = [null, null];
    const sideTwoSuiterSuits = [null, null];
    const sideRkcbTrump = [null, null];
    const hasSuitStopper = (cards, suit) => {
      const ranks = (cards || []).filter((c) => cardSuit(c) === suit).map((c) => cardRank(c));
      return ranks.includes(14)
        || (ranks.includes(13) && ranks.length >= 2)
        || (ranks.includes(12) && ranks.length >= 3)
        || (ranks.includes(11) && ranks.length >= 4);
    };

    let normIdx = -1;
    for (const call of context.auctionLog || []) {
      if (!["bid", "pass", "double", "redouble"].includes(call.type)) continue;
      normIdx += 1;
      const seat = call.seat;
      const side = seat % 2;
      const { hcp, shape } = metrics[seat];
      const maxSuit = Math.max(...shape);
      const minSuit = Math.min(...shape);
      const balanced = minSuit >= 2 && maxSuit <= 5;
      const semiBalanced = minSuit >= 2 && maxSuit <= 6;

      const inferredRkcbTrump = sideRkcbTrump[side] != null
        ? sideRkcbTrump[side]
        : (context.contract?.denomination != null && context.contract.denomination < 4
          ? context.contract.denomination
          : (partnerSuitBySide[side] ?? (sideNaturalSuits[side].length ? sideNaturalSuits[side][sideNaturalSuits[side].length - 1] : null)));
      const meaningScore = ((context.phase === "play" || context.useDisclosedMeanings) && (call.requires || call.parsedMeaning))
        ? scoreParsedMeaning(call, metrics[seat], balanced, semiBalanced, world[seat], inferredRkcbTrump)
        : null;
      if (meaningScore) {
        logL += meaningScore.delta;
      }

      if (call.type === "bid") {
        const level = call.level;
        const denom = call.denomination; // 0=C,1=D,2=H,3=S,4=NT
        const prevBids = bidsBySeat[seat];
        const isOpening = !highest;
        const isAdvancingDouble = Boolean(
          highest && highest.seat % 2 !== side && prevBids.length === 0 && sideDoubled[side],
        );
        const isOvercall = Boolean(
          highest && highest.seat % 2 !== side && prevBids.length === 0 && !isAdvancingDouble,
        );
        const isRebidOwn = denom < 4 && prevBids.some((b) => b.denomination === denom);
        const isPartnerRaise = denom < 4 && !isRebidOwn && partnerSuitBySide[side] === denom;

        const applyBetterMinorOpeningInference = () => {
          if (!isOpening || level !== 1 || denom > 1 || meaningScore?.isArtificial) return;
          if (denom === 1) {
            // Standard 5-card majors (SAYC/2-1/Brill): 3-3 minors opens 1C, never 1D;
            // 1D with 3 diamonds occurs only with 4-4-3-2 (2 clubs). Longer clubs also opens 1C.
            if (shape[1] === 3 && shape[0] >= 3) logL -= 2.8;
            else if (shape[1] < shape[0]) logL -= 2.2;
          } else if (denom === 0) {
            if (shape[0] < shape[1]) logL -= 2.2;
            else if (shape[0] === 4 && shape[1] === 4) logL -= 1.0;
          }
          if (balanced && hcp >= 15 && hcp <= 17) logL -= 1.8;
          if (Math.max(shape[2], shape[3]) >= 5 && shape[denom] < 6) logL -= 1.6;
        };

        const isDirectMichaelsCue = Boolean(
          isOvercall
          && highest
          && highest.level === 1
          && highest.denomination < 4
          && level === 2
          && denom === highest.denomination,
        );
        const isDirectUnusual2Nt = Boolean(
          isOvercall
          && highest
          && highest.level === 1
          && highest.denomination < 4
          && level === 2
          && denom === 4,
        );
        if (isDirectMichaelsCue) {
          if (highest.denomination <= 1) sideTwoSuiterSuits[side] = [2, 3];
          else if (highest.denomination === 2) sideTwoSuiterSuits[side] = [3, -1];
          else sideTwoSuiterSuits[side] = [2, -1];
        } else if (isDirectUnusual2Nt) {
          if (highest.denomination >= 2) sideTwoSuiterSuits[side] = [0, 1];
          else if (highest.denomination === 0) sideTwoSuiterSuits[side] = [1, 2];
          else sideTwoSuiterSuits[side] = [0, 2];
        }

        if (level === 4 && denom === 4 && highest && highest.seat % 2 === side) {
          const intent4nt = root.BeliefStateCore?.classify4ntIntentAt
            ? root.BeliefStateCore.classify4ntIntentAt(context.auctionLog, normIdx)
            : "RKCB";
          if (intent4nt === "RKCB") {
            if (highest.denomination < 4) sideRkcbTrump[side] = highest.denomination;
            else if (partnerSuitBySide[side] != null) sideRkcbTrump[side] = partnerSuitBySide[side];
            else if (sideNaturalSuits[side].length) sideRkcbTrump[side] = sideNaturalSuits[side][sideNaturalSuits[side].length - 1];
          }
        }

        if (meaningScore?.handled) {
          // Disclosed opponent constraints (requires / Decision-1) already scored this call accurately;
          // avoid double-penalizing artificial bids (e.g., splinters, transfers, relays) as natural suits,
          // while still applying standard better-minor tiebreakers for natural 1C/1D openings.
          applyBetterMinorOpeningInference();
          if (sideRkcbTrump[side] != null && level === 5 && denom < 4 && highest && highest.seat % 2 === side && highest.level === 4 && highest.denomination === 4) {
            sideRkcbTrump[side] = null;
          }
          if (!meaningScore.isArtificial && denom < 4 && !(isOpening && level === 2 && denom === 0)) {
            if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = denom;
            if (!sideNaturalSuits[side].includes(denom)) sideNaturalSuits[side].push(denom);
          }
          bidsBySeat[seat].push(call);
          actedBySeat[seat] = true;
          highest = call;
          passes = 0;
          if ((!highest && passes >= 4) || (highest && passes >= 3)) break;
          continue;
        }

        if (isOpening) {
          if (level === 1 && denom === 4) {
            // 1NT opening: 15-17 balanced
            logL -= Math.pow(hcp - 16, 2) / 3.5;
            if (!balanced) logL -= semiBalanced ? 1.2 : 2.6;
          } else if (level === 2 && denom === 4) {
            // 2NT opening: 20-21 balanced
            logL -= Math.pow(hcp - 20.5, 2) / 3.0;
            if (!balanced) logL -= semiBalanced ? 1.0 : 2.2;
          } else if (level === 2 && denom === 0) {
            // Strong 2C opening: 21+ HCP
            if (hcp < 20) logL -= (20 - hcp) * 0.7;
          } else if (level === 1 && (denom === 2 || denom === 3)) {
            // 1H / 1S opening: 11-21 HCP, 5+ card major
            if (hcp < 11) logL -= (11 - hcp) * 0.65;
            else if (hcp > 21) logL -= (hcp - 21) * 0.5;
            if (shape[denom] <= 3) logL -= 4.5;
            else if (shape[denom] === 4) logL -= 3.0;
          } else if (level === 1 && (denom === 0 || denom === 1)) {
            // 1C / 1D opening: 11-21 HCP, 3+ minor, better minor
            if (hcp < 11) logL -= (11 - hcp) * 0.6;
            else if (hcp > 21) logL -= (hcp - 21) * 0.45;
            if (shape[denom] < 3) logL -= 2.0;
            applyBetterMinorOpeningInference();
          } else if (level === 2 && denom >= 1 && denom <= 3) {
            // Weak two: 5-11 HCP, 6+ suit
            if (hcp < 5) logL -= (5 - hcp) * 0.5;
            else if (hcp > 11) logL -= (hcp - 11) * 0.55;
            if (shape[denom] <= 4) logL -= 2.8;
            else if (shape[denom] === 5) logL -= 1.1;
          } else if (level >= 3 && denom < 4) {
            // Preempt: 7+ suit (or 8+ at 4-level), 4-11 HCP
            const wantLen = level >= 4 ? 7 : 6;
            if (shape[denom] < wantLen) logL -= (wantLen - shape[denom]) * 1.4;
            if (hcp > 11) logL -= (hcp - 11) * 0.85;
          }
        } else if (isRebidOwn) {
          const partnerSupported = denom < 4 && bidsBySeat[(seat + 2) % 4].some((b) => b.denomination === denom);
          if (partnerSupported) {
            if (shape[denom] <= 4) logL -= 2.6;
            const wantTp = level >= 4 ? 17 : 15;
            const tp = metrics[seat].tp ?? hcp;
            if (tp < wantTp) logL -= (wantTp - tp) * 0.45;
          } else {
            // Rebid of own suit (e.g. 1H - 1S - 2H or jump 3H): promises 6+ cards!
            const prevOwn = prevBids.find((b) => b.denomination === denom);
            const isJump = prevOwn && level >= prevOwn.level + 2;
            if (shape[denom] <= 4) logL -= 3.2;
            else if (shape[denom] === 5) logL -= 1.5;
            else if (shape[denom] >= 6) logL += 0.45;
            if (isJump) {
              if (hcp < 15) logL -= (15 - hcp) * 0.55;
              if (shape[denom] >= 7) logL += 0.35;
            }
          }
        } else if (isOvercall) {
          const isMichaels = highest && highest.level === 1 && denom < 4 && denom === highest.denomination && level === 2;
          const isHighCuebid = highest && highest.level >= 2 && denom < 4 && denom === highest.denomination && level === highest.level + 1;
          const isUnusual2NT = highest && highest.level === 1 && highest.denomination < 4 && level === 2 && denom === 4;
          if (isMichaels) {
            if (denom <= 1) {
              if (shape[2] < 5) logL -= (5 - shape[2]) * 1.6;
              if (shape[3] < 5) logL -= (5 - shape[3]) * 1.6;
              if (shape[denom] >= 3) logL -= (shape[denom] - 2) * 1.2;
              if (!sideNaturalSuits[side].includes(2)) sideNaturalSuits[side].push(2);
              if (!sideNaturalSuits[side].includes(3)) sideNaturalSuits[side].push(3);
            } else if (denom === 2) {
              if (shape[3] < 5) logL -= (5 - shape[3]) * 1.6;
              const bestMinor = Math.max(shape[0], shape[1]);
              if (bestMinor < 5) logL -= (5 - bestMinor) * 1.4;
              if (shape[2] >= 3) logL -= (shape[2] - 2) * 1.2;
              if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = 3;
              if (!sideNaturalSuits[side].includes(3)) sideNaturalSuits[side].push(3);
            } else {
              if (shape[2] < 5) logL -= (5 - shape[2]) * 1.6;
              const bestMinor = Math.max(shape[0], shape[1]);
              if (bestMinor < 5) logL -= (5 - bestMinor) * 1.4;
              if (shape[3] >= 3) logL -= (shape[3] - 2) * 1.2;
              if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = 2;
              if (!sideNaturalSuits[side].includes(2)) sideNaturalSuits[side].push(2);
            }
          } else if (isHighCuebid) {
            // Direct cuebid of Weak Two (2x -> 3x) or preempt (3x -> 4x):
            // Never natural in opponent's suit; shows shortage in opponent's suit + strong two-suiter (Michaels) or strong takeout/stopper-ask.
            if (shape[denom] >= 2) logL -= (shape[denom] - 1) * 1.8;
            else logL += 0.45;
            if (hcp < 14) logL -= (14 - hcp) * 0.65;
            if (denom <= 1) {
              if (shape[2] < 4) logL -= (4 - shape[2]) * 1.1;
              if (shape[3] < 4) logL -= (4 - shape[3]) * 1.1;
              if (!sideNaturalSuits[side].includes(2)) sideNaturalSuits[side].push(2);
              if (!sideNaturalSuits[side].includes(3)) sideNaturalSuits[side].push(3);
            } else {
              const otherMajor = denom === 2 ? 3 : 2;
              if (shape[otherMajor] < 5) logL -= (5 - shape[otherMajor]) * 1.25;
              const bestMinor = Math.max(shape[0], shape[1]);
              if (bestMinor < 4) logL -= (4 - bestMinor) * 0.9;
              if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = otherMajor;
              if (!sideNaturalSuits[side].includes(otherMajor)) sideNaturalSuits[side].push(otherMajor);
            }
          } else if (isUnusual2NT) {
            const [u1, u2] = highest.denomination >= 2 ? [0, 1] : highest.denomination === 1 ? [0, 2] : [1, 2];
            if (shape[u1] < 5) logL -= (5 - shape[u1]) * 1.5;
            if (shape[u2] < 5) logL -= (5 - shape[u2]) * 1.5;
            if (highest.denomination < 4 && shape[highest.denomination] >= 3) {
              logL -= (shape[highest.denomination] - 2) * 1.4;
            }
            if (!sideNaturalSuits[side].includes(u1)) sideNaturalSuits[side].push(u1);
            if (!sideNaturalSuits[side].includes(u2)) sideNaturalSuits[side].push(u2);
          } else if (denom === 4 && level === 1) {
            const isBalancing1Nt = passes === 2;
            const centerHcp = isBalancing1Nt ? 12.5 : 16.5;
            logL -= Math.pow(hcp - centerHcp, 2) / (isBalancing1Nt ? 4.5 : 4.0);
            if (!semiBalanced) logL -= 1.6;
            if (highest && highest.denomination < 4) {
              const oppRanks = (world[seat] || [])
                .filter((card) => cardSuit(card) === highest.denomination)
                .map((card) => cardRank(card));
              const hasStop = oppRanks.includes(14)
                || (oppRanks.includes(13) && oppRanks.length >= 2)
                || (oppRanks.includes(12) && oppRanks.length >= 3)
                || (oppRanks.includes(11) && oppRanks.length >= 4);
              if (!hasStop) logL -= 1.4;
            }
          } else if (isDirectUnusual2Nt && sideTwoSuiterSuits[side]) {
            // Unusual 2NT overcall: 5-5+ in the two lowest unbid suits
            for (const s of sideTwoSuiterSuits[side]) {
              if (s >= 0 && shape[s] < 5) logL -= (5 - shape[s]) * 1.6;
            }
            if (hcp < 6) logL -= (6 - hcp) * 0.35;
          } else if (isDirectMichaelsCue && sideTwoSuiterSuits[side]) {
            // Michaels 2-level cuebid of opener's suit: 5-5+ two-suiter
            const [s0, s1] = sideTwoSuiterSuits[side];
            if (s0 >= 0 && shape[s0] < 5) logL -= (5 - shape[s0]) * 1.6;
            if (s1 >= 0) {
              if (shape[s1] < 5) logL -= (5 - shape[s1]) * 1.6;
            } else if (Math.max(shape[0], shape[1]) < 5) {
              logL -= (5 - Math.max(shape[0], shape[1])) * 1.6;
            }
            if (hcp < 6) logL -= (6 - hcp) * 0.35;
          } else if (denom === 4 && level >= 2) {
            // Natural 2NT/3NT overcall (e.g. 3NT over Weak Two or preempt)
            if (level === 2) {
              logL -= Math.pow(hcp - 19.5, 2) / 4.5;
              if (!semiBalanced) logL -= 1.4;
            } else {
              if (hcp < 16) logL -= (16 - hcp) * 0.7;
              else if (hcp > 22) logL -= (hcp - 22) * 0.45;
            }
            if (highest && highest.denomination < 4) {
              const oppRanks = (world[seat] || [])
                .filter((card) => cardSuit(card) === highest.denomination)
                .map((card) => cardRank(card));
              const len = oppRanks.length;
              const hasA = oppRanks.includes(14);
              const hasK = oppRanks.includes(13);
              const hasQ = oppRanks.includes(12);
              const hasJ = oppRanks.includes(11);
              const basicStop = hasA || (hasK && len >= 2) || (hasQ && len >= 3) || (hasJ && len >= 4);
              const solidStop = (hasA && (hasK || hasQ || (hasJ && len >= 3)))
                || (hasK && hasQ && len >= 2)
                || (hasK && hasJ && len >= 3);
              if (!basicStop) {
                logL -= level >= 3 ? 3.2 : 2.2;
              } else if (level >= 3) {
                if (solidStop) logL += 0.7;
                else if (!hasA && len <= 2) logL -= 1.2;
              }
            }
          } else if (denom < 4) {
            const minLegalLevel = highest
              ? (denom > highest.denomination ? highest.level : highest.level + 1)
              : 1;
            const jumpLevels = level - minLegalLevel;
            if (jumpLevels >= 1) {
              // Weak / preemptive jump overcall (2-level 6+, 3-level 7+, 4-level 8+ cards, weak HCP)
              const expectedLen = level >= 4 ? 8 : level === 3 ? 7 : 6;
              if (shape[denom] < expectedLen) logL -= (expectedLen - shape[denom]) * 1.4;
              else logL += 0.6;
              if (hcp > 11) logL -= (hcp - 11) * 0.65;
              else if (hcp < 3) logL -= (3 - hcp) * 0.3;
            } else {
              const minHcp = level === 1 ? 8 : 10;
              if (hcp < minHcp) logL -= (minHcp - hcp) * 0.45;
              if (shape[denom] <= 3) logL -= 2.4;
              else if (shape[denom] === 4) logL -= 1.0;
            }
          }
        } else if (isAdvancingDouble) {
          // Advancing partner's takeout double (forced or free response, NOT a direct overcall)
          const oppSuits = sideNaturalSuits[1 - side];
          if (denom === 4) {
            if (level === 1) {
              // 1NT advance: ~6-10 HCP semi-balanced with stoppers in opponents' bid suits
              logL -= Math.pow(hcp - 8.5, 2) / 5.0;
              if (!semiBalanced) logL -= 1.4;
            } else if (level === 2) {
              // 2NT advance: ~10-12 HCP invitational with stoppers
              logL -= Math.pow(hcp - 11.5, 2) / 4.5;
              if (!semiBalanced) logL -= 1.2;
            } else {
              if (hcp < 13) logL -= (13 - hcp) * 0.55;
            }
            for (const oppSuit of oppSuits) {
              if (!hasSuitStopper(world[seat], oppSuit)) logL -= 1.4;
            }
          } else {
            const isCuebid = oppSuits.includes(denom);
            const minLegalLevel = highest
              ? (denom > highest.denomination ? highest.level : highest.level + 1)
              : 1;
            const jumpLevels = level - minLegalLevel;
            if (isCuebid) {
              if (hcp < 10) logL -= (10 - hcp) * 0.55;
            } else if (jumpLevels >= 1) {
              // Invitational jump response to takeout double: 9-12 HCP, 4+/5+ suit
              if (hcp < 9) logL -= (9 - hcp) * 0.5;
              if (shape[denom] < 4) logL -= (4 - shape[denom]) * 1.4;
            } else {
              // Minimum suit advance (can be 0+ HCP if forced, 4+ cards)
              if (shape[denom] < 4) logL -= (4 - shape[denom]) * 1.4;
            }
          }
        } else {
          const partnerOpenedNt = Boolean(
            highest && highest.seat % 2 === side && highest.denomination === 4 && (highest.level === 1 || highest.level === 2),
          );
          const isStayman = partnerOpenedNt && denom === 0 && level === highest.level + 1;
          const isTexasTransfer = partnerOpenedNt && level === 4 && (denom === 1 || denom === 2);
          const isTransfer = (
            partnerOpenedNt
            && ((highest.level === 1 && level === 2) || (highest.level === 2 && level === 3))
            && (denom === 1 || denom === 2)
          ) || isTexasTransfer;
          const isStaymanReply = (
            prevBids.length === 1 &&
            prevBids[0].denomination === 4 &&
            prevBids[0].level === 1 &&
            highest &&
            highest.seat % 2 === side &&
            highest.level === 2 &&
            highest.denomination === 0 &&
            level === 2 &&
            denom >= 1 &&
            denom <= 3
          );
          const isTexasCompletion = Boolean(
            prevBids.length === 1 &&
            prevBids[0].denomination === 4 &&
            (prevBids[0].level === 1 || prevBids[0].level === 2) &&
            sideTransferSuit[side] != null &&
            denom === sideTransferSuit[side] &&
            level === 4 &&
            highest &&
            highest.seat % 2 === side &&
            highest.level === 4 &&
            highest.denomination === denom - 1,
          );
          const isTransferSuperAccept = Boolean(
            prevBids.length === 1 &&
            prevBids[0].denomination === 4 &&
            prevBids[0].level === 1 &&
            sideTransferSuit[side] != null &&
            denom === sideTransferSuit[side] &&
            level === 3,
          );
          const isTransferCompletion = Boolean(
            prevBids.length === 1 &&
            prevBids[0].denomination === 4 &&
            (prevBids[0].level === 1 || prevBids[0].level === 2) &&
            sideTransferSuit[side] != null &&
            denom === sideTransferSuit[side] &&
            level === prevBids[0].level + 1,
          ) || isTexasCompletion;
          const isArtificialAsk = (
            (level === 4 && denom === 0 && highest && highest.seat % 2 === side && highest.denomination === 4) ||
            (level === 4 && denom === 4 && highest && highest.seat % 2 === side)
          );
          const isRkcbReply = Boolean(
            sideRkcbTrump[side] != null
            && level === 5
            && denom < 4
            && highest
            && highest.seat % 2 === side
            && highest.level === 4
            && highest.denomination === 4,
          );
          const partnerOpenedMajor = Boolean(
            prevBids.length === 0
            && highest
            && highest.seat % 2 === side
            && highest.level === 1
            && (highest.denomination === 2 || highest.denomination === 3),
          );
          const minJumpLevel = highest
            ? (denom > highest.denomination ? highest.level : highest.level + 1)
            : 1;
          const isSplinter = Boolean(
            partnerOpenedMajor
            && denom < 4
            && denom !== highest.denomination
            && ((level === 4 && (denom < highest.denomination || denom === 3)) || (level === 3 && denom === 3 && highest.denomination === 2))
            && level - minJumpLevel >= 2,
          );
          if (isStayman) {
            if (hcp < (highest.level === 1 ? 8 : 4)) logL -= ((highest.level === 1 ? 8 : 4) - hcp) * 0.45;
            if (Math.max(shape[2], shape[3]) < 4) logL -= 1.8;
          } else if (isStaymanReply) {
            if (denom === 1) {
              if (shape[2] >= 4) logL -= 2.4;
              if (shape[3] >= 4) logL -= 2.4;
            } else if (shape[denom] < 4) {
              logL -= 2.5;
            }
          } else if (isTransfer) {
            const targetSuit = denom + 1; // 2D/4D -> H(2), 2H/4H -> S(3)
            const minTransferLen = isTexasTransfer ? 6 : 5;
            if (shape[targetSuit] < minTransferLen) logL -= (minTransferLen - shape[targetSuit]) * 1.6;
            if (isTexasTransfer && hcp < 7) logL -= (7 - hcp) * 0.35;
            sideTransferSuit[side] = targetSuit;
            if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = targetSuit;
            if (!sideNaturalSuits[side].includes(targetSuit)) sideNaturalSuits[side].push(targetSuit);
          } else if (isTransferSuperAccept) {
            // Super-accept of Jacoby Transfer (e.g. 1NT - 2D - 3H): promises 4+ cards in transferred major.
            if (shape[denom] < 4) logL -= (4 - shape[denom]) * 2.2;
            else logL += 0.35;
            sideTransferSuit[side] = null;
          } else if (isTransferCompletion) {
            // Forced transfer completion by NT opener (does not promise length; non-superaccept Jacoby leans <= 3)
            if (!isTexasCompletion && shape[denom] >= 4) logL -= 0.7;
          } else if (isRkcbReply) {
            // RKCB 1430 / 0314 response to 4NT: count Aces + King of agreed trump suit.
            const rkcbTrump = sideRkcbTrump[side];
            const handCards = world[seat] || [];
            let keycards = 0;
            for (const c of handCards) {
              const r = cardRank(c);
              if (r === 14 || (r === 13 && cardSuit(c) === rkcbTrump)) keycards += 1;
            }
            if (denom <= 1) {
              // 5C/5D cover 1/4 or 0/3 under 1430/0314; penalize 2-keycard hands strongly.
              if (keycards === 2) logL -= 2.6;
              else if (keycards === 5) logL -= 2.2;
            } else {
              // 5H/5S show 2 keycards (with/without trump Q); penalize hands not holding 2 keycards.
              if (keycards !== 2) logL -= Math.abs(keycards - 2) * 2.2;
              const hasTrumpQ = handCards.some((c) => cardSuit(c) === rkcbTrump && cardRank(c) === 12);
              if (denom === 2 && hasTrumpQ) logL -= 1.2;
              else if (denom === 3 && !hasTrumpQ) logL -= 1.2;
            }
            sideRkcbTrump[side] = null;
          } else if (isArtificialAsk) {
            // Gerber (4C over partner's NT) or RKCB / Quantitative 4NT
            if (hcp < 14) logL -= (14 - hcp) * 0.55;
            if (level === 4 && denom === 4 && highest && highest.denomination < 4) {
              sideRkcbTrump[side] = highest.denomination;
            } else if (level === 4 && denom === 4 && partnerSuitBySide[side] != null) {
              sideRkcbTrump[side] = partnerSuitBySide[side];
            }
          } else if (isSplinter) {
            // Double-jump splinter raise: 0-1 cards in bid suit, 4+ support for partner's major, game-forcing values.
            const major = highest.denomination;
            if (shape[denom] >= 2) logL -= (shape[denom] - 1) * 2.2;
            else logL += 0.9;
            if (shape[major] < 4) logL -= (4 - shape[major]) * 1.8;
            if (hcp < 10) logL -= (10 - hcp) * 0.55;
            else if (hcp > 15) logL -= (hcp - 15) * 0.35;
          } else if (isPartnerRaise) {
            // Raising partner's suit (distinguish preemptive competitive jump raises from constructive raises)
            const oppActed = Boolean(highest && highest.seat % 2 !== side) || sideDoubled[1 - side];
            const isCompJumpRaise = oppActed && prevBids.length === 0 && level === 3 && denom < 4;
            if (isCompJumpRaise) {
              const minSupport = denom < 2 ? 5 : 4;
              if (shape[denom] < minSupport) logL -= (minSupport - shape[denom]) * 1.4;
              if (hcp < 4) logL -= (4 - hcp) * 0.45;
              else if (hcp > 9) logL -= (hcp - 9) * 0.65;
            } else {
              const minSupport = prevBids.length === 0 ? 3 : 2;
              if (shape[denom] < minSupport) logL -= (minSupport - shape[denom]) * 1.2;
              const minHcp = level >= 6 ? 13 : level >= 4 ? 8 : level === 3 ? 9 : 6;
              if (hcp < minHcp) logL -= (minHcp - hcp) * 0.4;
            }
          } else if (prevBids.length === 0 && sideTwoSuiterSuits[side] && denom < 4 && (sideTwoSuiterSuits[side].includes(denom) || (sideTwoSuiterSuits[side][1] === -1 && denom <= 1))) {
            // Advancing partner's Michaels cuebid or Unusual 2NT: distinguish forced minimum preference from invitational/game jumps
            const [s0, s1] = sideTwoSuiterSuits[side];
            const minPrefLevel = (highest && denom > highest.denomination) ? highest.level : ((highest?.level ?? 2) + 1);
            const isMinimumPreference = level === minPrefLevel;
            if (isMinimumPreference) {
              if (hcp > 10) logL -= (hcp - 10) * 0.45;
              if (shape[denom] < 2) logL -= (2 - shape[denom]) * 1.1;
              if (s0 >= 0 && s1 >= 0 && (denom === s0 || denom === s1)) {
                const otherSuit = denom === s0 ? s1 : s0;
                if (shape[denom] < shape[otherSuit]) logL -= (shape[otherSuit] - shape[denom]) * 1.4;
                if (denom === s1 && shape[s1] === shape[s0]) logL -= 0.8;
              }
            } else {
              // Invitational (3M) or game (4M/5m) raise of partner's two-suiter
              if (shape[denom] < 3) logL -= (3 - shape[denom]) * 1.5;
              const minJumpHcp = level >= 4 ? 10 : 8;
              if (hcp < minJumpHcp) logL -= (minJumpHcp - hcp) * 0.45;
            }
          } else if (denom < 4) {
            // New suit response / rebid
            const minLen = level === 1 ? 4 : (level === 2 && denom === 2 ? 5 : 4);
            if (shape[denom] < minLen) logL -= (minLen - shape[denom]) * 1.1;
            const minHcp = level >= 6 ? 14 : level === 1 ? 6 : 10;
            if (hcp < minHcp) logL -= (minHcp - hcp) * 0.35;
          } else {
            // NT response/rebid
            if (level === 1) {
              const isOpenerRebid = prevBids.length === 1 && prevBids[0].level === 1;
              const expected = isOpenerRebid ? 13 : 8.5;
              const slope = isOpenerRebid ? 0.45 : 0.3;
              logL -= Math.abs(hcp - expected) * slope;
            } else if (level === 2) {
              const isOpenerJump = prevBids.length === 1 && prevBids[0].level === 1;
              const expected = isOpenerJump ? 18.5 : 11.5;
              logL -= Math.abs(hcp - expected) * 0.35;
            } else if (level === 3) {
              if (hcp < 10) logL -= (10 - hcp) * 0.45;
              // NT opener bidding 3NT after partner transferred to a 5+ major denies 3+ support and shows unbid stoppers
              if (prevBids.length >= 1 && prevBids[0].denomination === 4 && sideTransferSuit[side] != null) {
                const trSuit = sideTransferSuit[side];
                if (shape[trSuit] >= 3) logL -= (shape[trSuit] - 2) * 2.2;
                for (let s = 0; s < 4; s += 1) {
                  if (!sideNaturalSuits[side].includes(s) && !hasSuitStopper(world[seat], s)) {
                    logL -= 1.3;
                  }
                }
              }
            } else if (level === 4) {
              if (hcp < 15) logL -= (15 - hcp) * 0.55;
            } else if (level === 6) {
              if (hcp < 16) logL -= (16 - hcp) * 0.65;
            } else if (level >= 7) {
              if (hcp < 18) logL -= (18 - hcp) * 0.7;
            }
            if (minSuit === 0) logL -= 1.2;
          }
          if (denom < 4 && !isStayman && !isTransfer && !isTransferCompletion && !isArtificialAsk && !isRkcbReply && !isSplinter && !(isStaymanReply && denom === 1)) {
            if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = denom;
            if (!sideNaturalSuits[side].includes(denom)) sideNaturalSuits[side].push(denom);
          }
        }

        bidsBySeat[seat].push(call);
        actedBySeat[seat] = true;
        const isOvercallCuebid = isOvercall && highest && denom < 4 && denom === highest.denomination && level === highest.level + 1;
        if ((isOpening || isOvercall || isAdvancingDouble || isRebidOwn) && denom < 4 && !(isOpening && level === 2 && denom === 0) && !isOvercallCuebid) {
          if (partnerSuitBySide[side] == null) partnerSuitBySide[side] = denom;
          if (!sideNaturalSuits[side].includes(denom)) sideNaturalSuits[side].push(denom);
        }
        highest = call;
        passes = 0;
      } else if (call.type === "pass") {
        passes += 1;
        if (!meaningScore?.handled) {
          if (!highest) {
            // Passed as opener: rarely 13+ HCP
            if (hcp >= 13) logL -= (hcp - 11.5) * 0.7;
          } else if (!actedBySeat[seat]) {
            // Never entered auction (no bid, double, or redouble yet)
            if (highest.seat % 2 !== side) {
              if (highest.level <= 2) {
                const trapPass = highest.level === 1 && highest.denomination < 4 && shape[highest.denomination] >= 4;
                const flatNoCallPass = highest.level === 1 && highest.denomination < 4 && balanced && shape[highest.denomination] >= 3 && maxSuit <= 4;
                const passHcpCap = highest.level === 1
                  ? (trapPass ? 16 : flatNoCallPass ? 15 : 13)
                  : (trapPass ? 17 : 15);
                if (hcp >= passHcpCap) logL -= (hcp - (passHcpCap - 1)) * 0.45;
              }
              const partnerSeat = (seat + 2) % 4;
              const pFirst = bidsBySeat[partnerSeat]?.[0];
              if (
                pFirst &&
                pFirst.denomination < 4 &&
                ((pFirst.level === 2 && pFirst.denomination >= 1) || pFirst.level >= 3)
              ) {
                const sup = shape[pFirst.denomination];
                if (sup >= 4) logL -= (sup - 3) * 1.45;
                else if (sup === 3 && (minSuit <= 1 || hcp >= 9)) logL -= 0.75;
              }
            } else if (highest.level <= 2 || (highest.level === 3 && highest.denomination < 4)) {
              const cap = 7 + highest.level * 2;
              if (hcp > cap) logL -= (hcp - cap) * 0.35;
            }
          }
        }
      } else if (call.type === "double") {
        if (!meaningScore?.handled) {
          const isOneLevelTko = highest && highest.denomination < 4 && highest.level === 1 && !actedBySeat[seat];
          const isHighSuitPenalty = highest && highest.denomination < 4 && highest.level >= 4;
          if (isOneLevelTko) {
            if (hcp < 12) logL -= (12 - hcp) * 0.8;
            if (shape[highest.denomination] >= 4) logL -= 1.4;
            else if (shape[highest.denomination] === 3) logL -= 0.4;
            if (highest.denomination <= 1 && hcp <= 15 && Math.max(shape[2], shape[3]) >= 5) {
              logL -= 0.65;
            }
          } else if (isHighSuitPenalty) {
            // Penalty double of a 4+ level suit contract shows either a trump stack (4+ trumps, even with modest HCP)
            // or strong high-card defensive tricks (11+ HCP). Do not hallucinate 11+ HCP when doubler holds 4+ trumps.
            const trumps = shape[highest.denomination];
            if (trumps >= 5) {
              logL += 1.8;
            } else if (trumps === 4) {
              logL += 1.1;
            } else if (hcp < 11) {
              logL -= (11 - hcp) * 0.55;
            }
          } else {
            if (hcp < 11) logL -= (11 - hcp) * 0.55;
            if (highest && highest.denomination < 4 && highest.level <= 2 && shape[highest.denomination] >= 4) {
              logL -= 0.9;
            }
          }
        }
        actedBySeat[seat] = true;
        if (highest && highest.seat % 2 !== side) sideDoubled[side] = true;
        passes = 0;
      } else if (call.type === "redouble") {
        if (!meaningScore?.handled && hcp < 10) logL -= (10 - hcp) * 0.5;
        actedBySeat[seat] = true;
        passes = 0;
      }
      if ((!highest && passes >= 4) || (highest && passes >= 3)) break;
    }

    // Combined partnership HCP prior for constructive final contracts
    if (highest) {
      const declSide = highest.seat % 2;
      const partnerA = declSide;
      const partnerB = declSide + 2;
      const sideBids = bidsBySeat[partnerA].length + bidsBySeat[partnerB].length;
      const isPurePreempt = sideBids === 1 && highest.level >= 3 && highest.denomination < 4;
      const combinedHcp = metrics[partnerA].hcp + metrics[partnerB].hcp;
      if (highest.denomination === 4) {
        if (highest.level >= 7 && combinedHcp < 36) logL -= (36 - combinedHcp) * 0.85;
        else if (highest.level === 6 && combinedHcp < 32) logL -= (32 - combinedHcp) * 0.85;
        else if (highest.level === 3 && combinedHcp < 24) logL -= (24 - combinedHcp) * 0.55;
        else if (highest.level === 2 && combinedHcp < 21) logL -= (21 - combinedHcp) * 0.35;
      } else if (!isPurePreempt) {
        if (highest.level >= 7 && combinedHcp < 33) logL -= (33 - combinedHcp) * 0.75;
        else if (highest.level === 6 && combinedHcp < 29) logL -= (29 - combinedHcp) * 0.65;
        else if (highest.level === 5 && combinedHcp < 24) logL -= (24 - combinedHcp) * 0.4;
        else if (highest.level === 4 && combinedHcp < 22) logL -= (22 - combinedHcp) * 0.4;
      }
    }
    return logL;
  }

  function playLogLikelihood(fullWorld, context) {
    if (!context.contract) return 0;
    const history = context.trickHistory || [];
    const currentTrick = context.trick || [];
    const firstTrick = history.length ? history[0].cards : currentTrick;
    if (!firstTrick?.length) return 0;

    let logL = 0;
    const t1Lead = firstTrick[0];
    const leader = t1Lead.seat;
    const suit = cardSuit(t1Lead.card);
    const rank = cardRank(t1Lead.card);
    const suitRanks = (fullWorld[leader] || [])
      .filter((card) => cardSuit(card) === suit)
      .map((card) => cardRank(card));
    const has = (targetRank) => suitRanks.includes(targetRank);

    const trump = context.contract.denomination;
    const isNt = trump === 4;
    const declSeat = context.declarer ?? context.contract.seat;
    const declSide = declSeat % 2;
    const dummySeat = context.dummy ?? ((declSeat + 2) % 4);

    // Suit-contract opening-lead inference (non-trump side-suit leads)
    if (!isNt) {
      if (suit !== trump) {
        if (rank === 14) {
          if (has(13) || suitRanks.length === 1) logL += 0.8;
          else logL -= 0.7;
        } else if (rank === 13) {
          if (has(12) || has(14)) logL += 1.0;
          else if (suitRanks.length === 1) logL += 1.5;
          else if (suitRanks.length === 2) logL += 0.5;
          else logL -= 1.2;
        } else if (rank === 12) {
          if (has(13)) logL -= 1.8;
          if (has(11)) logL += 0.8;
        } else if (rank <= 9) {
          // Underleading Ace or KQ against a suit contract is rare
          if (has(14)) logL -= 1.4;
          if (has(13) && has(12)) logL -= 1.5;
          const declBidLedSuit = (context.auctionLog || []).some(
            (call) => call.type === "bid" && call.seat % 2 === declSide && call.denomination === suit && call.level <= 3,
          );
          // Singleton or top-of-doubleton lead for a ruff (especially in declarer's bid side suit);
          // defenders lead top of a doubleton, rarely low from a doubleton (and especially not under Kx/Qx/Jx).
          if (suitRanks.length === 1) {
            logL += declBidLedSuit ? 1.65 : 1.05;
          } else if (suitRanks.length === 2 && suitRanks.every((r) => r <= rank)) {
            logL += 0.4;
          } else if (suitRanks.length === 2 && suitRanks.some((r) => r >= 11 && r > rank)) {
            logL -= 1.3;
          } else if (suitRanks.length === 2 && suitRanks.some((r) => r > rank)) {
            logL -= 1.15;
          }
        }
      }
    } else {
      // NT opening honor-lead inference
      if (rank === 12) {
        if (has(13)) logL -= 2.4;
        if (has(11)) logL += 0.9;
        else logL -= 0.8;
        if (has(14) && !has(11)) logL -= 1.4;
      } else if (rank === 11) {
        if (has(12)) logL -= 2.2;
        if (has(10)) logL += 0.7;
      } else if (rank === 13) {
        if (has(12)) logL += 1.0;
        else if (has(14)) logL += 0.7;
        else logL -= 1.2;
      } else if (rank === 14) {
        if (has(13)) logL += 1.0;
        else if (suitRanks.length < 5) logL -= 0.8;
      } else if (rank === 10) {
        // Coded 10 / interior-sequence / top-of-T9 sequence lead against NT:
        // denies Jack (JT9 leads J), strongly favors QT9x / KT9x interior sequence
        // or 4+/5+ card T98x / T9xxx top-of-sequence length over short holdings.
        if (has(11)) logL -= 2.0;
        if (has(9) && (has(12) || has(13))) logL += 1.5;
        else if (has(9) && has(8)) logL += 1.25;
        else if (has(9)) logL += 0.5;
        else logL -= 0.7;
        if (suitRanks.length >= 4 && (has(12) || has(13))) logL += 0.7;
        else if (suitRanks.length >= 5 && has(9)) logL += 1.15;
        else if (suitRanks.length >= 4 && has(9)) logL += 0.65;
        else if (suitRanks.length <= 2) logL -= 0.85;
      } else if (rank <= 9) {
        const declBidLedSuit = (context.auctionLog || []).some(
          (call) => call.type === "bid" && call.seat % 2 === declSide && call.denomination === suit && call.level <= 3,
        );
        const higherCount = suitRanks.filter((r) => r > rank).length;
        const topHonors = suitRanks.filter((r) => r >= 11).length;
        const majorHonor = has(14) || has(13) || has(12);
        const isFourthBestCandidate = (rank <= 7 && !declBidLedSuit) || higherCount === 3;
        if (isFourthBestCandidate && higherCount >= 2) {
          if (suitRanks.length >= 4) {
            logL += 0.85;
            if (suitRanks.length >= 5) logL += 0.3;
          }
          if (higherCount === 3) logL += 0.65;
          else if (higherCount >= 5) logL -= 0.7;
          if (majorHonor) logL += 0.7;
          else if (topHonors >= 1) logL += 0.25;
          else logL -= 0.55;
        } else if (rank >= 8 && higherCount <= 1) {
          // Passive / top-of-nothing / MUD lead (e.g. 8 from 982): favors <= 3 cards without major honor
          if (suitRanks.length <= 3) logL += 0.45;
          else if (suitRanks.length >= 5) logL -= 0.75;
          if (majorHonor) logL -= 0.75;
        } else if (rank <= 7 && !declBidLedSuit) {
          if (suitRanks.length <= 2) logL -= 0.9;
        }
      }

      // Unled partner-suit inference against NT: if partner bid a natural suit and leader led another suit,
      // leader rarely holds 3+ cards or 2 cards with an honor in partner's suit.
      const partner = (leader + 2) % 4;
      let partnerNaturalSuit = null;
      let leaderOpenedNt = false;
      for (const call of context.auctionLog || []) {
        if (call.type !== "bid") continue;
        if (call.seat === leader && call.denomination === 4 && call.level <= 2) {
          leaderOpenedNt = true;
        }
        if (call.seat === partner && call.denomination < 4 && call.level <= 3) {
          const isArtificial2C = call.level === 2 && call.denomination === 0;
          if (!leaderOpenedNt && !isArtificial2C) {
            partnerNaturalSuit = call.denomination;
            break;
          }
        }
      }
      if (partnerNaturalSuit != null && partnerNaturalSuit !== suit) {
        const partnerSuitRanks = (fullWorld[leader] || [])
          .filter((card) => cardSuit(card) === partnerNaturalSuit)
          .map((card) => cardRank(card));
        if (partnerSuitRanks.length >= 3) {
          logL -= 1.8;
        } else if (partnerSuitRanks.length === 2) {
          const hasHonor = partnerSuitRanks.some((r) => r >= 11);
          logL -= hasHonor ? 1.6 : 0.7;
        } else if (partnerSuitRanks.length <= 1) {
          logL += 0.6;
        }
      }

      // Trick-2 same-suit honor continuation (e.g., Q then J strongly denies A)
      const secondTrick = history.length >= 2
        ? history[1].cards
        : (history.length === 1 ? currentTrick : null);
      if (secondTrick?.length) {
        const t2Lead = secondTrick[0];
        if (t2Lead.seat === leader && cardSuit(t2Lead.card) === suit) {
          const rank2 = cardRank(t2Lead.card);
          if (rank === 12 && rank2 === 11) {
            if (has(14)) logL -= 3.2;
            if (has(10)) logL += 1.0;
            if (suitRanks.length >= 4) logL += 0.8;
            else logL -= 1.0;
          } else if (rank === 13 && rank2 === 12) {
            if (has(14) && !has(11)) logL -= 1.4;
            if (has(11)) logL += 0.8;
            if (suitRanks.length >= 4) logL += 0.6;
          }
        }
      }
    }

    // Mid-hand card-reading across played tricks (cheapest winner, 3rd-hand touching honors,
    // NT honor leads, and NT defensive switches).
    const allTricks = [
      ...history.map((trick) => trick.cards || []),
      ...(currentTrick.length ? [currentTrick] : []),
    ];
    const seenBySeat = [new Set(), new Set(), new Set(), new Set()];
    const ledSuits = new Set();
    const isHidden = (seat) => !context.visibleHands?.[seat] && seat !== context.seat && seat !== dummySeat;
    const heldAtTrick = (seat, targetSuit) => (fullWorld[seat] || [])
      .filter((card) => cardSuit(card) === targetSuit && !seenBySeat[seat].has(card))
      .map((card) => cardRank(card));

    const maxTricksToScan = allTricks.length;
    const trick1LeadPlay = allTricks[0]?.[0] || null;
    const trick1LeadSuit = trick1LeadPlay ? cardSuit(trick1LeadPlay.card) : -1;
    const trick1LeadSeat = trick1LeadPlay ? trick1LeadPlay.seat : -1;

    for (let ti = 0; ti < maxTricksToScan; ti += 1) {
      const plays = allTricks[ti];
      if (!plays.length) continue;
      const leadPlay = plays[0];
      const leadSuit = cardSuit(leadPlay.card);
      const leadRank = cardRank(leadPlay.card);
      const leadSeat = leadPlay.seat;

      // 1. Mid-hand fresh-suit honor leads & defensive low-card switches (NT and suit contracts)
      if (ti >= 1 && !ledSuits.has(leadSuit) && isHidden(leadSeat)) {
        const remRanks = heldAtTrick(leadSeat, leadSuit);
        if (isNt) {
          if (leadRank === 13 && remRanks.length >= 2) {
            if (remRanks.includes(12)) logL += 1.3;
            else if (remRanks.includes(11)) logL += 0.4;
            else if (!remRanks.includes(14)) logL -= 1.6;
          } else if (leadRank === 12 && remRanks.length >= 2) {
            if (remRanks.includes(13)) logL -= 1.8;
            if (remRanks.includes(11)) logL += 1.0;
            else if (!remRanks.includes(10)) logL -= 0.8;
          } else if (leadSeat % 2 !== declSide && leadRank <= 7) {
            const higher = remRanks.filter((r) => r > leadRank).length;
            const hasMajor = remRanks.some((r) => r >= 12);
            const hasHonor = remRanks.some((r) => r >= 11);
            if (remRanks.length >= 4 && hasHonor) {
              logL += 1.1;
              if (hasMajor) logL += 0.35;
            } else if (remRanks.length === 3 && hasMajor && higher >= 1) {
              logL += 0.3;
            } else if (remRanks.length <= 2) {
              logL -= 1.2;
            } else if (!hasHonor) {
              logL -= 0.7;
            }
          }
        } else if (leadSuit === trump && leadSeat % 2 !== declSide && ti <= 5 && remRanks.length >= 2) {
          // Defensive trump honor lead (Tricks 2-6): leading trump Q strongly favors QJ over KQ or bare Qx;
          // leading trump K favors KQ/AK over unsupported Kx.
          if (leadRank === 12) {
            if (remRanks.includes(13)) logL -= 1.6;
            if (remRanks.includes(11)) logL += 0.95;
            else logL -= 0.65;
          } else if (leadRank === 13) {
            if (remRanks.includes(12) || remRanks.includes(14)) logL += 0.8;
            else logL -= 1.0;
          }
        } else if (leadSuit !== trump && leadSeat % 2 !== declSide && ti <= 5) {
          // Suit-contract defensive fresh side-suit switch:
          // Early low-card switch (especially into dummy's visible honor strength) strongly suggests
          // a singleton or doubleton looking for a ruff, rather than underleading an unsupported Ace/King.
          const dummyRanks = heldAtTrick(dummySeat, leadSuit);
          const leadingIntoDummy = (leadSeat + 3) % 4 === dummySeat;
          const dummyHasStrongHonor = dummyRanks.some((r) => r >= 12)
            || dummyRanks.filter((r) => r >= 11).length >= 2;
          if (leadRank === 13 && remRanks.length >= 2) {
            if (remRanks.includes(12) || remRanks.includes(14)) logL += 1.0;
            else logL -= 1.2;
          } else if (leadRank === 12 && remRanks.length >= 2) {
            if (remRanks.includes(13)) logL -= 1.8;
            if (remRanks.includes(11)) logL += 0.9;
          } else if (leadRank <= 10) {
            if (remRanks.includes(14)) logL -= 1.5;
            if (remRanks.includes(13) && remRanks.includes(12)) logL -= 1.6;
            if (remRanks.length === 1) {
              logL += (dummyHasStrongHonor && leadingIntoDummy) ? 2.1 : 1.1;
            } else if (remRanks.length === 2 && remRanks.every((r) => r <= leadRank)) {
              logL += (dummyHasStrongHonor && leadingIntoDummy) ? 0.65 : 0.3;
            } else if (remRanks.length === 2 && remRanks.some((r) => r > leadRank)) {
              logL -= remRanks.some((r) => r >= 11 && r > leadRank) ? 1.25 : 0.95;
            } else if (dummyHasStrongHonor && leadingIntoDummy && remRanks.length >= 3) {
              if (remRanks.includes(13)) logL -= 1.4;
              else logL -= 0.45;
            }
          }
        }

        // 1b. Declarer fresh-suit honor lead (Tricks 2-7): Q from KQx (no J) or J from QJx (no T) is atypical.
        if (leadSeat % 2 === declSide && ti <= 6 && remRanks.length >= 2) {
          if (leadRank === 12 && remRanks.includes(13) && !remRanks.includes(11)) {
            logL -= 1.0;
          } else if (leadRank === 11 && remRanks.includes(12) && !remRanks.includes(10)) {
            logL -= 0.9;
          }
        }
      }

      // 1c. Defender non-return of partner's Trick-1 suit (Tricks 2-6):
      // When hidden defender wins early and switches away from partner's lead without dummy holding A/K,
      // mildly favors being void/short in partner's led suit.
      if (
        ti >= 1
        && ti <= 5
        && trick1LeadSuit >= 0
        && (isNt || trick1LeadSuit !== trump)
        && leadSeat % 2 !== declSide
        && leadSeat === (trick1LeadSeat + 2) % 4
        && leadSuit !== trick1LeadSuit
        && isHidden(leadSeat)
      ) {
        const dummyT1Ranks = heldAtTrick(dummySeat, trick1LeadSuit);
        const dummyBlocksT1 = dummyT1Ranks.includes(14) || dummyT1Ranks.includes(13);
        if (!dummyBlocksT1) {
          const remPartnerSuit = heldAtTrick(leadSeat, trick1LeadSuit);
          if (remPartnerSuit.length === 0) logL += 0.45;
          else if (remPartnerSuit.length >= 2) logL -= 0.55;
        }
      }

      // 1d. Second-hand honor play over a low card:
      // Playing K/Q/J 2nd hand over a low card favors touching honors or doubleton honor over unsupported Kxx/Qxx/Jxx.
      if (plays.length >= 2) {
        const p2 = plays[1];
        const r2 = cardRank(p2.card);
        if (cardSuit(p2.card) === leadSuit && isHidden(p2.seat) && leadRank <= 9 && r2 >= 11 && r2 <= 13) {
          const remRanks2 = heldAtTrick(p2.seat, leadSuit);
          if (remRanks2.length >= 2) {
            const hasTouching = remRanks2.includes(r2 - 1) || remRanks2.includes(r2 + 1);
            if (hasTouching || (remRanks2.length === 2 && r2 >= 12)) {
              logL += 0.55;
            } else if (remRanks2.length >= 3) {
              logL -= 0.95;
            }
          }
        }
      }

      // 2. Third-hand lowest-of-touching-honors inference
      if (plays.length >= 3) {
        const p2 = plays[1];
        const p3 = plays[2];
        const r3 = cardRank(p3.card);
        if (cardSuit(p3.card) === leadSuit && isHidden(p3.seat) && r3 >= 11 && r3 <= 13) {
          const p2Below = cardSuit(p2.card) !== leadSuit || cardRank(p2.card) < r3 - 1;
          if (leadRank < r3 && p2Below) {
            if (heldAtTrick(p3.seat, leadSuit).includes(r3 - 1)) {
              logL -= 1.6;
            }
          }
        }
      }

      // 3. Fourth-hand cheapest-winner & finesse-loss inferences
      if (plays.length === 4) {
        const p4 = plays[3];
        const r4 = cardRank(p4.card);
        if (cardSuit(p4.card) === leadSuit && isHidden(p4.seat)) {
          const ruffed = !isNt && trump !== leadSuit && plays.slice(0, 3).some((p) => cardSuit(p.card) === trump);
          if (!ruffed) {
            let maxPrev = 0;
            let maxPrevSeat = -1;
            for (let pi = 0; pi < 3; pi += 1) {
              if (cardSuit(plays[pi].card) === leadSuit) {
                const rPrev = cardRank(plays[pi].card);
                if (rPrev > maxPrev) {
                  maxPrev = rPrev;
                  maxPrevSeat = plays[pi].seat;
                }
              }
            }
            const remRanks4 = heldAtTrick(p4.seat, leadSuit);
            if (r4 >= 11 && r4 <= 14 && r4 > maxPrev && r4 - 1 > maxPrev) {
              // 3a. Won cheaply: winning J with K denies Q
              if (remRanks4.includes(r4 - 1)) {
                logL -= 2.2;
              }
            } else if (r4 < maxPrev && maxPrevSeat >= 0 && maxPrevSeat % 2 !== p4.seat % 2 && maxPrev < 14) {
              // 3b. Lost to opponent's non-Ace (e.g., 10/J/Q finesse won): 4th hand strongly denies beating honors
              const higherNonAce = remRanks4.some((r) => r > maxPrev && r < 14);
              const hasAce = remRanks4.includes(14);
              if (!isNt && leadSuit === trump) {
                if (higherNonAce) logL -= 2.8;
                if (hasAce) logL -= maxPrev >= 9 ? 2.4 : 1.6;
              } else {
                if (higherNonAce) logL -= maxPrev >= 9 ? 2.4 : 1.4;
                if (hasAce) {
                  if (!isNt && maxPrev === 13 && ledSuits.has(leadSuit)) logL -= 2.8;
                  else if (!isNt && maxPrev === 13) logL -= 2.4;
                  else if (maxPrev <= 11) logL -= isNt ? 1.1 : 1.7;
                  else logL -= isNt ? 0.65 : 1.3;
                }
              }
            }
          }
        }
      }

      // 4. Discard guard-preservation & high-encouraging discard inference
      for (let pi = 1; pi < plays.length; pi += 1) {
        const play = plays[pi];
        const dSuit = cardSuit(play.card);
        if (dSuit === leadSuit || !isHidden(play.seat)) continue;
        if (!isNt && dSuit === trump) continue;
        const dRank = cardRank(play.card);
        const dRem = heldAtTrick(play.seat, dSuit);
        const hasIdleDiscardAlt = [0, 1, 2, 3].some((s) => {
          if (s === dSuit || s === leadSuit || (!isNt && s === trump)) return false;
          const rList = heldAtTrick(play.seat, s);
          if (!rList.length) return false;
          const minR = Math.min(...rList);
          if (minR > 9) return false;
          const guardsHonor = (rList.includes(13) || rList.includes(12)) && rList.length <= 2;
          return !guardsHonor;
        });
        if (hasIdleDiscardAlt) {
          if (dRank >= 12 && dRank <= 13 && dRem.length >= 2) {
            logL -= 1.0;
          } else if (dRem.length === 2 && (dRem.includes(13) || dRem.includes(12)) && dRank < 12) {
            logL -= 0.65;
          }
        }
        if (play.seat % 2 !== declSide && dRank >= 7 && dRank <= 10 && dRem.some((r) => r < dRank)) {
          if (dRem.some((r) => r >= 12) || dRem.length >= 4) logL += 0.45;
          else if (dRem.length === 2) logL -= 0.35;
        }
      }

      // 5. Defensive spot attitude / high-low count signal when following suit passively
      if (ti <= 6 && plays.length >= 2) {
        let curBestRank = leadRank;
        let curBestSeat = leadSeat;
        for (let pi = 1; pi < plays.length; pi += 1) {
          const play = plays[pi];
          const pSuit = cardSuit(play.card);
          const pRank = cardRank(play.card);
          if (pSuit === leadSuit && isHidden(play.seat) && play.seat % 2 !== declSide) {
            if (pRank < curBestRank && pRank >= 6 && pRank <= 9) {
              const remSpot = heldAtTrick(play.seat, leadSuit);
              if (remSpot.length >= 2 && remSpot.some((r) => r < pRank)) {
                if (leadSeat === (play.seat + 2) % 4) {
                  // Following to partner's lead with a mid-high spot favors honor or doubleton.
                  if (remSpot.some((r) => r >= 12) || remSpot.length === 2) logL += 0.35;
                  else logL -= 0.25;
                } else if (leadSeat % 2 === declSide && curBestSeat % 2 === declSide) {
                  // Following to declarer's winner with high-low spot mildly favors even count.
                  if (remSpot.length === 2 || remSpot.length === 4) logL += 0.25;
                  else logL -= 0.18;
                }
              }
            }
          }
          if (
            pSuit === leadSuit
            && isHidden(play.seat)
            && pRank < curBestRank
            && pRank >= 11
            && pRank <= 13
          ) {
            // Dropping an honor (J/Q/K) under an already-higher card in the trick strongly implies
            // singleton honor (or touching doubleton KQ/QJ/JT), not honor + lower non-touching spot cards.
            const remDrop = heldAtTrick(play.seat, leadSuit).filter((r) => r !== pRank);
            if (remDrop.some((r) => r < pRank - 1)) {
              if (!remDrop.includes(pRank - 1)) {
                logL -= 2.2;
              } else if (remDrop.length >= 2) {
                logL -= 1.2;
              }
            }
          }
          if (pSuit === leadSuit && pRank > curBestRank) {
            curBestRank = pRank;
            curBestSeat = play.seat;
          }
        }
      }

      ledSuits.add(leadSuit);
      for (const play of plays) seenBySeat[play.seat].add(play.card);
    }

    return logL;
  }

  function auctionLikelihood(world, context) {
    return Math.exp(clamp(auctionLogLikelihood(world, context), -25, 0));
  }

  function worldKey(world) {
    return world.map((hand) => [...hand].sort((left, right) => left - right).join(",")).join("|");
  }

  function enumerateWorlds(deck, seats, counts, visible, limit) {
    const worlds = [];
    const hands = visible.map((hand) => hand == null ? [] : [...hand]);
    const visit = (seatIndex, pool) => {
      if (worlds.length >= limit) return;
      if (seatIndex === seats.length) {
        worlds.push(hands.map((hand) => [...hand]));
        return;
      }
      const seat = seats[seatIndex];
      const count = counts[seat];
      const choose = (start, picked) => {
        if (worlds.length >= limit) return;
        if (picked.length === count) {
          hands[seat] = picked;
          visit(seatIndex + 1, pool.filter((card) => !picked.includes(card)));
          hands[seat] = [];
          return;
        }
        const needed = count - picked.length;
        for (let index = start; index <= pool.length - needed; index += 1) {
          picked.push(pool[index]);
          choose(index + 1, picked);
          picked.pop();
          if (worlds.length >= limit) return;
        }
      };
      choose(0, []);
    };
    visit(0, deck);
    return worlds;
  }

  // HCP-graduated neural belief weighting (ported from ed2k/bid play_hybrid.py)
  // Ranks: A=1.6, K=1.4, Q=1.0, J=0.75, T=0.50, spot=0.20; asymmetric 0.5x damping for defenders.
  const NEURAL_BELIEF_RANK_WEIGHT = { 14: 1.6, 13: 1.4, 12: 1.0, 11: 0.75, 10: 0.5 };
  function neuralBeliefLogWeight(world, seats, context, options) {
    const probs = context?.beliefProbs;
    const baseBeta = Number(options?.beliefBeta ?? context?.beliefBeta ?? 0);
    if (!probs || !(baseBeta > 0)) return 0;
    const isDefenderActor = context?.declarer != null && context?.seat != null
      && (context.seat % 2 !== context.declarer % 2);
    const effBeta = isDefenderActor ? baseBeta * 0.5 : baseBeta;
    let total = 0;
    for (const seat of seats) {
      const seatProbs = probs[seat];
      if (!seatProbs || !world[seat]) continue;
      for (const card of world[seat]) {
        const p = Number(seatProbs[card]);
        if (!Number.isFinite(p)) continue;
        const rw = NEURAL_BELIEF_RANK_WEIGHT[cardRank(card)] ?? 0.20;
        total += effBeta * rw * Math.log(clamp(p, 1e-4, 1.0));
      }
    }
    return total;
  }

  function sampleWorlds(context, options, random) {
    const visible = context.visibleHands || Array.from({ length: 4 }, () => null);
    if (visible.length !== 4) throw new Error("Visible information must describe four seats.");
    const played = publicPlayedCards(context);
    const used = new Set([...played, ...visible.filter(Array.isArray).flat()]);
    const deck = ALL_CARDS.filter((card) => !used.has(card));
    const seats = visible.map((hand, seat) => hand == null ? seat : -1).filter((seat) => seat >= 0);
    const counts = context.handSizes || visible.map((hand) => hand?.length ?? 0);
    const expected = seats.reduce((total, seat) => total + counts[seat], 0);
    if (deck.length !== expected) throw new Error(`Information set mismatch: ${deck.length} cards for ${expected} slots.`);

    const voids = context.voids || inferVoids(context);
    const validWorld = (world) => seats.every((seat) => voids[seat].every((suit) => world[seat].every((card) => cardSuit(card) !== suit)));
    if (!seats.length) return [{ world: visible.map((hand) => [...hand]), exact: true }];

    const combinationLimit = options.maxExactWorlds ?? 1024;
    let combinationCount = 1;
    let remaining = deck.length;
    for (const seat of seats.slice(0, -1)) {
      const count = counts[seat];
      let combinations = 1;
      for (let index = 1; index <= count; index += 1) {
        combinations = combinations * (remaining - index + 1) / index;
      }
      combinationCount *= combinations;
      remaining -= count;
    }
    const target = clamp(Math.round(options.samples || 12), 1, 64);
    const playedBySeat = context.phase === "play" ? playedCardsBySeat(context) : null;
    const hasAuction = (context.auctionLog || []).some((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const hasBeliefProbs = Boolean(context.beliefProbs && Number(options?.beliefBeta ?? context.beliefBeta ?? 0) > 0);
    const hasWorldPrior = hasAuction || hasBeliefProbs;
    const beliefConstraints = (hasAuction && root.BeliefStateCore?.analyzeAuctionBeliefs)
      ? root.BeliefStateCore.toSeatConstraints(
          root.BeliefStateCore.analyzeAuctionBeliefs(context.auctionLog),
          { hcpSlack: 1 },
        )
      : null;

    const canEnumerate = deck.length <= 16 && combinationCount <= combinationLimit && seats.length <= 3;
    if (canEnumerate) {
      const enumerated = enumerateWorlds(deck, seats, counts, visible, combinationLimit).filter(validWorld);
      if (enumerated.length) {
        if (hasWorldPrior) {
          const scored = enumerated.map((world) => {
            const fullWorld = playedBySeat
              ? world.map((hand, seat) => [...hand, ...playedBySeat[seat]])
              : world;
            const logL = (hasAuction ? auctionLogLikelihood(fullWorld, context) : 0)
              + (beliefConstraints && root.BeliefStateCore?.beliefStateLogLikelihood
                ? root.BeliefStateCore.beliefStateLogLikelihood(fullWorld, beliefConstraints, seats, { supplementalOnly: true })
                : 0)
              + (context.phase === "play" && hasAuction ? playLogLikelihood(fullWorld, context) : 0)
              + neuralBeliefLogWeight(world, seats, context, options);
            return { world, logL };
          });
          let maxLogL = -Infinity;
          for (const item of scored) {
            if (item.logL > maxLogL) maxLogL = item.logL;
          }
          const capLimit = deck.length <= 10 ? 128 : Math.max(72, target * 3);
          const cap = Math.min(scored.length, capLimit);
          if (scored.length <= cap) {
            return scored.map((item) => ({
              world: item.world,
              exact: true,
              weight: Math.exp(clamp((item.logL - maxLogL) * 0.85, -10, 0)),
            }));
          }
          // Unbiased posterior subsampling: shuffle to eliminate lexicographical deck-order bias among
          // tied/near-tied worlds, then run systematic weighted resampling with multiplicity aggregation.
          const rng = typeof random === "function"
            ? random
            : mulberry32(((context.seed ?? 1337) ^ (deck.length * 2654435761)) >>> 0);
          for (let i = scored.length - 1; i > 0; i -= 1) {
            const j = Math.floor(rng() * (i + 1));
            const tmp = scored[i];
            scored[i] = scored[j];
            scored[j] = tmp;
          }
          const weights = new Float64Array(scored.length);
          let totalW = 0;
          for (let i = 0; i < scored.length; i += 1) {
            const w = Math.exp(clamp((scored[i].logL - maxLogL) * 0.85, -10, 0));
            weights[i] = w;
            totalW += w;
          }
          const step = totalW / cap;
          const start = rng() * step;
          const hitCounts = new Map();
          let cursor = 0;
          let cum = weights[0];
          for (let k = 0; k < cap; k += 1) {
            const threshold = start + k * step;
            while (cum < threshold && cursor < scored.length - 1) {
              cursor += 1;
              cum += weights[cursor];
            }
            hitCounts.set(cursor, (hitCounts.get(cursor) || 0) + 1);
          }
          const out = [];
          for (const [idx, hits] of hitCounts.entries()) {
            out.push({
              world: scored[idx].world,
              exact: true,
              weight: hits,
            });
          }
          return out;
        }
        return enumerated.map((world) => ({ world, exact: true, weight: 1 }));
      }
    }

    const seen = new Set();

    if (hasWorldPrior) {
      const highContract = (context.contract?.level ?? 0) >= 5;
      const poolGoal = highContract
        ? Math.min(1800, Math.max(600, target * 120))
        : Math.min(900, Math.max(240, target * 60));
      const maxAttempts = poolGoal * 4 + 300;
      const candidates = [];
      for (let attempt = 0; attempt < maxAttempts && candidates.length < poolGoal; attempt += 1) {
        const pool = shuffled(deck, random);
        const world = visible.map((hand) => hand == null ? [] : [...hand]);
        let offset = 0;
        for (const seat of seats) {
          world[seat] = pool.slice(offset, offset + counts[seat]);
          offset += counts[seat];
        }
        if (!validWorld(world)) continue;
        const key = worldKey(world);
        if (seen.has(key)) continue;
        seen.add(key);
        const fullWorld = playedBySeat
          ? world.map((hand, seat) => [...hand, ...playedBySeat[seat]])
          : world;
        const logL = (hasAuction ? auctionLogLikelihood(fullWorld, context) : 0)
          + (beliefConstraints && root.BeliefStateCore?.beliefStateLogLikelihood
            ? root.BeliefStateCore.beliefStateLogLikelihood(fullWorld, beliefConstraints, seats, { supplementalOnly: true })
            : 0)
          + (context.phase === "play" && hasAuction ? playLogLikelihood(fullWorld, context) : 0)
          + neuralBeliefLogWeight(world, seats, context, options);
        candidates.push({ world, logL, exact: false });
      }
      if (candidates.length) {
        if (context.phase === "play") {
          let maxLogL = -Infinity;
          for (const item of candidates) {
            if (item.logL > maxLogL) maxLogL = item.logL;
          }
          // Gumbel-top-K weighted sampling without replacement proportional to exact posterior exp(logL - maxLogL).
          // Avoids MAP mode-collapse onto a single tiny heuristic bonus while preserving auction/play likelihoods.
          const temp = 1.0;
          const plausible = candidates.filter((item) => item.logL >= maxLogL - 8);
          const poolForSample = plausible.length >= target ? plausible : candidates;
          const keyed = poolForSample.map((item) => {
            const u = Math.max(1e-12, Math.min(1 - 1e-12, random()));
            const gumbel = -Math.log(-Math.log(u));
            return { item, key: (item.logL - maxLogL) * temp + gumbel };
          });
          keyed.sort((left, right) => right.key - left.key);
          return keyed.slice(0, target).map(({ item }) => ({
            world: item.world,
            exact: false,
            weight: 1,
          }));
        }
        candidates.sort((left, right) => right.logL - left.logL);
        const chosen = candidates.slice(0, target);
        const maxLogL = chosen[0].logL;
        return chosen.map((item) => ({
          world: item.world,
          exact: false,
          weight: Math.exp(clamp((item.logL - maxLogL) * 0.7, -8, 0)),
        }));
      }
    }

    const worlds = [];
    const maxAttempts = target * 120 + 200;
    for (let attempt = 0; attempt < maxAttempts && worlds.length < target; attempt += 1) {
      const pool = shuffled(deck, random);
      const world = visible.map((hand) => hand == null ? [] : [...hand]);
      let offset = 0;
      for (const seat of seats) {
        world[seat] = pool.slice(offset, offset + counts[seat]);
        offset += counts[seat];
      }
      if (!validWorld(world)) continue;
      const key = worldKey(world);
      if (seen.has(key)) continue;
      seen.add(key);
      worlds.push({ world, exact: false, weight: 1 });
    }
    if (!worlds.length) {
      const pool = shuffled(deck, random);
      const world = visible.map((hand) => hand == null ? [] : [...hand]);
      let offset = 0;
      for (const seat of seats) {
        world[seat] = pool.slice(offset, offset + counts[seat]);
        offset += counts[seat];
      }
      worlds.push({ world, exact: false, weight: 1 });
    }
    return worlds;
  }

  function trickWinner(trick, trump) {
    const leadSuit = cardSuit(trick[0].card);
    let winner = trick[0];
    for (const play of trick.slice(1)) {
      const suit = cardSuit(play.card);
      const winnerSuit = cardSuit(winner.card);
      if ((suit === trump && winnerSuit !== trump) || (suit === winnerSuit && cardRank(play.card) > cardRank(winner.card))) {
        winner = play;
      }
    }
    return winner.seat;
  }

  function legalCards(hand, trick) {
    if (!trick.length) return [...hand];
    const leadSuit = cardSuit(trick[0].card);
    const followers = hand.filter((card) => cardSuit(card) === leadSuit);
    return followers.length ? followers : [...hand];
  }

  function choosePlayoutCard(hand, trick, trump, seat, random) {
    const legal = legalCards(hand, trick);
    if (!legal.length) return hand[0];
    const sorted = [...legal].sort((left, right) => cardRank(left) - cardRank(right));
    if (!trick.length) {
      const shape = handMetrics(hand).shape;
      let suit = shape.indexOf(Math.max(...shape));
      if (trump !== 4 && shape[suit] === shape[trump] && shape[trump] > 0) suit = trump;
      const candidates = sorted.filter((card) => cardSuit(card) === suit);
      return candidates[Math.floor(random() * Math.min(2, candidates.length))];
    }
    const winner = trickWinner(trick, trump);
    if (winner % 2 === seat % 2) return sorted[0];
    const winning = sorted.filter((card) => trickWinner([...trick, { seat, card }], trump) === seat);
    if (winning.length) return winning[0];
    if (legal.length !== hand.length) return sorted[0];
    const nonTrump = sorted.filter((card) => cardSuit(card) !== trump);
    return nonTrump[0] ?? sorted[0];
  }

  function simulateWorld(context, world, candidate, random) {
    const hands = world.map((hand) => [...hand]);
    const trick = (context.trick || []).map((play) => ({ ...play }));
    const trump = context.contract.denomination;
    const declarer = context.declarer;
    let seat = context.seat;
    let declarerTricks = (context.trickHistory || []).filter((completed) => completed.winner % 2 === declarer % 2).length;
    const hand = hands[seat];
    const index = hand.indexOf(candidate);
    if (index < 0) throw new Error("PIMC candidate is not in the sampled hand.");
    hand.splice(index, 1);
    trick.push({ seat, card: candidate });
    if (trick.length === 4) {
      const winner = trickWinner(trick, trump);
      if (winner % 2 === declarer % 2) declarerTricks += 1;
      seat = winner;
      trick.length = 0;
    } else {
      seat = (seat + 1) % 4;
    }

    for (let steps = 0; hands.some((remaining) => remaining.length); steps += 1) {
      if (steps > 52) throw new Error("PIMC rollout exceeded the deal length.");
      const card = choosePlayoutCard(hands[seat], trick, trump, seat, random);
      hands[seat].splice(hands[seat].indexOf(card), 1);
      trick.push({ seat, card });
      if (trick.length === 4) {
        const winner = trickWinner(trick, trump);
        if (winner % 2 === declarer % 2) declarerTricks += 1;
        seat = winner;
        trick.length = 0;
      } else {
        seat = (seat + 1) % 4;
      }
    }
    return declarerTricks;
  }

  function simulateFromStart(world, contract, random) {
    const hands = world.map((hand) => [...hand]);
    const trump = contract.denomination;
    const declarer = contract.seat;
    let seat = (declarer + 1) % 4;
    let trick = [];
    let declarerTricks = 0;
    for (let steps = 0; hands.some((remaining) => remaining.length); steps += 1) {
      if (steps > 52) throw new Error("PIMC rollout exceeded the deal length.");
      const card = choosePlayoutCard(hands[seat], trick, trump, seat, random);
      hands[seat].splice(hands[seat].indexOf(card), 1);
      trick.push({ seat, card });
      if (trick.length === 4) {
        const winner = trickWinner(trick, trump);
        if (winner % 2 === declarer % 2) declarerTricks += 1;
        seat = winner;
        trick = [];
      } else {
        seat = (seat + 1) % 4;
      }
    }
    return declarerTricks;
  }

  function scoreContract(contract, tricks, doubled = 0, vulnerable = false) {
    if (!contract) return 0;
    const target = contract.level + 6;
    const undertricks = target - tricks;
    if (undertricks > 0) {
      let penalty;
      if (!doubled) {
        penalty = undertricks * (vulnerable ? 100 : 50);
      } else {
        const first = vulnerable ? 200 : 100;
        const second = vulnerable ? 300 : 200;
        const later = vulnerable ? 300 : 300;
        penalty = first + (undertricks >= 2 ? second : 0) + Math.max(0, undertricks - 2) * later;
        if (doubled === 2) penalty *= 2;
      }
      return -penalty;
    }

    const minor = contract.denomination <= 1;
    const nt = contract.denomination === 4;
    const trickScore = nt ? 40 + (contract.level - 1) * 30 : (minor ? 20 : 30) * contract.level;
    const contractPoints = trickScore * (doubled === 2 ? 4 : doubled === 1 ? 2 : 1);
    let score = contractPoints + (contractPoints >= 100 ? (vulnerable ? 500 : 300) : 50);
    if (contract.level === 6) score += vulnerable ? 750 : 500;
    if (contract.level === 7) score += vulnerable ? 1500 : 1000;
    if (doubled) score += doubled === 2 ? 100 : 50;
    const overtricks = tricks - target;
    if (overtricks) {
      const unit = doubled ? (vulnerable ? 200 : 100) * doubled : (minor ? 20 : 30);
      score += overtricks * unit;
    }
    return score;
  }

  const IMP_THRESHOLDS = [
    20, 50, 90, 130, 170, 220, 270, 320, 370, 430, 500, 600,
    750, 900, 1100, 1300, 1500, 1750, 2000, 2250, 2500, 3000, 3500, 4000,
  ];

  function scoreToImps(diff) {
    const abs = Math.abs(diff);
    let imps = 0;
    while (imps < IMP_THRESHOLDS.length && abs >= IMP_THRESHOLDS[imps]) imps += 1;
    return diff < 0 ? -imps : imps;
  }

  function actionForBidId(id) {
    if (id === 2) return { type: "pass" };
    if (id === 3) return { type: "double" };
    if (id === 4) return { type: "redouble" };
    if (id >= 5 && id <= 39) {
      const value = id - 5;
      return { type: "bid", level: Math.floor(value / 5) + 1, denomination: value % 5 };
    }
    return null;
  }

  function bidIdForAction(action) {
    if (!action) return 1;
    if (action.type === "pass") return 2;
    if (action.type === "double") return 3;
    if (action.type === "redouble") return 4;
    if (action.type === "bid") return 5 + (action.level - 1) * 5 + action.denomination;
    return 1;
  }

  function doubledState(auctionLog) {
    let doubled = 0;
    for (const call of auctionLog || []) {
      if (call.type === "bid") doubled = 0;
      else if (call.type === "double") doubled = 1;
      else if (call.type === "redouble") doubled = 2;
    }
    return doubled;
  }

  function legalBidIds(auctionLog, seat = null) {
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const doubled = doubledState(auctionLog);
    const ids = [2];
    for (let level = 1; level <= 7; level += 1) {
      for (let denomination = 0; denomination < 5; denomination += 1) {
        if (!highest || level > highest.level || (level === highest.level && denomination > highest.denomination)) {
          ids.push(5 + (level - 1) * 5 + denomination);
        }
      }
    }
    const oppHighest = highest && (seat == null || highest.seat % 2 !== seat % 2);
    const ownHighest = highest && (seat == null || highest.seat % 2 === seat % 2);
    if (oppHighest && doubled === 0) ids.push(3);
    if (ownHighest && doubled === 1) ids.push(4);
    return ids;
  }

  function estimatePartnerHcpFromCalls(calls, seat) {
    const partnerSeat = (seat + 2) % 4;
    const mySide = seat % 2;
    const firstBidIdx = calls.findIndex((c) => c.type === "bid");
    const partnerPassedOriginally = calls.some(
      (c, idx) => c.seat === partnerSeat && c.type === "pass" && (firstBidIdx < 0 || idx < firstBidIdx),
    );
    const pBids = calls.filter((c) => c.seat === partnerSeat && c.type === "bid");
    if (!pBids.length) {
      const pDbl = calls.some((c) => c.seat === partnerSeat && c.type === "double");
      return pDbl ? (partnerPassedOriginally ? 10 : 13) : (partnerPassedOriginally ? 6.5 : 7);
    }
    const first = pBids[0];
    const last = pBids[pBids.length - 1];
    const firstIdx = calls.indexOf(first);
    const prevOppBids = calls.slice(0, firstIdx).filter((c) => c.type === "bid" && c.seat % 2 !== mySide);
    const prevMyBids = calls.slice(0, firstIdx).filter((c) => c.type === "bid" && c.seat === seat);
    const isCuebidOfOpp = first.denomination < 4 && prevOppBids.some((b) => b.denomination === first.denomination);
    const isDirectJumpRaise = prevMyBids.length > 0 && first.denomination === prevMyBids[0].denomination && first.level === prevMyBids[0].level + 2;
    const isDirectSingleRaise = prevMyBids.length > 0 && first.denomination === prevMyBids[0].denomination && first.level === prevMyBids[0].level + 1;
    const myFirstWasTwoSuiter = prevMyBids.length > 0 && prevOppBids.length > 0 && (
      (prevMyBids[0].level === 2 && prevMyBids[0].denomination === prevOppBids[0].denomination)
      || (prevMyBids[0].level === 2 && prevMyBids[0].denomination === 4 && prevOppBids[0].level === 1)
    );
    const isForcedTwoSuiterPref = myFirstWasTwoSuiter && first.denomination < 4 && first.level <= (prevMyBids[0].denomination === 4 || prevMyBids[0].denomination === 3 ? 3 : 2);

    let est = 12;
    if (first.level === 2 && first.denomination === 0 && firstIdx === 0) est = 22;
    else if (first.level === 2 && first.denomination === 4) est = 20;
    else if (first.level === 1 && first.denomination === 4) est = 16;
    else if (isForcedTwoSuiterPref) est = 6.5;
    else if (isCuebidOfOpp) est = 11.5;
    else if (isDirectJumpRaise) est = prevOppBids.length ? 8.5 : 11;
    else if (isDirectSingleRaise) est = 8;
    else if (first.level === 1) est = 13;
    else if (first.level === 2 && first.denomination >= 1 && first.denomination <= 3 && !prevMyBids.length && !prevOppBids.length) est = 8;
    else if (first.level === 2) est = 11.5;
    else if (first.level >= 3) est = prevMyBids.length ? 10 : 8.5;

    if (pBids.length >= 2) {
      est = Math.max(est, isForcedTwoSuiterPref ? 9.5 : (12 + Math.min(4, last.level)));
    }
    if (partnerPassedOriginally) {
      est = Math.min(est, 10.5);
    }
    return est;
  }

  function chooseHeuristicBid(hand, seat, auctionLog, random) {
    const { hcp, shape } = handMetrics(hand);
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const legal = legalBidIds(auctionLog, seat);
    const isBalanced = Math.max(...shape) <= 5 && Math.min(...shape) >= 2;
    const minSuit = Math.min(...shape);
    const partnerSeat = (seat + 2) % 4;

    if (!highest) {
      if (hcp >= 15 && hcp <= 17 && isBalanced) return actionForBidId(9);
      if (hcp >= 12) {
        const major = shape[3] >= 5 ? 3 : shape[2] >= 5 ? 2 : -1;
        if (major >= 0) return actionForBidId(5 + major);
        return actionForBidId(shape[0] >= 4 && shape[0] >= shape[1] ? 5 : 6);
      }
      return { type: "pass" };
    }

    const doubled = doubledState(auctionLog);
    // Never treat our own highest bid as partner's bid (e.g., after an opponent doubles our contract).
    if (highest.seat === seat) return { type: "pass" };
    const partnerHighest = highest.seat === partnerSeat;
    const estPartnerHcp = estimatePartnerHcpFromCalls(calls, seat);
    const combinedHcp = hcp + estPartnerHcp;

    // Track our side's natural suits and whether we already committed to game/slam.
    const ownBids = calls.filter((c) => c.type === "bid" && c.seat % 2 === seat % 2);
    const oppBids = calls.filter((c) => c.type === "bid" && c.seat % 2 !== seat % 2);
    const oppSuits = new Set(oppBids.filter((b) => b.denomination < 4).map((b) => b.denomination));
    const partnerSuits = [];
    for (const b of ownBids) {
      if (b.seat === partnerSeat && b.denomination < 4 && !oppSuits.has(b.denomination) && !(b.level === 2 && b.denomination === 0 && calls.indexOf(b) === 0)) {
        if (!partnerSuits.includes(b.denomination)) partnerSuits.push(b.denomination);
      }
    }
    const mySuits = [];
    for (const b of ownBids) {
      if (b.seat === seat && b.denomination < 4 && !oppSuits.has(b.denomination)) {
        if (!mySuits.includes(b.denomination)) mySuits.push(b.denomination);
      }
    }
    const sideBidGame = ownBids.some((b) => b.level >= 4 || (b.level === 3 && b.denomination === 4));

    // Find best known partnership trump fit (prefer majors when 8+ cards).
    let bestFitSuit = -1;
    let bestFitLen = 0;
    for (const s of [...partnerSuits, ...mySuits]) {
      const partnerEstLen = partnerSuits.includes(s) ? (s >= 2 ? 5 : 4) : 3;
      const totalFit = shape[s] + partnerEstLen;
      if (shape[s] >= 3 && (totalFit > bestFitLen || (totalFit === bestFitLen && s > bestFitSuit))) {
        bestFitSuit = s;
        bestFitLen = totalFit;
      }
    }

    if (partnerHighest) {
      if (doubled >= 1 && highest.level >= 3) return { type: "pass" };
      const denom = highest.denomination;
      if (denom === 4) {
        // Raising partner's NT bid
        if (highest.level === 1 && combinedHcp >= 25 && legal.includes(5 + 2 * 5 + 4)) return actionForBidId(5 + 2 * 5 + 4);
        if (highest.level === 2 && combinedHcp >= 25 && legal.includes(5 + 2 * 5 + 4)) return actionForBidId(5 + 2 * 5 + 4);
        if (highest.level <= 3 && combinedHcp >= 33 && legal.includes(5 + 5 * 5 + 4)) return actionForBidId(5 + 5 * 5 + 4);
        return { type: "pass" };
      }
      const trumpLen = shape[denom] || 0;
      const fitPoints = trumpLen >= 3 ? combinedHcp + (trumpLen - 3) * 2 + (minSuit === 0 ? 3 : minSuit === 1 ? 2 : 0) : 0;
      const isMajor = denom === 2 || denom === 3;
      if (trumpLen >= 3 && hcp >= 6) {
        const gameLevel = isMajor ? 4 : 5;
        let targetLevel = highest.level;
        if (fitPoints >= 33 && combinedHcp >= 31 && hcp >= 15 && highest.level < 6) targetLevel = 6;
        else if (fitPoints >= (isMajor ? 25 : 28) && highest.level < gameLevel) targetLevel = gameLevel;
        else if (fitPoints >= 22 && highest.level < 3) targetLevel = 3;
        else if (fitPoints >= 19 && highest.level < 2) targetLevel = 2;
        if (targetLevel > highest.level) {
          const id = 5 + (targetLevel - 1) * 5 + denom;
          if (legal.includes(id)) return actionForBidId(id);
        }
      } else if (highest.level <= 2 && combinedHcp >= 25 && isBalanced && legal.includes(5 + 2 * 5 + 4)) {
        return actionForBidId(5 + 2 * 5 + 4);
      }
      return { type: "pass" };
    }

    // Opponent holds highest bid
    const oppTrumpLen = highest.denomination < 4 ? (shape[highest.denomination] || 0) : 0;
    const lastNonPass = [...calls].reverse().find((c) => c.type !== "pass") || null;

    // Partner's double of an opponent suit bid at the 1-3 level is takeout: pull unless holding 4+ trumps.
    if (
      doubled === 1
      && highest.level <= 3
      && highest.denomination < 4
      && lastNonPass?.type === "double"
      && lastNonPass.seat === partnerSeat
      && oppTrumpLen < 4
    ) {
      let bestUnbid = -1;
      for (let s = 0; s < 4; s += 1) {
        if (s === highest.denomination) continue;
        if (bestUnbid < 0 || shape[s] > shape[bestUnbid] || (shape[s] === shape[bestUnbid] && s > bestUnbid)) {
          bestUnbid = s;
        }
      }
      if (bestUnbid >= 0) {
        const lvl = bestUnbid > highest.denomination ? highest.level : highest.level + 1;
        const id = 5 + (lvl - 1) * 5 + bestUnbid;
        if (lvl <= 4 && legal.includes(id)) return actionForBidId(id);
      }
    }

    // 4-level / 5-level competitive & forcing-pass decisions (bid on with offensive shape or double for penalty).
    if (highest.level >= 4) {
      // Bid 5-level over opponent 4M/5m when holding known major/minor fit + void/shortness + strong offensive hand.
      if (bestFitSuit >= 0 && highest.level === 4 && bestFitSuit !== highest.denomination) {
        const lvl = bestFitSuit > highest.denomination ? 4 : 5;
        const id = 5 + (lvl - 1) * 5 + bestFitSuit;
        const oppVoidOrSing = highest.denomination < 4 && oppTrumpLen <= 1;
        const offensiveFit = (lvl === 4 && bestFitLen >= 9 && (combinedHcp >= 22 || oppVoidOrSing))
          || (lvl === 5 && bestFitLen >= 10 && oppVoidOrSing && (combinedHcp >= 24 || (bestFitLen >= 11 && hcp >= 7)));
        if (offensiveFit && legal.includes(id)) return actionForBidId(id);
      }
      if (legal.includes(3)) {
        const forcingPassPenalty = sideBidGame && (hcp >= 11 || oppTrumpLen >= 3);
        if ((oppTrumpLen >= 4 && hcp >= 10) || (highest.level >= 5 && hcp >= 13) || hcp >= 16 || forcingPassPenalty) {
          return { type: "double" };
        }
      }
      return { type: "pass" };
    }

    // Law-of-Total-Tricks competitive raises at the 2-3 level when our side has a known fit.
    if (bestFitSuit >= 0 && bestFitSuit !== highest.denomination && highest.level <= 3) {
      const nextLvl = bestFitSuit > highest.denomination ? highest.level : highest.level + 1;
      const isMajorFit = bestFitSuit >= 2;
      const fitPoints = combinedHcp + Math.max(0, bestFitLen - 8) * 2 + (minSuit === 0 ? 3 : minSuit === 1 ? 2 : 0);
      if (nextLvl === 3 && (bestFitLen >= 9 || (bestFitLen >= 8 && fitPoints >= 21 && hcp >= 7))) {
        const id = 5 + (3 - 1) * 5 + bestFitSuit;
        if (legal.includes(id)) return actionForBidId(id);
      } else if (nextLvl === 4 && isMajorFit && (bestFitLen >= 10 || (bestFitLen >= 9 && fitPoints >= 25 && hcp >= 9))) {
        const id = 5 + (4 - 1) * 5 + bestFitSuit;
        if (legal.includes(id)) return actionForBidId(id);
      }
    }

    if (hcp >= 14 && highest.level <= 2) {
      let bestSuit = 0;
      for (let s = 1; s < 4; s += 1) {
        if (shape[s] > shape[bestSuit]) bestSuit = s;
      }
      if (shape[bestSuit] >= 5) {
        const lvl = bestSuit > highest.denomination ? highest.level : highest.level + 1;
        const id = 5 + (lvl - 1) * 5 + bestSuit;
        if (lvl <= 3 && legal.includes(id)) return actionForBidId(id);
      }
    }
    if (hcp >= 16 && highest.level <= 3 && legal.includes(3) && random() < 0.25) return { type: "double" };
    return { type: "pass" };
  }

  function auctionComplete(auctionLog) {
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const passes = calls.slice(-(highest ? 3 : 4)).filter((call) => call.type === "pass").length;
    return highest ? passes === 3 : passes === 4;
  }

  function rolloutAuction(world, context, candidate, random) {
    const log = [...(context.auctionLog || []), { ...candidate, seat: context.seat }];
    let nextSeat = (context.seat + 1) % 4;
    for (let count = log.length; count < 40 && !auctionComplete(log); count += 1) {
      const action = chooseHeuristicBid(world[nextSeat], nextSeat, log, random);
      log.push({ ...action, seat: nextSeat });
      nextSeat = (nextSeat + 1) % 4;
    }
    const highest = [...log].reverse().find((call) => call.type === "bid") || null;
    if (!highest) return { contract: null, declarerTricks: null, log };
    const declaringSide = highest.seat % 2;
    const firstDenomBid = log.find(
      (call) => call.type === "bid" && call.seat % 2 === declaringSide && call.denomination === highest.denomination,
    );
    const declarerSeat = firstDenomBid ? firstDenomBid.seat : highest.seat;
    const doubled = doubledState(log);
    return {
      contract: { level: highest.level, denomination: highest.denomination, seat: declarerSeat },
      doubled,
      log,
    };
  }

  function normalizeScores(candidates) {
    const values = candidates.map((candidate) => Number(candidate.score) || 0);
    if (!values.length) return [];
    const minimum = Math.min(...values);
    const maximum = Math.max(...values);
    // BEN outputs are already post-softmax probabilities in [0, 1]; normalizing
    // directly avoids double-softmax flattening a 6:1 neural preference into ~1.4:1.
    if (minimum >= 0 && maximum <= 1.001) {
      const total = values.reduce((sum, value) => sum + value, 0);
      if (total > 0) return values.map((value) => value / total);
    }
    const exponentials = values.map((value) => Math.exp(value - maximum));
    const total = exponentials.reduce((sum, value) => sum + value, 0) || 1;
    return exponentials.map((value) => value / total);
  }

  function searchUtility(actorScore, goalProbability, actorTricks) {
    const scorePart = Math.tanh(actorScore / 250);
    return clamp((scorePart + 1) / 2 * 0.5 + goalProbability * 0.3 + actorTricks / 13 * 0.2, 0, 1);
  }

  function ddsTimeBudget(deadline) {
    return Math.max(20, Math.min(500, (deadline - performance.now()) * 0.45));
  }

  function combineCandidates(candidates, options) {
    const neural = normalizeScores(candidates);
    const weight = options.search ? clamp(Number(options.searchWeight ?? 0.78), 0, 1) : 0;
    return candidates.map((candidate, index) => ({
      ...candidate,
      neuralScore: Number(candidate.score) || 0,
      neuralProbability: neural[index],
      searchScore: candidate.searchScore == null ? null : clamp(candidate.searchScore, 0, 1),
      score: weight && candidate.searchScore != null
        ? (1 - weight) * neural[index] + weight * candidate.searchScore
        : neural[index],
    })).sort((left, right) => right.score - left.score || right.neuralScore - left.neuralScore || 0);
  }

  function isSideVulnerable(vulnerability, side) {
    if (!vulnerability) return false;
    if (Array.isArray(vulnerability)) return Boolean(vulnerability[side % 2]);
    if (typeof vulnerability === "string") {
      const normalized = vulnerability.trim().toUpperCase();
      if (normalized === "BOTH" || normalized === "ALL") return true;
      return side % 2 === 0 ? normalized === "NS" : normalized === "EW";
    }
    return Boolean(side % 2 === 0 ? vulnerability.ns : vulnerability.ew);
  }

  function selectDistinctCandidates(ranked, limit, context) {
    if (!ranked?.length) return [];
    const completedCards = [];
    for (const trick of context.trickHistory || []) {
      for (const play of trick.cards || []) completedCards.push(play.card);
    }
    const knownGone = new Set([
      ...completedCards,
      ...(context.visibleHands?.[context.seat] || []),
    ]);
    const activeTrick = context.trick || [];
    const areEquivalent = (a, b) => {
      const suit = cardSuit(a.card);
      if (suit !== cardSuit(b.card)) return false;
      const r1 = Math.min(cardRank(a.card), cardRank(b.card));
      const r2 = Math.max(cardRank(a.card), cardRank(b.card));
      // Never merge across a card currently on the table in the active trick
      for (const play of activeTrick) {
        if (cardSuit(play.card) === suit) {
          const rt = cardRank(play.card);
          if (rt > r1 && rt < r2) return false;
        }
      }
      // Only merge BEN low-pip bucket (2..7) when non-DDS candidate limit is tight (< 13)
      if (limit < 13 && r2 <= 7 && Math.abs((Number(a.score) || 0) - (Number(b.score) || 0)) < 1e-6) {
        return true;
      }
      // Touching cards in hand with no unplayed/table card strictly between them
      for (let r = r1 + 1; r < r2; r += 1) {
        if (!knownGone.has(suit * 13 + (r - 2))) return false;
      }
      return true;
    };

    const chosen = [];
    for (const candidate of ranked) {
      if (chosen.length >= limit) break;
      if (chosen.some((existing) => areEquivalent(existing, candidate))) continue;
      chosen.push(candidate);
    }
    return chosen.length ? chosen : ranked.slice(0, limit);
  }

  function chooseSingleDummyDefenderCard(hand, trick, trump, seat, declarer, visibleDummy, playedSet, random) {
    const legal = legalCards(hand, trick);
    if (!legal.length) return hand[0];
    if (legal.length === 1) return legal[0];
    const sorted = [...legal].sort((left, right) => cardRank(left) - cardRank(right));

    // Leading to a fresh trick: cash a top winner if available, else lead from longest non-trump suit.
    if (!trick.length) {
      for (const card of [...sorted].reverse()) {
        const s = cardSuit(card);
        const r = cardRank(card);
        let isTop = true;
        for (let higher = r + 1; higher <= 14; higher += 1) {
          const hc = s * 13 + (higher - 2);
          if (!playedSet.has(hc) && !hand.includes(hc)) {
            isTop = false;
            break;
          }
        }
        if (isTop && r >= 12) return card;
      }
      const counts = [0, 0, 0, 0];
      for (const card of hand) counts[cardSuit(card)] += 1;
      let bestSuit = -1;
      let bestLen = 0;
      for (let s = 0; s < 4; s += 1) {
        if (s === trump && trump !== 4) continue;
        if (counts[s] > bestLen) {
          bestLen = counts[s];
          bestSuit = s;
        }
      }
      if (bestSuit < 0) bestSuit = cardSuit(sorted[0]);
      const suitCards = sorted.filter((c) => cardSuit(c) === bestSuit);
      if (!suitCards.length) return sorted[0];
      return suitCards.length >= 4 ? suitCards[Math.max(0, suitCards.length - 4)] : suitCards[0];
    }

    const leadSuit = cardSuit(trick[0].card);
    const following = cardSuit(sorted[0]) === leadSuit;
    const winner = trickWinner(trick, trump);
    const partnerWinning = winner % 2 === seat % 2;

    if (following) {
      if (partnerWinning) {
        if (trick.length === 2) {
          const curWinCard = trick.find((p) => p.seat === winner)?.card;
          if (curWinCard != null && cardSuit(curWinCard) === leadSuit && cardRank(curWinCard) <= 10) {
            const winning = sorted.filter((c) => trickWinner([...trick, { seat, card: c }], trump) === seat);
            if (winning.length) return winning[winning.length - 1];
          }
        }
        return sorted[0];
      }
      // Second hand: cover an honor lead with cheapest higher honor when holding <= 3 cards; otherwise 2nd hand low.
      if (trick.length === 1) {
        const leadRank = cardRank(trick[0].card);
        if (leadRank >= 11 && sorted.length <= 3) {
          const covers = sorted.filter((c) => cardRank(c) > leadRank && cardRank(c) >= 12);
          if (covers.length) return covers[0];
        }
        return sorted[0];
      }
      // 3rd or 4th hand: win as cheaply as possible if able, else play lowest.
      const winning = sorted.filter((c) => trickWinner([...trick, { seat, card: c }], trump) === seat);
      if (winning.length) return winning[0];
      return sorted[0];
    }

    // Void in lead suit: ruff cheaply if partner isn't winning and we can beat the trick.
    if (!partnerWinning && trump !== 4) {
      const winningTrumps = sorted.filter(
        (c) => cardSuit(c) === trump && trickWinner([...trick, { seat, card: c }], trump) === seat,
      );
      if (winningTrumps.length) return winningTrumps[0];
    }

    // Imperfect-information discard: defenders do NOT see declarer's hidden threats.
    // Prefer discarding idle low cards; when forced to break a guard across >= 2 guarded suits,
    // choose stochastically among guarded suits so pseudo-squeezes generate realistic errors.
    const nonTrump = sorted.filter((c) => cardSuit(c) !== trump);
    const pool = nonTrump.length ? nonTrump : sorted;
    const dummyCounts = [0, 0, 0, 0];
    if (Array.isArray(visibleDummy)) {
      for (const c of visibleDummy) dummyCounts[cardSuit(c)] += 1;
    }
    const suitGroups = [[], [], [], []];
    for (const c of pool) suitGroups[cardSuit(c)].push(c);

    const idleDiscards = [];
    const guardedDiscards = [];
    for (let s = 0; s < 4; s += 1) {
      const cards = suitGroups[s];
      if (!cards.length) continue;
      const topRank = cardRank(cards[cards.length - 1]);
      const hasGuard = (topRank >= 13 && cards.length <= 2)
        || (topRank >= 12 && cards.length <= 3)
        || (topRank >= 11 && cards.length <= 4 && dummyCounts[s] >= 2)
        || (dummyCounts[s] >= 3 && cards.length === dummyCounts[s]);
      if (hasGuard) {
        guardedDiscards.push(cards[0]);
      } else {
        idleDiscards.push(cards[0]);
      }
    }
    if (idleDiscards.length) {
      idleDiscards.sort((a, b) => cardRank(a) - cardRank(b));
      return idleDiscards[0];
    }
    if (guardedDiscards.length > 1) {
      return guardedDiscards[Math.floor(random() * guardedDiscards.length)];
    }
    return guardedDiscards[0] ?? pool[0];
  }

  function chooseDeclarerPressureCard(hand, trick, trump, seat, playedSet) {
    const legal = legalCards(hand, trick);
    if (!legal.length) return hand[0];
    if (legal.length === 1) return legal[0];
    const sorted = [...legal].sort((left, right) => cardRank(left) - cardRank(right));
    if (!trick.length) {
      // On lead: cash top winners first (long suits prioritized) to maximize discard pressure.
      let bestWinner = null;
      let bestScore = -1;
      const counts = [0, 0, 0, 0];
      for (const c of hand) counts[cardSuit(c)] += 1;
      for (const c of [...sorted].reverse()) {
        const s = cardSuit(c);
        const r = cardRank(c);
        let isTop = true;
        for (let higher = r + 1; higher <= 14; higher += 1) {
          const hc = s * 13 + (higher - 2);
          if (!playedSet.has(hc) && !hand.includes(hc)) {
            isTop = false;
            break;
          }
        }
        if (isTop) {
          const score = counts[s] * 10 + (s === trump ? 5 : 0) + r * 0.1;
          if (score > bestScore) {
            bestScore = score;
            bestWinner = c;
          }
        }
      }
      if (bestWinner != null) return bestWinner;
      return sorted[sorted.length - 1];
    }
    const leadSuit = cardSuit(trick[0].card);
    const isVoidInLead = !legal.some((c) => cardSuit(c) === leadSuit);
    const pickSafeDiscard = (pool) => {
      const nonTrumpPool = pool.filter((c) => cardSuit(c) !== trump);
      const candidates = nonTrumpPool.length ? nonTrumpPool : pool;
      if (candidates.length <= 1) return candidates[0] ?? pool[0];
      const bySuit = [[], [], [], []];
      for (const c of candidates) bySuit[cardSuit(c)].push(c);
      let bestCard = candidates[0];
      let bestPenalty = Infinity;
      for (let s = 0; s < 4; s += 1) {
        const cards = bySuit[s];
        if (!cards.length) continue;
        const low = cards[0];
        const highRank = cardRank(cards[cards.length - 1]);
        // Protect short honors / doubleton entries (e.g., Ax, Kx, Qxx) over idle losing suits.
        const guardPenalty = (highRank === 14 && cards.length <= 2) ? 40
          : (highRank >= 13 && cards.length <= 2) ? 30
            : (highRank >= 12 && cards.length <= 3) ? 18
              : 0;
        const penalty = guardPenalty + cardRank(low);
        if (penalty < bestPenalty) {
          bestPenalty = penalty;
          bestCard = low;
        }
      }
      return bestCard;
    };
    const winner = trickWinner(trick, trump);
    if (winner % 2 === seat % 2) return isVoidInLead ? pickSafeDiscard(sorted) : sorted[0];
    const winning = sorted.filter((c) => trickWinner([...trick, { seat, card: c }], trump) === seat);
    if (winning.length) return winning[0];
    if (isVoidInLead) return pickSafeDiscard(sorted);
    const nonTrump = sorted.filter((c) => cardSuit(c) !== trump);
    return nonTrump[0] ?? sorted[0];
  }

  function simulateImperfectWorld(context, world, candidate, random) {
    const hands = world.map((hand) => [...hand]);
    const trick = (context.trick || []).map((play) => ({ ...play }));
    const trump = context.contract.denomination;
    const declarer = context.declarer;
    const dummy = (declarer + 2) % 4;
    const playedSet = new Set(publicPlayedCards(context));
    let seat = context.seat;
    let declarerTricks = (context.trickHistory || []).filter((completed) => completed.winner % 2 === declarer % 2).length;

    const playCard = (s, c) => {
      const idx = hands[s].indexOf(c);
      if (idx < 0) throw new Error("Imperfect rollout card not in hand.");
      hands[s].splice(idx, 1);
      playedSet.add(c);
      trick.push({ seat: s, card: c });
      if (trick.length === 4) {
        const w = trickWinner(trick, trump);
        if (w % 2 === declarer % 2) declarerTricks += 1;
        seat = w;
        trick.length = 0;
      } else {
        seat = (seat + 1) % 4;
      }
    };

    playCard(seat, candidate);
    for (let steps = 0; hands.some((remaining) => remaining.length); steps += 1) {
      if (steps > 52) break;
      const isDef = seat % 2 !== declarer % 2;
      const card = isDef
        ? chooseSingleDummyDefenderCard(hands[seat], trick, trump, seat, declarer, hands[dummy], playedSet, random)
        : chooseDeclarerPressureCard(hands[seat], trick, trump, seat, playedSet);
      playCard(seat, card);
    }
    return declarerTricks;
  }

  function computeRunningWinnerPressure(context, candidateCard) {
    if ((context.trick || []).length !== 0) return 0;
    const hand = context.visibleHands?.[context.seat] || [];
    const partnerHand = context.visibleHands?.[(context.seat + 2) % 4] || [];
    if (!hand.length) return 0;
    const played = new Set(publicPlayedCards(context));
    const suit = cardSuit(candidateCard);
    const rank = cardRank(candidateCard);
    const ourSuit = new Set([
      ...hand.filter((c) => cardSuit(c) === suit),
      ...partnerHand.filter((c) => cardSuit(c) === suit),
    ]);
    // Check if candidateCard is currently the master card in its suit.
    for (let r = rank + 1; r <= 14; r += 1) {
      const hc = suit * 13 + (r - 2);
      if (!played.has(hc) && !hand.includes(hc)) return 0;
    }
    // Count consecutive cashable winners in this suit held in the on-lead hand.
    const mySuitRanks = hand.filter((c) => cardSuit(c) === suit).map(cardRank).sort((a, b) => b - a);
    let topWinners = 0;
    let cursor = 14;
    for (const myR of mySuitRanks) {
      let blocked = false;
      while (cursor > myR) {
        const hc = suit * 13 + (cursor - 2);
        if (!played.has(hc) && !ourSuit.has(hc)) {
          blocked = true;
          break;
        }
        cursor -= 1;
      }
      if (blocked) break;
      topWinners += 1;
      cursor = myR - 1;
    }
    if (topWinners < 1) return 0;
    const unseenInSuit = 13 - ourSuit.size - [...played].filter((c) => cardSuit(c) === suit).length;
    // Extra pressure when running a suit with >= 2 winners or forcing discards (mySuitLen > unseenInSuit / 2).
    const pressureTricks = Math.max(0, mySuitRanks.length - Math.floor(unseenInSuit / 2));
    return clamp(0.25 + topWinners * 0.18 + pressureTricks * 0.14, 0, 1);
  }

  function bitCount13(mask) {
    let n = 0;
    let m = mask;
    while (m) {
      m &= m - 1;
      n += 1;
    }
    return n;
  }

  function lowestBitIndex(mask) {
    let idx = 0;
    let m = mask;
    while (m && (m & 1) === 0) {
      m >>>= 1;
      idx += 1;
    }
    return idx;
  }

  function highestBitIndex(mask) {
    let idx = -1;
    let m = mask;
    while (m) {
      m >>>= 1;
      idx += 1;
    }
    return idx;
  }

  function distinctBitMoves(mask) {
    const moves = [];
    let prev = -2;
    for (let i = 0; i < 13; i += 1) {
      if (mask & (1 << i)) {
        if (i !== prev + 1) moves.push(i);
        prev = i;
      }
    }
    return moves;
  }

  // Pure-JS SuitC-Lite: exact single-dummy belief-state solver for an isolated suit.
  // Evaluates every distinct opening lead rank in `myRanks` against posterior `(lhoRanks, rhoRanks)` splits.
  function solveSingleSuitLite(myRanks, partnerRanks, beliefSplits, neededTricks = null) {
    const results = new Map();
    if (!myRanks.length || !partnerRanks.length || !beliefSplits.length) return results;

    const rankSet = new Set([...myRanks, ...partnerRanks]);
    for (const split of beliefSplits) {
      for (const r of split.lhoRanks) rankSet.add(r);
      for (const r of split.rhoRanks) rankSet.add(r);
    }
    const sortedRanks = [...rankSet].sort((a, b) => a - b);
    if (sortedRanks.length > 13) return results;
    const rankToBit = new Map(sortedRanks.map((r, idx) => [r, idx]));

    const toMask = (ranks) => {
      let m = 0;
      for (const r of ranks) m |= (1 << rankToBit.get(r));
      return m;
    };

    const myMask0 = toMask(myRanks);
    const partnerMask0 = toMask(partnerRanks);
    const combinedByKey = new Map();
    let totalW = 0;
    for (const split of beliefSplits) {
      const lm = toMask(split.lhoRanks);
      const rm = toMask(split.rhoRanks);
      const w = Number(split.weight) || 1;
      const key = (lm << 13) | rm;
      const prev = combinedByKey.get(key);
      if (prev) prev.weight += w;
      else combinedByKey.set(key, { lho: lm, rho: rm, weight: w });
      totalW += w;
    }
    if (totalW <= 0) return results;
    const initBelief = [...combinedByKey.values()].map((item) => ({ ...item, weight: item.weight / totalW }));
    const maxPossible = Math.max(myRanks.length, partnerRanks.length);
    const targetSuitTricks = neededTricks != null
      ? clamp(Math.round(neededTricks), 1, maxPossible)
      : Math.max(1, maxPossible - 1);

    // Pre-mark honor threshold in compressed space (rank >= 11 => Jack or higher).
    const honorBitMin = sortedRanks.findIndex((r) => r >= 11);
    const defSecondHand = (defMask, leadBit) => {
      if (!defMask) return -1;
      // Cover an honor lead with cheapest higher honor when holding <= 3 cards in suit.
      if (honorBitMin >= 0 && leadBit >= honorBitMin && bitCount13(defMask) <= 3) {
        const higher = defMask & (~((1 << (leadBit + 1)) - 1));
        if (higher) return lowestBitIndex(higher);
      }
      return lowestBitIndex(defMask);
    };
    const defFourthHand = (defMask, highBit) => {
      if (!defMask) return -1;
      const higher = defMask & (~((1 << (highBit + 1)) - 1));
      if (higher) return lowestBitIndex(higher);
      return lowestBitIndex(defMask);
    };

    let nodeBudget = 4500;
    const evalState = (myM, paM, leadSide, belief, wonSoFar) => {
      const myCnt = bitCount13(myM);
      const paCnt = bitCount13(paM);
      if (!myCnt && !paCnt) {
        const wSum = belief.reduce((s, b) => s + b.weight, 0);
        return { exp: wonSoFar * wSum, safe: wonSoFar >= targetSuitTricks ? wSum : 0 };
      }
      // Exact short-circuit: if defenders hold no cards in suit across this belief, we claim max(myCnt, paCnt) tricks.
      let allDefEmpty = true;
      for (let i = 0; i < belief.length; i += 1) {
        if (belief[i].lho || belief[i].rho) {
          allDefEmpty = false;
          break;
        }
      }
      if (allDefEmpty) {
        const totalWon = wonSoFar + Math.max(myCnt, paCnt);
        const wSum = belief.reduce((s, b) => s + b.weight, 0);
        return { exp: totalWon * wSum, safe: totalWon >= targetSuitTricks ? wSum : 0 };
      }
      if (nodeBudget <= 0) {
        // Fast conservative fallback if budget exhausted: top winners heuristic.
        let exp = 0;
        let safe = 0;
        for (const b of belief) {
          const allDef = b.lho | b.rho;
          const topDef = highestBitIndex(allDef);
          const ourTop = bitCount13((myM | paM) & (topDef >= 0 ? (~((1 << (topDef + 1)) - 1)) : 8191));
          const est = Math.min(Math.max(myCnt, paCnt), ourTop);
          exp += (wonSoFar + est) * b.weight;
          if (wonSoFar + est >= targetSuitTricks) safe += b.weight;
        }
        return { exp, safe };
      }
      nodeBudget -= 1;

      const activeM = leadSide === 0 ? myM : paM;
      const otherM = leadSide === 0 ? paM : myM;
      if (!activeM) {
        return evalState(myM, paM, 1 - leadSide, belief, wonSoFar);
      }
      const leadMoves = distinctBitMoves(activeM);
      let best = null;
      for (const leadBit of leadMoves) {
        const val = evalAfterLead(myM, paM, leadSide, leadBit, belief, wonSoFar);
        const util = val.safe * 0.55 + val.exp * 0.45;
        if (!best || util > best.util) best = { ...val, util };
      }
      return { exp: best.exp, safe: best.safe };
    };

    const evalAfterLead = (myM, paM, leadSide, leadBit, belief, wonSoFar) => {
      const nextMyAfterLead = leadSide === 0 ? (myM & ~(1 << leadBit)) : myM;
      const nextPaAfterLead = leadSide === 1 ? (paM & ~(1 << leadBit)) : paM;
      // Group belief by LHO's observed play (LHO is next seat after leadSide).
      const byLho = new Map();
      for (const b of belief) {
        const lhoM = leadSide === 0 ? b.lho : b.rho;
        const lCard = defSecondHand(lhoM, leadBit);
        const list = byLho.get(lCard);
        if (list) list.push(b);
        else byLho.set(lCard, [b]);
      }

      const partnerM = leadSide === 0 ? nextPaAfterLead : nextMyAfterLead;
      const partnerMoves = partnerM ? distinctBitMoves(partnerM) : [-1];

      let totalExp = 0;
      let totalSafe = 0;
      for (const [lCard, lhoGroup] of byLho.entries()) {
        let bestPartner = null;
        for (const pBit of partnerMoves) {
          const nextMy = leadSide === 0 ? nextMyAfterLead : (pBit >= 0 ? (nextMyAfterLead & ~(1 << pBit)) : nextMyAfterLead);
          const nextPa = leadSide === 1 ? nextPaAfterLead : (pBit >= 0 ? (nextPaAfterLead & ~(1 << pBit)) : nextPaAfterLead);
          const byRho = new Map();
          for (const b of lhoGroup) {
            const nextLho = leadSide === 0 ? (lCard >= 0 ? (b.lho & ~(1 << lCard)) : b.lho) : b.lho;
            const nextRhoBase = leadSide === 1 ? (lCard >= 0 ? (b.rho & ~(1 << lCard)) : b.rho) : b.rho;
            const rhoCur = leadSide === 0 ? b.rho : b.lho;
            const highSoFar = Math.max(leadBit, lCard, pBit);
            const rCard = defFourthHand(rhoCur, highSoFar);
            const finalLho = leadSide === 0 ? nextLho : (rCard >= 0 ? (b.lho & ~(1 << rCard)) : b.lho);
            const finalRho = leadSide === 0 ? (rCard >= 0 ? (b.rho & ~(1 << rCard)) : b.rho) : nextRhoBase;

            const ourBest = Math.max(leadBit, pBit);
            const defBest = Math.max(lCard, rCard);
            const won = ourBest > defBest ? 1 : 0;
            const nextSide = won
              ? (pBit > leadBit ? 1 - leadSide : leadSide)
              : (bitCount13(nextMy) >= bitCount13(nextPa) ? 0 : 1);
            const key = `${rCard}:${won}:${nextSide}`;
            let bucket = byRho.get(key);
            if (!bucket) {
              bucket = { won, nextSide, map: new Map() };
              byRho.set(key, bucket);
            }
            const stateKey = (finalLho << 13) | finalRho;
            const prevEntry = bucket.map.get(stateKey);
            if (prevEntry) prevEntry.weight += b.weight;
            else bucket.map.set(stateKey, { lho: finalLho, rho: finalRho, weight: b.weight });
          }
          let pExp = 0;
          let pSafe = 0;
          for (const bucket of byRho.values()) {
            const sub = evalState(nextMy, nextPa, bucket.nextSide, [...bucket.map.values()], wonSoFar + bucket.won);
            pExp += sub.exp;
            pSafe += sub.safe;
          }
          const pUtil = pSafe * 0.55 + pExp * 0.45;
          if (!bestPartner || pUtil > bestPartner.util) {
            bestPartner = { exp: pExp, safe: pSafe, util: pUtil };
          }
        }
        totalExp += bestPartner.exp;
        totalSafe += bestPartner.safe;
      }
      return { exp: totalExp, safe: totalSafe };
    };

    const openingBits = distinctBitMoves(myMask0);
    for (const bit of openingBits) {
      nodeBudget = 4000;
      const val = evalAfterLead(myMask0, partnerMask0, 0, bit, initBelief, 0);
      const entry = { expTricks: val.exp, safetyProb: val.safe };
      for (let b = bit; b < 13 && (myMask0 & (1 << b)); b += 1) {
        results.set(sortedRanks[b], entry);
      }
    }
    return results;
  }

  function observationHonorBucket(card, leadSuit) {
    if (cardSuit(card) !== leadSuit) return `V${cardSuit(card)}`;
    const r = cardRank(card);
    return r >= 10 ? `H${r}` : "L";
  }

  async function evaluateTwoPlyLookahead({
    context,
    samples,
    contenders,
    dds,
    deadline,
    target,
    actorDeclarerSide,
    declarerVul,
    past,
    futureTricks,
    random,
  }) {
    const out = new Map();
    if (!dds || contenders.length < 2 || futureTricks < 3) {
      return { results: out, ddsSolves: 0 };
    }
    const trump = context.contract.denomination;
    const ddsTrump = DENOMINATION_TO_DDS[trump];
    const declarer = context.declarer;
    const dummy = (declarer + 2) % 4;
    const basePlayed = publicPlayedCards(context);
    const maxWorlds = Math.min(
      samples.length,
      samples[0]?.exact ? (futureTricks <= 5 ? 24 : 12) : (actorDeclarerSide ? 10 : 8),
    );
    const worldPool = samples.length <= maxWorlds
      ? samples
      : Array.from({ length: maxWorlds }, (_, i) => samples[Math.floor((i * samples.length) / maxWorlds)]);
    let solves = 0;

    for (const contender of contenders) {
      if (performance.now() >= deadline) break;
      const groups = new Map();
      let completedWorlds = 0;
      const cSuit = cardSuit(contender.card);
      const currentTrickLen = (context.trick || []).length;
      const partnerPlaysInTrick = currentTrickLen <= 1;
      const trickLeadSuit = currentTrickLen === 0 ? cSuit : cardSuit(context.trick[0].card);
      const partnerSeat = (context.seat + 2) % 4;
      const partnerHand = actorDeclarerSide ? (context.visibleHands?.[partnerSeat] || []) : [];
      const partnerInSuit = (actorDeclarerSide && partnerPlaysInTrick)
        ? partnerHand.filter((card) => cardSuit(card) === trickLeadSuit)
        : [];
      // When partner is void in the led suit, all cards in partnerHand are legal discards (critical for squeezes/unblocking).
      const partnerLegalInTrick = (actorDeclarerSide && partnerPlaysInTrick)
        ? (partnerInSuit.length > 0 ? partnerInSuit : partnerHand)
        : [];
      const partnerDistinctCount = partnerLegalInTrick.length > 1
        ? selectDistinctCandidates(
            partnerLegalInTrick.map((card) => ({ card, score: 0.5 })),
            13,
            { ...context, seat: partnerSeat },
          ).length
        : 0;
      const stopAtPartner = actorDeclarerSide && partnerPlaysInTrick && partnerDistinctCount >= 2;

      for (const sample of worldPool) {
        if (performance.now() >= deadline) break;
        const hands = sample.world.map((h) => [...h]);
        const trick = (context.trick || []).map((p) => ({ ...p }));
        const playedSet = new Set(basePlayed);
        let seat = context.seat;

        const playCard = (s, card) => {
          const idx = hands[s].indexOf(card);
          if (idx < 0) return false;
          hands[s].splice(idx, 1);
          playedSet.add(card);
          trick.push({ seat: s, card });
          return true;
        };

        if (!playCard(seat, contender.card)) continue;
        const leadSuit = cardSuit(trick[0].card);
        seat = (seat + 1) % 4;

        let obsParts = [];
        if (stopAtPartner) {
          // Advance only LHO's response, then solve partner's 3rd-hand choice per LHO observation!
          const lhoCard = chooseSingleDummyDefenderCard(
            hands[seat], trick, trump, seat, declarer, hands[dummy], playedSet, random,
          );
          if (!playCard(seat, lhoCard)) continue;
          obsParts.push(observationHonorBucket(lhoCard, leadSuit));
          try {
            const pbn = dds.toPbn(hands);
            const scores = await dds.solvePlays({
              pbn,
              trump: ddsTrump,
              first: trick[0].seat,
              trick,
            }, ddsTimeBudget(deadline));
            solves += 1;
            completedWorlds += 1;
            const obsKey = `P:${obsParts.join("|")}`;
            let group = groups.get(obsKey);
            if (!group) {
              group = { decisionMode: "actor", scoresForDeclarer: true, items: [] };
              groups.set(obsKey, group);
            }
            group.items.push({
              weight: sample.weight ?? 1,
              pastBase: past,
              futureBase: futureTricks,
              scores,
            });
          } catch {
            // Skip failed solve cleanly without poisoning 1-ply results.
          }
          continue;
        }

        // Complete the rest of the current trick and evaluate Trick + 1 per full-trick public observation.
        let valid = true;
        while (trick.length < 4) {
          const isDef = seat % 2 !== declarer % 2;
          const card = isDef
            ? chooseSingleDummyDefenderCard(hands[seat], trick, trump, seat, declarer, hands[dummy], playedSet, random)
            : chooseDeclarerPressureCard(hands[seat], trick, trump, seat, playedSet);
          if (!playCard(seat, card)) {
            valid = false;
            break;
          }
          if (actorDeclarerSide ? isDef : true) {
            obsParts.push(`${seat}:${observationHonorBucket(card, leadSuit)}`);
          }
          seat = (seat + 1) % 4;
        }
        if (!valid) continue;

        const winner = trickWinner(trick, trump);
        const nextPast = past + (winner % 2 === declarer % 2 ? 1 : 0);
        const nextFuture = futureTricks - 1;
        const declarerLeadsNext = winner % 2 === declarer % 2;
        const decisionMode = actorDeclarerSide
          ? (declarerLeadsNext ? "actor" : "opponent")
          : (winner === context.seat ? "actor" : (winner === partnerSeat ? "partner" : "opponent"));

        try {
          const pbn = dds.toPbn(hands);
          const scores = await dds.solvePlays({
            pbn,
            trump: ddsTrump,
            first: winner,
            trick: [],
          }, ddsTimeBudget(deadline));
          solves += 1;
          completedWorlds += 1;
          const obsKey = `${actorDeclarerSide ? "T" : "D"}:${winner}:${obsParts.join("|")}`;
          let group = groups.get(obsKey);
          if (!group) {
            group = { decisionMode, scoresForDeclarer: declarerLeadsNext, items: [] };
            groups.set(obsKey, group);
          }
          group.items.push({
            weight: sample.weight ?? 1,
            pastBase: nextPast,
            futureBase: nextFuture,
            scores,
          });
        } catch {
          // Ignore transient DDS errors in lookahead.
        }
      }

      if (completedWorlds < Math.min(2, worldPool.length)) continue;

      let totalW = 0;
      let weightedScore = 0;
      let weightedGoal = 0;
      let weightedTricks = 0;

      for (const group of groups.values()) {
        const groupW = group.items.reduce((s, it) => s + it.weight, 0);
        if (groupW <= 0) continue;
        totalW += groupW;

        if (group.decisionMode !== "actor") {
          // Opponent or hidden partner on lead: side on lead takes their best DD trick count per world.
          for (const it of group.items) {
            const vals = Object.values(it.scores);
            if (!vals.length) continue;
            const maxLeadSide = Math.max(...vals);
            const total = group.scoresForDeclarer
              ? (it.pastBase + maxLeadSide)
              : (it.pastBase + (it.futureBase - maxLeadSide));
            const rawDeclScore = scoreContract(context.contract, total, context.doubled || 0, declarerVul);
            const actorSc = actorDeclarerSide ? rawDeclScore : -rawDeclScore;
            const actorGoal = actorDeclarerSide ? (total >= target ? 1 : 0) : (total < target ? 1 : 0);
            const actorTrk = actorDeclarerSide ? total : (13 - total);
            weightedScore += actorSc * it.weight;
            weightedGoal += actorGoal * it.weight;
            weightedTricks += actorTrk * it.weight;
          }
          continue;
        }

        // Information-set decision: actor (declarer side or our defender on lead) must commit to ONE card across all worlds in `group`.
        const commonCards = Object.keys(group.items[0].scores).map(Number);
        let bestCardEval = null;
        for (const card of commonCards) {
          let sumScore = 0;
          let sumGoal = 0;
          let sumTricks = 0;
          let wAcc = 0;
          for (const it of group.items) {
            const sideScore = it.scores[card];
            if (sideScore == null) continue;
            const total = group.scoresForDeclarer
              ? (it.pastBase + sideScore)
              : (it.pastBase + (it.futureBase - sideScore));
            const rawDeclScore = scoreContract(context.contract, total, context.doubled || 0, declarerVul);
            const actorSc = actorDeclarerSide ? rawDeclScore : -rawDeclScore;
            const actorGoal = actorDeclarerSide ? (total >= target ? 1 : 0) : (total < target ? 1 : 0);
            const actorTrk = actorDeclarerSide ? total : (13 - total);
            sumScore += actorSc * it.weight;
            sumGoal += actorGoal * it.weight;
            sumTricks += actorTrk * it.weight;
            wAcc += it.weight;
          }
          if (wAcc <= 0) continue;
          const util = (sumScore / wAcc) + (sumGoal / wAcc) * 180 + (sumTricks / wAcc) * 20;
          if (!bestCardEval || util > bestCardEval.util) {
            bestCardEval = { sumScore, sumGoal, sumTricks, util };
          }
        }
        if (bestCardEval) {
          weightedScore += bestCardEval.sumScore;
          weightedGoal += bestCardEval.sumGoal;
          weightedTricks += bestCardEval.sumTricks;
        }
      }

      if (totalW > 0) {
        out.set(contender.card, {
          actorScore: weightedScore / totalW,
          goalProbability: weightedGoal / totalW,
          actorTricks: weightedTricks / totalW,
          worlds: completedWorlds,
        });
      }
    }

    return { results: out, ddsSolves: solves };
  }

  // -------------------------------------------------------------------------
  // Alpha-Mu Pareto-Front Single-Dummy Play Search (ported from ed2k/bid sds.py)
  // Prevents strategy fusion at interior Max nodes using Pareto-pruned outcome
  // fronts (union at Max nodes, component-wise minMerge at Min nodes).
  // -------------------------------------------------------------------------

  function canonicalLegalCards(hand, trick) {
    const cards = legalCards(hand, trick);
    if (cards.length <= 1) return cards;
    const ordered = [...cards].sort((a, b) => {
      const sa = cardSuit(a);
      const sb = cardSuit(b);
      if (sa !== sb) return sa - sb;
      return cardRank(b) - cardRank(a);
    });
    const out = [];
    let prevSuit = -1;
    let prevRank = -1;
    for (const c of ordered) {
      const s = cardSuit(c);
      const r = cardRank(c);
      if (s === prevSuit && prevRank === r + 1) {
        prevRank = r;
        continue;
      }
      out.push(c);
      prevSuit = s;
      prevRank = r;
    }
    return out;
  }

  function vectorWeightedMean(vec, weights) {
    if (!vec || !vec.length) return 0;
    if (!weights || weights.length !== vec.length) {
      let s = 0;
      for (let i = 0; i < vec.length; i += 1) s += vec[i];
      return s / vec.length;
    }
    let s = 0;
    let wSum = 0;
    for (let i = 0; i < vec.length; i += 1) {
      const w = weights[i] ?? 1;
      s += vec[i] * w;
      wSum += w;
    }
    return wSum > 0 ? s / wSum : 0;
  }

  function paretoPruneFront(vectors, cap = 24, weights = null) {
    if (!vectors || !vectors.length) return [];
    const seen = new Set();
    const unique = [];
    for (const v of vectors) {
      const key = v.join(",");
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(v);
      }
    }
    if (unique.length <= 1) return unique;
    const scored = unique.map((v) => ({ v, m: vectorWeightedMean(v, weights) }));
    scored.sort((a, b) => {
      if (b.m !== a.m) return b.m - a.m;
      for (let i = 0; i < a.v.length; i += 1) {
        if (b.v[i] !== a.v[i]) return b.v[i] - a.v[i];
      }
      return 0;
    });
    const kept = [];
    for (const { v } of scored) {
      let dominated = false;
      for (let k = 0; k < kept.length; k += 1) {
        const dom = kept[k];
        let allGe = true;
        for (let i = 0; i < v.length; i += 1) {
          if (dom[i] < v[i]) {
            allGe = false;
            break;
          }
        }
        if (allGe) {
          dominated = true;
          break;
        }
      }
      if (!dominated) {
        kept.push(v);
        if (cap && kept.length >= cap) break;
      }
    }
    return kept;
  }

  function unionFronts(fronts, cap = 24, weights = null) {
    const pool = [];
    for (const f of fronts) {
      for (const v of f) pool.push(v);
    }
    return paretoPruneFront(pool, cap, weights);
  }

  function minMergeFronts(branchFronts, numWorlds, cap = 24, weights = null) {
    if (!branchFronts || !branchFronts.length) {
      return [new Array(numWorlds).fill(0)];
    }
    let acc = null;
    for (const [subIdx, front] of branchFronts) {
      const lifted = [];
      for (const vec of front) {
        const row = new Array(numWorlds).fill(null);
        for (let k = 0; k < subIdx.length; k += 1) {
          row[subIdx[k]] = vec[k];
        }
        lifted.push(row);
      }
      if (!lifted.length) continue;
      if (!acc) {
        acc = lifted;
        continue;
      }
      const combined = [];
      const seen = new Set();
      for (const a of acc) {
        for (const b of lifted) {
          const merged = new Array(numWorlds);
          for (let j = 0; j < numWorlds; j += 1) {
            const aj = a[j];
            const bj = b[j];
            if (aj != null && bj != null) merged[j] = aj < bj ? aj : bj;
            else if (aj != null) merged[j] = aj;
            else merged[j] = bj;
          }
          const key = merged.map((x) => (x == null ? "_" : x)).join(",");
          if (!seen.has(key)) {
            seen.add(key);
            combined.push(merged);
          }
        }
      }
      combined.sort((a, b) => {
        let sa = 0;
        let sb = 0;
        for (let j = 0; j < numWorlds; j += 1) {
          const w = weights ? (weights[j] ?? 1) : 1;
          if (a[j] != null) sa += a[j] * w;
          if (b[j] != null) sb += b[j] * w;
        }
        return sb - sa;
      });
      const pruned = [];
      for (const cand of combined) {
        let dominated = false;
        for (let k = 0; k < pruned.length; k += 1) {
          const dom = pruned[k];
          let allGe = true;
          for (let j = 0; j < numWorlds; j += 1) {
            const d = dom[j];
            const c = cand[j];
            if (d === c) continue;
            if (d == null || c == null || d < c) {
              allGe = false;
              break;
            }
          }
          if (allGe) {
            dominated = true;
            break;
          }
        }
        if (!dominated) {
          pruned.push(cand);
          if (cap && pruned.length >= cap) break;
        }
      }
      acc = pruned;
    }
    if (!acc || !acc.length) return [new Array(numWorlds).fill(0)];
    const finalVecs = acc.map((r) => r.map((x) => (x == null ? 0 : x)));
    return paretoPruneFront(finalVecs, cap, weights);
  }

  function bestFrontVector(front, weights = null, target = null) {
    if (!front || !front.length) return null;
    let best = front[0];
    let bestKey = -Infinity;
    let bestMean = -Infinity;
    for (const vec of front) {
      const m = vectorWeightedMean(vec, weights);
      let pMake = 0;
      if (target != null) {
        let wSum = 0;
        let hit = 0;
        for (let i = 0; i < vec.length; i += 1) {
          const w = weights ? (weights[i] ?? 1) : 1;
          wSum += w;
          if (vec[i] >= target) hit += w;
        }
        pMake = wSum > 0 ? hit / wSum : 0;
      }
      const key = target != null ? (pMake * 1.5 + m * 0.35) : m;
      if (key > bestKey + 1e-9 || (Math.abs(key - bestKey) <= 1e-9 && m > bestMean)) {
        best = vec;
        bestKey = key;
        bestMean = m;
      }
    }
    return best;
  }

  async function solveAlphaMu({
    context,
    samples,
    contenders,
    dds,
    deadline,
    target,
    declarerVul,
    past,
    futureTricks,
    maxPly = 2,
    frontCap = 24,
    maxLeafSolves = 96,
  }) {
    const out = new Map();
    if (!dds || !contenders || contenders.length < 2 || !samples || samples.length < 2) {
      return { results: out, ddsSolves: 0, worldsUsed: 0 };
    }
    const trump = context.contract.denomination;
    const ddsTrump = DENOMINATION_TO_DDS[trump];
    const declarer = context.declarer;
    const maxSideSet = new Set([declarer, (declarer + 2) % 4]);
    const doubled = context.doubled || 0;

    // Select up to 6 representative worlds (highest-weight first, or evenly strided if uniform)
    const maxW = Math.min(samples.length, 6);
    const hasVariedWeights = samples.some((s) => Math.abs((s.weight ?? 1) - (samples[0].weight ?? 1)) > 1e-6);
    const selectedSamples = hasVariedWeights
      ? [...samples].sort((a, b) => (b.weight ?? 1) - (a.weight ?? 1)).slice(0, maxW)
      : Array.from({ length: maxW }, (_, i) => samples[Math.floor((i * samples.length) / maxW)]);
    const rawWeights = selectedSamples.map((s) => Math.max(1e-6, s.weight ?? 1));
    const weightTotal = rawWeights.reduce((a, b) => a + b, 0) || 1;
    const normWeights = rawWeights.map((w) => w / weightTotal);

    const ddLeafCache = new Map();
    let leafSolves = 0;
    let aborted = false;

    const removeCard = (arr, card) => {
      const idx = arr.indexOf(card);
      if (idx < 0) return arr.slice();
      const copy = arr.slice();
      copy.splice(idx, 1);
      return copy;
    };

    const applyMove = (st, worlds, card) => {
      const seat = st.toPlay;
      const trick = [...st.trick, { seat, card }];
      const maxHands = {
        [declarer]: seat === declarer ? removeCard(st.maxHands[declarer], card) : st.maxHands[declarer],
        [(declarer + 2) % 4]: seat === ((declarer + 2) % 4)
          ? removeCard(st.maxHands[(declarer + 2) % 4], card)
          : st.maxHands[(declarer + 2) % 4],
      };
      const newWorlds = worlds.map((w) => {
        const nw = [w[0], w[1], w[2], w[3]];
        nw[seat] = removeCard(w[seat], card);
        return nw;
      });
      if (trick.length === 4) {
        const winner = trickWinner(trick, trump);
        return {
          st: {
            toPlay: winner,
            leader: winner,
            trick: [],
            tmax: st.tmax + (maxSideSet.has(winner) ? 1 : 0),
            remTricks: st.remTricks - 1,
            maxHands,
          },
          worlds: newWorlds,
        };
      }
      return {
        st: {
          toPlay: (seat + 1) % 4,
          leader: st.leader,
          trick,
          tmax: st.tmax,
          remTricks: st.remTricks,
          maxHands,
        },
        worlds: newWorlds,
      };
    };

    const evalLeaf = async (st, worlds) => {
      if (st.remTricks <= 0 || !worlds.length) {
        return [new Array(worlds.length).fill(st.tmax)];
      }
      const vec = new Array(worlds.length);
      const leaderIsMax = maxSideSet.has(st.leader);
      for (let i = 0; i < worlds.length; i += 1) {
        if (performance.now() >= deadline) {
          aborted = true;
          return null;
        }
        const pbn = dds.toPbn(worlds[i]);
        const cacheKey = `${st.leader}|${pbn}`;
        let bestSideTricks = ddLeafCache.get(cacheKey);
        if (bestSideTricks == null) {
          if (leafSolves >= maxLeafSolves) {
            aborted = true;
            return null;
          }
          try {
            const scores = await dds.solvePlays({
              pbn,
              trump: ddsTrump,
              first: st.leader,
              trick: [],
            }, ddsTimeBudget(deadline));
            leafSolves += 1;
            const vals = Object.values(scores || {});
            bestSideTricks = vals.length ? Math.max(...vals) : 0;
            ddLeafCache.set(cacheKey, bestSideTricks);
          } catch {
            aborted = true;
            return null;
          }
        }
        const declRem = leaderIsMax ? bestSideTricks : (st.remTricks - bestSideTricks);
        vec[i] = st.tmax + declRem;
      }
      return [vec];
    };

    const searchFront = async (st, worlds, mRemaining, subWeights) => {
      if (aborted || performance.now() >= deadline) {
        aborted = true;
        return null;
      }
      if (st.remTricks <= 0) {
        return [new Array(worlds.length).fill(st.tmax)];
      }
      if (!st.trick.length && mRemaining <= 0) {
        return evalLeaf(st, worlds);
      }
      if (maxSideSet.has(st.toPlay)) {
        const moves = canonicalLegalCards(st.maxHands[st.toPlay], st.trick);
        if (!moves.length) return evalLeaf(st, worlds);
        const childFronts = [];
        for (const c of moves) {
          const next = applyMove(st, worlds, c);
          const cf = await searchFront(next.st, next.worlds, mRemaining - 1, subWeights);
          if (!cf) return null;
          childFronts.push(cf);
        }
        return unionFronts(childFronts, frontCap, subWeights);
      }
      // MIN node: collect canonical legal cards across worlds and minMerge per legal world subset
      const seat = st.toPlay;
      const unionMoves = [];
      const seenMoves = new Set();
      const legalPerWorld = worlds.map((w) => {
        const leg = canonicalLegalCards(w[seat], st.trick);
        for (const c of leg) {
          if (!seenMoves.has(c)) {
            seenMoves.add(c);
            unionMoves.push(c);
          }
        }
        return new Set(legalCards(w[seat], st.trick));
      });
      const branchFronts = [];
      for (const c of unionMoves) {
        const subIdx = [];
        const subWorlds = [];
        const childWeights = [];
        for (let j = 0; j < worlds.length; j += 1) {
          if (legalPerWorld[j].has(c)) {
            subIdx.push(j);
            subWorlds.push(worlds[j]);
            childWeights.push(subWeights[j]);
          }
        }
        if (!subWorlds.length) continue;
        const next = applyMove(st, subWorlds, c);
        const cf = await searchFront(next.st, next.worlds, mRemaining, childWeights);
        if (!cf) return null;
        branchFronts.push([subIdx, cf]);
      }
      return minMergeFronts(branchFronts, worlds.length, frontCap, subWeights);
    };

    const rootWorlds = selectedSamples.map((s) => s.world.map((h) => [...h]));
    const rootState = {
      toPlay: context.seat,
      leader: context.seat,
      trick: [],
      tmax: past,
      remTricks: futureTricks,
      maxHands: {
        [declarer]: [...rootWorlds[0][declarer]],
        [(declarer + 2) % 4]: [...rootWorlds[0][(declarer + 2) % 4]],
      },
    };

    for (const contender of contenders) {
      if (aborted || performance.now() >= deadline || leafSolves >= maxLeafSolves) break;
      const next = applyMove(rootState, rootWorlds, contender.card);
      const front = await searchFront(next.st, next.worlds, Math.max(0, maxPly - 1), normWeights);
      if (!front || aborted) break;
      const bestVec = bestFrontVector(front, normWeights, target);
      if (!bestVec) continue;
      let meanTricks = 0;
      let makeProb = 0;
      let meanScore = 0;
      for (let i = 0; i < bestVec.length; i += 1) {
        const w = normWeights[i];
        const tr = bestVec[i];
        meanTricks += tr * w;
        if (tr >= target) makeProb += w;
        meanScore += scoreContract(context.contract, tr, doubled, declarerVul) * w;
      }
      out.set(contender.card, {
        meanTricks,
        makeProb,
        actorScore: meanScore,
        vector: bestVec,
        frontSize: front.length,
      });
    }

    return { results: out, ddsSolves: leafSolves, worldsUsed: rootWorlds.length };
  }

  async function evaluatePlay(request, dds, deadline, suitc = null) {
    const { context, options } = request;
    const started = performance.now();
    const random = mulberry32(request.seed ?? hashString(JSON.stringify(context)));
    const target = context.contract.level + 6;
    const actorDeclarerSide = context.seat % 2 === context.declarer % 2;
    const declarerVul = isSideVulnerable(context.vulnerability, context.declarer);
    const futureTricks = 13 - (context.trickHistory || []).length;
    const past = (context.trickHistory || []).filter((trick) => trick.winner % 2 === context.declarer % 2).length;
    const totalBudget = Math.max(50, deadline - started);

    // Adaptive sample count: deepen sampling on Trick-1 opening leads (up to 44 worlds), slams, and early 3NT+ declarer contracts.
    const playedCardsCount = (context.trickHistory?.length ?? 0) * 4 + (context.trick?.length ?? 0);
    const isOpeningLead = playedCardsCount === 0;
    const baseSamples = clamp(Math.round(options.samples || 20), 1, 44);
    const openingLeadBoostApplied = isOpeningLead && totalBudget >= 700 && baseSamples < 44;
    const slamBoostApplied = !openingLeadBoostApplied && (context.contract?.level ?? 0) >= 6 && totalBudget >= 800 && baseSamples < 28;
    const earlyNtBoostApplied = !openingLeadBoostApplied
      && !slamBoostApplied
      && actorDeclarerSide
      && playedCardsCount < 16
      && (context.contract?.level ?? 0) >= 3
      && context.contract?.denomination === 4
      && totalBudget >= 700
      && baseSamples < 24;
    const highLevelBoost = openingLeadBoostApplied
      ? Math.min(44, Math.max(baseSamples, 44))
      : slamBoostApplied
        ? Math.min(32, Math.max(baseSamples, 28))
        : (earlyNtBoostApplied ? Math.min(32, Math.max(baseSamples, 24)) : baseSamples);
    const sampleOpts = { ...options, samples: highLevelBoost };
    const samples = sampleWorlds({ ...context, phase: "play" }, sampleOpts, random);
    let secondWaveApplied = false;

    // Zero-cost full non-equivalent candidate evaluation when DDS is active:
    // a single solvePlays() call scores every legal card, so never truncate ducks/unblocks at 6.
    const candidateLimit = (options.dds && dds)
      ? 13
      : clamp(options.candidateCount || 6, 1, 12);
    const candidates = selectDistinctCandidates(request.candidates, candidateLimit, context);

    const values = candidates.map(() => ({
      dds: [], ddsW: [], pimc: [], pimcW: [],
      ddsMake: [], pimcMake: [], ddsScore: [], pimcScore: [],
    }));
    const playWorldRows = [];
    let ddsSolves = 0;
    let pimcPlayouts = 0;
    let errors = 0;
    let lastError = null;

    const weightedMean = (arr, weights) => {
      if (!arr.length) return null;
      let sum = 0;
      let wSum = 0;
      for (let i = 0; i < arr.length; i += 1) {
        const w = weights[i] ?? 1;
        sum += arr[i] * w;
        wSum += w;
      }
      return wSum > 0 ? sum / wSum : mean(arr);
    };

    // Reserve budget tail for 2-ply observation lookahead on close declarer and non-opening-lead defense decisions.
    const wantTwoPly = futureTricks >= 3
      && candidates.length >= 2
      && (
        (actorDeclarerSide && totalBudget >= 400)
        || (!actorDeclarerSide && !isOpeningLead && totalBudget >= 450)
      );
    const primaryDeadline = wantTwoPly
      ? started + totalBudget * (actorDeclarerSide ? 0.65 : 0.68)
      : deadline;

    const solveWorldList = async (worldList, solveDeadline) => {
      for (const sample of worldList) {
        if (performance.now() >= solveDeadline) break;
        const world = sample.world;
        const weight = sample.weight ?? 1;
        let worldSolvedByDds = false;
        if (options.dds && dds) {
          try {
            const pbn = dds.toPbn(world);
            const scores = await dds.solvePlays({
              pbn,
              trump: DENOMINATION_TO_DDS[context.contract.denomination],
              first: context.trick?.[0]?.seat ?? context.seat,
              trick: context.trick || [],
            }, ddsTimeBudget(solveDeadline));
            ddsSolves += 1;
            worldSolvedByDds = true;
            const rowScores = new Array(candidates.length).fill(null);
            candidates.forEach((candidate, index) => {
              const sideScore = scores[candidate.card];
              if (sideScore == null) return;
              const declarerFuture = actorDeclarerSide ? sideScore : futureTricks - sideScore;
              const total = past + declarerFuture;
              const worldScore = scoreContract(context.contract, total, context.doubled || 0, declarerVul) * (actorDeclarerSide ? 1 : -1);
              values[index].dds.push(total);
              values[index].ddsW.push(weight);
              values[index].ddsMake.push(total >= target ? 1 : 0);
              values[index].ddsScore.push(worldScore);
              rowScores[index] = worldScore;
            });
            if (rowScores.some((s) => s != null)) {
              playWorldRows.push({ weight, scores: rowScores });
            }
          } catch (error) {
            errors += 1;
            lastError = error;
            dds = null;
          }
        }
        if (options.pimc && !worldSolvedByDds) {
          for (let index = 0; index < candidates.length; index += 1) {
            if (performance.now() >= solveDeadline) break;
            const playouts = clamp(Math.round(options.playouts || 1), 1, 4);
            for (let playout = 0; playout < playouts; playout += 1) {
              const total = simulateWorld(context, world, candidates[index].card, random);
              const worldScore = scoreContract(context.contract, total, context.doubled || 0, declarerVul) * (actorDeclarerSide ? 1 : -1);
              values[index].pimc.push(total);
              values[index].pimcW.push(weight);
              values[index].pimcMake.push(total >= target ? 1 : 0);
              values[index].pimcScore.push(worldScore);
              pimcPlayouts += 1;
            }
          }
        }
      }
    };

    await solveWorldList(samples, primaryDeadline);

    const summarizeCandidates = () => {
      const pimcWeight = options.dds && options.pimc ? clamp(Number(options.pimcWeight ?? 0.25), 0, 1) : 1;
      return candidates.map((candidate, index) => {
        const value = values[index];
        const ddsTricks = weightedMean(value.dds, value.ddsW);
        const pimcTricks = weightedMean(value.pimc, value.pimcW);
        const tricks = ddsTricks == null ? pimcTricks : pimcTricks == null ? ddsTricks : ddsTricks * (1 - pimcWeight) + pimcTricks * pimcWeight;
        const ddsScore = weightedMean(value.ddsScore, value.ddsW);
        const pimcScore = weightedMean(value.pimcScore, value.pimcW);
        const actorScore = ddsScore == null ? pimcScore : pimcScore == null ? ddsScore : ddsScore * (1 - pimcWeight) + pimcScore * pimcWeight;
        const ddsMake = weightedMean(value.ddsMake, value.ddsW);
        const pimcMake = weightedMean(value.pimcMake, value.pimcW);
        const makeProbability = ddsMake != null
          ? (pimcMake != null ? ddsMake * (1 - pimcWeight) + pimcMake * pimcWeight : ddsMake)
          : (pimcMake ?? 0);
        if (tricks == null || actorScore == null) return { ...candidate, searchScore: null };
        const actorTricks = actorDeclarerSide ? tricks : 13 - tricks;
        const goalProbability = actorDeclarerSide ? makeProbability : 1 - makeProbability;
        return {
          ...candidate,
          ddsTricks,
          pimcTricks,
          makeProbability,
          actorScore,
          actorTricks,
          goalProbability,
        };
      });
    };

    let rawEvaluated = summarizeCandidates();
    let validScored = rawEvaluated.filter((item) => item.actorScore != null);
    let bestScore = validScored.length ? Math.max(...validScored.map((item) => item.actorScore)) : 0;
    let bestTricks = validScored.length ? Math.max(...validScored.map((item) => item.actorTricks)) : 0;
    let bestGoal = validScored.length ? Math.max(...validScored.map((item) => item.goalProbability)) : 0;

    // Adaptive 2nd-wave sampling on knife-edge non-exact decisions when ample budget remains.
    const isKnifeEdge = bestGoal >= 0.05 && bestGoal <= 0.95;
    if (
      isKnifeEdge
      && options.dds
      && dds
      && samples.length > 0
      && !samples[0].exact
      && (primaryDeadline - performance.now()) >= 140
    ) {
      const extraRandom = mulberry32((request.seed ?? hashString(JSON.stringify(context))) ^ 0x9e3779b9);
      const extraSamples = sampleWorlds({ ...context, phase: "play" }, { ...options, samples: 8 }, extraRandom);
      if (extraSamples.length) {
        secondWaveApplied = true;
        await solveWorldList(extraSamples, primaryDeadline);
        samples.push(...extraSamples);
        rawEvaluated = summarizeCandidates();
        validScored = rawEvaluated.filter((item) => item.actorScore != null);
        bestScore = validScored.length ? Math.max(...validScored.map((item) => item.actorScore)) : 0;
        bestTricks = validScored.length ? Math.max(...validScored.map((item) => item.actorTricks)) : 0;
        bestGoal = validScored.length ? Math.max(...validScored.map((item) => item.goalProbability)) : 0;
      }
    }

    // 4A. Triggered 2-Ply Observation-Grouped Lookahead ("Mini-AlphaMu") on close declarer & mid-hand defense decisions.
    let twoPlyUsed = false;
    if (
      (actorDeclarerSide || !isOpeningLead)
      && options.dds
      && dds
      && ddsSolves >= 2
      && futureTricks >= 3
      && validScored.length >= 2
      && (deadline - performance.now()) >= 150
    ) {
      const sortedForTwoPly = [...validScored].sort(
        (a, b) => (b.actorScore - a.actorScore) || (b.goalProbability - a.goalProbability) || (b.actorTricks - a.actorTricks),
      );
      const contenders = sortedForTwoPly.filter((item, idx) => (
        idx === 0
        || (bestScore - item.actorScore <= 160)
        || (bestGoal - item.goalProbability <= 0.16)
        || (bestTricks - item.actorTricks <= 0.65)
      )).slice(0, actorDeclarerSide ? 5 : 4);
      // On declarer side, retain at least one low spot card (rank <= 7 within 1.0 trick) so count-rectification ducks are explored.
      if (actorDeclarerSide && contenders.length && contenders.every((item) => cardRank(item.card) > 7)) {
        const lowCands = sortedForTwoPly.filter(
          (item) => cardRank(item.card) <= 7 && (bestTricks - item.actorTricks) <= 1.0,
        );
        if (lowCands.length) {
          const duckCand = lowCands[0];
          if (!contenders.some((c) => c.card === duckCand.card)) {
            contenders.push(duckCand);
          }
        }
      }

      if (contenders.length >= 2) {
        const twoPly = await evaluateTwoPlyLookahead({
          context,
          samples,
          contenders,
          dds,
          deadline: deadline - 25,
          target,
          actorDeclarerSide,
          declarerVul,
          past,
          futureTricks,
          random,
        });
        ddsSolves += twoPly.ddsSolves;
        if (twoPly.results.size >= 2 && twoPly.results.size === contenders.length) {
          twoPlyUsed = true;
          const tpWeight = actorDeclarerSide ? 0.65 : 0.55;
          const onePlyWeight = 1 - tpWeight;
          rawEvaluated = rawEvaluated.map((item) => {
            const tp = twoPly.results.get(item.card);
            if (!tp) return item;
            // Single-dummy value against optimal opponents cannot exceed the 1-ply DD upper bound;
            // capping eliminates false inflation from heuristic trick-completion errors while
            // keeping full strategy-fusion penalties intact.
            const boundedScore = Math.min(item.actorScore, tp.actorScore);
            const boundedGoal = Math.min(item.goalProbability, tp.goalProbability);
            const boundedTricks = Math.min(item.actorTricks, tp.actorTricks);
            return {
              ...item,
              actorScore: item.actorScore * onePlyWeight + boundedScore * tpWeight,
              goalProbability: item.goalProbability * onePlyWeight + boundedGoal * tpWeight,
              actorTricks: item.actorTricks * onePlyWeight + boundedTricks * tpWeight,
              twoPlyScore: boundedScore,
              twoPlyGoal: boundedGoal,
            };
          });
          validScored = rawEvaluated.filter((item) => item.actorScore != null);
          bestScore = validScored.length ? Math.max(...validScored.map((item) => item.actorScore)) : 0;
          bestTricks = validScored.length ? Math.max(...validScored.map((item) => item.actorTricks)) : 0;
          bestGoal = validScored.length ? Math.max(...validScored.map((item) => item.goalProbability)) : 0;
        }
      }
    }

    // 4A-2. Triggered Alpha-Mu Pareto-Front Single-Dummy Search on close declarer-side leads
    // Eliminates strategy fusion across declarer lead + dummy 3rd-hand commitment with exact MIN/MAX fronts.
    const alphaMuBonus = new Map();
    const alphaMuDetails = new Map();
    let alphaMuUsed = false;
    if (
      actorDeclarerSide
      && (context.trick || []).length === 0
      && futureTricks >= 2
      && futureTricks <= 6
      && dds
      && options.dds !== false
      && options.alphaMu !== false
      && validScored.length >= 2
      && samples.length >= 2
      && (deadline - performance.now()) >= 160
    ) {
      const amContenders = [...validScored]
        .sort((a, b) => (b.actorScore - a.actorScore) || (b.goalProbability - a.goalProbability))
        .filter((item) => (bestScore - item.actorScore) <= 60
          && (bestTricks - item.actorTricks) <= 0.12)
        .slice(0, 3);
      if (amContenders.length >= 2) {
        const amRes = await solveAlphaMu({
          context,
          samples,
          contenders: amContenders,
          dds,
          deadline: deadline - 30,
          target,
          declarerVul,
          past,
          futureTricks,
          maxPly: 2,
          frontCap: 24,
          maxLeafSolves: 96,
        });
        ddsSolves += amRes.ddsSolves;
        if (amRes.results.size === amContenders.length) {
          alphaMuUsed = true;
          const entries = amContenders.map((c) => {
            const res = amRes.results.get(c.card);
            const boundedTricks = Math.min(c.actorTricks, res.meanTricks);
            const boundedMake = Math.min(c.goalProbability, res.makeProb);
            const boundedScore = Math.min(c.actorScore, res.actorScore);
            return {
              card: c.card,
              meanTricks: boundedTricks,
              makeProb: boundedMake,
              actorScore: boundedScore,
              frontSize: res.frontSize,
              util: boundedMake * 0.65 + (boundedTricks / Math.max(1, past + futureTricks)) * 0.25 + (boundedScore / 1000) * 0.10,
            };
          });
          const maxMake = Math.max(...entries.map((e) => e.makeProb));
          const minMake = Math.min(...entries.map((e) => e.makeProb));
          const maxTr = Math.max(...entries.map((e) => e.meanTricks));
          const minTr = Math.min(...entries.map((e) => e.meanTricks));
          const maxUtil = Math.max(...entries.map((e) => e.util));
          const minUtil = Math.min(...entries.map((e) => e.util));
          if ((maxMake - minMake) >= 0.04 || (maxTr - minTr) >= 0.08) {
            const span = Math.max(1e-4, maxUtil - minUtil);
            for (const e of entries) {
              const norm = (e.util - minUtil) / span;
              alphaMuBonus.set(e.card, norm * 0.04 - (1 - norm) * 0.11);
              alphaMuDetails.set(e.card, {
                used: true,
                meanTricks: e.meanTricks,
                makeProb: e.makeProb,
                frontSize: e.frontSize,
                worlds: amRes.worldsUsed,
                leafSolves: amRes.ddsSolves,
              });
            }
          }
        }
      }
    }

    // 4B. Single-Suit Combination & Safety-Play Tiebreaker (SuitC WASM with Pure-JS SuitC-Lite fallback)
    // Fires when declarer/dummy leads a fresh suit and >= 2 close contenders are in the SAME suit.
    const suitCBonus = new Map();
    const suitCDetails = new Map();
    let suitcSolves = 0;
    if (
      actorDeclarerSide
      && (context.trick || []).length === 0
      && validScored.length >= 2
      && samples.length >= 2
    ) {
      const closeBySuit = new Map();
      for (const item of validScored) {
        if ((bestScore - item.actorScore) <= 130 || (bestTricks - item.actorTricks) <= 0.35) {
          const s = cardSuit(item.card);
          const list = closeBySuit.get(s) || [];
          list.push(item);
          closeBySuit.set(s, list);
        }
      }
      const myHand = context.visibleHands?.[context.seat] || [];
      const partnerHand = context.visibleHands?.[(context.seat + 2) % 4] || [];
      const lhoSeat = (context.seat + 1) % 4;
      const rhoSeat = (context.seat + 3) % 4;
      const westVacant = context.handSizes?.[lhoSeat];
      const eastVacant = context.handSizes?.[rhoSeat];
      const canUseSuitCWasm = options.suitc !== false && suitc && typeof suitc.evaluateSuitLeads === "function";
      for (const [s, group] of closeBySuit.entries()) {
        if (group.length < 2) continue;
        const myRanks = myHand.filter((c) => cardSuit(c) === s).map(cardRank).sort((a, b) => a - b);
        const partnerRanks = partnerHand.filter((c) => cardSuit(c) === s).map(cardRank).sort((a, b) => a - b);
        if (!myRanks.length || !partnerRanks.length) continue;
        const beliefSplits = samples.map((sample) => ({
          lhoRanks: sample.world[lhoSeat].filter((c) => cardSuit(c) === s).map(cardRank),
          rhoRanks: sample.world[rhoSeat].filter((c) => cardSuit(c) === s).map(cardRank),
          weight: sample.weight ?? 1,
        }));
        const missingRanks = [
          ...(beliefSplits[0]?.lhoRanks || []),
          ...(beliefSplits[0]?.rhoRanks || []),
        ].sort((a, b) => a - b);
        const missingCount = missingRanks.length;
        if (missingCount < 2 || missingCount > 8) continue;

        const maxPossible = Math.max(myRanks.length, partnerRanks.length);
        // Classic safety play (maxPossible - 1) when contract has a surplus trick;
        // full-trick target (maxPossible) on tight contracts or slams needing zero losers.
        const neededTricks = bestTricks >= target + 0.45
          ? Math.max(1, maxPossible - 1)
          : maxPossible;

        let suitEval = null;
        let suitSource = "suitc-lite";
        if (canUseSuitCWasm) {
          const remainMs = deadline - performance.now();
          const suitcBudgetMs = Math.round(clamp(
            Math.min(Math.max(remainMs, Math.min(600, totalBudget * 0.75)), 1100),
            180,
            1100,
          ));
          if (remainMs > -180 && suitcBudgetMs >= 180) {
            try {
              const candidateRanks = group.map((item) => cardRank(item.card));
              const wasmRes = await suitc.evaluateSuitLeads({
                myRanks,
                partnerRanks,
                missingRanks,
                candidateRanks,
                westVacant,
                eastVacant,
                neededTricks,
                budgetMs: suitcBudgetMs,
              }, suitcBudgetMs + 250);
              suitcSolves += wasmRes?.solves || 0;
              const entries = wasmRes?.results ? Object.entries(wasmRes.results) : [];
              if (entries.length >= candidateRanks.length && entries.length >= 2) {
                suitEval = new Map(entries.map(([rankKey, val]) => [Number(rankKey), val]));
                suitSource = "suitc-wasm";
              }
            } catch {
              // SuitC WASM timed out or unavailable; seamlessly fall back to SuitC-Lite below.
            }
          }
        }

        if (!suitEval) {
          suitEval = solveSingleSuitLite(myRanks, partnerRanks, beliefSplits);
          suitSource = "suitc-lite";
        }

        if (suitEval && suitEval.size >= 2) {
          let bestSuitUtil = -Infinity;
          const mapped = group.map((item) => {
            const ev = suitEval.get(cardRank(item.card));
            if (!ev) return null;
            const util = ev.safetyProb * 0.55 + ev.expTricks * 0.45;
            if (util > bestSuitUtil) bestSuitUtil = util;
            return {
              card: item.card,
              util,
              expTricks: ev.expTricks,
              safetyProb: ev.safetyProb,
              targetTricks: ev.targetTricks ?? neededTricks,
            };
          }).filter(Boolean);
          mapped.sort((a, b) => b.util - a.util);
          const scale = suitSource === "suitc-wasm" ? 0.34 : 0.22;
          const cap = suitSource === "suitc-wasm" ? 0.11 : 0.08;
          for (const m of mapped) {
            // Subtle tiebreaker penalty for strictly inferior single-suit leads.
            const gap = Math.max(0, bestSuitUtil - m.util);
            suitCBonus.set(m.card, -clamp(gap * scale, 0, cap));
          }
          const worst = mapped[mapped.length - 1];
          if (
            mapped.length >= 2
            && (
              (mapped[0].util - worst.util) > 0.01
              || (mapped[0].safetyProb - worst.safetyProb) > 0.015
            )
          ) {
            for (const top of mapped) {
              if (bestSuitUtil - top.util > 1e-4) break;
              suitCDetails.set(top.card, {
                used: true,
                source: suitSource,
                suit: s,
                targetTricks: top.targetTricks,
                selectedExp: top.expTricks,
                selectedSafe: top.safetyProb,
                runnerUpCard: worst.card,
                runnerUpExp: worst.expTricks,
                runnerUpSafe: worst.safetyProb,
              });
            }
          }
        }
      }
    }

    // 4C. Dead-Contract Pseudo-Squeeze Pressure Fallback
    // When declarer is down 1 in every DD world (bestGoal < 0.05 and short by <= 1 trick),
    // break ties among DD-near-tied plays using imperfect-information blind-defender rollouts
    // and running-winner discard pressure.
    const pseudoBonus = new Map();
    const pseudoDetails = new Map();
    if (
      actorDeclarerSide
      && ddsSolves > 0
      && bestGoal < 0.05
      && (target - bestTricks) <= 1.05
      && futureTricks >= 3
      && validScored.length >= 2
    ) {
      const tiedContenders = validScored.filter((item) => (bestTricks - item.actorTricks) <= 0.15);
      if (tiedContenders.length >= 2) {
        const maxRollouts = Math.min(samples.length, 12);
        const rolloutWorlds = samples.length <= maxRollouts
          ? samples
          : Array.from({ length: maxRollouts }, (_, i) => samples[Math.floor((i * samples.length) / maxRollouts)]);
        const rawPseudo = tiedContenders.map((item) => {
          let makeRate = 0;
          let avgTricks = 0;
          let count = 0;
          for (const sample of rolloutWorlds) {
            if (performance.now() >= deadline) break;
            const tr = simulateImperfectWorld(context, sample.world, item.card, random);
            makeRate += tr >= target ? 1 : 0;
            avgTricks += tr;
            count += 1;
            pimcPlayouts += 1;
          }
          const impMake = count ? makeRate / count : 0;
          const impTricks = count ? avgTricks / count : item.actorTricks;
          const pressure = computeRunningWinnerPressure(context, item.card);
          return {
            card: item.card,
            impMake,
            pressure,
            score: impMake * 0.55 + pressure * 0.35 + clamp((impTricks - bestTricks) * 0.2, -0.1, 0.25),
          };
        });
        const maxPseudo = Math.max(...rawPseudo.map((p) => p.score));
        const minPseudo = Math.min(...rawPseudo.map((p) => p.score));
        if (maxPseudo > minPseudo + 1e-4) {
          for (const p of rawPseudo) {
            const norm = (p.score - minPseudo) / (maxPseudo - minPseudo);
            // Apply as a downward penalty on lower-pressure plays so tied baseSearch=1.0 cards separate cleanly.
            pseudoBonus.set(p.card, -(1 - norm) * 0.085);
            pseudoDetails.set(p.card, {
              used: true,
              pressure: p.pressure,
              imperfectMakeRate: p.impMake,
            });
          }
        }
      }
    }

    // 4D. Off-suit & Trump Conservation Tiebreaker on DDS Ties
    // When void in the led suit and multiple plays tie in DDS output, prefer discarding the lowest
    // non-trump spot card over unnecessarily ruffing (especially partner's trick) or pitching honors.
    const conserveBonus = new Map();
    const activeTrick = context.trick || [];
    if (activeTrick.length > 0 && validScored.length >= 2) {
      const ledSuit = cardSuit(activeTrick[0].card);
      const isVoidInLead = validScored.every((item) => cardSuit(item.card) !== ledSuit);
      if (isVoidInLead) {
        const trumpSuit = context.contract?.denomination;
        const tiedPool = validScored.filter(
          (item) => (bestTricks - item.actorTricks) <= 0.03 && (bestScore - item.actorScore) <= 15,
        );
        if (tiedPool.length >= 2) {
          const curWinner = trickWinner(activeTrick, trumpSuit);
          const partnerWinning = curWinner % 2 === context.seat % 2;
          const hasNonTrump = tiedPool.some((item) => trumpSuit === 4 || cardSuit(item.card) !== trumpSuit);
          for (const item of tiedPool) {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            const isTrumpCard = trumpSuit !== 4 && s === trumpSuit;
            if (isTrumpCard && hasNonTrump) {
              conserveBonus.set(item.card, partnerWinning ? -0.05 : -0.025);
            } else if (!isTrumpCard) {
              // Mildly prefer lower spot cards over honors/high cards on exact ties.
              const honorPenalty = r >= 11 ? 0.012 : 0;
              conserveBonus.set(item.card, -(honorPenalty + (r - 2) * 0.0018));
            }
          }
        }
      } else {
        // Visibility-aware avoidOvertakePartner (ported from ed2k/bid play_hybrid.py):
        // When following suit and partner is already winning with a card that cannot be beaten by any
        // remaining unseen card behind us (or in 4th seat), penalize overtaking on DDS ties.
        const trumpSuit = context.contract?.denomination;
        const tiedPool = validScored.filter(
          (item) => (bestTricks - item.actorTricks) <= 0.04 && (bestScore - item.actorScore) <= 20,
        );
        if (tiedPool.length >= 2) {
          const curWinner = trickWinner(activeTrick, trumpSuit);
          const partnerWinning = curWinner % 2 === context.seat % 2;
          if (partnerWinning) {
            const winEntry = activeTrick.find((p) => p.seat === curWinner);
            if (winEntry && cardSuit(winEntry.card) === ledSuit) {
              const partnerRank = cardRank(winEntry.card);
              const visibleInSuit = new Set();
              for (const c of publicPlayedCards(context)) {
                if (cardSuit(c) === ledSuit) visibleInSuit.add(cardRank(c));
              }
              for (const p of activeTrick) {
                if (cardSuit(p.card) === ledSuit) visibleInSuit.add(cardRank(p.card));
              }
              for (const hand of context.visibleHands || []) {
                if (!Array.isArray(hand)) continue;
                for (const c of hand) {
                  if (cardSuit(c) === ledSuit) visibleInSuit.add(cardRank(c));
                }
              }
              let higherUnseen = false;
              if (activeTrick.length < 3) {
                for (let rk = partnerRank + 1; rk <= 14; rk += 1) {
                  if (!visibleInSuit.has(rk)) {
                    higherUnseen = true;
                    break;
                  }
                }
              }
              if (!higherUnseen) {
                for (const item of tiedPool) {
                  const r = cardRank(item.card);
                  if (r > partnerRank) {
                    conserveBonus.set(item.card, (conserveBonus.get(item.card) ?? 0) - 0.025);
                  } else {
                    conserveBonus.set(item.card, (conserveBonus.get(item.card) ?? 0) + 0.015 - (r - 2) * 0.0008);
                  }
                }
              }
            }
          }
        }
      }
    }

    // 4E. All-Trick Per-World WBF IMP Calibration & Opening Lead Auction Discipline
    // Compute exact per-world weighted expected WBF IMPs across all DDS-solved tricks so game/slam
    // swings are weighted accurately vs overtricks, then apply bounded auction discipline on Trick 1.
    const expectedImpByCard = new Map();
    let bestPlayImp = -Infinity;
    let secondPlayImp = -Infinity;
    if (playWorldRows.length >= 2) {
      candidates.forEach((candidate, index) => {
        let impSum = 0;
        let impW = 0;
        for (const row of playWorldRows) {
          const s = row.scores[index];
          if (s == null) continue;
          let refSum = 0;
          let refCount = 0;
          for (let j = 0; j < row.scores.length; j += 1) {
            if (row.scores[j] != null) {
              refSum += row.scores[j];
              refCount += 1;
            }
          }
          if (refCount > 0) {
            impSum += scoreToImps(s - refSum / refCount) * row.weight;
            impW += row.weight;
          }
        }
        if (impW > 0) {
          const expImp = impSum / impW;
          expectedImpByCard.set(candidate.card, expImp);
          if (expImp > bestPlayImp) {
            secondPlayImp = bestPlayImp;
            bestPlayImp = expImp;
          } else if (expImp > secondPlayImp) {
            secondPlayImp = expImp;
          }
        }
      });
    }
    const leadImpSpread = isOpeningLead && Number.isFinite(bestPlayImp) && Number.isFinite(secondPlayImp)
      ? Math.max(0, bestPlayImp - secondPlayImp)
      : 0;

    // 4D-2. Mid-Game Defensive Surrounding / Interior-Honor Lead Tiebreaker
    // When a defender leads through a weak dummy (dummy on leader's left with no honor >= T in that suit)
    // and holds a broken tenace (e.g., QTx, KTx, KJx, AJx) where leading the interior honor (T/J) and
    // leading a low spot are DDS-tied, double-dummy partner artificially ducks 3rd-hand-high after a low
    // lead whereas in single-dummy play partner must sacrifice an honor. Prefer the interior honor lead.
    if (
      !actorDeclarerSide
      && !isOpeningLead
      && activeTrick.length === 0
      && context.dummy != null
      && (context.seat + 1) % 4 === context.dummy
      && Array.isArray(context.visibleHands?.[context.dummy])
      && Array.isArray(context.visibleHands?.[context.seat])
      && validScored.length >= 2
    ) {
      const dummyHandMid = context.visibleHands[context.dummy];
      const actorHandMid = context.visibleHands[context.seat];
      const bySuitMid = [[], [], [], []];
      for (const item of validScored) {
        bySuitMid[cardSuit(item.card)].push(item);
      }
      for (let s = 0; s < 4; s += 1) {
        const suitItems = bySuitMid[s];
        if (suitItems.length < 2) continue;
        const dummyRanks = dummyHandMid.filter((c) => cardSuit(c) === s).map((c) => cardRank(c));
        if (!dummyRanks.length || Math.max(...dummyRanks) >= 10) continue;
        const myRanks = actorHandMid.filter((c) => cardSuit(c) === s).map((c) => cardRank(c));
        const hasQ = myRanks.includes(12);
        const hasK = myRanks.includes(13);
        const hasA = myRanks.includes(14);
        const interiorTarget = (myRanks.includes(11) && (hasK || hasA) && !hasQ)
          ? 11
          : (myRanks.includes(10) && (hasQ || hasK) && !myRanks.includes(11))
            ? 10
            : null;
        if (interiorTarget == null) continue;
        const honorItem = suitItems.find((it) => cardRank(it.card) === interiorTarget);
        const lowItems = suitItems.filter((it) => cardRank(it.card) <= 9);
        if (!honorItem || !lowItems.length) continue;
        const bestLow = lowItems.reduce((a, b) => ((b.actorScore ?? -Infinity) > (a.actorScore ?? -Infinity) ? b : a), lowItems[0]);
        const honorImp = expectedImpByCard.get(honorItem.card);
        const lowImp = expectedImpByCard.get(bestLow.card);
        const impClose = (honorImp == null || lowImp == null) || (lowImp - honorImp) <= 0.35;
        const scoreClose = ((bestLow.actorScore ?? 0) - (honorItem.actorScore ?? 0)) <= 35;
        const tricksClose = ((bestLow.actorTricks ?? 0) - (honorItem.actorTricks ?? 0)) <= 0.08;
        const goalClose = (bestLow.twoPlyGoal == null || honorItem.twoPlyGoal == null)
          || (bestLow.twoPlyGoal - honorItem.twoPlyGoal) <= 0.05;
        if (impClose && scoreClose && tricksClose && goalClose) {
          conserveBonus.set(honorItem.card, (conserveBonus.get(honorItem.card) ?? 0) + 0.032);
          for (const li of lowItems) {
            conserveBonus.set(li.card, (conserveBonus.get(li.card) ?? 0) - 0.025);
          }
        }
      }
    }

    // 4D-3. Mid-Game Defensive Master Lead Tiebreaker (ported from ed2k/bid play_hybrid.py)
    // On non-opening defensive leads, when cashing a guaranteed side-suit master card is DDS-tied,
    // slightly prefer taking the sure winner over a passive shift.
    if (
      !actorDeclarerSide
      && !isOpeningLead
      && activeTrick.length === 0
      && validScored.length >= 2
    ) {
      const playedSetMid = new Set(publicPlayedCards(context));
      const trumpMid = context.contract?.denomination;
      for (const item of validScored) {
        if ((bestScore - item.actorScore) > 20 || (bestTricks - item.actorTricks) > 0.04) continue;
        const s = cardSuit(item.card);
        if (s === trumpMid) continue;
        const r = cardRank(item.card);
        let isVisibleMaster = true;
        for (let rk = r + 1; rk <= 14; rk += 1) {
          const higherCard = s * 13 + (rk - 2);
          if (!playedSetMid.has(higherCard)) {
            isVisibleMaster = false;
            break;
          }
        }
        if (isVisibleMaster) {
          conserveBonus.set(item.card, (conserveBonus.get(item.card) ?? 0) + 0.018);
        }
      }
    }

    const openingLeadBonus = new Map();
    const addLeadBonus = (card, delta) => {
      openingLeadBonus.set(card, clamp((openingLeadBonus.get(card) ?? 0) + delta, -0.35, 0.28));
    };
    const isLeadCompetitive = (item, maxImpGap = 1.2, maxScoreGap = 95, maxTrickGap = 0.22) => {
      const imp = expectedImpByCard.get(item.card);
      if (imp != null && Number.isFinite(bestPlayImp)) {
        return (bestPlayImp - imp) <= maxImpGap;
      }
      return (bestScore - item.actorScore) <= maxScoreGap && (bestTricks - item.actorTricks) <= maxTrickGap;
    };

    const trumpSuitLead = context.contract?.denomination;
    const contractLevelLead = context.contract?.level ?? 0;
    let oppCuebidLeaderSuit = false;
    let ntBrokenAqLead = false;
    let riskyPreemptLeadOverride = false;
    if (isOpeningLead && trumpSuitLead != null && validScored.length >= 2) {
      const partnerSeatLead = (context.seat + 2) % 4;
      const myBidSuits = new Set();
      const partnerBidSuits = new Set();
      const partnerPreemptSuits = new Set();
      const partnerLeadDirectSuits = new Set();
      const oppBidSuits = new Set();
      const oppCuebidSuits = new Set();
      let seenAnyBid = false;
      let lastBidCall = null;
      for (const call of context.auctionLog || []) {
        if (!["bid", "double", "pass", "redouble"].includes(call.type)) continue;
        if (call.type === "double") {
          // Partner doubled an opponent's artificial bid (Stayman, Jacoby transfer, alert, or high cuebid/splinter).
          if (
            call.seat === partnerSeatLead
            && lastBidCall
            && lastBidCall.seat % 2 !== context.seat % 2
            && lastBidCall.denomination != null
            && lastBidCall.denomination < 4
            && lastBidCall.level >= 2
            && lastBidCall.level <= 5
            && (
              lastBidCall.alert
              || (lastBidCall.level === 2 && lastBidCall.denomination <= 2)
              || lastBidCall.level >= 4
            )
            && lastBidCall.denomination !== trumpSuitLead
          ) {
            partnerLeadDirectSuits.add(lastBidCall.denomination);
          }
          continue;
        }
        if (call.type !== "bid") continue;
        const isFirstBid = !seenAnyBid;
        seenAnyBid = true;
        const prevBid = lastBidCall;
        lastBidCall = call;
        if (call.denomination == null || call.denomination >= 4) continue;
        const isStrong2C = isFirstBid && call.level === 2 && call.denomination === 0;
        if (call.seat === context.seat) {
          if (!isStrong2C && !call.alert && !oppBidSuits.has(call.denomination)) {
            myBidSuits.add(call.denomination);
          }
        } else if (call.seat === partnerSeatLead) {
          const isPartnerNtReply = prevBid && prevBid.seat === context.seat && prevBid.denomination === 4 && call.level === 2;
          if (!isStrong2C && !call.alert && !isPartnerNtReply && !oppBidSuits.has(call.denomination)) {
            partnerBidSuits.add(call.denomination);
            if (isFirstBid && call.level >= 2 && call.level <= 3) {
              partnerPreemptSuits.add(call.denomination);
            }
          }
        } else {
          if (myBidSuits.has(call.denomination)) {
            oppCuebidSuits.add(call.denomination);
          }
          if (!isStrong2C && !call.alert) {
            oppBidSuits.add(call.denomination);
          }
        }
      }
      oppCuebidLeaderSuit = oppCuebidSuits.size > 0;
      const leaderHand = context.visibleHands?.[context.seat] || [];
      const suitRanks = [[], [], [], []];
      for (const card of leaderHand) {
        suitRanks[cardSuit(card)].push(cardRank(card));
      }
      for (let s = 0; s < 4; s += 1) {
        suitRanks[s].sort((a, b) => b - a);
      }

      // 4E-1: Partner's naturally bid suit & lead-directing doubles (both suit and NT contracts).
      for (const targetSuit of new Set([...partnerBidSuits, ...partnerLeadDirectSuits])) {
        if (targetSuit === trumpSuitLead) continue;
        const ranks = suitRanks[targetSuit];
        if (!ranks.length) continue;
        const isLeadDir = partnerLeadDirectSuits.has(targetSuit);
        const hasAK = ranks.includes(14) && ranks.includes(13);
        const hasHonor = ranks.some((r) => r >= 11);
        // Against a suit contract, when partner opened a weak preempt (6-7+ cards) and we hold 3+
        // cards without A/K/Q, declarer is almost certainly singleton/void; don't force an underlead
        // over a solid KQ/AK sequence in an unbid side suit.
        const riskyPreemptUnderlead = trumpSuitLead < 4
          && !isLeadDir
          && partnerPreemptSuits.has(targetSuit)
          && ranks.length >= 3
          && !ranks.includes(14)
          && !ranks.includes(13)
          && !ranks.includes(12);
        if (riskyPreemptUnderlead) {
          const hasSolidSideSeq = validScored.some((item) => {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            if (s === trumpSuitLead || s === targetSuit || oppBidSuits.has(s)) return false;
            const sr = suitRanks[s];
            const isAK = r === 14 && sr.includes(13);
            const isKQ = r === 13 && sr.includes(12) && !sr.includes(14);
            return (isAK || isKQ) && isLeadCompetitive(item, 1.0, 85, 0.20);
          });
          if (hasSolidSideSeq) {
            riskyPreemptLeadOverride = true;
            for (const item of validScored) {
              if (cardSuit(item.card) === targetSuit) {
                addLeadBonus(item.card, -0.09);
              }
            }
          }
          continue;
        }
        const preferredRank = hasAK
          ? 14
          : ranks.length <= 2
            ? ranks[0]
            : (hasHonor ? ranks[ranks.length - 1] : ranks[0]);
        for (const item of validScored) {
          if (cardSuit(item.card) !== targetSuit) continue;
          if (!isLeadCompetitive(item, isLeadDir ? 1.3 : 1.1, 100, 0.22)) continue;
          const r = cardRank(item.card);
          if (r === preferredRank || ranks.length === 1) {
            addLeadBonus(item.card, isLeadDir ? 0.14 : 0.09);
          } else {
            addLeadBonus(item.card, isLeadDir ? 0.06 : 0.04);
          }
        }
      }

      if (trumpSuitLead < 4) {
        // 4E-2: Leader's own strong bid suit Ace (especially after opponent cuebid).
        const hasCompetitiveBidSuitAce = validScored.some((item) => {
          const s = cardSuit(item.card);
          const r = cardRank(item.card);
          if (s === trumpSuitLead || r !== 14 || !myBidSuits.has(s)) return false;
          const ranks = suitRanks[s];
          const hasK = ranks.includes(13);
          const hasQ = ranks.includes(12);
          const hasJ = ranks.includes(11);
          const strongOwnSuit = ranks.length >= 5 && (hasK || (hasQ && (hasJ || oppCuebidSuits.has(s))));
          return strongOwnSuit && (bestTricks - item.actorTricks) <= 0.22 && (bestScore - item.actorScore) <= 130;
        });
        if (hasCompetitiveBidSuitAce) {
          for (const item of validScored) {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            const ranks = suitRanks[s];
            const hasA = ranks.includes(14);
            const hasK = ranks.includes(13);
            const hasQ = ranks.includes(12);
            const hasJ = ranks.includes(11);
            const hasT = ranks.includes(10);
            if (s !== trumpSuitLead && myBidSuits.has(s) && r === 14 && ranks.length >= 5 && (hasK || (hasQ && (hasJ || oppCuebidSuits.has(s))))) {
              addLeadBonus(item.card, oppCuebidSuits.has(s) ? 0.16 : 0.06);
            } else if (!myBidSuits.has(s) && s !== trumpSuitLead) {
              if (r < 12 && hasQ && !hasA && !hasK && !hasJ && !hasT) {
                addLeadBonus(item.card, oppCuebidLeaderSuit ? -0.14 : -0.06);
              } else if (oppCuebidLeaderSuit && ranks.length === 2 && !hasA && !hasK && !hasQ) {
                addLeadBonus(item.card, -0.12);
              }
            }
          }
        }

        // 4E-3: Avoid unsupported Aces against non-slam suit contracts when a DDS-competitive alternative exists.
        if (contractLevelLead < 6) {
          const hasAlt = validScored.some((item) => {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            const isUnsupportedAce = r === 14 && s !== trumpSuitLead && !suitRanks[s].includes(13) && suitRanks[s].length >= 2;
            return !isUnsupportedAce && isLeadCompetitive(item, 0.9, 75, 0.18);
          });
          if (hasAlt) {
            for (const item of validScored) {
              const s = cardSuit(item.card);
              const r = cardRank(item.card);
              if (
                r === 14
                && s !== trumpSuitLead
                && !suitRanks[s].includes(13)
                && suitRanks[s].length >= 2
                && !partnerBidSuits.has(s)
                && !partnerLeadDirectSuits.has(s)
                && !(myBidSuits.has(s) && suitRanks[s].length >= 5)
              ) {
                addLeadBonus(item.card, -0.09);
              }
            }
          }

          // 4E-3b: Favor top of solid KQ sequence in an unbid side suit against non-slam suit contracts,
          // and with 4+ trumps avoid speculative doubleton leads when a solid KQ/AK side sequence is competitive.
          let hasSolidUnbidSideSeq = false;
          for (const item of validScored) {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            const sr = suitRanks[s];
            const isKQ = r === 13 && sr.includes(12) && !sr.includes(14);
            const isAK = r === 14 && sr.includes(13);
            if (
              s !== trumpSuitLead
              && !oppBidSuits.has(s)
              && (isKQ || isAK)
              && isLeadCompetitive(item, 1.0, 85, 0.20)
            ) {
              hasSolidUnbidSideSeq = true;
              if (isKQ) addLeadBonus(item.card, 0.07);
            }
          }
          if (hasSolidUnbidSideSeq && suitRanks[trumpSuitLead].length >= 4) {
            for (const item of validScored) {
              const s = cardSuit(item.card);
              const sr = suitRanks[s];
              if (
                s !== trumpSuitLead
                && !partnerBidSuits.has(s)
                && !partnerLeadDirectSuits.has(s)
                && sr.length === 2
                && !sr.includes(14)
                && !sr.includes(13)
              ) {
                addLeadBonus(item.card, -0.10);
              }
            }
          }

          // 4E-4: Safe trump lead against doubled sacrifices or opponent two-suit cross-ruff auctions.
          const oppSideSuits = [...oppBidSuits].filter((s) => s !== trumpSuitLead);
          const strongInOppSide = oppSideSuits.some(
            (s) => suitRanks[s].length >= 4 || (suitRanks[s].length >= 3 && (suitRanks[s].includes(14) || (suitRanks[s].includes(13) && suitRanks[s].includes(12)))),
          );
          const trumpLeadContext = (context.doubled || 0) >= 1 || (oppBidSuits.size >= 2 && strongInOppSide);
          const tRanks = suitRanks[trumpSuitLead];
          if (trumpLeadContext && tRanks.length >= 1) {
            const unsafeTrump = (tRanks.length === 1 && (tRanks[0] === 13 || tRanks[0] === 12))
              || (tRanks.length >= 2 && tRanks.length <= 3 && tRanks.includes(12) && !tRanks.includes(14) && !tRanks.includes(13));
            if (!unsafeTrump) {
              const safeTrumpRank = tRanks.length <= 2 ? tRanks[0] : tRanks[tRanks.length - 1];
              for (const item of validScored) {
                if (cardSuit(item.card) === trumpSuitLead && cardRank(item.card) === safeTrumpRank && isLeadCompetitive(item, 0.9, 75, 0.18)) {
                  addLeadBonus(item.card, 0.07);
                }
              }
            }
          }
        } else {
          // 4E-5a: Against 6/7-level suit slams, slightly favor cashing Ace from AK in a side suit to inspect dummy.
          for (const item of validScored) {
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            if (s !== trumpSuitLead && r === 14 && suitRanks[s].includes(13) && isLeadCompetitive(item, 1.2, 100, 0.22)) {
              addLeadBonus(item.card, 0.08);
            }
          }
        }
      } else if (trumpSuitLead === 4) {
        // 4E-6: Against NT, leading Q or J from broken A-Q-(J)-x-x missing K and T sacrifices a trick.
        for (let s = 0; s < 4; s += 1) {
          const ranks = suitRanks[s];
          if (ranks.length < 4) continue;
          const hasA = ranks.includes(14);
          const hasK = ranks.includes(13);
          const hasQ = ranks.includes(12);
          const hasT = ranks.includes(10);
          if (!(hasA && !hasK && hasQ && !hasT)) continue;
          const fourthBest = ranks[3];
          const hasExposedHonor = validScored.some((item) => cardSuit(item.card) === s && (cardRank(item.card) === 12 || cardRank(item.card) === 11));
          const hasCompetitiveAlt = validScored.some(
            (item) => !(cardSuit(item.card) === s && (cardRank(item.card) === 12 || cardRank(item.card) === 11))
              && (bestTricks - item.actorTricks) <= 0.20
              && (bestScore - item.actorScore) <= 75,
          );
          if (!hasExposedHonor || !hasCompetitiveAlt) continue;
          ntBrokenAqLead = true;
          for (const item of validScored) {
            if (cardSuit(item.card) !== s) continue;
            const r = cardRank(item.card);
            if (r === 12 || r === 11) {
              addLeadBonus(item.card, ranks.length >= 5 ? -0.32 : -0.24);
            } else if (r <= fourthBest && (bestTricks - item.actorTricks) <= 0.25 && (bestScore - item.actorScore) <= 80) {
              addLeadBonus(item.card, 0.08);
            }
          }
        }

        // 4E-6b: Against non-slam NT, avoid cashing an unsupported Ace (especially from AQxx or opponent's bid suit)
        // when a DDS-competitive alternative exists.
        if (contractLevelLead < 6) {
          const isUnsupportedNtAce = (card) => {
            const s = cardSuit(card);
            const r = cardRank(card);
            const sr = suitRanks[s];
            return r === 14
              && !sr.includes(13)
              && sr.length >= 2
              && !partnerBidSuits.has(s)
              && !partnerLeadDirectSuits.has(s);
          };
          const hasAltNtLead = validScored.some((item) => !isUnsupportedNtAce(item.card) && isLeadCompetitive(item, 0.9, 75, 0.18));
          if (hasAltNtLead) {
            for (const item of validScored) {
              if (!isUnsupportedNtAce(item.card)) continue;
              const s = cardSuit(item.card);
              const sr = suitRanks[s];
              const isAqOrOpp = sr.includes(12) || oppBidSuits.has(s);
              addLeadBonus(item.card, isAqOrOpp ? -0.20 : -0.12);
              if (isAqOrOpp) ntBrokenAqLead = true;
            }
          }
        }

        // 4E-5b: Against 6NT/7NT slams, avoid underleading risky tenaces (AQ, KJ, unsupported Qxx/Kxx) when a safe lead is competitive.
        if (contractLevelLead >= 6) {
          const isRiskySlamNtLead = (card) => {
            const s = cardSuit(card);
            if (partnerBidSuits.has(s) || partnerLeadDirectSuits.has(s)) return false;
            const ranks = suitRanks[s];
            const r = cardRank(card);
            const hasA = ranks.includes(14);
            const hasK = ranks.includes(13);
            const hasQ = ranks.includes(12);
            const hasJ = ranks.includes(11);
            const hasT = ranks.includes(10);
            if (hasA && hasQ && !hasK && r < 14) return true;
            if (hasK && hasJ && !hasQ && !hasA && r < 13) return true;
            if ((hasQ || hasK) && !hasA && !(hasK && hasQ) && !(hasQ && hasJ && hasT) && ranks.length >= 3 && r < 12) return true;
            return false;
          };
          const hasSafeAlt = validScored.some((item) => !isRiskySlamNtLead(item.card) && isLeadCompetitive(item, 1.0, 90, 0.18));
          if (hasSafeAlt) {
            for (const item of validScored) {
              if (isRiskySlamNtLead(item.card)) {
                addLeadBonus(item.card, -0.08);
              }
            }
          }
        }

        // 4E-6c: Lightweight NT opening-lead tiebreaker (ported from ed2k/bid play_hybrid.py, capped <= 0.045)
        // On DDS near-ties against non-slam NT, mildly favor longer suits, top of touching honor sequences,
        // and suits not naturally bid by declarer's side.
        if (contractLevelLead < 6) {
          for (const item of validScored) {
            if ((bestTricks - item.actorTricks) > 0.08 || (bestScore - item.actorScore) > 45) continue;
            const s = cardSuit(item.card);
            const r = cardRank(item.card);
            const sr = suitRanks[s];
            let ntTb = 0;
            if (sr.length >= 6) ntTb += 0.028;
            else if (sr.length === 5) ntTb += 0.012;
            if (r >= 10 && sr.includes(r - 1) && !sr.includes(r + 1)) ntTb += 0.012;
            if (!oppBidSuits.has(s)) ntTb += 0.006;
            if (ntTb > 0) addLeadBonus(item.card, Math.min(0.045, ntTb));
          }
        }
      }
    }

    const evaluated = rawEvaluated.map((item) => {
      if (item.actorScore == null) return item;
      const scoreGap = Math.max(0, bestScore - item.actorScore);
      const trickGap = Math.max(0, bestTricks - item.actorTricks);
      const goalGap = Math.max(0, bestGoal - item.goalProbability);
      const scoreComponent = Math.exp(-scoreGap / 200);
      const trickComponent = Math.exp(-trickGap * 1.1);
      const goalComponent = Math.exp(-goalGap * 3.0);
      const expectedImp = expectedImpByCard.get(item.card) ?? null;
      const impComponent = (expectedImp != null && Number.isFinite(bestPlayImp))
        ? Math.exp(-Math.max(0, bestPlayImp - expectedImp) / 2.8)
        : null;
      const baseSearch = (isOpeningLead && expectedImp != null)
        ? clamp(0.92 * clamp(0.5 + 0.5 * Math.tanh(expectedImp / 3.2), 0, 1) + 0.08 * trickComponent, 0, 1)
        : (impComponent != null
          ? (twoPlyUsed
            ? clamp(0.30 * impComponent + 0.45 * scoreComponent + 0.17 * goalComponent + 0.08 * trickComponent, 0, 1)
            : clamp(0.55 * impComponent + 0.25 * scoreComponent + 0.12 * goalComponent + 0.08 * trickComponent, 0, 1))
          : clamp(0.65 * scoreComponent + 0.25 * goalComponent + 0.10 * trickComponent, 0, 1));
      const adj = (alphaMuBonus.get(item.card) ?? 0)
        + (suitCBonus.get(item.card) ?? 0)
        + (pseudoBonus.get(item.card) ?? 0)
        + (conserveBonus.get(item.card) ?? 0)
        + (openingLeadBonus.get(item.card) ?? 0);
      return {
        ...item,
        expectedImp,
        searchScore: clamp(baseSearch + adj, 0, 1),
      };
    });

    if (evaluated.every((candidate) => candidate.searchScore == null) && (options.dds || options.pimc)) {
      throw new Error(`Hybrid play search failed after ${errors} solver errors${lastError ? `: ${lastError.message}` : "."}`);
    }
    const exactAll = samples.length > 0 && samples.every((sample) => sample.exact) && ddsSolves >= samples.length;
    const clearDdsLeadWinner = isOpeningLead && ddsSolves >= 28 && leadImpSpread >= 1.4;
    const openingLeadCap = oppCuebidLeaderSuit
      ? Math.min(0.80, 0.56 + 0.016 * ddsSolves)
      : (ntBrokenAqLead || riskyPreemptLeadOverride)
        ? Math.min(0.76, 0.54 + 0.015 * ddsSolves)
        : clearDdsLeadWinner
          ? Math.min(0.68, 0.44 + 0.008 * ddsSolves)
          : Math.min(0.56, 0.30 + 0.0075 * ddsSolves);
    const playOptions = ddsSolves > 0
      ? {
          ...options,
          searchWeight: isOpeningLead
            ? Math.min(Number(options.searchWeight ?? 0.78), openingLeadCap)
            : Math.max(Number(options.searchWeight ?? 0.78), exactAll ? 0.985 : (twoPlyUsed ? 0.93 : 0.90)),
        }
      : options;
    const ranked = combineCandidates(evaluated, playOptions);
    const chosen = ranked[0];
    const neuralOrder = [...request.candidates].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const chosenNeuralRank = neuralOrder.findIndex((c) => c.card === chosen.card) + 1;
    const chosenNeuralPrior = chosen.neuralScore ?? chosen.score ?? 0;
    const exactWorldCount = samples.filter((sample) => sample.exact).length;
    const unseenCards = (context.handSizes || []).reduce(
      (sum, size, seatIdx) => sum + (context.visibleHands?.[seatIdx] == null ? (size || 0) : 0),
      0,
    );
    const twoPlyRunnerUp = twoPlyUsed
      ? ranked.find((item) => item.card !== chosen.card && item.twoPlyGoal != null)
      : null;
    const techniques = {
      unprunedCandidate: (ddsSolves > 0 && chosenNeuralRank > 1 && (chosenNeuralRank > 6 || chosenNeuralPrior < 0.14))
        ? { used: true, neuralRank: chosenNeuralRank, neuralPrior: chosenNeuralPrior }
        : null,
      twoPlyLookahead: (twoPlyUsed && chosen.twoPlyGoal != null)
        ? {
            used: true,
            selectedGoal: chosen.twoPlyGoal,
            runnerUpCard: twoPlyRunnerUp?.card ?? null,
            runnerUpGoal: twoPlyRunnerUp?.twoPlyGoal ?? null,
          }
        : null,
      alphaMu: (alphaMuUsed && alphaMuDetails.get(chosen.card))
        ? alphaMuDetails.get(chosen.card)
        : null,
      suitC: suitCDetails.get(chosen.card) || null,
      suitCLite: suitCDetails.get(chosen.card) || null,
      pseudoSqueeze: pseudoDetails.get(chosen.card) || null,
      exactEndgame: exactWorldCount > 0
        ? { used: true, exactWorlds: exactWorldCount, unseenCards }
        : null,
      adaptiveSampling: (openingLeadBoostApplied || slamBoostApplied || earlyNtBoostApplied || secondWaveApplied)
        ? {
            openingLeadBoost: openingLeadBoostApplied,
            slamBoost: slamBoostApplied,
            earlyNtBoost: earlyNtBoostApplied,
            secondWave: secondWaveApplied,
            worlds: samples.length,
          }
        : null,
    };
    return {
      selected: chosen.card,
      candidates: ranked,
      stats: {
        worlds: samples.length,
        exactWorlds: exactWorldCount,
        ddsSolves,
        suitcSolves,
        pimcPlayouts,
        errors,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
        techniques,
      },
    };
  }

  async function evaluateBid(request, dds, deadline) {
    const { context, options } = request;
    const started = performance.now();
    const random = mulberry32(request.seed ?? hashString(JSON.stringify(context)));
    const samples = sampleWorlds({ ...context, phase: "bid", useDisclosedMeanings: true }, options, random);
    const legalSet = new Set(legalBidIds(context.auctionLog, context.seat));
    const filteredCandidates = request.candidates.filter((candidate) => legalSet.has(candidate.id));
    const activePool = filteredCandidates.length ? filteredCandidates : request.candidates;
    const calls = (context.auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highestBid = [...calls].reverse().find((call) => call.type === "bid") || null;
    const actorHand = context.visibleHands?.[context.seat] || [];
    const actorMetrics = actorHand.length ? handMetrics(actorHand) : null;
    const restrictedPool = Boolean(request.restrictedPool);
    let candidates;
    if (restrictedPool) {
      candidates = activePool.slice(0, clamp(activePool.length, 1, 8));
    } else {
      const bidCap = clamp(Math.min(Number(options.candidateCount) || 4, 4), 1, 4);
      const rawTop = activePool.slice(0, bidCap);
      const topScore = Number(rawTop[0]?.score) || 0;
      // Prune ultra-low neural probability outliers so noisy DDS rollouts cannot override a 99%+ call with a 0.01% junk bid/double.
      const plausible = topScore >= 0.50
        ? rawTop.filter((c, idx) => idx === 0 || (Number(c.score) || 0) >= 0.025)
        : topScore >= 0.15
          ? rawTop.filter((c, idx) => idx < 2 || (Number(c.score) || 0) >= 0.03)
          : rawTop;
      candidates = plausible.length ? plausible : rawTop;
    }
    if (!restrictedPool && legalSet.has(3) && highestBid && highestBid.seat % 2 !== context.seat % 2 && highestBid.level >= 4 && actorMetrics && !candidates.some((c) => c.id === 3)) {
      const oppSuitLen = highestBid.denomination < 4 ? actorMetrics.shape[highestBid.denomination] : 0;
      const strongPenaltyDouble = (oppSuitLen >= 5 && actorMetrics.hcp >= 10)
        || (highestBid.level >= 5 && actorMetrics.hcp >= 14);
      if (strongPenaltyDouble) {
        const dblCand = activePool.find((c) => c.id === 3) || { id: 3, score: 0.25 };
        candidates.push(dblCand);
      }
    }
    if (!restrictedPool && candidates.length === 1) {
      const only = candidates[0];
      return {
        selected: only.id,
        candidates: [{ ...only, neuralScore: Number(only.score) || 1, neuralProbability: 1, searchScore: null }],
        stats: {
          worlds: 0,
          exactWorlds: 0,
          rollouts: 0,
          ddsSolves: 0,
          pimcPlayouts: 0,
          errors: 0,
          durationMs: Math.max(1, Math.round(performance.now() - started)),
        },
      };
    }
    const anchorIndex = request.anchorId != null
      ? candidates.findIndex((c) => c.id === request.anchorId)
      : -1;
    const neuralProbs = normalizeScores(candidates);
    const values = candidates.map(() => ({ scores: [], goals: [], tricks: [], weights: [] }));
    const worldRows = [];
    let ddsSolves = 0;
    let pimcPlayouts = 0;
    let errors = 0;
    let lastError = null;
    let completed = 0;

    const weightedMean = (arr, weights) => {
      if (!arr.length) return null;
      let sum = 0;
      let wSum = 0;
      for (let i = 0; i < arr.length; i += 1) {
        const w = weights[i] ?? 1;
        sum += arr[i] * w;
        wSum += w;
      }
      return wSum > 0 ? sum / wSum : mean(arr);
    };

    for (const sample of samples) {
      if (performance.now() >= deadline) break;
      const weight = sample.weight ?? 1;
      // Solve the 20-entry double-dummy table ONCE per sampled deal and reuse across all candidates (3-6x speedup).
      let sampleTable = null;
      let tableAttempted = false;
      const rowScores = new Array(candidates.length).fill(null);

      for (let index = 0; index < candidates.length; index += 1) {
        if (performance.now() >= deadline) break;
        const candidate = candidates[index];
        const action = actionForBidId(candidate.id);
        if (!action) continue;
        const rollout = rolloutAuction(sample.world, context, action, random);
        let declarerTricks = null;
        if (rollout.contract && options.dds && dds) {
          if (!tableAttempted) {
            tableAttempted = true;
            try {
              sampleTable = await dds.calcTable(dds.toPbn(sample.world), ddsTimeBudget(deadline));
              ddsSolves += 1;
            } catch (error) {
              errors += 1;
              lastError = error;
              dds = null;
            }
          }
          if (sampleTable) {
            declarerTricks = sampleTable[DENOMINATION_TO_DDS[rollout.contract.denomination] * 4 + rollout.contract.seat];
          }
        }
        if (rollout.contract && declarerTricks == null && options.pimc) {
          declarerTricks = simulateFromStart(sample.world, rollout.contract, random);
          pimcPlayouts += 1;
        }
        if (!rollout.contract) {
          rowScores[index] = 0;
          values[index].scores.push(0);
          values[index].goals.push(0.5);
          values[index].tricks.push(6.5);
          values[index].weights.push(weight);
          completed += 1;
        } else if (declarerTricks != null) {
          const declarerSide = rollout.contract.seat % 2 === context.seat % 2;
          const declarerVul = isSideVulnerable(context.vulnerability, rollout.contract.seat);
          const score = scoreContract(rollout.contract, declarerTricks, rollout.doubled || 0, declarerVul);
          const make = declarerTricks >= rollout.contract.level + 6 ? 1 : 0;
          const actorScore = declarerSide ? score : -score;
          rowScores[index] = actorScore;
          values[index].scores.push(actorScore);
          values[index].goals.push(declarerSide ? make : 1 - make);
          values[index].tricks.push(declarerSide ? declarerTricks : 13 - declarerTricks);
          values[index].weights.push(weight);
          completed += 1;
        }
      }
      if (rowScores.some((s) => s != null)) {
        worldRows.push({ weight, scores: rowScores });
      }
    }

    // Compute exact WBF IMP-scale expected value across solved worlds (both vs world mean and pairwise vs anchor).
    const expectedImps = new Array(candidates.length).fill(null);
    const pairwiseAnchorImps = new Array(candidates.length).fill(null);
    for (let index = 0; index < candidates.length; index += 1) {
      let impSum = 0;
      let impWeight = 0;
      let pairSum = 0;
      let pairWeight = 0;
      for (const row of worldRows) {
        const s = row.scores[index];
        if (s == null) continue;
        let refSum = 0;
        let refCount = 0;
        for (let j = 0; j < row.scores.length; j += 1) {
          if (row.scores[j] != null) {
            refSum += row.scores[j];
            refCount += 1;
          }
        }
        if (refCount > 0) {
          const ref = refSum / refCount;
          impSum += scoreToImps(s - ref) * row.weight;
          impWeight += row.weight;
        }
        if (anchorIndex >= 0 && row.scores[anchorIndex] != null) {
          pairSum += scoreToImps(s - row.scores[anchorIndex]) * row.weight;
          pairWeight += row.weight;
        }
      }
      if (impWeight > 0) expectedImps[index] = impSum / impWeight;
      if (pairWeight > 0) pairwiseAnchorImps[index] = pairSum / pairWeight;
    }

    const evaluated = candidates.map((candidate, index) => {
      const value = values[index];
      if (!value.scores.length) return { ...candidate, searchScore: null };
      const expectedScore = weightedMean(value.scores, value.weights);
      const goalProbability = weightedMean(value.goals, value.weights);
      const expectedTricks = weightedMean(value.tricks, value.weights);
      const expectedImp = expectedImps[index];
      const pairwiseImpVsAnchor = pairwiseAnchorImps[index];
      let searchScore = expectedImp != null
        ? clamp(0.5 + 0.5 * Math.tanh(expectedImp / 5.0), 0, 1)
        : searchUtility(expectedScore, goalProbability, expectedTricks);
      // Guard against reckless low-HCP penalty doubles of opponent 2-level+ contracts from noisy rollouts.
      if (candidate.id === 3 && highestBid && highestBid.seat % 2 !== context.seat % 2 && highestBid.level >= 2) {
        const oppSuitLen = highestBid.denomination < 4 && actorMetrics ? actorMetrics.shape[highestBid.denomination] : 0;
        const sideEverBid = calls.some((c) => c.seat % 2 === context.seat % 2 && c.type === "bid");
        const weakPenaltyHand = actorMetrics && actorMetrics.hcp <= 9 && oppSuitLen < 4;
        const strongTrumpStack = actorMetrics && oppSuitLen >= 5 && actorMetrics.hcp >= 10;
        const strongFiveLevelDefense = actorMetrics && highestBid.level >= 5 && actorMetrics.hcp >= 14;
        const isGameBid = highestBid.level >= 4 || (highestBid.level === 3 && highestBid.denomination === 4);
        const lightUncontestedGameDbl = isGameBid && !sideEverBid && actorMetrics && actorMetrics.hcp <= 13 && oppSuitLen <= 3;
        if ((weakPenaltyHand || lightUncontestedGameDbl) && (neuralProbs[index] ?? 0) < 0.45) {
          searchScore = clamp(searchScore - (isGameBid ? 0.38 : 0.22), 0, 1);
        } else if (isGameBid && !strongTrumpStack && !strongFiveLevelDefense && (neuralProbs[index] ?? 0) < 0.55 && goalProbability < (sideEverBid ? 0.78 : 0.84)) {
          const ntGame = highestBid.level === 3 && highestBid.denomination === 4;
          searchScore = clamp(searchScore - (ntGame ? 0.28 : 0.22), 0, 1);
        }
      }
      const candAction = actionForBidId(candidate.id);
      if (
        candAction?.type === "bid"
        && candAction.level >= 4
        && candAction.denomination < 4
        && actorMetrics
        && actorMetrics.hcp <= 8
        && actorMetrics.shape[candAction.denomination] <= 3
        && highestBid
        && highestBid.seat % 2 !== context.seat % 2
        && highestBid.level <= 3
        && calls.some((c) => c.seat === context.seat && c.type === "bid")
        && goalProbability < 0.55
      ) {
        searchScore = clamp(searchScore - 0.32, 0, 1);
      }
      // Track 1.2: Off-book disclosure-aware guards when BEN proposes unanchored suits or drops forcing calls.
      if (!restrictedPool && actorMetrics) {
        const partnerSeat = (context.seat + 2) % 4;
        const partnerBidSuits = new Set(
          calls.filter((c) => c.type === "bid" && c.seat === partnerSeat && c.denomination < 4).map((c) => c.denomination),
        );
        const oppBidSuits = new Set(
          calls.filter((c) => c.type === "bid" && c.seat % 2 !== context.seat % 2 && c.denomination < 4).map((c) => c.denomination),
        );
        if (
          candAction?.type === "bid"
          && candAction.level >= 4
          && candAction.denomination < 4
          && actorMetrics.shape[candAction.denomination] <= 3
          && !partnerBidSuits.has(candAction.denomination)
          && !oppBidSuits.has(candAction.denomination)
          && (neuralProbs[index] ?? 0) < 0.50
        ) {
          // Guard against unanchored 4+ level natural bids in a 3-card or shorter unbid suit.
          searchScore = clamp(searchScore - 0.30, 0, 1);
        }
        if (candAction?.type === "pass" && actorMetrics.hcp >= 8 && highestBid && highestBid.seat === partnerSeat) {
          const pBids = calls.filter((c) => c.type === "bid" && c.seat === partnerSeat);
          const firstBidIdx = calls.findIndex((c) => c.type === "bid");
          const partnerOpenedStrong2C = pBids.length === 1
            && pBids[0].level === 2
            && pBids[0].denomination === 0
            && calls.indexOf(pBids[0]) === firstBidIdx;
          const prevNonPassBeforePartner = calls.slice(0, calls.lastIndexOf(highestBid)).reverse().find((c) => c.type === "bid") || null;
          const partnerJumpShift = highestBid.denomination < 4
            && highestBid.level <= 3
            && prevNonPassBeforePartner
            && prevNonPassBeforePartner.seat === context.seat
            && prevNonPassBeforePartner.denomination !== highestBid.denomination
            && highestBid.level - (highestBid.denomination > prevNonPassBeforePartner.denomination ? prevNonPassBeforePartner.level : prevNonPassBeforePartner.level + 1) >= 1;
          const partnerCuebidOpp = highestBid.denomination < 4
            && highestBid.level <= 3
            && oppBidSuits.has(highestBid.denomination);
          if ((partnerOpenedStrong2C || partnerJumpShift || partnerCuebidOpp) && (neuralProbs[index] ?? 0) < 0.45) {
            searchScore = clamp(searchScore - 0.34, 0, 1);
          }
        }
      }
      return {
        ...candidate,
        expectedScore,
        expectedImp,
        pairwiseImpVsAnchor,
        goalProbability,
        expectedTricks,
        searchScore,
      };
    });
    if (evaluated.every((candidate) => candidate.searchScore == null) && (options.dds || options.pimc)) {
      throw new Error(`Hybrid auction search failed after ${errors} solver errors.`);
    }
    const ranked = combineCandidates(evaluated, options);
    return {
      selected: ranked[0].id,
      candidates: ranked,
      stats: {
        worlds: samples.length,
        exactWorlds: samples.filter((sample) => sample.exact).length,
        rollouts: completed,
        ddsSolves,
        pimcPlayouts,
        errors,
        lastError: lastError?.message || null,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
      },
    };
  }

  async function evaluateDecision(request, dds, suitc = null) {
    const options = {
      samples: 20,
      candidateCount: request.phase === "bid" ? 3 : 6,
      searchWeight: 0.78,
      pimcWeight: 0.1,
      playouts: 1,
      maxExactWorlds: 1024,
      suitc: true,
      ...request.options,
    };
    if (!options.search || (!options.dds && !options.pimc)) {
      const ranked = combineCandidates(request.candidates, { ...options, search: false });
      return {
        selected: request.phase === "bid" ? ranked[0].id : ranked[0].card,
        candidates: ranked,
        stats: { worlds: 0, exactWorlds: 0, ddsSolves: 0, suitcSolves: 0, pimcPlayouts: 0, rollouts: 0, errors: 0, durationMs: 1 },
      };
    }
    const now = performance.now();
    const deadline = now + clamp(Number(options.timeBudgetMs || 1200), 50, 10000);
    return request.phase === "bid"
      ? await evaluateBid(request, dds, deadline)
      : await evaluatePlay(request, dds, deadline, suitc);
  }

  async function estimateContractOdds(request, dds, { onProgress, isCancelled } = {}) {
    const started = performance.now();
    const ownSeat = Number(request?.ownSeat);
    if (!Number.isInteger(ownSeat) || ownSeat < 0 || ownSeat > 3) {
      throw new Error("Own seat must be North (0), East (1), South (2), or West (3).");
    }
    const ownCards = Array.isArray(request?.ownCards)
      ? [...new Set(request.ownCards.map((c) => Number(c)).filter((c) => Number.isInteger(c) && c >= 0 && c < 52))]
      : [];
    if (ownCards.length !== 13) {
      throw new Error(`Own hand must contain exactly 13 distinct cards (received ${ownCards.length}).`);
    }

    const dealer = Number.isInteger(request?.dealer) ? ((request.dealer % 4) + 4) % 4 : 0;
    const vulnerability = String(request?.vulnerability || "None");
    const auctionLog = Array.isArray(request?.auctionLog)
      ? request.auctionLog.filter((c) => c && ["bid", "pass", "double", "redouble"].includes(c.type))
      : [];
    const sampleCount = clamp(Math.round(Number(request?.sampleCount) || 48), 8, 200);
    const seed = request?.seed ?? hashString(JSON.stringify({ ownSeat, ownCards, dealer, vulnerability, auctionLog, sampleCount }));
    const random = mulberry32(seed);

    // Strictly blind information set: ONLY ownSeat's 13 cards + public auction calls.
    const ownSet = new Set(ownCards);
    const unseenDeck = ALL_CARDS.filter((card) => !ownSet.has(card));
    const hiddenSeats = [0, 1, 2, 3].filter((s) => s !== ownSeat);
    const hasAuction = auctionLog.length > 0;
    const simContext = {
      phase: "bid",
      useDisclosedMeanings: true,
      seat: ownSeat,
      dealer,
      vulnerability,
      auctionLog,
    };

    onProgress?.({ stage: "sampling", completed: 0, total: sampleCount });

    let sampledWorlds = [];
    let poolEvaluated = 0;
    let highMatchCount = 0;
    let maxLogL = 0;
    let avgLogL = 0;

    if (hasAuction) {
      const poolGoal = Number.isFinite(Number(request?.poolLimit)) && Number(request.poolLimit) > 0
        ? clamp(Math.round(Number(request.poolLimit)), sampleCount * 20, 14000)
        : clamp(sampleCount * 220, 4500, 14000);
      const seen = new Set();
      const candidates = [];
      for (let attempt = 0; attempt < poolGoal * 2 && candidates.length < poolGoal; attempt += 1) {
        if (attempt % 500 === 0 && isCancelled?.()) {
          throw new Error("Odds calculation cancelled.");
        }
        const pool = shuffled(unseenDeck, random);
        const world = [[], [], [], []];
        world[ownSeat] = [...ownCards];
        world[hiddenSeats[0]] = pool.slice(0, 13);
        world[hiddenSeats[1]] = pool.slice(13, 26);
        world[hiddenSeats[2]] = pool.slice(26, 39);
        const key = worldKey(world);
        if (seen.has(key)) continue;
        seen.add(key);
        const logL = auctionLogLikelihood(world, simContext);
        candidates.push({ world, logL });
      }
      poolEvaluated = candidates.length;
      maxLogL = -Infinity;
      for (const item of candidates) {
        if (item.logL > maxLogL) maxLogL = item.logL;
      }
      const tight = candidates.filter((item) => item.logL >= maxLogL - 2.2);
      const medium = candidates.filter((item) => item.logL >= maxLogL - 4.5);
      const loose = candidates.filter((item) => item.logL >= maxLogL - 8.0);
      highMatchCount = tight.length;
      const poolForDraw = tight.length >= sampleCount
        ? tight
        : medium.length >= sampleCount
          ? medium
          : loose.length >= sampleCount
            ? loose
            : candidates;

      // Calibrated Gumbel-top-K posterior sampling without replacement over auction-matching worlds
      const temp = 2.0;
      const keyed = poolForDraw.map((item) => {
        const u = Math.max(1e-12, Math.min(1 - 1e-12, random()));
        const gumbel = -Math.log(-Math.log(u));
        return { item, key: (item.logL - maxLogL) * temp + gumbel };
      });
      keyed.sort((left, right) => right.key - left.key);
      sampledWorlds = keyed.slice(0, sampleCount).map((entry) => entry.item);
      avgLogL = sampledWorlds.length
        ? sampledWorlds.reduce((sum, item) => sum + item.logL, 0) / sampledWorlds.length
        : 0;
    } else {
      const seen = new Set();
      for (let attempt = 0; attempt < sampleCount * 10 && sampledWorlds.length < sampleCount; attempt += 1) {
        const pool = shuffled(unseenDeck, random);
        const world = [[], [], [], []];
        world[ownSeat] = [...ownCards];
        world[hiddenSeats[0]] = pool.slice(0, 13);
        world[hiddenSeats[1]] = pool.slice(13, 26);
        world[hiddenSeats[2]] = pool.slice(26, 39);
        const key = worldKey(world);
        if (seen.has(key)) continue;
        seen.add(key);
        sampledWorlds.push({ world, logL: 0 });
      }
      poolEvaluated = sampledWorlds.length;
      highMatchCount = sampledWorlds.length;
    }

    // Aggregate 5 strains x 4 declarers double-dummy trick counts across all sampled worlds
    const trickCounts = Array.from({ length: 5 }, () =>
      Array.from({ length: 4 }, () => Array(14).fill(0)),
    );
    const trickSum = Array.from({ length: 5 }, () => Array(4).fill(0));
    const trickSqSum = Array.from({ length: 5 }, () => Array(4).fill(0));
    const scoreSums = Array.from({ length: 5 }, () =>
      Array.from({ length: 4 }, () => Array(8).fill(0)),
    );

    // Seat posterior hand statistics across solved worlds
    const seatHcpLists = [[], [], [], []];
    const seatShapeSums = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];

    let solved = 0;
    let ddsSolves = 0;
    let pimcFallback = 0;
    let errors = 0;

    for (let i = 0; i < sampledWorlds.length; i += 1) {
      if (isCancelled?.()) {
        throw new Error("Odds calculation cancelled.");
      }
      const { world } = sampledWorlds[i];
      let table = null;
      if (dds) {
        try {
          table = await dds.calcTable(dds.toPbn(world), 5000);
          ddsSolves += 1;
        } catch {
          errors += 1;
          table = null;
        }
      }
      if (!table) {
        // Fallback: fast single-dummy simulation for each strain/declarer
        table = Array(20).fill(0);
        for (let denom = 0; denom < 5; denom += 1) {
          for (let decl = 0; decl < 4; decl += 1) {
            const tricks = simulateFromStart(world, { level: 1, denomination: denom, seat: decl }, random);
            table[DENOMINATION_TO_DDS[denom] * 4 + decl] = tricks;
          }
        }
        pimcFallback += 1;
      }

      for (let s = 0; s < 4; s += 1) {
        const m = handMetrics(world[s]);
        seatHcpLists[s].push(m.hcp);
        for (let suit = 0; suit < 4; suit += 1) {
          seatShapeSums[s][suit] += m.shape[suit];
        }
      }

      for (let denom = 0; denom < 5; denom += 1) {
        const ddsRow = DENOMINATION_TO_DDS[denom] * 4;
        for (let decl = 0; decl < 4; decl += 1) {
          const tricks = clamp(Math.round(table[ddsRow + decl] ?? 0), 0, 13);
          trickCounts[denom][decl][tricks] += 1;
          trickSum[denom][decl] += tricks;
          trickSqSum[denom][decl] += tricks * tricks;
          const vul = isSideVulnerable(vulnerability, decl);
          for (let level = 1; level <= 7; level += 1) {
            scoreSums[denom][decl][level] += scoreContract({ level, denomination: denom, seat: decl }, tricks, 0, vul);
          }
        }
      }
      solved += 1;
      if (onProgress) {
        onProgress({ stage: "solving", completed: solved, total: sampledWorlds.length });
      }
    }

    if (solved === 0) {
      throw new Error("Could not solve any sampled deals.");
    }

    const byStrainDeclarer = Array.from({ length: 5 }, (_, denom) =>
      Array.from({ length: 4 }, (_, decl) => {
        const counts = trickCounts[denom][decl];
        const meanTricks = trickSum[denom][decl] / solved;
        const variance = Math.max(0, (trickSqSum[denom][decl] / solved) - (meanTricks * meanTricks));
        const stdTricks = Math.sqrt(variance);
        const makeCounts = Array(8).fill(0);
        const makeProb = Array(8).fill(0);
        const expectedScore = Array(8).fill(0);
        for (let level = 1; level <= 7; level += 1) {
          const targetTricks = level + 6;
          let made = 0;
          for (let t = targetTricks; t <= 13; t += 1) made += counts[t];
          makeCounts[level] = made;
          makeProb[level] = made / solved;
          expectedScore[level] = scoreSums[denom][decl][level] / solved;
        }
        return {
          trickCounts: counts,
          makeCounts,
          makeProb,
          meanTricks,
          stdTricks,
          expectedScore,
        };
      }),
    );

    const seatStats = [0, 1, 2, 3].map((s) => {
      const sorted = [...seatHcpLists[s]].sort((a, b) => a - b);
      const meanHcp = sorted.reduce((acc, v) => acc + v, 0) / sorted.length;
      const p10 = sorted[Math.floor((sorted.length - 1) * 0.1)] ?? sorted[0] ?? 0;
      const p90 = sorted[Math.floor((sorted.length - 1) * 0.9)] ?? sorted[sorted.length - 1] ?? 0;
      return {
        seat: s,
        known: s === ownSeat,
        meanHcp,
        minHcp: sorted[0] ?? 0,
        maxHcp: sorted[sorted.length - 1] ?? 0,
        p10Hcp: p10,
        p90Hcp: p90,
        meanShape: seatShapeSums[s].map((sum) => sum / solved),
      };
    });

    // Optional post-hoc full-deal double-dummy reference (NEVER touched during sampling above)
    let actualTricks = null;
    if (
      Array.isArray(request?.actualHands)
      && request.actualHands.length === 4
      && request.actualHands.every((h) => Array.isArray(h) && h.length === 13)
      && dds
    ) {
      const flat = request.actualHands.flat();
      if (new Set(flat).size === 52) {
        try {
          const actualTable = await dds.calcTable(dds.toPbn(request.actualHands), 5000);
          actualTricks = Array.from({ length: 5 }, (_, denom) =>
            Array.from({ length: 4 }, (_, decl) => clamp(Math.round(actualTable[DENOMINATION_TO_DDS[denom] * 4 + decl] ?? 0), 0, 13)),
          );
        } catch {
          actualTricks = null;
        }
      }
    }

    return {
      ownSeat,
      dealer,
      vulnerability,
      solved,
      byStrainDeclarer,
      seatStats,
      actualTricks,
      diagnostics: {
        sampleCount: solved,
        poolEvaluated,
        highMatchCount,
        ddsSolves,
        pimcFallback,
        errors,
        avgLogL,
        maxLogL,
        hasAuction,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
      },
    };
  }

  const api = {
    actionForBidId,
    auctionComplete,
    bestFrontVector,
    bidIdForAction,
    canonicalLegalCards,
    chooseHeuristicBid,
    chooseSingleDummyDefenderCard,
    combineCandidates,
    computeRunningWinnerPressure,
    doubledState,
    estimateContractOdds,
    evaluateDecision,
    handMetrics,
    inferVoids,
    legalBidIds,
    legalCards,
    minMergeFronts,
    mulberry32,
    neuralBeliefLogWeight,
    paretoPruneFront,
    parseRequiresExpression,
    publicPlayedCards,
    rolloutAuction,
    sampleWorlds,
    scoreContract,
    scoreParsedMeaning,
    selectDistinctCandidates,
    simulateFromStart,
    simulateImperfectWorld,
    simulateWorld,
    solveAlphaMu,
    solveSingleSuitLite,
    trickWinner,
    unionFronts,
  };
  root.HybridWorkerCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
