import {
  DENOMINATION_SHORT,
  EAST,
  NORTH,
  SOUTH,
  WEST,
  cardRank,
  cardSuit,
} from "./game.js";
import { bidIdForAction } from "./ben_features.js";

export const DEFAULT_TDSL_URL = "./assets/systems/brill_minus.tdsl";
export const TDSL_CUSTOM_STORAGE_KEY = "bridgeRoom.tdslCustomSource.v1";
export const DEFAULT_TDSL_SYSTEM_ID = "brill_minus";
export const FALLBACK_NODE_NAME = "__FALLBACK__";

export const TDSL_SYSTEMS = {
  brill_minus: {
    id: "brill_minus",
    label: "Brill minus",
    fileName: "brill_minus.tdsl",
    url: "./assets/systems/brill_minus.tdsl",
    storageKey: TDSL_CUSTOM_STORAGE_KEY,
  },
  blue_club: {
    id: "blue_club",
    label: "Blue Club",
    fileName: "blue_club.tdsl",
    url: "./assets/systems/blue_club.tdsl",
    storageKey: "bridgeRoom.tdslCustomSource.blue_club.v1",
  },
  precision: {
    id: "precision",
    label: "Precision",
    fileName: "precision.tdsl",
    url: "./assets/systems/precision.tdsl",
    storageKey: "bridgeRoom.tdslCustomSource.precision.v1",
  },
};

export function normalizeTdslSystemId(systemId) {
  const key = String(systemId || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(TDSL_SYSTEMS, key) ? key : DEFAULT_TDSL_SYSTEM_ID;
}

export function getTdslSystemMeta(systemId) {
  return TDSL_SYSTEMS[normalizeTdslSystemId(systemId)];
}

const CALL_DENOM_TO_TOKEN = ["C", "D", "H", "S", "NT"];
const TOKEN_TO_DENOM = { C: 0, D: 1, H: 2, S: 3, NT: 4, N: 4 };

export function parseTdslCall(rawToken) {
  const token = String(rawToken || "").trim().toUpperCase();
  if (token === "PASS" || token === "P" || token === "--") {
    return { token: "PASS", action: { type: "pass" } };
  }
  if (token === "X" || token === "DB" || token === "DBL" || token === "DOUBLE") {
    return { token: "X", action: { type: "double" } };
  }
  if (token === "XX" || token === "RD" || token === "RDBL" || token === "REDOUBLE") {
    return { token: "XX", action: { type: "redouble" } };
  }
  const match = token.match(/^([1-7])(C|D|H|S|NT|N)$/);
  if (!match) {
    throw new Error(`Invalid TDSL call token: "${rawToken}"`);
  }
  const level = Number(match[1]);
  const denomination = TOKEN_TO_DENOM[match[2]];
  const canonical = `${level}${CALL_DENOM_TO_TOKEN[denomination]}`;
  return {
    token: canonical,
    action: {
      type: "bid",
      level,
      denomination,
      label: `${level}${DENOMINATION_SHORT[denomination]}`,
    },
  };
}

export function auctionEntryToTdslToken(entry) {
  if (!entry || typeof entry !== "object") return null;
  if (entry.type === "pass") return "PASS";
  if (entry.type === "double") return "X";
  if (entry.type === "redouble") return "XX";
  if (entry.type === "bid") {
    if (Number.isInteger(entry.level) && Number.isInteger(entry.denomination)) {
      return `${entry.level}${CALL_DENOM_TO_TOKEN[entry.denomination]}`;
    }
    if (typeof entry.text === "string") {
      const cleaned = entry.text
        .trim()
        .toUpperCase()
        .replace("♣", "C")
        .replace("♦", "D")
        .replace("♥", "H")
        .replace("♠", "S");
      try {
        return parseTdslCall(cleaned).token;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function auctionLogToTdslTokens(auctionLog = []) {
  const tokens = [];
  for (const entry of auctionLog) {
    const token = auctionEntryToTdslToken(entry);
    if (token) tokens.push(token);
  }
  return tokens;
}

function isSeatVulnerable(vulnerability, seat) {
  const vul = String(vulnerability || "None").trim().toUpperCase();
  if (vul === "BOTH" || vul === "ALL") return true;
  if (vul === "NS" || vul === "N-S") return seat === NORTH || seat === SOUTH;
  if (vul === "EW" || vul === "E-W") return seat === EAST || seat === WEST;
  return false;
}

/**
 * Exact JS port of ed2k/bid src/bid/features.py BridgeFeatures for TDSL evaluation.
 */
export function extractTdslFeatures(cards, auctionLog = [], { seat = SOUTH, vulnerability = "None" } = {}) {
  // Suit buckets indexed as 0:C, 1:D, 2:H, 3:S matching web/game.js
  const suits = [[], [], [], []];
  for (const card of cards || []) {
    const s = cardSuit(card);
    if (s >= 0 && s < 4) suits[s].push(cardRank(card));
  }

  const hcpForRank = (r) => (r === 14 ? 4 : r === 13 ? 3 : r === 12 ? 2 : r === 11 ? 1 : 0);
  const suitStats = (ranks) => {
    let hcp = 0;
    let hasAce = false;
    let hasKing = false;
    let hasQueen = false;
    let hasJack = false;
    let hasTen = false;
    let controls = 0;
    for (const r of ranks) {
      hcp += hcpForRank(r);
      if (r === 14) {
        hasAce = true;
        controls += 2;
      } else if (r === 13) {
        hasKing = true;
        controls += 1;
      } else if (r === 12) hasQueen = true;
      else if (r === 11) hasJack = true;
      else if (r === 10) hasTen = true;
    }
    const len = ranks.length;
    const top2 = (hasAce ? 1 : 0) + (hasKing ? 1 : 0);
    const top3 = top2 + (hasQueen ? 1 : 0);

    let stopper = 0;
    if (hasAce) stopper = 2;
    else if (hasKing && len >= 2) stopper = 2;
    else if (hasQueen && len >= 3) stopper = 1;
    else if (hasJack && hasTen && len >= 3) stopper = 1;

    let ltc = 0;
    if (len === 1) {
      if (!hasAce) ltc += 1;
    } else if (len === 2) {
      if (!hasAce) ltc += 1;
      if (!hasKing) ltc += 1;
    } else if (len >= 3) {
      if (!hasAce) ltc += 1;
      if (!hasKing) ltc += 1;
      if (!hasQueen) ltc += 1;
    }

    let quickTricks = 0;
    if (hasAce && hasKing) quickTricks = 2.0;
    else if (hasAce && hasQueen) quickTricks = 1.5;
    else if (hasAce) quickTricks = 1.0;
    else if (hasKing && hasQueen) quickTricks = 1.0;
    else if (hasKing && len >= 2) quickTricks = 0.5;

    let distPoints = 0;
    if (len === 0) distPoints = 3;
    else if (len === 1) distPoints = 2;
    else if (len === 2) distPoints = 1;
    const shortHonorPenalty = len < 3 && (hasAce || hasKing || hasQueen || hasJack) ? 1 : 0;

    return {
      len,
      hcp,
      controls,
      top2,
      top3,
      stopper,
      ltc,
      quickTricks,
      distPoints,
      shortHonorPenalty,
      hasAce,
      hasKing,
      hasQueen,
      hasJack,
      hasTen,
    };
  };

  const c = suitStats(suits[0]);
  const d = suitStats(suits[1]);
  const h = suitStats(suits[2]);
  const s = suitStats(suits[3]);

  const lens = [s.len, h.len, d.len, c.len];
  const sortedDesc = [...lens].sort((a, b) => b - a);
  const longest = sortedDesc[0];
  const secondLongest = sortedDesc[1];
  const thirdLongest = sortedDesc[2];
  const shortest = sortedDesc[3];
  const shapeKey = sortedDesc.join("");

  const isBalanced = shapeKey === "4333" || shapeKey === "4432" || shapeKey === "5332";
  const isSemiBalanced = isBalanced || shapeKey === "5422" || shapeKey === "6322";

  let voidCount = 0;
  let singletonCount = 0;
  let doubletonCount = 0;
  for (const len of lens) {
    if (len === 0) voidCount += 1;
    else if (len === 1) singletonCount += 1;
    else if (len === 2) doubletonCount += 1;
  }

  const hcp = s.hcp + h.hcp + d.hcp + c.hcp;
  const controls = s.controls + h.controls + d.controls + c.controls;
  const losingTrickCount = s.ltc + h.ltc + d.ltc + c.ltc;
  const quickTricks = s.quickTricks + h.quickTricks + d.quickTricks + c.quickTricks;
  const totalPoints =
    hcp +
    (s.distPoints + h.distPoints + d.distPoints + c.distPoints) -
    (s.shortHonorPenalty + h.shortHonorPenalty + d.shortHonorPenalty + c.shortHonorPenalty);

  const tokens = auctionLogToTdslTokens(auctionLog);
  const auctionLen = tokens.length;
  const isOpening = !tokens.some((tok) => tok !== "PASS");
  const rule20Total = hcp + longest + secondLongest;
  const thirdOrFourth = isOpening && auctionLen >= 2;
  const needQt = thirdOrFourth ? 1.5 : 2.0;
  const ruleOf21 = rule20Total >= 21 && quickTricks >= needQt;

  return {
    hcp,
    major_hcp: h.hcp + s.hcp,
    minor_hcp: c.hcp + d.hcp,
    spade_hcp: s.hcp,
    heart_hcp: h.hcp,
    diamond_hcp: d.hcp,
    club_hcp: c.hcp,

    spade_len: s.len,
    heart_len: h.len,
    diamond_len: d.len,
    club_len: c.len,

    longest_suit_len: longest,
    second_longest_len: secondLongest,
    third_longest_len: thirdLongest,
    shortest_suit_len: shortest,
    shape_pattern: shapeKey,

    spade_is_longest: s.len === longest,
    heart_is_longest: h.len === longest,
    diamond_is_longest: d.len === longest,
    club_is_longest: c.len === longest,

    s_is_best_major: s.len >= h.len,
    h_is_best_major: h.len >= s.len,
    d_is_best_minor: d.len >= c.len,
    c_is_best_minor: c.len >= d.len,

    is_balanced: isBalanced,
    is_semi_balanced: isSemiBalanced,
    is_unbalanced: !isSemiBalanced,

    void_count: voidCount,
    singleton_count: singletonCount,
    doubleton_count: doubletonCount,
    has_void: voidCount > 0,
    has_singleton: singletonCount > 0,

    controls,
    ace_count: (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0),
    ace_topology: (() => {
      const aces = (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0);
      if (aces !== 2) return "NONE";
      if ((s.hasAce && h.hasAce) || (d.hasAce && c.hasAce)) return "RANK";
      if ((s.hasAce && c.hasAce) || (h.hasAce && d.hasAce)) return "COLOR";
      return "MIXED";
    })(),
    rkcb_h_kc: (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0) + (h.hasKing ? 1 : 0),
    rkcb_s_kc: (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0) + (s.hasKing ? 1 : 0),
    rkcb_d_kc: (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0) + (d.hasKing ? 1 : 0),
    rkcb_c_kc: (s.hasAce ? 1 : 0) + (h.hasAce ? 1 : 0) + (d.hasAce ? 1 : 0) + (c.hasAce ? 1 : 0) + (c.hasKing ? 1 : 0),
    h_has_queen: h.hasQueen,
    s_has_queen: s.hasQueen,
    d_has_queen: d.hasQueen,
    c_has_queen: c.hasQueen,
    h_has_king: h.hasKing,
    s_has_king: s.hasKing,
    d_has_king: d.hasKing,
    c_has_king: c.hasKing,
    king_count: (s.hasKing ? 1 : 0) + (h.hasKing ? 1 : 0) + (d.hasKing ? 1 : 0) + (c.hasKing ? 1 : 0),
    queen_count: (s.hasQueen ? 1 : 0) + (h.hasQueen ? 1 : 0) + (d.hasQueen ? 1 : 0) + (c.hasQueen ? 1 : 0),
    jack_count: (s.hasJack ? 1 : 0) + (h.hasJack ? 1 : 0) + (d.hasJack ? 1 : 0) + (c.hasJack ? 1 : 0),

    s_top2_honors: s.top2,
    h_top2_honors: h.top2,
    d_top2_honors: d.top2,
    c_top2_honors: c.top2,

    s_top3_honors: s.top3,
    h_top3_honors: h.top3,
    d_top3_honors: d.top3,
    c_top3_honors: c.top3,

    s_stopper: s.stopper,
    h_stopper: h.stopper,
    d_stopper: d.stopper,
    c_stopper: c.stopper,

    total_points: totalPoints,
    losing_trick_count: losingTrickCount,
    quick_tricks: quickTricks,
    rule20_total: rule20Total,
    rule_of_21: ruleOf21,

    auction_len: auctionLen,
    is_opening: isOpening,
    is_vulnerable: isSeatVulnerable(vulnerability, seat),
  };
}

function parseConditionValue(raw) {
  const s = raw.trim();
  if (s === "True" || s === "true") return true;
  if (s === "False" || s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseCondition(rawCond) {
  const match = rawCond.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(==|!=|>=|<=|>|<)\s*(.+)$/);
  if (!match) {
    throw new Error(`Malformed TDSL condition: "${rawCond}"`);
  }
  return {
    key: match[1],
    op: match[2],
    value: parseConditionValue(match[3]),
    raw: rawCond.trim(),
  };
}

function evalCondition(cond, feats) {
  if (!Object.prototype.hasOwnProperty.call(feats, cond.key)) return false;
  const actual = feats[cond.key];
  const expected = cond.value;
  switch (cond.op) {
    case "==":
      return actual === expected;
    case "!=":
      return actual !== expected;
    case ">=":
      return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    case "<=":
      return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case ">":
      return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "<":
      return typeof actual === "number" && typeof expected === "number" && actual < expected;
    default:
      return false;
  }
}

function parseRuleLine(line) {
  const headerMatch = line.match(/^RULE\s+(\S+):\s*(.*)$/);
  if (!headerMatch) throw new Error(`Malformed RULE line: "${line}"`);
  const ruleId = headerMatch[1];
  const rest = headerMatch[2].trim();
  const arrowIndex = rest.lastIndexOf("->");
  if (arrowIndex === -1) throw new Error(`RULE line missing "-> <CALL>": "${line}"`);

  let lhs = rest.slice(0, arrowIndex).trim();
  const callTok = rest.slice(arrowIndex + 2).trim();
  const parsedCall = parseTdslCall(callTok);

  let priority = 10;
  const prioMatch = lhs.match(/^PRIORITY\s+(-?\d+)\b\s*(.*)$/);
  if (prioMatch) {
    priority = Number(prioMatch[1]);
    lhs = prioMatch[2].trim();
  }

  let isNegative = false;
  if (lhs === "NOT" || lhs.startsWith("NOT ")) {
    isNegative = true;
    lhs = lhs.slice(3).trim();
  }

  const conditions = [];
  if (lhs.startsWith("IF ")) {
    const condStr = lhs.slice(3).trim();
    if (condStr && condStr.toUpperCase() !== "TRUE") {
      for (const part of condStr.split(",")) {
        if (part.trim()) conditions.push(parseCondition(part));
      }
    }
  } else if (lhs) {
    throw new Error(`Unexpected clause "${lhs}" in RULE line: "${line}"`);
  }

  return {
    ruleId,
    priority,
    isNegative,
    conditions,
    callToken: parsedCall.token,
    action: parsedCall.action,
  };
}

/**
 * Parse .tdsl text into a prefix-tree bidding system matching ed2k/bid TreeDSL.
 * Supports top-level `IMPORT <systemId>` and cross-system `ON <call>: GOTO <systemId>::<node>`.
 */
export function parseTreeDsl(text, { importedTrees = null } = {}) {
  let name = "tree_dsl";
  let fallbackPath = null;
  const imports = [];
  const nodes = new Map();
  let rootName = "root";
  let ruleCount = 0;

  const stack = []; // { indent, node }
  const lines = String(text || "").split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const lineno = index + 1;
    const rawLine = lines[index];
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.replace(/^[ \t]+/, "").length;
    if (rawLine.slice(0, indent).includes("\t")) {
      throw new Error(`TDSL line ${lineno}: tabs are not supported in indentation.`);
    }

    while (stack.length && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }

    if (!stack.length) {
      if (stripped.startsWith("SYSTEM ")) {
        name = stripped.slice("SYSTEM ".length).trim();
        continue;
      }
      if (stripped.startsWith("FALLBACK ")) {
        fallbackPath = stripped.slice("FALLBACK ".length).trim();
        continue;
      }
      if (stripped.startsWith("IMPORT ")) {
        const rawImport = stripped.slice("IMPORT ".length).trim();
        const importKey = rawImport.toLowerCase();
        if (!rawImport || !Object.prototype.hasOwnProperty.call(TDSL_SYSTEMS, importKey)) {
          throw new Error(`TDSL line ${lineno}: unknown IMPORT system "${rawImport}".`);
        }
        if (!imports.includes(importKey)) imports.push(importKey);
        continue;
      }
      const nodeMatch = stripped.match(/^NODE\s+(\S+):$/);
      if (nodeMatch) {
        const nodeName = nodeMatch[1];
        if (nodeName === FALLBACK_NODE_NAME) {
          throw new Error(`TDSL line ${lineno}: reserved node name ${FALLBACK_NODE_NAME}.`);
        }
        let node = nodes.get(nodeName);
        if (!node) {
          node = { name: nodeName, rules: [], transitions: new Map(), isNamed: true };
          nodes.set(nodeName, node);
        }
        stack.push({ indent, node });
        continue;
      }
      throw new Error(`TDSL line ${lineno}: unexpected top-level directive "${stripped}"`);
    }

    const parent = stack[stack.length - 1].node;
    if (stripped.startsWith("RULE ")) {
      parent.rules.push(parseRuleLine(stripped));
      ruleCount += 1;
      continue;
    }

    const gotoMatch = stripped.match(/^ON\s+([^:]+):\s*GOTO\s+(\S+)$/);
    if (gotoMatch) {
      const rawTok = gotoMatch[1].trim();
      const callTok = rawTok === "*" ? "*" : parseTdslCall(rawTok).token;
      const targetName = gotoMatch[2].trim();
      parent.transitions.set(callTok, targetName);
      continue;
    }

    const onMatch = stripped.match(/^ON\s+([^:]+):$/);
    if (onMatch) {
      const rawTok = onMatch[1].trim();
      if (rawTok === "*") {
        throw new Error(`TDSL line ${lineno}: ON * requires GOTO <node>.`);
      }
      const callTok = parseTdslCall(rawTok).token;
      const childName = `${parent.name}/${callTok}`;
      if (nodes.has(childName)) {
        throw new Error(`TDSL line ${lineno}: duplicate child branch "${childName}".`);
      }
      const child = { name: childName, rules: [], transitions: new Map(), isNamed: false };
      nodes.set(childName, child);
      parent.transitions.set(callTok, childName);
      stack.push({ indent, node: child });
      continue;
    }

    throw new Error(`TDSL line ${lineno}: unrecognized statement "${stripped}"`);
  }

  if (!nodes.has(rootName)) {
    rootName = nodes.size ? nodes.keys().next().value : "root";
    if (!nodes.has(rootName)) {
      nodes.set(rootName, { name: rootName, rules: [], transitions: new Map(), isNamed: true });
    }
  }

  for (const [nodeName, node] of nodes.entries()) {
    for (const [callTok, target] of node.transitions.entries()) {
      if (target === FALLBACK_NODE_NAME) continue;
      const sepIdx = target.indexOf("::");
      if (sepIdx !== -1) {
        const refSys = target.slice(0, sepIdx).trim().toLowerCase();
        const refNode = target.slice(sepIdx + 2).trim();
        if (!refSys || !refNode) {
          throw new Error(`TDSL node "${nodeName}" transition ON ${callTok} has malformed cross-system target "${target}".`);
        }
        if (!imports.includes(refSys)) {
          throw new Error(`TDSL node "${nodeName}" transition ON ${callTok} targets "${target}" without declaring "IMPORT ${refSys}".`);
        }
        continue;
      }
      if (!nodes.has(target)) {
        throw new Error(`TDSL node "${nodeName}" transition ON ${callTok} targets unknown node "${target}".`);
      }
    }
  }

  const tree = {
    name,
    fallbackPath,
    imports,
    importedTrees: new Map(),
    rootName,
    nodes,
    nodeCount: nodes.size,
    namedNodeCount: [...nodes.values()].filter((n) => n.isNamed).length,
    ruleCount,
  };

  if (importedTrees) {
    linkTdslImports(tree, importedTrees);
  }

  return tree;
}

/**
 * Links parsed imported trees onto a parent TDSL tree and validates that all
 * cross-system `GOTO <system>::<node>` targets exist in their imported trees.
 */
export function linkTdslImports(tree, importedTrees) {
  if (!tree || !tree.nodes) return tree;
  if (!(tree.importedTrees instanceof Map)) {
    tree.importedTrees = new Map();
  }
  const entries = importedTrees instanceof Map
    ? [...importedTrees.entries()]
    : Object.entries(importedTrees || {});
  for (const [rawKey, refTree] of entries) {
    if (!refTree || !refTree.nodes) continue;
    const key = String(rawKey || "").trim().toLowerCase();
    if (!key) continue;
    tree.importedTrees.set(key, refTree);
  }

  for (const [nodeName, node] of tree.nodes.entries()) {
    for (const [callTok, target] of node.transitions.entries()) {
      const sepIdx = typeof target === "string" ? target.indexOf("::") : -1;
      if (sepIdx === -1) continue;
      const refSys = target.slice(0, sepIdx).trim().toLowerCase();
      const refNode = target.slice(sepIdx + 2).trim();
      const refTree = tree.importedTrees.get(refSys);
      if (refTree && !refTree.nodes.has(refNode)) {
        throw new Error(`TDSL node "${nodeName}" transition ON ${callTok} targets unknown node "${refNode}" in imported system "${refSys}".`);
      }
    }
  }
  return tree;
}

/**
 * Indexes all NODE and nested ON <call>: sections with 0-based inclusive line ranges
 * so users can browse, jump to the active auction node, and edit focused sections.
 */
export function indexTdslSections(text) {
  const lines = String(text || "").split(/\r?\n/);
  const sections = [];
  const stack = []; // { indent, section }

  const closeTop = (exclusiveEndLine) => {
    const top = stack.pop();
    if (!top) return;
    let end = Math.max(top.section.startLine, exclusiveEndLine - 1);
    while (end > top.section.startLine && !lines[end].trim()) {
      end -= 1;
    }
    top.section.endLine = end;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.replace(/^[ \t]+/, "").length;
    while (stack.length && indent <= stack[stack.length - 1].indent) {
      closeTop(i);
    }

    if (!stack.length) {
      const nodeMatch = stripped.match(/^NODE\s+(\S+):$/);
      if (nodeMatch) {
        const name = nodeMatch[1];
        const section = {
          name,
          displayPath: name,
          depth: 0,
          isNamed: true,
          indent,
          startLine: i,
          endLine: i,
          ruleCount: 0,
        };
        sections.push(section);
        stack.push({ indent, section });
      }
      continue;
    }

    const parent = stack[stack.length - 1].section;
    if (stripped.startsWith("RULE ")) {
      for (const item of stack) {
        item.section.ruleCount += 1;
      }
      continue;
    }

    const onMatch = stripped.match(/^ON\s+([^:]+):$/);
    if (onMatch) {
      const rawTok = onMatch[1].trim();
      let callTok = rawTok.toUpperCase();
      try {
        if (rawTok !== "*") callTok = parseTdslCall(rawTok).token;
      } catch {
        // Keep raw token when indexing in-progress edits
      }
      const name = `${parent.name}/${callTok}`;
      const section = {
        name,
        displayPath: `${parent.displayPath} → ${callTok}`,
        depth: stack.length,
        isNamed: false,
        indent,
        startLine: i,
        endLine: i,
        ruleCount: 0,
      };
      sections.push(section);
      stack.push({ indent, section });
    }
  }

  while (stack.length) {
    closeTop(lines.length);
  }

  return sections;
}

function resolveTdslTransition(currentTree, rootTree, target) {
  if (!target || target === FALLBACK_NODE_NAME) return null;
  const sepIdx = target.indexOf("::");
  if (sepIdx !== -1) {
    const refSys = target.slice(0, sepIdx).trim().toLowerCase();
    const refNode = target.slice(sepIdx + 2).trim();
    const nextTree = currentTree?.importedTrees?.get(refSys) || rootTree?.importedTrees?.get(refSys) || null;
    if (nextTree && nextTree.nodes && nextTree.nodes.has(refNode)) {
      return { tree: nextTree, nodeName: refNode };
    }
    return null;
  }
  if (currentTree && currentTree.nodes && currentTree.nodes.has(target)) {
    return { tree: currentTree, nodeName: target };
  }
  return null;
}

export function traceTdslNode(tree, historyTokens) {
  let currentTree = tree;
  let current = tree.rootName;
  const path = [];
  for (const tok of historyTokens) {
    path.push(tok);
    const node = currentTree && current !== FALLBACK_NODE_NAME ? currentTree.nodes.get(current) : null;
    if (!node) {
      current = FALLBACK_NODE_NAME;
      currentTree = null;
      continue;
    }
    let resolved = resolveTdslTransition(currentTree, tree, node.transitions.get(tok));
    if (!resolved) {
      resolved = resolveTdslTransition(currentTree, tree, node.transitions.get("*"));
    }
    if (!resolved) {
      current = FALLBACK_NODE_NAME;
      currentTree = null;
    } else {
      currentTree = resolved.tree;
      current = resolved.nodeName;
    }
  }
  const delegated = Boolean(currentTree && currentTree !== tree && current !== FALLBACK_NODE_NAME);
  const resolvedNode = currentTree && current !== FALLBACK_NODE_NAME ? currentTree.nodes.get(current) || null : null;
  return {
    nodeName: delegated ? `${currentTree.name}::${current}` : current,
    localNodeName: current,
    node: resolvedNode,
    ownerTree: currentTree,
    ownerSystemName: currentTree?.name || tree?.name || DEFAULT_TDSL_SYSTEM_ID,
    delegated,
    pathTokens: path,
  };
}

function ruleMatches(rule, feats) {
  for (const cond of rule.conditions) {
    if (!evalCondition(cond, feats)) return false;
  }
  return true;
}

function computeLegalCallSet(context) {
  if (Array.isArray(context.legalBidIds) && context.legalBidIds.length > 0) {
    return new Set(context.legalBidIds);
  }
  return null;
}

const TDSL_TO_BRILL_FIELD = {
  hcp: ["hcp", "HCP"],
  spade_len: ["S", "S"],
  heart_len: ["H", "H"],
  diamond_len: ["D", "D"],
  club_len: ["C", "C"],
  spade_hcp: ["S_hcp", "S_hcp"],
  heart_hcp: ["H_hcp", "H_hcp"],
  diamond_hcp: ["D_hcp", "D_hcp"],
  club_hcp: ["C_hcp", "C_hcp"],
  major_hcp: ["major_hcp", "major_hcp"],
  minor_hcp: ["minor_hcp", "minor_hcp"],
  s_top2_honors: ["S_top2", "S_top2"],
  h_top2_honors: ["H_top2", "H_top2"],
  d_top2_honors: ["D_top2", "D_top2"],
  c_top2_honors: ["C_top2", "C_top2"],
  s_top3_honors: ["S_top3", "S_top3"],
  h_top3_honors: ["H_top3", "H_top3"],
  d_top3_honors: ["D_top3", "D_top3"],
  c_top3_honors: ["C_top3", "C_top3"],
  s_stopper: ["S_stopper", "S_stopper"],
  h_stopper: ["H_stopper", "H_stopper"],
  d_stopper: ["D_stopper", "D_stopper"],
  c_stopper: ["C_stopper", "C_stopper"],
  controls: ["controls", "controls"],
  losing_trick_count: ["ltc", "LTC"],
  total_points: ["tp", "TP"],
  quick_tricks: ["qt", "QT"],
  ace_count: ["aces", "aces"],
  king_count: ["kings", "kings"],
  queen_count: ["queens", "queens"],
  void_count: ["voids", "voids"],
  singleton_count: ["singletons", "singletons"],
  doubleton_count: ["doubletons", "doubletons"],
  longest_suit_len: ["longest", "longest"],
  second_longest_len: ["second_longest", "2nd_longest"],
  shortest_suit_len: ["shortest", "shortest"],
  rule20_total: ["rule20", "rule20"],
  rkcb_h_kc: ["rkcb_H", "rkcb_H"],
  rkcb_s_kc: ["rkcb_S", "rkcb_S"],
  rkcb_d_kc: ["rkcb_D", "rkcb_D"],
  rkcb_c_kc: ["rkcb_C", "rkcb_C"],
};

function tdslConditionToBrill(cond) {
  const { key, op, value } = cond;
  if (key === "is_balanced") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return { req: want ? "Balanced" : "not Balanced", disp: want ? "Balanced" : "not Balanced" };
  }
  if (key === "is_semi_balanced") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return { req: want ? "SemiBalanced" : "not SemiBalanced", disp: want ? "SemiBalanced" : "not SemiBalanced" };
  }
  if (key === "is_unbalanced") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return { req: want ? "not SemiBalanced" : "SemiBalanced", disp: want ? "Unbalanced" : "SemiBalanced" };
  }
  if (key === "has_void") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return want ? { req: "voids >= 1", disp: "voids >= 1" } : { req: "voids == 0", disp: "voids = 0" };
  }
  if (key === "has_singleton") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return want ? { req: "singletons >= 1", disp: "singletons >= 1" } : { req: "singletons == 0", disp: "singletons = 0" };
  }
  if (Object.prototype.hasOwnProperty.call(TDSL_TO_BRILL_FIELD, key) && typeof value === "number") {
    const [reqKey, dispKey] = TDSL_TO_BRILL_FIELD[key];
    const dispOp = op === "==" ? "=" : op;
    return { req: `${reqKey} ${op} ${value}`, disp: `${dispKey} ${dispOp} ${value}` };
  }
  if (key === "rule_of_21") {
    const want = (op === "==" && value === true) || (op === "!=" && value === false);
    return want ? { req: "rule20 >= 21 and qt >= 1.5", disp: "rule20 >= 21, QT >= 1.5" } : null;
  }
  // Context/tie-break predicates (e.g., is_vulnerable, s_is_best_major, auction_len) -> omit from pure hand requires
  if (
    key === "is_vulnerable" ||
    key === "auction_len" ||
    key === "is_opening" ||
    key === "ace_topology" ||
    key.endsWith("_is_longest") ||
    key.endsWith("_is_best_major") ||
    key.endsWith("_is_best_minor")
  ) {
    return null;
  }
  const dispOp = op === "==" ? "=" : op;
  return { req: `${key} ${op} ${value}`, disp: `${key} ${dispOp} ${value}` };
}

function inferBlueClubMeansAndAlert(nodeName, topRule, pathTokens) {
  const id = String(topRule.ruleId || "").toLowerCase();
  const node = String(nodeName || "").toLowerCase();
  const call = topRule.callToken;
  const nonPassHistory = (pathTokens || []).filter((t) => t !== "PASS");

  if (nonPassHistory.length === 0) {
    if (call === "PASS") return { means: "No opening bid", alert: false };
    if (call === "1C") return { means: "Blue Club Strong 1C (17+ unbal / 18+ bal, forcing)", alert: true };
    if (call === "2D") return { means: "Blue Club 2D (17-24 HCP, 4-4-4-1 three-suiter)", alert: true };
    if (call === "2NT") return { means: "Balanced hand, 21-22 HCP", alert: false };
    if (call === "1NT") {
      return { means: "Blue Club 1NT (16-17 balanced, or 13-15 with 4+ Clubs & 3-3 majors)", alert: true };
    }
    if (call === "2C") return { means: "Natural 5+/6+ Clubs, 11-16 HCP", alert: false };
    if (call === "3C") return { means: "Strong 7+ Clubs, 13-16 HCP", alert: false };
    if (call === "3NT") return { means: "Gambling 3NT (solid 7+ minor, 9-11 HCP)", alert: true };
    if (call === "1S") return { means: "4+ Spades, 11-16 HCP (canape style)", alert: false };
    if (call === "1H") return { means: "4+ Hearts, 11-16 HCP (canape style)", alert: false };
    if (call === "1D") return { means: "3+ Diamonds, 11-16 HCP (canape / catch-all)", alert: false };
    if (call === "2H" || call === "2S") return { means: `Weak Two (6+ ${call === "2H" ? "Hearts" : "Spades"}, 6-11 HCP)`, alert: false };
  }
  if (node === "bc_1c_resp") {
    if (call === "1D") return { means: "Blue Club negative (0-5 HCP, max 2 controls)", alert: true };
    if (call === "1H") return { means: "Blue Club positive (6+ HCP, max 2 controls, forcing to 2NT)", alert: true };
    if (call === "1S") return { means: "Blue Club control response (3 controls, GF)", alert: true };
    if (call === "1NT") return { means: "Blue Club control response (4 controls, GF)", alert: true };
    if (call === "2C") return { means: "Blue Club control response (5 controls, GF)", alert: true };
    if (call === "2D") return { means: "Blue Club control response (6 controls, GF)", alert: true };
    if (call === "2NT") return { means: "Blue Club control response (7+ controls, GF)", alert: true };
    if (call === "2H" || call === "2S") return { means: "Weak 6-card major (4-5 HCP)", alert: true };
  }
  if (node.startsWith("bc_1c_over_")) {
    if (call === "XX") return { means: "4-5 HCP with Clubs over doubled 1C", alert: true };
    if (call === "X" && (node === "bc_1c_over_1d" || node === "bc_1c_over_1h" || node === "bc_1c_over_1s")) {
      return { means: "Positive 6+ HCP, max 2 controls (replaces 1H)", alert: true };
    }
    if (id.includes("2nt") && node === "bc_1c_over_2level") {
      return { means: "3+ controls over 2-level interference", alert: true };
    }
  }
  if (node === "bc_roman_blackwood_resp") {
    if (call === "5C") return { means: "Roman Blackwood: 1 or 4 Aces", alert: true };
    if (call === "5D") return { means: "Roman Blackwood: 0 or 3 Aces", alert: true };
    if (call === "5H") return { means: "Roman Blackwood: 2 Aces of same rank (majors or minors)", alert: true };
    if (call === "5S") return { means: "Roman Blackwood: 2 mixed Aces (different rank & color)", alert: true };
    if (call === "5NT") return { means: "Roman Blackwood: 2 Aces of same color", alert: true };
  }
  if (node === "bc_gerber_resp" || id.includes("gerb")) {
    return { means: call === "4C" ? "Gerber Ace Ask" : `Gerber response (${call})`, alert: true };
  }
  if (id.includes("4c_spl")) return { means: "Opener Splinter (short Clubs, GF)", alert: true };
  if (id.includes("glad")) return { means: "Gladiator relay (signoff sequence)", alert: true };
  if (id.includes("tex")) return { means: "Texas transfer", alert: true };
  if (id.includes("_st") || id.includes("stay")) return { means: "Stayman (4+ major ask)", alert: true };
  if (id.includes("_rel") || id.includes("relay")) return { means: "Artificial relay asking range/shape", alert: true };
  if (id.includes("_ask") && node === "bc_3c_resp") return { means: "Stopper-asking relay for 3NT", alert: true };
  if (id.includes("2d_maj")) return { means: "Two-suited jump overcall (5-5 Majors)", alert: true };
  if (id.includes("2nt_dh")) return { means: "Two-suited jump overcall (5-5 Diamonds & Hearts)", alert: true };
  if (call === "4NT" && id.includes("ask")) return { means: "Roman Blackwood 4NT Ace Ask", alert: true };
  if (call === "4NT" && (node.includes("1nt") || node.includes("2nt"))) {
    return { means: "Quantitative 4NT slam invite", alert: false };
  }
  return { means: "", alert: false };
}

function inferPrecisionMeansAndAlert(nodeName, topRule, pathTokens) {
  const id = String(topRule.ruleId || "").toLowerCase();
  const node = String(nodeName || "").toLowerCase();
  const call = topRule.callToken;
  const nonPassHistory = (pathTokens || []).filter((t) => t !== "PASS");

  if (nonPassHistory.length === 0) {
    if (call === "PASS") return { means: "No opening bid", alert: false };
    if (call === "1C") return { means: "Precision Strong 1C (16+ HCP, artificial, forcing)", alert: true };
    if (call === "1D") return { means: "Precision 1D (11-15 HCP, 2+ Diamonds catch-all)", alert: true };
    if (call === "1NT") return { means: "Weak Precision 1NT (10-12 balanced)", alert: false };
    if (call === "2NT") return { means: "Balanced hand, 22-23 HCP", alert: false };
    if (call === "2C") return { means: "Precision 2C (11-15 HCP, 6+ Clubs)", alert: false };
    if (call === "2D") return { means: "Precision 2D (11-15 HCP, 3-suiter short in Diamonds)", alert: true };
    if (call === "1S") return { means: "5+ Spades, 11-15 HCP (limited)", alert: false };
    if (call === "1H") return { means: "5+ Hearts, 11-15 HCP (limited)", alert: false };
    if (call === "2H" || call === "2S") return { means: `Weak Two (6+ ${call === "2H" ? "Hearts" : "Spades"}, 5-10 HCP)`, alert: false };
  }
  if (node === "prec_1c_resp") {
    if (call === "1D") return { means: "Precision 1D negative (0-7 HCP)", alert: true };
    if (call === "1H") return { means: "Positive 5+ Hearts (8+ HCP, GF)", alert: false };
    if (call === "1S") return { means: "Positive 5+ Spades (8+ HCP, GF)", alert: false };
    if (call === "1NT") return { means: "Positive balanced (8-13 HCP, GF)", alert: false };
    if (call === "2C") return { means: "Positive 5+ Clubs (8+ HCP, GF)", alert: false };
    if (call === "2D") return { means: "Positive 5+ Diamonds (8+ HCP, GF)", alert: false };
    if (call === "2NT") return { means: "Positive balanced (14+ HCP, 4+ controls, GF)", alert: true };
    if (call === "3C") return { means: "4-4-4-1 black shortage (<4 controls, 8+ HCP)", alert: true };
    if (call === "3D") return { means: "4-4-4-1 red shortage (<4 controls, 8+ HCP)", alert: true };
    if (call === "3H") return { means: "1-4-4-4 Spade shortage (12+ HCP, 4+ controls)", alert: true };
    if (call === "3S") return { means: "4-4-4-1 Club shortage (12+ HCP, 4+ controls)", alert: true };
    if (call === "4C") return { means: "4-4-1-4 Diamond shortage (12+ HCP, 4+ controls)", alert: true };
    if (call === "4D") return { means: "4-1-4-4 Heart shortage (12+ HCP, 4+ controls)", alert: true };
    if (call === "3NT") return { means: "Solid running 7+ card suit (8+ HCP)", alert: true };
    if (call === "2H" || call === "2S") return { means: "Disciplined weak preemptive jump (4-6 HCP, 6+ major)", alert: true };
  }
  if (node === "prec_1c_over_x") {
    if (call === "XX") return { means: "8+ HCP Game Forcing over doubled 1C", alert: true };
    if (call === "1D") return { means: "5-7 HCP semipositive over doubled 1C", alert: true };
  }
  if (node === "prec_beta_resp") {
    if (call === "5C") return { means: "Beta control response: 0-2 controls", alert: true };
    if (call === "5D") return { means: "Beta control response: 3 controls", alert: true };
    if (call === "5H") return { means: "Beta control response: 4 controls", alert: true };
    if (call === "5S") return { means: "Beta control response: 5+ controls", alert: true };
  }
  if (node === "prec_gerber_resp" || id.includes("gerb")) {
    return { means: call === "4C" ? "Gerber Ace Ask" : `Gerber response (${call})`, alert: true };
  }
  if (node === "prec_1nt_resp") {
    if (call === "2D" && id.includes("_fs")) return { means: "Forcing Stayman (Game Forcing)", alert: true };
    if (call === "2C" && id.includes("_st")) return { means: "Non-forcing / Invitational Stayman", alert: true };
  }
  if (node === "prec_2c_resp" && call === "2D") {
    return { means: "Precision 2D relay asking 4-card major / strength", alert: true };
  }
  if (node === "prec_2d_resp" && call === "2NT") {
    return { means: "Precision 2NT relay asking 3-suiter shape & range", alert: true };
  }
  if (node.startsWith("prec_2d_resp/2nt") && id.startsWith("pr_2d2n_")) {
    if (call === "3C") return { means: "3=4=1=5 shape (11-15 HCP)", alert: true };
    if (call === "3D") return { means: "4=3=1=5 shape (11-15 HCP)", alert: true };
    if (call === "3H") return { means: "4=4=1=4 minimum (11-13 HCP)", alert: true };
    if (call === "3S") return { means: "4=4=1=4 maximum (14-15 HCP)", alert: true };
    if (call === "3NT") return { means: "4=4=1=4 maximum with Diamond A or K", alert: true };
    if (call === "4C") return { means: "4=4=0=5 minimum (11-13 HCP)", alert: true };
    if (call === "4D") return { means: "4=4=0=5 maximum (14-15 HCP)", alert: true };
  }
  if (id.includes("4c_spl")) return { means: "Opener Splinter (short Clubs, GF)", alert: true };
  if (id.includes("beta")) return { means: "Beta 4NT Control Ask", alert: true };
  if (id.includes("_bar")) return { means: "Baron 3C (4-card suits up the line)", alert: true };
  if (id.includes("1c1n_2nt_5c")) return { means: "Artificial 2NT showing 5+ Clubs", alert: true };
  if (id.includes("_trh")) return { means: "Jacoby Transfer to Hearts (5+ Hearts)", alert: true };
  if (id.includes("_trs")) return { means: "Jacoby Transfer to Spades (5+ Spades)", alert: true };
  if (id.includes("_st")) return { means: "Stayman (4+ major ask)", alert: true };
  if (id.includes("mich")) return { means: "Michaels Cuebid (5-5 two-suiter)", alert: true };
  if (id.includes("1nt_2c_min")) return { means: "5-5 Minors over 1NT", alert: true };
  if (id.includes("1nt_2d_maj")) return { means: "5-5 Majors over 1NT", alert: true };
  if (id.includes("1h_1nt_f") || id.includes("1s_1nt_f")) return { means: "Forcing 1NT (8-15 HCP)", alert: true };
  if (call === "4NT" && (node.includes("1nt") || node.includes("2nt"))) {
    return { means: "Quantitative 4NT slam invite", alert: false };
  }
  return { means: "", alert: false };
}

function inferBrillMeansAndAlert(nodeName, topRule, pathTokens, systemName = "brill_minus") {
  const sys = String(systemName || "brill_minus").toLowerCase();
  if (sys === "blue_club") return inferBlueClubMeansAndAlert(nodeName, topRule, pathTokens);
  if (sys === "precision") return inferPrecisionMeansAndAlert(nodeName, topRule, pathTokens);

  const id = String(topRule.ruleId || "").toLowerCase();
  const node = String(nodeName || "").toLowerCase();
  const call = topRule.callToken;
  const nonPassHistory = (pathTokens || []).filter((t) => t !== "PASS");

  if (nonPassHistory.length === 0) {
    if (call === "PASS") return { means: "No opening bid", alert: false };
    if (call === "1NT") return { means: "Balanced hand, 15-17 HCP", alert: false };
    if (call === "2NT") return { means: "Balanced hand, 20-21 HCP", alert: false };
    if (call === "2C") return { means: "Strong, artificial, forcing", alert: true };
    if (call === "2D") return { means: "Weak Two (6+ Diamonds)", alert: false };
    if (call === "2H") return { means: "Weak Two (6+ Hearts)", alert: false };
    if (call === "2S") return { means: "Weak Two (6+ Spades)", alert: false };
    if (call === "1S") return { means: "5+ Spades", alert: false };
    if (call === "1H") return { means: "5+ Hearts", alert: false };
    if (call === "1D") return { means: "3+ Diamonds", alert: false };
    if (call === "1C") return { means: "3+ Clubs", alert: false };
  }
  const isCompOvercall1Nt = id.startsWith("comp_1nt") || id.startsWith("bal_1nt");
  if (isCompOvercall1Nt) {
    if (call === "X") return { means: "Penalty double of 1NT", alert: false };
    if (/^[2-4][CDHS]$/.test(call)) {
      return { means: `Natural ${call} overcall over 1NT`, alert: false };
    }
  } else if (!node.includes("bal_vs_1nt") && (node.includes("1nt") || (nonPassHistory.length === 1 && nonPassHistory[0] === "1NT"))) {
    const isStaymanRule = id.includes("stay");
    const isTransferRule = id.includes("jacoby") || id.includes("xfer") || id.includes("trans");
    const isTexasRule = id.includes("_tex_");
    if (call === "2C" && isStaymanRule) {
      return { means: "Stayman (4+ major ask)", alert: true };
    }
    if (call === "2D" && isTransferRule) {
      return { means: "Jacoby, Transfer to Hearts (5+ Hearts)", alert: true };
    }
    if (call === "2H" && isTransferRule) {
      return { means: "Jacoby, Transfer to Spades (5+ Spades)", alert: true };
    }
    if (call === "2S" && isTransferRule) {
      return { means: "Minor-suit transfer (6+ Clubs or Diamonds)", alert: true };
    }
    if (call === "4D" && isTexasRule) {
      return { means: "Texas Transfer to Hearts (6+ Hearts)", alert: true };
    }
    if (call === "4H" && isTexasRule && !id.includes("tex_4h")) {
      return { means: "Texas Transfer to Spades (6+ Spades)", alert: true };
    }
  }
  if (id.includes("_mich") && !node.includes("mich")) {
    return { means: "Michaels Cuebid (5-5 two-suiter)", alert: true };
  }
  if (id.includes("unusual") || id.includes("unt")) {
    return { means: "Unusual 2NT (5-5 two lowest unbid suits)", alert: true };
  }
  if ((id === "c1_u2n_3h_s" || id === "d1_u2n_3h_s") && call === "3H") {
    return { means: "Unusual vs Unusual cuebid (5+ Spades, invitational+)", alert: true };
  }
  if (id === "c1_u2n_3d_c" && call === "3D") {
    return { means: "Unusual vs Unusual cuebid (4+ Clubs, limit+ raise)", alert: true };
  }
  if (id === "d1_u2n_3c_d" && call === "3C") {
    return { means: "Unusual vs Unusual cuebid (4+ Diamonds, limit+ raise)", alert: true };
  }
  if (id.includes("splinter")) {
    return { means: "Splinter (shortness + 4+ trump support)", alert: true };
  }
  if (id.includes("nmf") || id.includes("checkback")) {
    return { means: "New Minor Forcing / Checkback (invitational+ major-fit ask)", alert: true };
  }
  if (id.includes("quant") && call === "4NT") {
    return { means: "Quantitative 4NT slam invite", alert: false };
  }
  if (id.includes("rkcb") && call === "5NT") {
    return { means: "RKCB 5NT Grand Slam King Ask (all 5 keycards + trump Q)", alert: true };
  }
  if (id.includes("rkcb") && id.includes("5nt_")) {
    return { means: "Specific King response to 5NT", alert: true };
  }
  if (id.includes("rkcb") && id.includes("qask")) {
    return { means: "RKCB Queen Ask", alert: true };
  }
  if (id.includes("rkcb") && id.includes("_qa_") && call !== "PASS") {
    return { means: "RKCB Queen Ask response", alert: true };
  }
  if (id.includes("rkcb") && /^rkcb_[cdhs]_5[cdhs]_/.test(id)) {
    if (call === "5C") return { means: "RKCB 1430 response (1 or 4 keycards)", alert: true };
    if (call === "5D") return { means: "RKCB 1430 response (0 or 3 keycards)", alert: true };
    if (call === "5H") return { means: "RKCB 1430 response (2 keycards without trump Queen)", alert: true };
    if (call === "5S") return { means: "RKCB 1430 response (2 keycards with trump Queen)", alert: true };
  }
  if (call === "4NT" && (id.includes("rkcb") || id.includes("bw"))) {
    return { means: "RKCB 1430 keycard ask", alert: true };
  }
  if (id.includes("neg") && call === "X") {
    return { means: "Negative Double", alert: false };
  }
  if (id.includes("tko") && call === "X") {
    return { means: "Takeout Double", alert: false };
  }
  return { means: "", alert: false };
}

function matchesPublicAuctionLen(rule, auctionLen) {
  for (const cond of rule.conditions || []) {
    if (cond.key !== "auction_len" || typeof cond.value !== "number") continue;
    if (cond.op === "==" && auctionLen !== cond.value) return false;
    if (cond.op === "!=" && auctionLen === cond.value) return false;
    if (cond.op === "<=" && auctionLen > cond.value) return false;
    if (cond.op === "<" && auctionLen >= cond.value) return false;
    if (cond.op === ">=" && auctionLen < cond.value) return false;
    if (cond.op === ">" && auctionLen <= cond.value) return false;
  }
  return true;
}

function buildBrillTdslExplanation(node, topRule, pathTokens, systemName = "brill_minus") {
  const publicAuctionLen = Array.isArray(pathTokens) ? pathTokens.length : 0;
  const sameCallRules = (node?.rules || []).filter(
    (r) => !r.isNegative && r.callToken === topRule.callToken && (r === topRule || matchesPublicAuctionLen(r, publicAuctionLen)),
  );
  // If the winning rule has no Brill-mappable conditions (e.g., an unconditional
  // fallback TRUE rule), do NOT emit stricter sibling branches' `requires`,
  // because the hand that matched `topRule` may violate those sibling constraints.
  const topMapped = topRule.conditions.map(tdslConditionToBrill).filter(Boolean);
  const reqBranches = [];
  const dispBranches = [];
  if (topMapped.length > 0) {
    // Always include the winning rule's exact clause so the hand is guaranteed consistent;
    // include sibling branches for the same call unless a sibling is an unconditional catch-all TRUE rule.
    const branchRules = [];
    const hasSpecific = sameCallRules.some((r) => r.conditions.length > 0);
    for (const r of sameCallRules) {
      if (hasSpecific && r.conditions.length === 0 && r !== topRule) continue;
      branchRules.push(r);
    }
    if (!branchRules.includes(topRule)) branchRules.unshift(topRule);

    const seenReq = new Set();
    for (const r of branchRules) {
      const mapped = r.conditions.map(tdslConditionToBrill).filter(Boolean);
      if (!mapped.length) continue;
      const reqInner = mapped.map((m) => m.req).join(" and ");
      const dispInner = mapped.map((m) => m.disp).join(", ");
      if (seenReq.has(reqInner)) continue;
      seenReq.add(reqInner);
      reqBranches.push(mapped.length > 1 || branchRules.length > 1 ? `(${reqInner})` : reqInner);
      dispBranches.push(mapped.length > 1 || branchRules.length > 1 ? `(${dispInner})` : dispInner);
    }
  }

  const requires = reqBranches.join(" | ");
  const clauseText = dispBranches.join(" or ");
  const { means, alert } = inferBrillMeansAndAlert(node?.name || "", topRule, pathTokens, systemName);

  let explanation = "";
  if (alert && means) {
    explanation = clauseText ? `Artificial - ${means} :: ${clauseText}` : `Artificial - ${means}`;
  } else if (means) {
    explanation = clauseText ? `${means} :: ${clauseText}` : means;
  } else if (clauseText) {
    explanation = clauseText;
  } else {
    explanation = `${topRule.ruleId} [${node?.name || "root"}]`;
  }

  return {
    explanation,
    requires,
    means,
    alert,
    ruleSet: node?.name || "root",
  };
}

/**
 * Describes a call token at a given public auction prefix strictly from the TDSL
 * tree without inspecting any hidden hand. Used to annotate inputted auctions
 * for blind-info probability calculation.
 */
export function describeTdslCallAtHistory(tree, historyTokens = [], rawCallToken = "") {
  if (!tree || !tree.nodes) return null;
  let callToken = String(rawCallToken || "").trim().toUpperCase();
  try {
    callToken = parseTdslCall(callToken).token;
  } catch {
    return null;
  }
  const { nodeName, pathTokens, node, ownerSystemName } = traceTdslNode(tree, historyTokens);
  if (nodeName === FALLBACK_NODE_NAME || !node || !node.rules.length) return null;

  const auctionLen = historyTokens.length;
  const matching = node.rules.filter(
    (r) => !r.isNegative && r.callToken === callToken && matchesPublicAuctionLen(r, auctionLen),
  );
  if (!matching.length) return null;

  matching.sort((a, b) => b.priority - a.priority);
  const hasUnconditional = matching.some((r) => (r.conditions || []).length === 0);
  // If this call has an unconditional catch-all rule (typically fallback PASS),
  // avoid forcing narrower sibling requires onto every pass.
  const topRule = hasUnconditional
    ? matching.find((r) => (r.conditions || []).length === 0)
    : matching[0];
  const exp = buildBrillTdslExplanation(node, topRule, pathTokens, ownerSystemName);
  return { ...exp, ruleSet: nodeName };
}

/**
 * Returns a copy of an auction log where calls missing explicit explanations
 * are annotated from the TDSL bidding tree using only prior public calls.
 */
export function annotateAuctionWithTdsl(tree, auctionLog = []) {
  const result = [];
  const historyTokens = [];
  for (const entry of auctionLog || []) {
    if (!entry || !["bid", "pass", "double", "redouble"].includes(entry.type)) {
      result.push(entry);
      continue;
    }
    const token = auctionEntryToTdslToken(entry);
    let enriched = { ...entry };
    if (tree && token && !entry.requires && !entry.explanation) {
      const desc = describeTdslCallAtHistory(tree, historyTokens, token);
      if (desc) {
        if (desc.explanation) enriched.explanation = desc.explanation;
        if (desc.requires) enriched.requires = desc.requires;
        if (desc.means) enriched.means = desc.means;
        if (desc.alert) enriched.alert = true;
        if (desc.ruleSet) enriched.ruleSet = desc.ruleSet;
      }
    }
    if (token) historyTokens.push(token);
    result.push(enriched);
  }
  return result;
}

export function evaluateTdslTree(tree, context) {
  const started = performance.now();
  const historyTokens = auctionLogToTdslTokens(context.auctionLog);
  const { nodeName, pathTokens, node, ownerSystemName } = traceTdslNode(tree, historyTokens);

  if (!node || !node.rules.length) {
    return {
      matched: false,
      nodeName,
      pathTokens,
      reason: nodeName === FALLBACK_NODE_NAME
        ? `Auction path (${pathTokens.join(" → ") || "opening"}) outside TDSL tree`
        : `No rules at TDSL node ${nodeName}`,
    };
  }

  const feats = extractTdslFeatures(context.cards, context.auctionLog, {
    seat: context.seat,
    vulnerability: context.vulnerability || "None",
  });
  const legalBidSet = computeLegalCallSet(context);

  const vetoed = new Map();
  const matchedPos = [];
  for (const rule of node.rules) {
    if (!ruleMatches(rule, feats)) continue;
    if (rule.isNegative) {
      if (!vetoed.has(rule.callToken)) vetoed.set(rule.callToken, rule.ruleId);
    } else {
      matchedPos.push(rule);
    }
  }

  const bestByCall = new Map();
  for (const rule of matchedPos) {
    if (vetoed.has(rule.callToken)) continue;
    if (legalBidSet) {
      const bidId = bidIdForAction(rule.action);
      if (!legalBidSet.has(bidId)) continue;
    }
    const prev = bestByCall.get(rule.callToken);
    if (!prev || rule.priority > prev.priority) {
      bestByCall.set(rule.callToken, rule);
    }
  }

  const winners = [...bestByCall.values()].sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.callToken < b.callToken ? -1 : a.callToken > b.callToken ? 1 : 0;
  });

  if (!winners.length) {
    return {
      matched: false,
      nodeName,
      pathTokens,
      reason: `No legal TDSL rule matched at node ${nodeName}`,
    };
  }

  const top = winners[0];
  const durationMs = Math.max(1, Math.round(performance.now() - started));
  const buildActionForRule = (rule) => {
    const exp = buildBrillTdslExplanation(node, rule, pathTokens, ownerSystemName);
    const ruleSet = nodeName || exp.ruleSet;
    return {
      exp: { ...exp, ruleSet },
      action: {
        ...rule.action,
        explanation: exp.explanation,
        ...(exp.requires ? { requires: exp.requires } : {}),
        ...(exp.means ? { means: exp.means } : {}),
        ...(exp.alert ? { alert: true } : {}),
        ruleSet,
      },
    };
  };
  const { exp: brillExp, action } = buildActionForRule(top);

  const candidates = winners.slice(0, 4).map((rule) => {
    const built = rule === top ? { exp: brillExp, action } : buildActionForRule(rule);
    return {
      id: bidIdForAction(rule.action),
      action: built.action,
      score: rule.priority,
      priority: rule.priority,
      ruleId: rule.ruleId,
      isCatchAll: (rule.conditions || []).length === 0,
      alert: Boolean(built.exp.alert),
      requires: built.exp.requires,
      means: built.exp.means,
      explanation: built.exp.explanation,
    };
  });

  return {
    matched: true,
    nodeName,
    pathTokens,
    ruleId: top.ruleId,
    priority: top.priority,
    isCatchAll: (top.conditions || []).length === 0,
    conditions: top.conditions.map((c) => c.raw),
    action,
    candidates,
    decision: {
      phase: "bid",
      stage: "auction",
      seat: context.seat,
      engine: "TDSL",
      model: tree.name,
      selected: action,
      candidates,
      legalCount: context.legalBidIds?.length ?? 36,
      durationMs,
      explanation: brillExp.explanation,
      requires: brillExp.requires,
      means: brillExp.means,
      alert: brillExp.alert,
      ruleSet: brillExp.ruleSet,
    },
  };
}

function readSavedCustomTdsl(storageKey) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(storageKey);
    return typeof raw === "string" && raw.trim() ? raw : null;
  } catch {
    return null;
  }
}

function writeSavedCustomTdsl(storageKey, text) {
  try {
    if (typeof window === "undefined" || !window.localStorage) return { saved: false, reason: "localStorage unavailable" };
    if (text == null) {
      window.localStorage.removeItem(storageKey);
      return { saved: true };
    }
    window.localStorage.setItem(storageKey, text);
    return { saved: true };
  } catch (error) {
    return { saved: false, reason: error?.message || "localStorage quota exceeded" };
  }
}

export class TdslBidder {
  constructor({ systemId = DEFAULT_TDSL_SYSTEM_ID, url, storageKey, onStatus } = {}) {
    const meta = getTdslSystemMeta(systemId);
    this.systemId = meta.id;
    this.systemLabel = meta.label;
    this.fileName = meta.fileName;
    this.url = url || meta.url;
    this.storageKey = storageKey || meta.storageKey;
    this.onStatus = onStatus;
    this.status = "idle"; // "idle" | "loading" | "ready" | "error"
    this.tree = null;
    this.defaultText = null;
    this.sourceText = null;
    this.isCustom = false;
    this.error = null;
    this.loadPromise = null;
    this.loadGeneration = 0;
    this.importCache = new Map();
  }

  async loadImportsForTree(tree, visited = new Set()) {
    if (!tree || !Array.isArray(tree.imports) || !tree.imports.length) return tree;
    const loadedMap = new Map();
    for (const rawId of tree.imports) {
      const importId = normalizeTdslSystemId(rawId);
      if (visited.has(importId)) continue;
      if (this.importCache.has(importId)) {
        loadedMap.set(importId, this.importCache.get(importId));
        continue;
      }
      const meta = TDSL_SYSTEMS[importId];
      if (!meta) continue;
      visited.add(importId);
      try {
        let importedTree = null;
        const savedCustom = readSavedCustomTdsl(meta.storageKey);
        if (savedCustom) {
          try {
            importedTree = parseTreeDsl(savedCustom);
          } catch {
            importedTree = null;
          }
        }
        if (!importedTree) {
          const response = await fetch(new URL(meta.url, document.baseURI), { cache: "no-store" });
          if (!response.ok) {
            throw new Error(`Failed to fetch imported TDSL system ${importId} (${response.status})`);
          }
          const bundledText = await response.text();
          importedTree = parseTreeDsl(bundledText);
        }
        if (importedTree.imports?.length) {
          await this.loadImportsForTree(importedTree, visited);
        }
        this.importCache.set(importId, importedTree);
        loadedMap.set(importId, importedTree);
      } catch (importError) {
        console.warn(`Failed to load imported TDSL system "${importId}":`, importError);
      }
    }
    if (loadedMap.size) {
      linkTdslImports(tree, loadedMap);
    }
    return tree;
  }

  getSystemMeta() {
    return {
      id: this.systemId,
      label: this.systemLabel,
      fileName: this.fileName,
      url: this.url,
      storageKey: this.storageKey,
    };
  }

  setStatus(status, error = null) {
    this.status = status;
    this.error = error;
    this.onStatus?.(status, {
      tree: this.tree,
      error,
      systemId: this.systemId,
      label: this.systemLabel,
      fileName: this.fileName,
      name: this.tree?.name || this.systemId,
      nodeCount: this.tree?.nodeCount || 0,
      ruleCount: this.tree?.ruleCount || 0,
      isCustom: this.isCustom,
    });
  }

  setSystem(systemId) {
    const meta = getTdslSystemMeta(systemId);
    const sameSystem = meta.id === this.systemId && this.url === meta.url && this.storageKey === meta.storageKey;
    if (sameSystem && (this.status === "ready" || this.status === "loading")) {
      return this.loadPromise || Promise.resolve(this.tree);
    }
    this.systemId = meta.id;
    this.systemLabel = meta.label;
    this.fileName = meta.fileName;
    this.url = meta.url;
    this.storageKey = meta.storageKey;
    this.tree = null;
    this.defaultText = null;
    this.sourceText = null;
    this.isCustom = false;
    this.error = null;
    this.loadPromise = null;
    this.status = "idle";
    return this.init();
  }

  async init() {
    if (this.loadPromise) return this.loadPromise;
    const generation = ++this.loadGeneration;
    const targetUrl = this.url;
    const targetStorageKey = this.storageKey;
    const targetLabel = this.systemLabel;
    this.setStatus("loading", null);
    const promise = (async () => {
      try {
        const response = await fetch(new URL(targetUrl, document.baseURI), { cache: "no-store" });
        if (!response.ok) {
          throw new Error(`Failed to fetch TDSL system (${response.status})`);
        }
        const bundledText = await response.text();
        if (generation !== this.loadGeneration) return this.tree;
        this.defaultText = bundledText;

        const savedCustom = readSavedCustomTdsl(targetStorageKey);
        if (savedCustom) {
          try {
            const customTree = parseTreeDsl(savedCustom);
            await this.loadImportsForTree(customTree, new Set([this.systemId]));
            if (generation !== this.loadGeneration) return this.tree;
            this.tree = customTree;
            this.sourceText = savedCustom;
            this.isCustom = savedCustom !== bundledText;
            this.setStatus("ready", null);
            return this.tree;
          } catch (customError) {
            console.warn(`Saved custom TDSL failed to parse; falling back to bundled ${targetLabel}.`, customError);
            writeSavedCustomTdsl(targetStorageKey, null);
          }
        }

        const parsedTree = parseTreeDsl(bundledText);
        await this.loadImportsForTree(parsedTree, new Set([this.systemId]));
        if (generation !== this.loadGeneration) return this.tree;
        this.tree = parsedTree;
        this.sourceText = bundledText;
        this.isCustom = false;
        this.setStatus("ready", null);
        return this.tree;
      } catch (error) {
        if (generation === this.loadGeneration) {
          this.setStatus("error", error);
        }
        throw error;
      }
    })();
    this.loadPromise = promise;
    return promise;
  }

  applyCustomText(text, { persist = true } = {}) {
    const normalized = String(text ?? "");
    const parsedTree = parseTreeDsl(normalized);
    if (parsedTree.imports?.length) {
      if (this.importCache.size) {
        linkTdslImports(parsedTree, this.importCache);
      }
      const missing = parsedTree.imports.some((id) => !this.importCache.has(id));
      if (missing) {
        this.loadImportsForTree(parsedTree, new Set([this.systemId])).catch(() => {});
      }
    }
    const matchesDefault = this.defaultText != null && normalized === this.defaultText;
    this.tree = parsedTree;
    this.sourceText = normalized;
    this.isCustom = !matchesDefault;
    let storageResult = { saved: true };
    if (persist) {
      storageResult = writeSavedCustomTdsl(this.storageKey, matchesDefault ? null : normalized);
    }
    this.setStatus("ready", null);
    return {
      tree: parsedTree,
      isCustom: this.isCustom,
      persisted: storageResult.saved,
      storageWarning: storageResult.saved ? null : storageResult.reason,
    };
  }

  async resetToDefault() {
    writeSavedCustomTdsl(this.storageKey, null);
    if (this.defaultText == null) {
      this.loadPromise = null;
      await this.init();
      return { tree: this.tree, isCustom: false };
    }
    const parsedTree = parseTreeDsl(this.defaultText);
    await this.loadImportsForTree(parsedTree, new Set([this.systemId]));
    this.tree = parsedTree;
    this.sourceText = this.defaultText;
    this.isCustom = false;
    this.setStatus("ready", null);
    return { tree: this.tree, isCustom: false };
  }

  async evaluate(context) {
    if (this.status === "idle") {
      try {
        await this.init();
      } catch {
        return { matched: false, reason: this.error?.message || "TDSL failed to load" };
      }
    } else if (this.status === "loading" && this.loadPromise) {
      try {
        await this.loadPromise;
      } catch {
        return { matched: false, reason: this.error?.message || "TDSL failed to load" };
      }
    }
    if (!this.tree) {
      return { matched: false, reason: this.error?.message || "TDSL system unavailable" };
    }
    return evaluateTdslTree(this.tree, context);
  }
}
