/* MicroBridge Web — Core Bridge Primitives, Scoring, Seeding & PBN Export
 * Matches web/hybrid-worker-core.js and dds-core.js seat/card indexing:
 *   Seats: 0 = North, 1 = East, 2 = South, 3 = West (clockwise)
 *   Suits: 0 = Clubs, 1 = Diamonds, 2 = Hearts, 3 = Spades, 4 = NT
 *   Cards: suit * 13 + (rank - 2), where rank 2..14 (14 = Ace)
 */

export const NORTH = 0;
export const EAST = 1;
export const SOUTH = 2;
export const WEST = 3;

export const CLUBS = 0;
export const DIAMONDS = 1;
export const HEARTS = 2;
export const SPADES = 3;
export const NT = 4;

export const SEAT_LETTERS = ["N", "E", "S", "W"];
export const SEAT_NAMES = ["North", "East", "South", "West"];
export const SUIT_LETTERS = ["C", "D", "H", "S"];
export const SUIT_SYMBOLS = ["♣", "♦", "♥", "♠"];
export const DENOM_LETTERS = ["C", "D", "H", "S", "NT"];
export const DENOM_SYMBOLS = ["♣", "♦", "♥", "♠", "NT"];
export const SUIT_ORDER_DESC = [SPADES, HEARTS, DIAMONDS, CLUBS];
export const DENOM_TO_DDS = [3, 2, 1, 0, 4];
export const RANK_CHARS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];

export function cardSuit(card) {
  return Math.floor(card / 13);
}

export function cardRank(card) {
  return (card % 13) + 2;
}

export function makeCard(suit, rank) {
  return suit * 13 + (rank - 2);
}

export function sortHandDesc(cards) {
  return [...cards].sort((a, b) => {
    const sa = cardSuit(a);
    const sb = cardSuit(b);
    if (sa !== sb) return sb - sa;
    return cardRank(b) - cardRank(a);
  });
}

export function formatCardSymbol(card) {
  return `${RANK_CHARS[card % 13]}${SUIT_SYMBOLS[cardSuit(card)]}`;
}

export function formatCardAscii(card) {
  return `${SUIT_LETTERS[cardSuit(card)]}${RANK_CHARS[card % 13]}`;
}

export function bidIdFromCall(call) {
  if (!call) return 0;
  if (call.type === "pass") return 0;
  if (call.type === "double") return 1;
  if (call.type === "redouble") return 2;
  if (call.type === "bid") {
    return 3 + (call.level - 1) * 5 + call.denomination;
  }
  return 0;
}

export function callFromBidId(id) {
  if (id === 0) return { type: "pass" };
  if (id === 1) return { type: "double" };
  if (id === 2) return { type: "redouble" };
  if (id >= 3 && id <= 37) {
    const idx = id - 3;
    return {
      type: "bid",
      level: Math.floor(idx / 5) + 1,
      denomination: idx % 5,
    };
  }
  return { type: "pass" };
}

export function formatBidToken(call, { ascii = false } = {}) {
  if (!call) return "";
  if (call.type === "pass") return "Pass";
  if (call.type === "double") return "X";
  if (call.type === "redouble") return "XX";
  const d = ascii ? DENOM_LETTERS[call.denomination] : DENOM_SYMBOLS[call.denomination];
  return `${call.level}${d}`;
}

export function formatContract(contract, declarer = null, { ascii = false } = {}) {
  if (!contract) return "Pass";
  const d = ascii ? DENOM_LETTERS[contract.denomination] : DENOM_SYMBOLS[contract.denomination];
  const dbl = contract.doubled === 2 ? "XX" : contract.doubled === 1 ? "X" : "";
  const dec = declarer != null ? ` ${SEAT_LETTERS[declarer]}` : "";
  return `${contract.level}${d}${dbl}${dec}`;
}

export function defaultBoardMeta(boardNum) {
  const n = ((Number(boardNum) || 1) - 1) % 16;
  const dealer = n % 4;
  const vulCycle = [
    "None", "NS", "EW", "Both",
    "NS", "EW", "Both", "None",
    "EW", "Both", "None", "NS",
    "Both", "None", "NS", "EW",
  ];
  return { dealer, vulnerability: vulCycle[n] };
}

export function isSideVulnerable(vulnerability, seatOrSide) {
  const v = String(vulnerability || "None").toLowerCase();
  if (v === "both" || v === "all") return true;
  if (v === "none" || v === "love") return false;
  const isNs = seatOrSide === NORTH || seatOrSide === SOUTH;
  return isNs ? v === "ns" : v === "ew";
}

export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dealFromSeed(seed, boardNum = 1) {
  const mixed = ((Number(seed) || 12345) * 2654435761 + (Number(boardNum) || 1) * 40503) >>> 0;
  const rng = mulberry32(mixed);
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const hands = [0, 1, 2, 3].map((s) => sortHandDesc(deck.slice(s * 13, s * 13 + 13)));
  const { dealer, vulnerability } = defaultBoardMeta(boardNum);
  return { hands, dealer, vulnerability, board: boardNum, seed: Number(seed) || 12345 };
}

export function auctionStatus(auctionLog, dealer) {
  let highest = null;
  let doubled = 0;
  let passes = 0;
  let seat = dealer;
  const firstBySideDenom = {};

  for (const call of auctionLog || []) {
    if (call.type === "bid") {
      highest = { level: call.level, denomination: call.denomination, seat };
      doubled = 0;
      passes = 0;
      const side = seat % 2;
      const key = `${side}:${call.denomination}`;
      if (firstBySideDenom[key] == null) firstBySideDenom[key] = seat;
    } else if (call.type === "double") {
      doubled = 1;
      passes = 0;
    } else if (call.type === "redouble") {
      doubled = 2;
      passes = 0;
    } else {
      passes += 1;
    }
    seat = (seat + 1) % 4;
  }

  const complete = (!highest && passes >= 4) || (highest && passes >= 3);
  const contract = complete && highest
    ? { level: highest.level, denomination: highest.denomination, doubled }
    : null;
  const declarer = contract
    ? firstBySideDenom[`${highest.seat % 2}:${highest.denomination}`]
    : null;
  return {
    highest,
    doubled,
    passes,
    nextSeat: seat,
    complete,
    contract,
    declarer,
    passedOut: complete && !highest,
  };
}

export function isCallLegal(call, auctionLog, dealer) {
  const st = auctionStatus(auctionLog, dealer);
  if (st.complete) return false;
  if (call.type === "pass") return true;
  if (call.type === "double") {
    return Boolean(st.highest && st.doubled === 0 && (st.nextSeat % 2 !== st.highest.seat % 2));
  }
  if (call.type === "redouble") {
    return Boolean(st.highest && st.doubled === 1 && (st.nextSeat % 2 === st.highest.seat % 2));
  }
  if (call.type === "bid") {
    if (call.level < 1 || call.level > 7 || call.denomination < 0 || call.denomination > 4) return false;
    if (!st.highest) return true;
    return call.level > st.highest.level || (call.level === st.highest.level && call.denomination > st.highest.denomination);
  }
  return false;
}

export function legalBidIds(auctionLog, dealer) {
  const ids = [];
  for (let id = 0; id <= 37; id += 1) {
    if (isCallLegal(callFromBidId(id), auctionLog, dealer)) ids.push(id);
  }
  return ids;
}

export function legalCards(hand, trick) {
  if (!Array.isArray(hand) || !hand.length) return [];
  if (!trick || !trick.length) return [...hand];
  const ledSuit = cardSuit(trick[0].card);
  const follow = hand.filter((c) => cardSuit(c) === ledSuit);
  return follow.length ? follow : [...hand];
}

export function trickWinner(trick, trumpDenom) {
  const ledSuit = cardSuit(trick[0].card);
  let best = trick[0];
  for (let i = 1; i < trick.length; i += 1) {
    const cur = trick[i];
    const cs = cardSuit(cur.card);
    const bs = cardSuit(best.card);
    const curTrump = trumpDenom < 4 && cs === trumpDenom;
    const bestTrump = trumpDenom < 4 && bs === trumpDenom;
    if (curTrump && !bestTrump) best = cur;
    else if (curTrump && bestTrump && cardRank(cur.card) > cardRank(best.card)) best = cur;
    else if (!bestTrump && cs === ledSuit && (bs !== ledSuit || cardRank(cur.card) > cardRank(best.card))) best = cur;
  }
  return best.seat;
}

export function scoreContract(contract, tricks, vulnerable) {
  if (!contract) return 0;
  const level = contract.level;
  const denom = contract.denomination;
  const doubled = contract.doubled || 0;
  const target = level + 6;
  const diff = tricks - target;
  if (diff < 0) {
    const down = -diff;
    if (doubled === 0) return -down * (vulnerable ? 100 : 50);
    let pen = 0;
    for (let i = 1; i <= down; i += 1) {
      if (i === 1) pen += vulnerable ? 200 : 100;
      else if (i <= 3) pen += vulnerable ? 300 : 200;
      else pen += 300;
    }
    return -pen * (doubled === 2 ? 2 : 1);
  }
  const perTrick = denom <= 1 ? 20 : 30;
  const firstBonus = denom === 4 ? 10 : 0;
  const rawTrick = level * perTrick + firstBonus;
  const trickScore = rawTrick * (doubled === 2 ? 4 : doubled === 1 ? 2 : 1);
  let bonus = trickScore >= 100 ? (vulnerable ? 500 : 300) : 50;
  if (level === 6) bonus += vulnerable ? 750 : 500;
  if (level === 7) bonus += vulnerable ? 1500 : 1000;
  if (doubled === 1) bonus += 50;
  if (doubled === 2) bonus += 100;
  const overtrick = diff * (doubled === 2 ? (vulnerable ? 400 : 200) : doubled === 1 ? (vulnerable ? 200 : 100) : perTrick);
  return trickScore + bonus + overtrick;
}

export function scoreDiffToImps(diff) {
  const abs = Math.abs(diff);
  const table = [
    10, 40, 80, 120, 160, 210, 260, 310, 360, 420, 490, 590,
    740, 890, 1090, 1290, 1490, 1740, 1990, 2240, 2490, 2990, 3490, 3990,
  ];
  let imps = 24;
  for (let i = 0; i < table.length; i += 1) {
    if (abs <= table[i]) { imps = i; break; }
  }
  return diff < 0 ? -imps : imps;
}

export function handsToPbn(hands) {
  const parts = hands.map((h) => SUIT_ORDER_DESC.map((s) => h
    .filter((c) => cardSuit(c) === s)
    .sort((a, b) => cardRank(b) - cardRank(a))
    .map((c) => RANK_CHARS[c % 13])
    .join("")).join("."));
  return `N:${parts.join(" ")}`;
}

export function exportDealPbn({ board = 1, seed = 0, hands, dealer = NORTH, vulnerability = "None", auctionLog = [], contract = null, declarer = null, result = null, scoring = "IMP" }) {
  const lines = [
    `[Event "MicroBridge Web (Seed ${seed})"]`,
    `[Site "Local Browser (DDS+SuitC WASM)"]`,
    `[Date "${new Date().toISOString().slice(0, 10).replace(/-/g, ".")}"]`,
    `[Board "${board}"]`,
    `[West "MicroBridge W"]`,
    `[North "MicroBridge N"]`,
    `[East "MicroBridge E"]`,
    `[South "Human S"]`,
    `[Dealer "${SEAT_LETTERS[dealer]}"]`,
    `[Vulnerable "${vulnerability}"]`,
    `[Deal "${handsToPbn(hands)}"]`,
    `[Scoring "${scoring}"]`,
    `[Declarer "${declarer != null ? SEAT_LETTERS[declarer] : ""}"]`,
    `[Contract "${contract ? formatContract(contract, null, { ascii: true }) : "Pass"}"]`,
    `[Result "${result != null ? result : ""}"]`,
  ];
  if (auctionLog.length) {
    lines.push(`[Auction "${SEAT_LETTERS[dealer]}"]`);
    let row = [];
    for (const c of auctionLog) {
      row.push(formatBidToken(c, { ascii: true }));
      if (row.length === 4) { lines.push(row.join(" ")); row = []; }
    }
    if (row.length) lines.push(row.join(" "));
  }
  return lines.join("\n") + "\n";
}
