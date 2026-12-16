import {
  DENOMINATIONS,
  DENOMINATION_SHORT,
  EAST,
  NORTH,
  RED_SUITS,
  SEATS,
  SEAT_LETTERS,
  SOUTH,
  SUIT_SYMBOLS,
  WEST,
  cardRank,
  cardSuit,
  handDescription,
  handShape,
  isSideVulnerable,
  rankLabel,
  shuffleDeck,
  sortHand,
} from "./game.js";
import { annotateAuctionWithTdsl } from "./tdsl.js";
import { estimateSeatFromAuction } from "./bid-estimation.js";

const SUIT_DISPLAY_ORDER = [3, 2, 1, 0]; // S, H, D, C
const RANK_ORDER_HIGH = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
const RANK_CHAR_TO_NUM = {
  A: 14,
  K: 13,
  Q: 12,
  J: 11,
  T: 10,
  9: 9,
  8: 8,
  7: 7,
  6: 6,
  5: 5,
  4: 4,
  3: 3,
  2: 2,
};
const RANK_NUM_TO_CHAR = {
  14: "A",
  13: "K",
  12: "Q",
  11: "J",
  10: "T",
  9: "9",
  8: "8",
  7: "7",
  6: "6",
  5: "5",
  4: "4",
  3: "3",
  2: "2",
};
const SEAT_CHAR_TO_IDX = { N: NORTH, E: EAST, S: SOUTH, W: WEST };
const DENOM_TOKEN_TO_IDX = { C: 0, "♣": 0, D: 1, "♦": 1, H: 2, "♥": 2, S: 3, "♠": 3, NT: 4, N: 4 };

export const ODDS_PRESETS = [
  {
    id: "nt_stayman_4s",
    label: "1NT–2♣–2♠ game",
    description: "Partner opened 1NT (15–17) and showed 4 spades over Stayman. How likely is 4♠ or 6♠?",
    ownSeat: SOUTH,
    dealer: NORTH,
    vulnerability: "NS",
    hand: "K964.Q73.AJ82.74",
    auction: "1NT P 2C P 2S P",
    targetStrain: 3,
    targetLevel: 4,
  },
  {
    id: "two_over_one_slam",
    label: "2/1 slam try",
    description: "After 1♠–2♥–2♠–3♠ (game-forcing raise), estimate the odds of making 6♠ using only your hand and the bids.",
    ownSeat: SOUTH,
    dealer: SOUTH,
    vulnerability: "None",
    hand: "AKJ74.K6.AQ83.52",
    auction: "1S P 2H P 2S P 3S P",
    targetStrain: 3,
    targetLevel: 6,
  },
  {
    id: "comp_4h_decision",
    label: "Competitive 4♥",
    description: "Opponents bid spades to the 3-level after partner raised your 2♥ overcall. Should you bid 4♥?",
    ownSeat: SOUTH,
    dealer: EAST,
    vulnerability: "NS",
    hand: "83.AQJ752.K94.Q6",
    auction: "1S 2H 2S 3H 3S",
    targetStrain: 2,
    targetLevel: 4,
  },
];

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function cardIdFromSuitRank(suit, rank) {
  return suit * 13 + (rank - 2);
}

export function handHcp(cards = []) {
  let total = 0;
  for (const card of cards) {
    const r = cardRank(card);
    if (r === 14) total += 4;
    else if (r === 13) total += 3;
    else if (r === 12) total += 2;
    else if (r === 11) total += 1;
  }
  return total;
}

export function formatHandPbn(cards = []) {
  return SUIT_DISPLAY_ORDER.map((suit) =>
    cards
      .filter((c) => cardSuit(c) === suit)
      .sort((a, b) => cardRank(b) - cardRank(a))
      .map((c) => RANK_NUM_TO_CHAR[cardRank(c)])
      .join(""),
  ).join(".");
}

function parseSuitRanks(rawSegment) {
  const cleaned = String(rawSegment || "")
    .toUpperCase()
    .replaceAll("10", "T")
    .replaceAll("—", "")
    .replaceAll("-", "")
    .replace(/\s+/g, "");
  const ranks = [];
  for (const ch of cleaned) {
    const rank = RANK_CHAR_TO_NUM[ch];
    if (!rank) {
      return { ok: false, error: `Unknown card rank "${ch}". Use A K Q J T 9–2.` };
    }
    ranks.push(rank);
  }
  return { ok: true, ranks };
}

/**
 * Parses a single bridge hand string into 0–13 sorted card IDs.
 * Supports PBN dot format ("AKQ5.J84.KT92.63") and suit-prefixed format
 * ("S:AKQ5 H:J84 D:KT92 C:63" or "♠AKQ5 ♥J84 ♦KT92 ♣63").
 */
export function parseHandText(raw) {
  const text = String(raw || "").trim();
  if (!text) {
    return { ok: false, cards: [], error: "Enter 13 cards (for example AKQ5.J84.KT92.63)." };
  }

  let suitStrings = null;
  if (text.includes(".")) {
    const parts = text.split(".");
    if (parts.length !== 4) {
      return { ok: false, cards: [], error: "PBN hand format needs 4 dot-separated suits: ♠.♥.♦.♣" };
    }
    suitStrings = [parts[3], parts[2], parts[1], parts[0]]; // index 0=C,1=D,2=H,3=S
  } else if (/[♠♥♦♣]|[SHDC]\s*:/i.test(text)) {
    suitStrings = ["", "", "", ""];
    const tokenRe = /(♠|♥|♦|♣|S\s*:|H\s*:|D\s*:|C\s*:)([^♠♥♦♣]*?)(?=(?:♠|♥|♦|♣|[SHDC]\s*:|$))/gi;
    let matched = 0;
    for (const m of text.matchAll(tokenRe)) {
      const key = m[1].replace(/\s*:/, "").toUpperCase();
      const suitIdx = DENOM_TOKEN_TO_IDX[key];
      if (suitIdx === undefined || suitIdx > 3) continue;
      suitStrings[suitIdx] = m[2].trim();
      matched += 1;
    }
    if (matched === 0) {
      return { ok: false, cards: [], error: "Could not read suit labels. Use S:... H:... D:... C:... or ♠.♥.♦.♣" };
    }
  } else {
    return { ok: false, cards: [], error: "Use dot format (AKQ5.J84.KT92.63) or suit labels (S:AKQ5 H:J84 D:KT92 C:63)." };
  }

  const cards = [];
  const seen = new Set();
  for (let suit = 0; suit < 4; suit += 1) {
    const parsed = parseSuitRanks(suitStrings[suit]);
    if (!parsed.ok) return { ok: false, cards: [], error: parsed.error };
    for (const rank of parsed.ranks) {
      const id = cardIdFromSuitRank(suit, rank);
      if (seen.has(id)) {
        return { ok: false, cards: [], error: `Duplicate card ${SUIT_SYMBOLS[suit]}${rankLabel(rank)}.` };
      }
      seen.add(id);
      cards.push(id);
    }
  }

  sortHand(cards);
  if (cards.length !== 13) {
    return {
      ok: false,
      cards,
      error: `Hand has ${cards.length} card${cards.length === 1 ? "" : "s"} (must be exactly 13).`,
    };
  }
  return { ok: true, cards, error: "" };
}

export function formatDealPbn(hands = [], firstSeat = NORTH) {
  if (!Array.isArray(hands) || hands.length !== 4) return "";
  const parts = [];
  for (let i = 0; i < 4; i += 1) {
    const seat = (firstSeat + i) % 4;
    parts.push(formatHandPbn(hands[seat] || []));
  }
  return `${SEAT_LETTERS[firstSeat]}:${parts.join(" ")}`;
}

export function extractPbnMetadata(raw) {
  const text = String(raw || "");
  let dealer = null;
  let vulnerability = null;

  const dealerMatch = text.match(/\[Dealer\s+"([NESW])"\]/i);
  if (dealerMatch) {
    dealer = SEAT_CHAR_TO_IDX[dealerMatch[1].toUpperCase()] ?? null;
  }

  const vulMatch = text.match(/\[Vulnerable\s+"([^"]+)"\]/i);
  if (vulMatch) {
    const v = vulMatch[1].trim().toUpperCase();
    if (v === "NONE" || v === "-" || v === "LOVE") vulnerability = "None";
    else if (v === "NS" || v === "N-S" || v === "N/S") vulnerability = "NS";
    else if (v === "EW" || v === "E-W" || v === "E/W") vulnerability = "EW";
    else if (v === "ALL" || v === "BOTH") vulnerability = "Both";
  }

  return { dealer, vulnerability };
}

function normalizeDealSourceText(raw) {
  let text = String(raw || "").trim();
  const dealTag = text.match(/\[Deal\s+"([^"]+)"\]/i);
  if (dealTag) {
    text = dealTag[1].trim();
  }
  // Strip optional surrounding quotes (e.g. copied from PBN or chat)
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith("“") && text.endsWith("”"))
  ) {
    text = text.slice(1, -1).trim();
  }
  return text;
}

/**
 * Parses either a single 13-card hand OR a full 4-hand PBN deal
 * (e.g. "N:AK.QJ... T9... ... ..." or "N:... E:... S:... W:...").
 * Even when a 4-hand deal is supplied, `ownCards` is isolated for strict
 * blind-info sampling while `actualHands` is returned solely for optional post-hoc DD check.
 */
export function parseDealInput(raw, ownSeat = SOUTH) {
  const text = normalizeDealSourceText(raw);
  if (!text) {
    return { ok: false, mode: "single", ownCards: [], actualHands: null, error: "Enter your 13-card hand or paste a PBN deal." };
  }

  // Case 1: Labeled 4-hand format: N:hand E:hand S:hand W:hand (in any order)
  const labeledMatches = [...text.matchAll(/\b([NESW])\s*:\s*([A-Za-z0-9.\-]+)/g)];
  if (labeledMatches.length === 4) {
    const hands = [null, null, null, null];
    for (const m of labeledMatches) {
      const s = SEAT_CHAR_TO_IDX[m[1].toUpperCase()];
      const parsed = parseHandText(m[2]);
      if (!parsed.ok) {
        return { ok: false, mode: "deal", ownCards: [], actualHands: null, error: `${SEATS[s]} hand: ${parsed.error}` };
      }
      hands[s] = parsed.cards;
    }
    if (hands.every(Array.isArray)) {
      const all = hands.flat();
      if (new Set(all).size !== 52) {
        return { ok: false, mode: "deal", ownCards: [], actualHands: null, error: "Full deal has duplicate cards across seats." };
      }
      return { ok: true, mode: "deal", ownCards: [...hands[ownSeat]], actualHands: hands, error: "" };
    }
  }

  // Case 2: Standard PBN deal: "N:h0 h1 h2 h3" (or 4 whitespace-separated dot-hands assuming N E S W)
  const pbnLead = text.match(/^(?:([NESW])\s*:\s*)?([^\s]+\.[^\s]*\.[^\s]*\.[^\s]*)\s+([^\s]+\.[^\s]*\.[^\s]*\.[^\s]*)\s+([^\s]+\.[^\s]*\.[^\s]*\.[^\s]*)\s+([^\s]+\.[^\s]*\.[^\s]*\.[^\s]*)$/i);
  if (pbnLead) {
    const startSeat = pbnLead[1] ? SEAT_CHAR_TO_IDX[pbnLead[1].toUpperCase()] : NORTH;
    const hands = [null, null, null, null];
    for (let i = 0; i < 4; i += 1) {
      const seat = (startSeat + i) % 4;
      const parsed = parseHandText(pbnLead[i + 2]);
      if (!parsed.ok) {
        return { ok: false, mode: "deal", ownCards: [], actualHands: null, error: `${SEATS[seat]} hand: ${parsed.error}` };
      }
      hands[seat] = parsed.cards;
    }
    const all = hands.flat();
    if (new Set(all).size !== 52) {
      return { ok: false, mode: "deal", ownCards: [], actualHands: null, error: "Full PBN deal has duplicate cards across seats." };
    }
    return { ok: true, mode: "deal", ownCards: [...hands[ownSeat]], actualHands: hands, error: "" };
  }

  // Case 3: Single hand
  const single = parseHandText(text);
  return {
    ok: single.ok,
    mode: "single",
    ownCards: single.cards,
    actualHands: null,
    error: single.error,
  };
}

export function buildAuctionState(calls = [], dealer = NORTH) {
  let highestBid = null;
  let doubled = 0;
  let passes = 0;
  let isComplete = false;
  let passedOut = false;
  const normalized = [];

  for (let i = 0; i < calls.length; i += 1) {
    const raw = calls[i];
    if (!raw || !["bid", "pass", "double", "redouble"].includes(raw.type)) continue;
    if (isComplete) break;
    const seat = (dealer + normalized.length) % 4;

    if (raw.type === "pass") {
      passes += 1;
      normalized.push({ ...raw, seat, type: "pass", text: "Pass" });
      if (!highestBid && passes >= 4) {
        isComplete = true;
        passedOut = true;
      } else if (highestBid && passes >= 3) {
        isComplete = true;
      }
    } else if (raw.type === "bid") {
      const { level, denomination } = raw;
      const higher = !highestBid
        || level > highestBid.level
        || (level === highestBid.level && denomination > highestBid.denomination);
      if (!higher) {
        return {
          ok: false,
          calls: normalized,
          highestBid,
          doubled,
          passes,
          isComplete,
          passedOut,
          nextSeat: seat,
          error: `Illegal bid ${level}${DENOMINATION_SHORT[denomination]} after ${highestBid.level}${DENOMINATION_SHORT[highestBid.denomination]}.`,
        };
      }
      highestBid = { level, denomination, seat };
      doubled = 0;
      passes = 0;
      normalized.push({
        ...raw,
        seat,
        type: "bid",
        level,
        denomination,
        text: `${level}${DENOMINATION_SHORT[denomination]}`,
      });
    } else if (raw.type === "double") {
      if (!highestBid || doubled !== 0 || seat % 2 === highestBid.seat % 2) {
        return {
          ok: false,
          calls: normalized,
          highestBid,
          doubled,
          passes,
          isComplete,
          passedOut,
          nextSeat: seat,
          error: "Double is only legal over an undoubled opponent bid.",
        };
      }
      doubled = 1;
      passes = 0;
      normalized.push({ ...raw, seat, type: "double", text: "Double" });
    } else if (raw.type === "redouble") {
      if (!highestBid || doubled !== 1 || seat % 2 !== highestBid.seat % 2) {
        return {
          ok: false,
          calls: normalized,
          highestBid,
          doubled,
          passes,
          isComplete,
          passedOut,
          nextSeat: seat,
          error: "Redouble is only legal after opponents double your side.",
        };
      }
      doubled = 2;
      passes = 0;
      normalized.push({ ...raw, seat, type: "redouble", text: "Redouble" });
    }
  }

  return {
    ok: true,
    calls: normalized,
    highestBid,
    doubled,
    passes,
    isComplete,
    passedOut,
    nextSeat: isComplete ? null : (dealer + normalized.length) % 4,
    error: "",
  };
}

export function parseAuctionText(raw, dealer = NORTH) {
  const text = String(raw || "").trim();
  if (!text) return buildAuctionState([], dealer);

  const tokens = text
    .replaceAll("♣", "C")
    .replaceAll("♦", "D")
    .replaceAll("♥", "H")
    .replaceAll("♠", "S")
    .split(/[\s,;/|–—-]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const parsedCalls = [];
  for (let tok of tokens) {
    // Strip optional seat prefix like "N:1S"
    const prefixMatch = tok.match(/^[NESW]:(.+)$/i);
    if (prefixMatch) tok = prefixMatch[1];
    const up = tok.toUpperCase();
    if (up === "P" || up === "PASS") {
      parsedCalls.push({ type: "pass" });
    } else if (up === "X" || up === "DBL" || up === "DB" || up === "DOUBLE") {
      parsedCalls.push({ type: "double" });
    } else if (up === "XX" || up === "RDBL" || up === "RD" || up === "REDOUBLE") {
      parsedCalls.push({ type: "redouble" });
    } else {
      const bidMatch = up.match(/^([1-7])(C|D|H|S|NT|N)$/);
      if (!bidMatch) {
        return {
          ok: false,
          calls: [],
          highestBid: null,
          doubled: 0,
          passes: 0,
          isComplete: false,
          passedOut: false,
          nextSeat: dealer,
          error: `Unrecognized call "${tok}". Use 1C–7NT, P, X, or XX.`,
        };
      }
      const level = Number(bidMatch[1]);
      const denomination = DENOM_TOKEN_TO_IDX[bidMatch[2]];
      parsedCalls.push({ type: "bid", level, denomination });
    }
  }

  return buildAuctionState(parsedCalls, dealer);
}

export function formatAuctionTokens(calls = []) {
  return calls
    .filter((c) => c && ["bid", "pass", "double", "redouble"].includes(c.type))
    .map((c) => {
      if (c.type === "pass") return "P";
      if (c.type === "double") return "X";
      if (c.type === "redouble") return "XX";
      return `${c.level}${DENOMINATION_SHORT[c.denomination]}`;
    })
    .join(" ");
}

export function autoDeclarerForStrain(calls = [], ownSeat = SOUTH, strain = 4) {
  const mySide = ownSeat % 2;
  const firstOnMySide = (calls || []).find(
    (c) => c && c.type === "bid" && c.seat % 2 === mySide && c.denomination === strain,
  );
  return firstOnMySide ? firstOnMySide.seat : ownSeat;
}

export function wilsonInterval95(successes, total) {
  if (!total || total <= 0) return { lo: 0, hi: 1, halfWidth: 0.5 };
  const z = 1.96;
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = (p + (z * z) / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total)) / denom;
  return {
    lo: Math.max(0, center - half),
    hi: Math.min(1, center + half),
    halfWidth: half,
  };
}

function formatStrainSymbol(strain) {
  return strain === 4 ? "NT" : SUIT_SYMBOLS[strain];
}

function formatPct(prob) {
  const pct = prob * 100;
  if (pct > 0 && pct < 1) return "<1%";
  if (pct > 99 && pct < 100) return ">99%";
  return `${Math.round(pct)}%`;
}

function formatPctExact(prob) {
  return `${(prob * 100).toFixed(1)}%`;
}

function oddsVerdict(prob, level, strain) {
  const isSlam = level >= 6;
  const isGame = level >= 5 || (level === 4 && strain >= 2) || (level === 3 && strain === 4);
  if (prob >= 0.72) return { label: "Strong favorite", tone: "good" };
  if (prob >= (isSlam ? 0.5 : isGame ? 0.42 : 0.5)) return { label: isSlam ? "Biddable slam" : isGame ? "Favorable game" : "Likely makes", tone: "good" };
  if (prob >= 0.3) return { label: "Borderline", tone: "warn" };
  return { label: "Unlikely", tone: "bad" };
}

function canBidNow(auctionState, level, denom) {
  if (auctionState.isComplete) return false;
  if (!auctionState.highestBid) return true;
  return level > auctionState.highestBid.level
    || (level === auctionState.highestBid.level && denom > auctionState.highestBid.denomination);
}

function canDoubleNow(auctionState) {
  if (auctionState.isComplete || !auctionState.highestBid || auctionState.doubled !== 0) return false;
  return auctionState.nextSeat % 2 !== auctionState.highestBid.seat % 2;
}

function canRedoubleNow(auctionState) {
  if (auctionState.isComplete || !auctionState.highestBid || auctionState.doubled !== 1) return false;
  return auctionState.nextSeat % 2 === auctionState.highestBid.seat % 2;
}

export function initOddsCalculator({ bot, getCurrentTableSnapshot }) {
  const dialog = document.querySelector("#odds-dialog");
  const openBtn = document.querySelector("#open-odds-calc");
  if (!dialog || !openBtn) return null;

  const els = {
    importBtn: dialog.querySelector("#odds-import-table"),
    randomBtn: dialog.querySelector("#odds-random-hand"),
    presetBar: dialog.querySelector("#odds-presets"),
    ownSeatSelect: dialog.querySelector("#odds-own-seat"),
    dealerSelect: dialog.querySelector("#odds-dealer"),
    vulSelect: dialog.querySelector("#odds-vul"),
    handInput: dialog.querySelector("#odds-hand-input"),
    handStatus: dialog.querySelector("#odds-hand-status"),
    handPreview: dialog.querySelector("#odds-hand-preview"),
    pickerToggle: dialog.querySelector("#odds-picker-toggle"),
    cardPicker: dialog.querySelector("#odds-card-picker"),
    auctionInput: dialog.querySelector("#odds-auction-input"),
    auctionApply: dialog.querySelector("#odds-auction-apply"),
    auctionStatus: dialog.querySelector("#odds-auction-status"),
    auctionTable: dialog.querySelector("#odds-auction-table"),
    bidLevels: dialog.querySelector("#odds-bid-levels"),
    bidStrains: dialog.querySelector("#odds-bid-strains"),
    bidAdd: dialog.querySelector("#odds-bid-add"),
    bidPass: dialog.querySelector("#odds-bid-pass"),
    bidDouble: dialog.querySelector("#odds-bid-double"),
    bidRedouble: dialog.querySelector("#odds-bid-redouble"),
    bidUndo: dialog.querySelector("#odds-bid-undo"),
    bidClear: dialog.querySelector("#odds-bid-clear"),
    targetStrainBar: dialog.querySelector("#odds-target-strain"),
    targetLevelBar: dialog.querySelector("#odds-target-level"),
    declarerSelect: dialog.querySelector("#odds-declarer"),
    sampleSelect: dialog.querySelector("#odds-samples"),
    runBtn: dialog.querySelector("#odds-run"),
    cancelBtn: dialog.querySelector("#odds-cancel"),
    progressWrap: dialog.querySelector("#odds-progress-wrap"),
    progressBar: dialog.querySelector("#odds-progress-bar"),
    progressLabel: dialog.querySelector("#odds-progress-label"),
    resultsArea: dialog.querySelector("#odds-results-area"),
  };

  const state = {
    ownSeat: SOUTH,
    dealer: NORTH,
    vulnerability: "NS",
    ownCards: [],
    actualHands: null,
    handText: "",
    handError: "",
    pickerOpen: false,
    auctionCalls: [],
    auctionText: "",
    auctionError: "",
    bidBoxLevel: 1,
    bidBoxDenom: 0,
    targetStrain: 3,
    targetLevel: 4,
    declarerMode: "auto", // "auto" | 0 | 1 | 2 | 3
    sampleCount: 24,
    running: false,
    activeJob: null,
    progress: null,
    result: null,
    resultStale: false,
    runError: "",
  };

  function getAnnotatedAuction() {
    const built = buildAuctionState(state.auctionCalls, state.dealer);
    const tree = bot?.tdsl?.tree || null;
    return annotateAuctionWithTdsl(tree, built.calls);
  }

  function resolveDeclarer(calls = state.auctionCalls) {
    if (state.declarerMode !== "auto") return Number(state.declarerMode);
    return autoDeclarerForStrain(calls, state.ownSeat, state.targetStrain);
  }

  function markInputsChanged() {
    if (state.result) state.resultStale = true;
    state.runError = "";
  }

  function syncHandFromCards(cards, { keepActual = false } = {}) {
    state.ownCards = sortHand([...cards]);
    if (!keepActual) state.actualHands = null;
    state.handText = formatHandPbn(state.ownCards);
    state.handError = state.ownCards.length === 13
      ? ""
      : `Select ${13 - state.ownCards.length} more card${13 - state.ownCards.length === 1 ? "" : "s"} (${state.ownCards.length}/13).`;
    if (els.handInput) els.handInput.value = state.handText;
  }

  function applyPreset(preset) {
    state.ownSeat = preset.ownSeat;
    state.dealer = preset.dealer;
    state.vulnerability = preset.vulnerability;
    const parsedHand = parseDealInput(preset.hand, state.ownSeat);
    state.ownCards = parsedHand.ownCards;
    state.actualHands = parsedHand.actualHands;
    state.handText = preset.hand;
    state.handError = parsedHand.error;
    const parsedAuction = parseAuctionText(preset.auction, state.dealer);
    state.auctionCalls = parsedAuction.calls;
    state.auctionText = formatAuctionTokens(parsedAuction.calls);
    state.auctionError = parsedAuction.error;
    state.targetStrain = preset.targetStrain;
    state.targetLevel = preset.targetLevel;
    state.declarerMode = "auto";
    state.result = null;
    state.resultStale = false;
    state.runError = "";
    syncFormControls();
    renderAll();
  }

  function importFromTable() {
    const snap = getCurrentTableSnapshot?.();
    if (!snap) return;
    state.ownSeat = snap.ownSeat ?? SOUTH;
    state.dealer = snap.dealer ?? NORTH;
    state.vulnerability = snap.vulnerability || "None";
    state.ownCards = sortHand([...(snap.ownCards || [])]);
    state.actualHands = Array.isArray(snap.actualHands) && snap.actualHands.length === 4
      ? snap.actualHands.map((h) => sortHand([...h]))
      : null;
    state.handText = formatHandPbn(state.ownCards);
    state.handError = state.ownCards.length === 13 ? "" : `Hand has ${state.ownCards.length} cards (need 13).`;

    const rawCalls = (snap.auctionLog || [])
      .filter((e) => e && ["bid", "pass", "double", "redouble"].includes(e.type))
      .map((e) => ({
        seat: e.seat,
        type: e.type,
        ...(e.type === "bid" ? { level: e.level, denomination: e.denomination } : {}),
        ...(e.requires ? { requires: e.requires } : {}),
        ...(e.explanation ? { explanation: e.explanation } : {}),
        ...(e.means ? { means: e.means } : {}),
        ...(e.alert ? { alert: true } : {}),
      }));
    const built = buildAuctionState(rawCalls, state.dealer);
    state.auctionCalls = built.calls;
    state.auctionText = formatAuctionTokens(built.calls);
    state.auctionError = built.error;

    if (snap.contract) {
      state.targetStrain = snap.contract.denomination;
      state.targetLevel = snap.contract.level;
      state.declarerMode = snap.declarer != null ? String(snap.declarer) : "auto";
    } else if (built.highestBid) {
      state.targetStrain = built.highestBid.denomination;
      state.targetLevel = Math.min(7, Math.max(built.highestBid.level, built.highestBid.denomination === 4 ? 3 : 4));
      state.declarerMode = "auto";
    } else {
      state.targetStrain = 4;
      state.targetLevel = 3;
      state.declarerMode = "auto";
    }

    state.result = null;
    state.resultStale = false;
    state.runError = "";
    syncFormControls();
    renderAll();
  }

  function syncFormControls() {
    if (els.ownSeatSelect) els.ownSeatSelect.value = String(state.ownSeat);
    if (els.dealerSelect) els.dealerSelect.value = String(state.dealer);
    if (els.vulSelect) els.vulSelect.value = state.vulnerability;
    if (els.handInput) els.handInput.value = state.handText;
    if (els.auctionInput) els.auctionInput.value = state.auctionText;
    if (els.declarerSelect) els.declarerSelect.value = String(state.declarerMode);
    if (els.sampleSelect) els.sampleSelect.value = String(state.sampleCount);
  }

  function renderPresets() {
    if (!els.presetBar) return;
    els.presetBar.innerHTML = ODDS_PRESETS.map(
      (p) => `<button type="button" class="odds-preset-btn" data-preset-id="${escapeHTML(p.id)}" title="${escapeHTML(p.description)}">${escapeHTML(p.label)}</button>`,
    ).join("");
  }

  function renderHandPreviewAndPicker() {
    const count = state.ownCards.length;
    const hcp = handHcp(state.ownCards);
    const shape = handShape(state.ownCards);
    const shapeText = `${shape[3]}-${shape[2]}-${shape[1]}-${shape[0]}`;

    if (els.handStatus) {
      if (state.handError) {
        els.handStatus.className = "odds-field-status is-error";
        els.handStatus.textContent = state.handError;
      } else {
        const extra = state.actualHands ? " · Full 4-hand PBN loaded (other 3 hands hidden during simulation)" : "";
        els.handStatus.className = "odds-field-status is-ok";
        els.handStatus.textContent = `${SEATS[state.ownSeat]} · ${count}/13 cards · ${hcp} HCP · ${shapeText} (${handDescription(state.ownCards)})${extra}`;
      }
    }

    if (els.handPreview) {
      els.handPreview.innerHTML = SUIT_DISPLAY_ORDER.map((suit) => {
        const ranks = state.ownCards
          .filter((c) => cardSuit(c) === suit)
          .sort((a, b) => cardRank(b) - cardRank(a))
          .map((c) => rankLabel(cardRank(c)))
          .join(" ");
        const isRed = RED_SUITS.has(suit);
        return `<div class="odds-suit-line ${isRed ? "is-red" : "is-black"}">
          <span class="odds-suit-sym" aria-hidden="true">${SUIT_SYMBOLS[suit]}</span>
          <span class="odds-suit-ranks">${escapeHTML(ranks || "—")}</span>
        </div>`;
      }).join("");
    }

    if (els.pickerToggle) {
      els.pickerToggle.textContent = state.pickerOpen ? "Hide 52-card picker" : "Pick cards visually";
      els.pickerToggle.setAttribute("aria-expanded", String(state.pickerOpen));
    }

    if (els.cardPicker) {
      els.cardPicker.hidden = !state.pickerOpen;
      if (state.pickerOpen) {
        const selectedSet = new Set(state.ownCards);
        els.cardPicker.innerHTML = SUIT_DISPLAY_ORDER.map((suit) => {
          const isRed = RED_SUITS.has(suit);
          const btns = RANK_ORDER_HIGH.map((rank) => {
            const id = cardIdFromSuitRank(suit, rank);
            const active = selectedSet.has(id);
            const disabled = !active && state.ownCards.length >= 13;
            return `<button type="button" class="odds-card-btn ${isRed ? "is-red" : "is-black"}${active ? " is-selected" : ""}" data-pick-card="${id}" aria-pressed="${active}" ${disabled ? "disabled" : ""}>${rankLabel(rank)}</button>`;
          }).join("");
          return `<div class="odds-picker-row">
            <span class="odds-picker-suit ${isRed ? "is-red" : "is-black"}" aria-hidden="true">${SUIT_SYMBOLS[suit]}</span>
            <div class="odds-picker-ranks">${btns}</div>
          </div>`;
        }).join("");
      }
    }
  }

  function renderAuctionSection() {
    const built = buildAuctionState(state.auctionCalls, state.dealer);
    const annotated = annotateAuctionWithTdsl(bot?.tdsl?.tree || null, built.calls);

    // Ensure bidBoxLevel/Denom stays legal if possible
    if (!built.isComplete && !canBidNow(built, state.bidBoxLevel, state.bidBoxDenom)) {
      outer: for (let lv = 1; lv <= 7; lv += 1) {
        for (let d = 0; d <= 4; d += 1) {
          if (canBidNow(built, lv, d)) {
            state.bidBoxLevel = lv;
            state.bidBoxDenom = d;
            break outer;
          }
        }
      }
    }

    if (els.auctionStatus) {
      if (state.auctionError) {
        els.auctionStatus.className = "odds-field-status is-error";
        els.auctionStatus.textContent = state.auctionError;
      } else if (built.passedOut) {
        els.auctionStatus.className = "odds-field-status";
        els.auctionStatus.textContent = "Auction passed out · You can still compute making odds for any contract.";
      } else if (built.isComplete && built.highestBid) {
        const suffix = built.doubled === 1 ? " X" : built.doubled === 2 ? " XX" : "";
        els.auctionStatus.className = "odds-field-status is-ok";
        els.auctionStatus.textContent = `Auction complete · Final bid ${built.highestBid.level}${formatStrainSymbol(built.highestBid.denomination)}${suffix}`;
      } else if (built.calls.length === 0) {
        els.auctionStatus.className = "odds-field-status";
        els.auctionStatus.textContent = `No bids entered yet (${SEATS[state.dealer]} to open) · Empty auction samples uniformly.`;
      } else {
        els.auctionStatus.className = "odds-field-status";
        els.auctionStatus.textContent = `${built.calls.length} call${built.calls.length === 1 ? "" : "s"} · ${SEATS[built.nextSeat]} to bid next`;
      }
    }

    // 4-column N / E / S / W auction grid
    if (els.auctionTable) {
      const cells = [];
      for (let pad = 0; pad < state.dealer; pad += 1) {
        cells.push('<span class="odds-auc-cell is-pad">·</span>');
      }
      for (const c of annotated) {
        const isYou = c.seat === state.ownSeat;
        const isRed = c.type === "bid" && (c.denomination === 1 || c.denomination === 2);
        const label = c.type === "pass"
          ? "Pass"
          : c.type === "double"
            ? "X"
            : c.type === "redouble"
              ? "XX"
              : `${c.level}${formatStrainSymbol(c.denomination)}${c.alert ? "*" : ""}`;
        const tip = c.explanation ? ` title="${escapeHTML(c.explanation)}"` : "";
        const cls = [
          "odds-auc-cell",
          c.type === "pass" ? "is-pass" : "is-bid",
          isRed ? "is-red" : "",
          isYou ? "is-you" : "",
        ].filter(Boolean).join(" ");
        cells.push(`<span class="${cls}"${tip}>${escapeHTML(label)}</span>`);
      }
      if (!built.isComplete) {
        cells.push(`<span class="odds-auc-cell is-next" title="${SEATS[built.nextSeat]} to call">?</span>`);
      }
      const headers = SEAT_LETTERS.map((letter, idx) => {
        const cls = [
          "odds-auc-head",
          idx === state.ownSeat ? "is-you" : "",
          idx === state.dealer ? "is-dealer" : "",
        ].filter(Boolean).join(" ");
        return `<span class="${cls}">${letter}${idx === state.ownSeat ? " (You)" : ""}</span>`;
      }).join("");
      els.auctionTable.innerHTML = `<div class="odds-auc-grid">${headers}${cells.join("")}</div>`;
    }

    // Bid box buttons
    if (els.bidLevels) {
      els.bidLevels.innerHTML = [1, 2, 3, 4, 5, 6, 7].map((lv) => {
        const legalAtLevel = !built.isComplete && [0, 1, 2, 3, 4].some((d) => canBidNow(built, lv, d));
        const selected = lv === state.bidBoxLevel;
        return `<button type="button" class="odds-seg-btn${selected ? " is-selected" : ""}" data-bid-level="${lv}" aria-pressed="${selected}" ${legalAtLevel ? "" : "disabled"}>${lv}</button>`;
      }).join("");
    }
    if (els.bidStrains) {
      els.bidStrains.innerHTML = [0, 1, 2, 3, 4].map((d) => {
        const legal = canBidNow(built, state.bidBoxLevel, d);
        const selected = d === state.bidBoxDenom;
        const colorCls = d === 1 || d === 2 ? "is-red" : d === 4 ? "is-nt" : "";
        return `<button type="button" class="odds-seg-btn ${colorCls}${selected ? " is-selected" : ""}" data-bid-denom="${d}" aria-pressed="${selected}" ${legal ? "" : "disabled"}>${formatStrainSymbol(d)}</button>`;
      }).join("");
    }
    if (els.bidAdd) {
      const legal = canBidNow(built, state.bidBoxLevel, state.bidBoxDenom);
      els.bidAdd.disabled = !legal;
      els.bidAdd.textContent = `Add ${state.bidBoxLevel}${formatStrainSymbol(state.bidBoxDenom)}`;
    }
    if (els.bidPass) els.bidPass.disabled = built.isComplete;
    if (els.bidDouble) els.bidDouble.disabled = !canDoubleNow(built);
    if (els.bidRedouble) els.bidRedouble.disabled = !canRedoubleNow(built);
    if (els.bidUndo) els.bidUndo.disabled = state.auctionCalls.length === 0;
    if (els.bidClear) els.bidClear.disabled = state.auctionCalls.length === 0;
  }

  function renderTargetControls() {
    if (els.targetStrainBar) {
      els.targetStrainBar.innerHTML = [0, 1, 2, 3, 4].map((d) => {
        const selected = d === state.targetStrain;
        const colorCls = d === 1 || d === 2 ? "is-red" : d === 4 ? "is-nt" : "";
        return `<button type="button" class="odds-seg-btn ${colorCls}${selected ? " is-selected" : ""}" data-target-strain="${d}" aria-pressed="${selected}">${formatStrainSymbol(d)}</button>`;
      }).join("");
    }
    if (els.targetLevelBar) {
      els.targetLevelBar.innerHTML = [1, 2, 3, 4, 5, 6, 7].map((lv) => {
        const selected = lv === state.targetLevel;
        return `<button type="button" class="odds-seg-btn${selected ? " is-selected" : ""}" data-target-level="${lv}" aria-pressed="${selected}">${lv}</button>`;
      }).join("");
    }
    if (els.declarerSelect) {
      const autoSeat = autoDeclarerForStrain(state.auctionCalls, state.ownSeat, state.targetStrain);
      const autoOption = els.declarerSelect.querySelector('option[value="auto"]');
      if (autoOption) autoOption.textContent = `Auto (${SEATS[autoSeat]})`;
      els.declarerSelect.value = String(state.declarerMode);
    }

    const canRun = !state.running && state.ownCards.length === 13 && !state.handError && !state.auctionError;
    if (els.runBtn) {
      els.runBtn.disabled = !canRun;
      els.runBtn.textContent = state.running
        ? "Calculating…"
        : state.result && !state.resultStale
          ? "Re-sample odds"
          : "Calculate odds";
    }
    if (els.cancelBtn) {
      els.cancelBtn.hidden = !state.running;
    }
    if (els.progressWrap) {
      els.progressWrap.hidden = !state.running;
      if (state.running && state.progress) {
        const pct = state.progress.total > 0
          ? Math.round((state.progress.completed / state.progress.total) * 100)
          : 0;
        if (els.progressBar) els.progressBar.style.width = `${pct}%`;
        if (els.progressLabel) {
          els.progressLabel.textContent = state.progress.stage === "sampling"
            ? "Filtering candidate hands against the auction…"
            : `Solving double-dummy tables: ${state.progress.completed} / ${state.progress.total}`;
        }
      }
    }
  }

  function renderResults() {
    if (!els.resultsArea) return;

    if (state.runError) {
      els.resultsArea.innerHTML = `<div class="odds-empty-state is-error">
        <strong>Calculation stopped</strong>
        <p>${escapeHTML(state.runError)}</p>
      </div>`;
      return;
    }

    if (!state.result) {
      const decl = resolveDeclarer();
      const targetStr = `${state.targetLevel}${formatStrainSymbol(state.targetStrain)}`;
      const annotated = getAnnotatedAuction();
      const visibleHands = [null, null, null, null];
      if (state.ownCards.length === 13) visibleHands[state.ownSeat] = state.ownCards;
      const hiddenPreviews = [0, 1, 2, 3]
        .filter((s) => s !== state.ownSeat)
        .map((s) => {
          const est = estimateSeatFromAuction(s, annotated, { visibleInitialHands: visibleHands });
          const role = (s - state.ownSeat + 4) % 4 === 2 ? "Partner" : (s - state.ownSeat + 4) % 4 === 1 ? "LHO" : "RHO";
          return `<div class="odds-seat-card">
            <div class="odds-seat-top"><strong>${SEATS[s]}</strong><span>${role}</span></div>
            <div class="odds-seat-val">${escapeHTML(est.hcpLabel || "Unconstrained HCP")}</div>
            <div class="odds-seat-sub">${escapeHTML(est.note || est.bidTrail || "No bids yet")}</div>
          </div>`;
        })
        .join("");

      els.resultsArea.innerHTML = `<div class="odds-empty-state">
        <div class="odds-empty-kicker">Blind information-set estimator</div>
        <h3>Ready to calculate ${escapeHTML(targetStr)} by ${SEATS[decl]}</h3>
        <p>Samples hidden hands consistent only with your 13 cards and the auction, then runs exact WebAssembly double-dummy analysis across all 5 strains and levels 1–7.</p>
        <div class="odds-seat-grid">${hiddenPreviews}</div>
      </div>`;
      return;
    }

    const res = state.result;
    const decl = resolveDeclarer();
    const strain = state.targetStrain;
    const level = state.targetLevel;
    const cell = res.byStrainDeclarer[strain][decl];
    const targetTricks = level + 6;
    const prob = cell.makeProb[level];
    const madeCount = cell.makeCounts[level];
    const ci = wilsonInterval95(madeCount, res.solved);
    const expScore = Math.round(cell.expectedScore[level]);
    const verdict = oddsVerdict(prob, level, strain);
    const strainSym = formatStrainSymbol(strain);
    const isRedStrain = strain === 1 || strain === 2;
    const vulText = isSideVulnerable(res.vulnerability, decl) ? "Vul" : "Non-vul";

    // Optional post-hoc actual deal comparison
    let actualHtml = "";
    if (res.actualTricks) {
      const actualT = res.actualTricks[strain][decl];
      const actualMade = actualT >= targetTricks;
      actualHtml = `<div class="odds-actual-note">
        <span>Full-deal DD check (not used in simulation):</span>
        <strong>${actualT} tricks — ${actualMade ? `makes ${level}${strainSym}` : `down ${targetTricks - actualT}`}</strong>
      </div>`;
    }

    const staleHtml = state.resultStale
      ? `<div class="odds-stale-note">Hand or auction changed since this run — click <strong>Calculate odds</strong> to refresh.</div>`
      : "";

    // Level 1-7 cumulative bars
    const levelRowsHtml = [1, 2, 3, 4, 5, 6, 7].map((lv) => {
      const p = cell.makeProb[lv];
      const sc = Math.round(cell.expectedScore[lv]);
      const isSelected = lv === level;
      const isGameMark = (lv === 3 && strain === 4) || (lv === 4 && (strain === 2 || strain === 3)) || (lv === 5 && strain <= 1);
      const isSlamMark = lv === 6 || lv === 7;
      const tag = isSlamMark ? (lv === 7 ? "Grand" : "Slam") : isGameMark ? "Game" : "";
      return `<button type="button" class="odds-level-row${isSelected ? " is-selected" : ""}" data-select-level="${lv}" aria-pressed="${isSelected}">
        <span class="odds-lv-name">
          <strong class="${isRedStrain ? "is-red" : ""}">${lv}${strainSym}</strong>
          <small>${lv + 6}+ t${tag ? ` · ${tag}` : ""}</small>
        </span>
        <span class="odds-lv-bar-track" aria-hidden="true">
          <span class="odds-lv-bar-fill" style="width:${(p * 100).toFixed(1)}%"></span>
        </span>
        <span class="odds-lv-pct">${formatPctExact(p)}</span>
        <span class="odds-lv-score ${sc >= 0 ? "is-pos" : "is-neg"}">${sc >= 0 ? `+${sc}` : sc}</span>
      </button>`;
    }).join("");

    // Trick distribution mini-histogram (tricks 4..13 or min..max with counts > 0)
    let minT = 13;
    let maxT = 0;
    let peakCount = 1;
    for (let t = 0; t <= 13; t += 1) {
      if (cell.trickCounts[t] > 0) {
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (cell.trickCounts[t] > peakCount) peakCount = cell.trickCounts[t];
      }
    }
    minT = Math.max(0, Math.min(minT, Math.max(0, targetTricks - 2)));
    maxT = Math.min(13, Math.max(maxT, Math.min(13, targetTricks + 1)));
    const histBars = [];
    for (let t = minT; t <= maxT; t += 1) {
      const cnt = cell.trickCounts[t];
      const hPct = Math.round((cnt / peakCount) * 100);
      const makes = t >= targetTricks;
      const pct = Math.round((cnt / res.solved) * 100);
      histBars.push(`<div class="odds-hist-col${makes ? " is-make" : ""}" title="${t} tricks: ${cnt}/${res.solved} (${pct}%)">
        <span class="odds-hist-val">${cnt > 0 ? `${pct}%` : ""}</span>
        <span class="odds-hist-track"><span class="odds-hist-bar" style="height:${hPct}%"></span></span>
        <span class="odds-hist-lbl">${t}</span>
      </div>`);
    }

    // All 5 strains x Levels 1..7 matrix
    const strainOrder = [4, 3, 2, 1, 0]; // NT, S, H, D, C
    const matrixRows = strainOrder.map((st) => {
      const rowDecl = state.declarerMode === "auto"
        ? autoDeclarerForStrain(state.auctionCalls, state.ownSeat, st)
        : Number(state.declarerMode);
      const rowCell = res.byStrainDeclarer[st][rowDecl];
      const sym = formatStrainSymbol(st);
      const red = st === 1 || st === 2;
      const cols = [1, 2, 3, 4, 5, 6, 7].map((lv) => {
        const p = rowCell.makeProb[lv];
        const active = st === strain && lv === level;
        const tone = p >= 0.7 ? "is-high" : p >= 0.45 ? "is-mid" : p >= 0.2 ? "is-low" : "is-tiny";
        return `<td>
          <button type="button" class="odds-mx-cell ${tone}${active ? " is-selected" : ""}" data-mx-strain="${st}" data-mx-level="${lv}" title="${lv}${sym} by ${SEATS[rowDecl]}: ${formatPctExact(p)} (${rowCell.makeCounts[lv]}/${res.solved})">
            ${formatPct(p)}
          </button>
        </td>`;
      }).join("");
      return `<tr>
        <th scope="row" class="${red ? "is-red" : ""}">${sym} <small>${SEAT_LETTERS[rowDecl]}</small></th>
        ${cols}
      </tr>`;
    }).join("");

    // Inferred hidden seats from sampled posterior
    const seatCardsHtml = [0, 1, 2, 3]
      .filter((s) => s !== res.ownSeat)
      .map((s) => {
        const st = res.seatStats[s];
        const rel = (s - res.ownSeat + 4) % 4;
        const role = rel === 2 ? "Partner" : rel === 1 ? "LHO" : "RHO";
        const shapes = [3, 2, 1, 0]
          .map((suit) => `<span class="${RED_SUITS.has(suit) ? "is-red" : ""}">${SUIT_SYMBOLS[suit]}${st.meanShape[suit].toFixed(1)}</span>`)
          .join("");
        return `<div class="odds-seat-card">
          <div class="odds-seat-top"><strong>${SEATS[s]}</strong><span>${role}</span></div>
          <div class="odds-seat-val">${st.meanHcp.toFixed(1)} HCP <small>(${st.p10Hcp}–${st.p90Hcp})</small></div>
          <div class="odds-seat-shapes">${shapes}</div>
        </div>`;
      })
      .join("");

    const solverNote = res.diagnostics.pimcFallback > 0
      ? `Solved ${res.solved} deals (${res.diagnostics.ddsSolves} DDS, ${res.diagnostics.pimcFallback} PIMC) in ${(res.diagnostics.durationMs / 1000).toFixed(1)}s`
      : `${res.solved} DDS deals sampled from ${res.diagnostics.poolEvaluated.toLocaleString()} candidates · ${(res.diagnostics.durationMs / 1000).toFixed(1)}s`;

    els.resultsArea.innerHTML = `
      ${staleHtml}
      <div class="odds-hero">
        <div class="odds-hero-top">
          <span class="odds-hero-kicker">Chance to reach <strong class="${isRedStrain ? "is-red" : ""}">${level}${strainSym}</strong> · ${SEATS[decl]} (${vulText}) · ${targetTricks}+ tricks</span>
          <span class="odds-verdict is-${verdict.tone}">${verdict.label}</span>
        </div>
        <div class="odds-hero-main">
          <strong class="odds-hero-pct">${formatPctExact(prob)}</strong>
          <div class="odds-hero-meta">
            <span>${madeCount}/${res.solved} worlds · 95% CI ${Math.round(ci.lo * 100)}%–${Math.round(ci.hi * 100)}%</span>
            <span>Avg ${cell.meanTricks.toFixed(2)} ± ${cell.stdTricks.toFixed(2)} tricks · EV ${expScore >= 0 ? `+${expScore}` : expScore}</span>
          </div>
        </div>
        ${actualHtml}
      </div>

      <section class="odds-block">
        <div class="odds-block-head">
          <h4>Reach probability by level (${DENOMINATIONS[strain]})</h4>
          <span>Click any level · EV score</span>
        </div>
        <div class="odds-level-list">${levelRowsHtml}</div>
      </section>

      <section class="odds-block">
        <div class="odds-block-head">
          <h4>Trick distribution (${DENOMINATIONS[strain]} by ${SEATS[decl]})</h4>
          <span>Gold = makes ${level}${strainSym} (${targetTricks}+)</span>
        </div>
        <div class="odds-hist">${histBars.join("")}</div>
      </section>

      <section class="odds-block">
        <div class="odds-block-head">
          <h4>All strains × levels matrix</h4>
          <span>Click any cell to inspect</span>
        </div>
        <div class="odds-mx-wrap">
          <table class="odds-mx-table">
            <thead>
              <tr>
                <th>Strain</th>
                <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th><th>6</th><th>7</th>
              </tr>
            </thead>
            <tbody>${matrixRows}</tbody>
          </table>
        </div>
      </section>

      <section class="odds-block">
        <div class="odds-block-head">
          <h4>Sampled hidden hands (from bids + your hand only)</h4>
          <span>Mean HCP (10–90%) &amp; length</span>
        </div>
        <div class="odds-seat-grid">${seatCardsHtml}</div>
      </section>

      <div class="odds-footnote">${escapeHTML(solverNote)} · Strict blind info: only your 13 cards and the auction were used.</div>
    `;
  }

  function renderAll() {
    renderHandPreviewAndPicker();
    renderAuctionSection();
    renderTargetControls();
    renderResults();
  }

  async function runCalculation() {
    if (state.running || state.ownCards.length !== 13 || state.handError || state.auctionError) return;

    state.running = true;
    state.runError = "";
    state.resultStale = false;
    state.progress = { stage: "sampling", completed: 0, total: state.sampleCount };
    renderTargetControls();

    try {
      // Ensure TDSL tree is loaded so systemic bid rules annotate the auction accurately
      if (bot?.tdsl && bot.tdsl.status === "idle") {
        await bot.tdsl.init().catch(() => {});
      } else if (bot?.tdsl?.loadPromise) {
        await bot.tdsl.loadPromise.catch(() => {});
      }

      const annotatedAuction = getAnnotatedAuction();
      const job = await bot.hybrid.estimateContractOdds(
        {
          ownSeat: state.ownSeat,
          ownCards: [...state.ownCards],
          dealer: state.dealer,
          vulnerability: state.vulnerability,
          auctionLog: annotatedAuction,
          sampleCount: state.sampleCount,
          seed: (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0,
          ...(state.actualHands ? { actualHands: state.actualHands } : {}),
        },
        {
          onProgress: (prog) => {
            state.progress = prog;
            renderTargetControls();
          },
          timeoutMs: 90000,
        },
      );
      state.activeJob = job;
      const result = await job.promise;
      state.result = result;
      state.resultStale = false;
    } catch (error) {
      state.runError = error?.message || "Failed to calculate contract odds.";
    } finally {
      state.running = false;
      state.activeJob = null;
      state.progress = null;
      renderAll();
    }
  }

  function cancelCalculation() {
    if (state.activeJob) {
      state.activeJob.cancel();
      state.activeJob = null;
    }
  }

  // Event bindings
  openBtn.addEventListener("click", () => {
    if (state.ownCards.length === 0) {
      const snap = getCurrentTableSnapshot?.();
      if (snap && snap.ownCards?.length === 13) {
        importFromTable();
      } else {
        applyPreset(ODDS_PRESETS[0]);
      }
    } else {
      renderAll();
    }
    dialog.showModal();
  });

  dialog.addEventListener("close", () => {
    if (state.running) cancelCalculation();
  });

  els.importBtn?.addEventListener("click", () => importFromTable());

  els.randomBtn?.addEventListener("click", () => {
    const deck = shuffleDeck();
    syncHandFromCards(deck.slice(0, 13));
    state.auctionCalls = [];
    state.auctionText = "";
    state.auctionError = "";
    if (els.auctionInput) els.auctionInput.value = "";
    markInputsChanged();
    renderAll();
  });

  els.presetBar?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-preset-id]");
    if (!btn) return;
    const preset = ODDS_PRESETS.find((p) => p.id === btn.dataset.presetId);
    if (preset) applyPreset(preset);
  });

  els.ownSeatSelect?.addEventListener("change", () => {
    state.ownSeat = Number(els.ownSeatSelect.value);
    if (state.actualHands) {
      state.ownCards = [...state.actualHands[state.ownSeat]];
      state.handText = formatHandPbn(state.ownCards);
      if (els.handInput) els.handInput.value = state.handText;
    }
    markInputsChanged();
    renderAll();
  });

  els.dealerSelect?.addEventListener("change", () => {
    state.dealer = Number(els.dealerSelect.value);
    const rebuilt = buildAuctionState(state.auctionCalls, state.dealer);
    state.auctionCalls = rebuilt.calls;
    state.auctionError = rebuilt.error;
    markInputsChanged();
    renderAll();
  });

  els.vulSelect?.addEventListener("change", () => {
    state.vulnerability = els.vulSelect.value;
    markInputsChanged();
    renderAll();
  });

  els.handInput?.addEventListener("input", () => {
    state.handText = els.handInput.value;
    const parsed = parseDealInput(state.handText, state.ownSeat);
    state.ownCards = parsed.ownCards;
    state.actualHands = parsed.actualHands;
    state.handError = parsed.error;
    markInputsChanged();
    renderAll();
  });

  els.pickerToggle?.addEventListener("click", () => {
    state.pickerOpen = !state.pickerOpen;
    renderHandPreviewAndPicker();
  });

  els.cardPicker?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-pick-card]");
    if (!btn) return;
    const cardId = Number(btn.dataset.pickCard);
    const idx = state.ownCards.indexOf(cardId);
    if (idx >= 0) {
      state.ownCards.splice(idx, 1);
    } else if (state.ownCards.length < 13) {
      state.ownCards.push(cardId);
    }
    syncHandFromCards(state.ownCards);
    markInputsChanged();
    renderAll();
  });

  const applyAuctionTextInput = () => {
    state.auctionText = els.auctionInput?.value || "";
    const parsed = parseAuctionText(state.auctionText, state.dealer);
    state.auctionError = parsed.error;
    if (parsed.ok) {
      state.auctionCalls = parsed.calls;
      state.auctionText = formatAuctionTokens(parsed.calls);
      if (els.auctionInput) els.auctionInput.value = state.auctionText;
    }
    markInputsChanged();
    renderAll();
  };

  els.auctionApply?.addEventListener("click", applyAuctionTextInput);
  els.auctionInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyAuctionTextInput();
    }
  });

  const appendCall = (call) => {
    const nextCalls = [...state.auctionCalls, call];
    const built = buildAuctionState(nextCalls, state.dealer);
    if (!built.ok) {
      state.auctionError = built.error;
      renderAuctionSection();
      return;
    }
    state.auctionCalls = built.calls;
    state.auctionText = formatAuctionTokens(built.calls);
    state.auctionError = "";
    if (els.auctionInput) els.auctionInput.value = state.auctionText;
    markInputsChanged();
    renderAll();
  };

  els.bidLevels?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-bid-level]");
    if (!btn || btn.disabled) return;
    state.bidBoxLevel = Number(btn.dataset.bidLevel);
    renderAuctionSection();
  });

  els.bidStrains?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-bid-denom]");
    if (!btn || btn.disabled) return;
    state.bidBoxDenom = Number(btn.dataset.bidDenom);
    renderAuctionSection();
  });

  els.bidAdd?.addEventListener("click", () => {
    appendCall({ type: "bid", level: state.bidBoxLevel, denomination: state.bidBoxDenom });
  });
  els.bidPass?.addEventListener("click", () => appendCall({ type: "pass" }));
  els.bidDouble?.addEventListener("click", () => appendCall({ type: "double" }));
  els.bidRedouble?.addEventListener("click", () => appendCall({ type: "redouble" }));
  els.bidUndo?.addEventListener("click", () => {
    if (!state.auctionCalls.length) return;
    state.auctionCalls = state.auctionCalls.slice(0, -1);
    state.auctionText = formatAuctionTokens(state.auctionCalls);
    state.auctionError = "";
    if (els.auctionInput) els.auctionInput.value = state.auctionText;
    markInputsChanged();
    renderAll();
  });
  els.bidClear?.addEventListener("click", () => {
    state.auctionCalls = [];
    state.auctionText = "";
    state.auctionError = "";
    if (els.auctionInput) els.auctionInput.value = "";
    markInputsChanged();
    renderAll();
  });

  els.targetStrainBar?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-target-strain]");
    if (!btn) return;
    state.targetStrain = Number(btn.dataset.targetStrain);
    renderTargetControls();
    renderResults();
  });

  els.targetLevelBar?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-target-level]");
    if (!btn) return;
    state.targetLevel = Number(btn.dataset.targetLevel);
    renderTargetControls();
    renderResults();
  });

  els.declarerSelect?.addEventListener("change", () => {
    state.declarerMode = els.declarerSelect.value;
    renderTargetControls();
    renderResults();
  });

  els.sampleSelect?.addEventListener("change", () => {
    state.sampleCount = Number(els.sampleSelect.value) || 48;
  });

  els.runBtn?.addEventListener("click", () => runCalculation());
  els.cancelBtn?.addEventListener("click", () => cancelCalculation());

  els.resultsArea?.addEventListener("click", (event) => {
    const lvBtn = event.target.closest("[data-select-level]");
    if (lvBtn) {
      state.targetLevel = Number(lvBtn.dataset.selectLevel);
      renderTargetControls();
      renderResults();
      return;
    }
    const mxBtn = event.target.closest("[data-mx-strain][data-mx-level]");
    if (mxBtn) {
      state.targetStrain = Number(mxBtn.dataset.mxStrain);
      state.targetLevel = Number(mxBtn.dataset.mxLevel);
      renderTargetControls();
      renderResults();
    }
  });

  renderPresets();
  return { open: () => openBtn.click() };
}
