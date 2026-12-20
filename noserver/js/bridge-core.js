export const NORTH = 0;
export const EAST = 1;
export const SOUTH = 2;
export const WEST = 3;

export const SEAT_LETTERS = ["N", "E", "S", "W"];
export const SEAT_NAMES = ["North", "East", "South", "West"];
export const SEAT_FROM_CHAR = { N: 0, E: 1, S: 2, W: 3 };

export const CLUBS = 0;
export const DIAMONDS = 1;
export const HEARTS = 2;
export const SPADES = 3;
export const NT = 4;

export const SUIT_ORDER_DESC = [SPADES, HEARTS, DIAMONDS, CLUBS];
export const SUIT_SYMBOLS = ["♣", "♦", "♥", "♠"];
export const SUIT_LETTERS = ["C", "D", "H", "S"];
export const DENOM_SYMBOLS = ["♣", "♦", "♥", "♠", "NT"];
export const DENOM_ASCII = ["C", "D", "H", "S", "NT"];
export const DENOM_TO_DDS = [3, 2, 1, 0, 4]; // C,D,H,S,NT -> DDS S,H,D,C,NT
export const DDS_TO_DENOM = [3, 2, 1, 0, 4]; // DDS S,H,D,C,NT -> C,D,H,S,NT

export const RANK_CHARS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
export const CHAR_TO_RANK = {
  "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9,
  T: 10, "10": 10, J: 11, Q: 12, K: 13, A: 14,
};

export const VUL_ROTATION = [
  "None", "NS", "EW", "Both",
  "NS", "EW", "Both", "None",
  "EW", "Both", "None", "NS",
  "Both", "None", "NS", "EW",
];

const IMP_TABLE = [
  [20, 0], [50, 1], [90, 2], [130, 3], [170, 4], [220, 5],
  [270, 6], [320, 7], [370, 8], [430, 9], [500, 10], [600, 11],
  [750, 12], [900, 13], [1100, 14], [1300, 15], [1500, 16], [1750, 17],
  [2000, 18], [2250, 19], [2500, 20], [3000, 21], [3500, 22], [4000, 23],
];

export function cardSuit(card) {
  return Math.floor(card / 13);
}

export function cardRank(card) {
  return (card % 13) + 2;
}

export function makeCard(suit, rank) {
  return suit * 13 + (rank - 2);
}

export function parseCardToken(token) {
  if (typeof token !== "string") return null;
  const s = token.trim().toUpperCase();
  const m1 = s.match(/^([SHDC])([AKQJT2-9]|10)$/);
  if (m1) {
    const suit = SUIT_LETTERS.indexOf(m1[1]);
    const rank = CHAR_TO_RANK[m1[2]];
    if (suit >= 0 && rank) return makeCard(suit, rank);
  }
  const m2 = s.match(/^([AKQJT2-9]|10)([SHDC])$/);
  if (m2) {
    const suit = SUIT_LETTERS.indexOf(m2[2]);
    const rank = CHAR_TO_RANK[m2[1]];
    if (suit >= 0 && rank) return makeCard(suit, rank);
  }
  return null;
}

export function formatCardAscii(card) {
  if (card == null || card < 0 || card > 51) return "?";
  return `${SUIT_LETTERS[cardSuit(card)]}${RANK_CHARS[card % 13]}`;
}

export function formatCardSymbol(card) {
  if (card == null || card < 0 || card > 51) return "?";
  return `${SUIT_SYMBOLS[cardSuit(card)]}${RANK_CHARS[card % 13]}`;
}

export function sortHandDesc(cards) {
  return [...cards].sort((a, b) => {
    const sd = SUIT_ORDER_DESC.indexOf(cardSuit(a)) - SUIT_ORDER_DESC.indexOf(cardSuit(b));
    return sd || cardRank(b) - cardRank(a);
  });
}

export function formatHandPbn(cards) {
  return SUIT_ORDER_DESC.map((suit) =>
    (cards || [])
      .filter((c) => cardSuit(c) === suit)
      .sort((a, b) => cardRank(b) - cardRank(a))
      .map((c) => RANK_CHARS[c % 13])
      .join(""),
  ).join(".");
}

export function handsToPbn(hands, firstSeat = NORTH) {
  const parts = [];
  for (let i = 0; i < 4; i += 1) {
    parts.push(formatHandPbn(hands[(firstSeat + i) % 4]));
  }
  return `${SEAT_LETTERS[firstSeat]}:${parts.join(" ")}`;
}

export function normalizeVulnerability(raw) {
  const v = String(raw || "None").trim().toUpperCase();
  if (v === "BOTH" || v === "ALL" || v === "B") return "Both";
  if (v === "NS" || v === "N-S" || v === "N") return "NS";
  if (v === "EW" || v === "E-W" || v === "E") return "EW";
  return "None";
}

export function isSideVulnerable(vulnerability, side) {
  const v = normalizeVulnerability(vulnerability);
  if (v === "Both") return true;
  if (v === "NS") return side % 2 === 0;
  if (v === "EW") return side % 2 === 1;
  return false;
}

export function defaultBoardMeta(boardNumber) {
  const num = Math.max(1, Number(boardNumber) || 1);
  return {
    dealer: (num - 1) % 4,
    vulnerability: VUL_ROTATION[(num - 1) % 16],
  };
}

export function parseContractString(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!s || s === "PASS" || s === "AP" || s === "PASSED" || s === "P") return null;
  const m = s.match(/^([1-7])(C|D|H|S|NT|N)(XX|X)?$/);
  if (!m) return null;
  const level = Number(m[1]);
  const denomination = m[2] === "N" || m[2] === "NT" ? NT : SUIT_LETTERS.indexOf(m[2]);
  const doubled = m[3] === "XX" ? 2 : m[3] === "X" ? 1 : 0;
  return { level, denomination, doubled };
}

export function formatContract(contract, declarer = null, { ascii = false } = {}) {
  if (!contract || !contract.level) return ascii ? "Pass" : "Passed out";
  const denom = ascii ? DENOM_ASCII[contract.denomination] : DENOM_SYMBOLS[contract.denomination];
  const dbl = contract.doubled === 2 ? "XX" : contract.doubled === 1 ? "X" : "";
  const dec = declarer != null && SEAT_LETTERS[declarer] ? ` ${SEAT_LETTERS[declarer]}` : "";
  return `${contract.level}${denom}${dbl}${dec}`;
}

export function formatBidToken(call, { ascii = false } = {}) {
  if (!call) return "";
  if (call.type === "pass") return "Pass";
  if (call.type === "double") return "X";
  if (call.type === "redouble") return "XX";
  if (call.type === "bid") {
    const denom = ascii ? DENOM_ASCII[call.denomination] : DENOM_SYMBOLS[call.denomination];
    return `${call.level}${denom}`;
  }
  return "";
}

export function parseBidToken(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase().replace(/!+$/, "");
  if (s === "P" || s === "PASS" || s === "--" || s === "-") return { type: "pass" };
  if (s === "X" || s === "D" || s === "DB" || s === "DBL" || s === "DOUBLE") return { type: "double" };
  if (s === "XX" || s === "R" || s === "RD" || s === "RDBL" || s === "REDOUBLE") return { type: "redouble" };
  const m = s.match(/^([1-7])(C|D|H|S|NT|N)$/);
  if (!m) return null;
  const level = Number(m[1]);
  const denomination = m[2] === "N" || m[2] === "NT" ? NT : SUIT_LETTERS.indexOf(m[2]);
  return { type: "bid", level, denomination };
}

export function deriveContractFromAuction(auction, dealer) {
  let highest = null;
  let doubled = 0;
  let seat = dealer;
  const bids = [];
  for (const call of auction || []) {
    if (!call) continue;
    if (call.type === "bid") {
      highest = { level: call.level, denomination: call.denomination, seat };
      doubled = 0;
      bids.push({ seat, denomination: call.denomination });
    } else if (call.type === "double" && highest) {
      doubled = 1;
    } else if (call.type === "redouble" && highest) {
      doubled = 2;
    }
    seat = (seat + 1) % 4;
  }
  if (!highest) return { contract: null, declarer: null };
  const side = highest.seat % 2;
  const first = bids.find((b) => b.seat % 2 === side && b.denomination === highest.denomination);
  return {
    contract: { level: highest.level, denomination: highest.denomination, doubled },
    declarer: first ? first.seat : highest.seat,
  };
}

export function scoreContract(contract, tricks, doubled = 0, vulnerable = false) {
  if (!contract || !contract.level) return 0;
  const level = contract.level;
  const denom = contract.denomination;
  const dbl = contract.doubled ?? doubled ?? 0;
  const required = level + 6;
  const diff = tricks - required;

  if (diff < 0) {
    const down = -diff;
    if (dbl === 0) return -(down * (vulnerable ? 100 : 50));
    const mult = dbl === 2 ? 2 : 1;
    let pen;
    if (vulnerable) {
      pen = down === 1 ? 200 : 200 + (down - 1) * 300;
    } else if (down === 1) {
      pen = 100;
    } else if (down === 2) {
      pen = 300;
    } else if (down === 3) {
      pen = 500;
    } else {
      pen = 500 + (down - 3) * 300;
    }
    return -(pen * mult);
  }

  const base = denom === NT ? 40 + (level - 1) * 30 : level * (denom < 2 ? 20 : 30);
  const trickScore = base * (dbl === 2 ? 4 : dbl === 1 ? 2 : 1);
  const gameBonus = trickScore >= 100 ? (vulnerable ? 500 : 300) : 50;
  const slamBonus = level === 6 ? (vulnerable ? 750 : 500) : level === 7 ? (vulnerable ? 1500 : 1000) : 0;
  const insult = dbl === 2 ? 100 : dbl === 1 ? 50 : 0;
  const overtrick = dbl === 0
    ? (denom < 2 ? 20 : 30)
    : (vulnerable ? 200 : 100) * (dbl === 2 ? 2 : 1);

  return trickScore + gameBonus + slamBonus + insult + diff * overtrick;
}

export function scoreDiffToImps(diff) {
  const abs = Math.abs(Math.round(diff));
  const sign = diff < 0 ? -1 : 1;
  for (const [limit, imps] of IMP_TABLE) {
    if (abs < limit) return sign * imps;
  }
  return sign * 24;
}

export function trickWinner(trick, trump) {
  if (!trick?.length) return null;
  const leadSuit = cardSuit(trick[0].card);
  let best = trick[0];
  for (let i = 1; i < trick.length; i += 1) {
    const play = trick[i];
    const bs = cardSuit(best.card);
    const ps = cardSuit(play.card);
    const bt = trump !== NT && bs === trump;
    const pt = trump !== NT && ps === trump;
    if (pt && !bt) best = play;
    else if (pt === bt && ps === bs && cardRank(play.card) > cardRank(best.card)) best = play;
  }
  return best.seat;
}

export function legalCards(hand, trick) {
  if (!trick?.length) return [...hand];
  const leadSuit = cardSuit(trick[0].card);
  const followers = hand.filter((c) => cardSuit(c) === leadSuit);
  return followers.length ? followers : [...hand];
}

export function computeHandMetrics(cards) {
  const suits = [[], [], [], []];
  for (const c of cards || []) {
    const s = cardSuit(c);
    if (s >= 0 && s < 4) suits[s].push(cardRank(c));
  }
  let hcp = 0;
  let controls = 0;
  let ltc = 0;
  let distPts = 0;
  let krRaw = 0;

  const shape = suits.map((ranks) => {
    const len = ranks.length;
    const has = (r) => ranks.includes(r);
    for (const r of ranks) {
      if (r === 14) { hcp += 4; controls += 2; krRaw += 3.0; }
      else if (r === 13) { hcp += 3; controls += 1; krRaw += 2.0; }
      else if (r === 12) { hcp += 2; krRaw += 1.0; }
      else if (r === 11) { hcp += 1; krRaw += 0.5; }
      else if (r === 10) { krRaw += 0.25; }
    }
    if (len === 0) distPts += 3;
    else if (len === 1) {
      distPts += 2;
      if (!has(14)) ltc += 1;
    } else if (len === 2) {
      distPts += 1;
      if (!has(14)) ltc += 1;
      if (!has(13)) ltc += 1;
    } else {
      if (!has(14)) ltc += 1;
      if (!has(13)) ltc += 1;
      if (!has(12)) ltc += 1;
    }
    // Kaplan-Rubens length & short-honor adjustments
    if (len >= 5) krRaw += (len - 4) * 1.0;
    if (len === 1 && (has(13) || has(12) || has(11))) krRaw -= 0.75;
    if (len === 2 && has(12) && !has(14) && !has(13)) krRaw -= 0.5;
    if (len === 0) krRaw += 2.0;
    else if (len === 1) krRaw += 1.0;
    return len;
  });

  const sortedDesc = [...shape].sort((a, b) => b - a);
  // Zar Points = HCP + Controls + (longest + 2nd longest) + (longest - shortest)
  const zar = hcp + controls + (sortedDesc[0] + sortedDesc[1]) + (sortedDesc[0] - sortedDesc[3]);
  // Scale KR raw to standard ~0-30 KR point range
  const kr = Number((krRaw * 1.33).toFixed(1));
  const tp = hcp + distPts;

  return {
    hcp,
    tp,
    ltc,
    zar,
    kr,
    controls,
    shape, // [C, D, H, S]
    shapeStr: `${shape[SPADES]}-${shape[HEARTS]}-${shape[DIAMONDS]}-${shape[CLUBS]}`,
  };
}

function bestMakeableForSide(table, side, vulnerability) {
  const vul = isSideVulnerable(vulnerability, side);
  const seats = side === 0 ? [NORTH, SOUTH] : [EAST, WEST];
  let best = null;
  for (let denom = 0; denom < 5; denom += 1) {
    const ddsStrain = DENOM_TO_DDS[denom];
    for (const seat of seats) {
      const tricks = table[ddsStrain * 4 + seat];
      if (tricks < 7) continue;
      const level = tricks - 6;
      const score = scoreContract({ level, denomination: denom, doubled: 0 }, tricks, 0, vul);
      const rankKey = level * 5 + denom;
      if (!best || score > best.score || (score === best.score && rankKey > best.rankKey)) {
        best = { level, denomination: denom, declarer: seat, tricks, score, doubled: 0, rankKey };
      }
    }
  }
  return best;
}

export function computePar(table, vulnerability = "None") {
  if (!Array.isArray(table) || table.length < 20) return null;
  const bestNs = bestMakeableForSide(table, 0, vulnerability);
  const bestEw = bestMakeableForSide(table, 1, vulnerability);

  if (!bestNs && !bestEw) {
    return { contract: null, declarer: null, nsScore: 0, label: "Pass (0)" };
  }

  let winnerSide;
  if (!bestEw) winnerSide = 0;
  else if (!bestNs) winnerSide = 1;
  else if (bestNs.score !== bestEw.score) winnerSide = bestNs.score > bestEw.score ? 0 : 1;
  else winnerSide = bestNs.rankKey >= bestEw.rankKey ? 0 : 1;

  let cur = winnerSide === 0 ? { ...bestNs, side: 0 } : { ...bestEw, side: 1 };
  let curNsScore = cur.side === 0 ? cur.score : -cur.score;

  // Check optimal sacrifice by the opposing side
  const oppSide = 1 - cur.side;
  const oppVul = isSideVulnerable(vulnerability, oppSide);
  const oppSeats = oppSide === 0 ? [NORTH, SOUTH] : [EAST, WEST];
  let bestSac = null;
  for (let denom = 0; denom < 5; denom += 1) {
    const minLevel = denom > cur.denomination ? cur.level : cur.level + 1;
    if (minLevel > 7) continue;
    const ddsStrain = DENOM_TO_DDS[denom];
    for (const seat of oppSeats) {
      const tricks = table[ddsStrain * 4 + seat];
      const sacScore = scoreContract({ level: minLevel, denomination: denom, doubled: 1 }, tricks, 1, oppVul);
      const sacNsScore = oppSide === 0 ? sacScore : -sacScore;
      const betterForOpp = oppSide === 0 ? sacNsScore > curNsScore : sacNsScore < curNsScore;
      if (!betterForOpp) continue;
      if (!bestSac || (oppSide === 0 ? sacNsScore > bestSac.nsScore : sacNsScore < bestSac.nsScore)) {
        bestSac = {
          level: minLevel,
          denomination: denom,
          declarer: seat,
          doubled: 1,
          tricks,
          nsScore: sacNsScore,
          side: oppSide,
        };
      }
    }
  }

  if (bestSac) {
    const label = `${formatContract(bestSac, bestSac.declarer)} (${bestSac.nsScore >= 0 ? "+" : ""}${bestSac.nsScore} NS)`;
    return {
      contract: { level: bestSac.level, denomination: bestSac.denomination, doubled: bestSac.doubled },
      declarer: bestSac.declarer,
      tricks: bestSac.tricks,
      nsScore: bestSac.nsScore,
      label,
    };
  }

  const label = `${formatContract(cur, cur.declarer)} (${curNsScore >= 0 ? "+" : ""}${curNsScore} NS)`;
  return {
    contract: { level: cur.level, denomination: cur.denomination, doubled: 0 },
    declarer: cur.declarer,
    tricks: cur.tricks,
    nsScore: curNsScore,
    label,
  };
}

export const SAMPLE_PBN = `[Event "DoubleDummySolver Sample Collection"]
[Site "NoServer Local"]
[Date "2026.12.20"]
[Board "1"]
[West "West"]
[North "North"]
[East "East"]
[South "South"]
[Dealer "N"]
[Vulnerable "None"]
[Deal "N:KQJ8.AT9.QJ5.AK3 965.743.KT92.Q85 A7432.KQJ6.A4.72 T.852.8763.JT964"]
[Scoring "IMP"]
[Declarer "S"]
[Contract "6S"]
[Result "12"]
[Auction "N"]
1C Pass 1S Pass
3S Pass 4NT =1= Pass
5H =2= Pass 6S Pass
Pass Pass
[Note "1:RKCB 1430 for Spades"]
[Note "2:2 keycards without Trump Queen"]
[Play "W"]
CJ CA C5 C2
ST SK S5 S2
C4 SQ S6 S3
C6 SJ S9 S4
C9 S8 D2 SA
H2 HA H3 H6
CT CK C8 C7
H5 H9 H4 HJ
H8 HT H7 HK
D3 D5 D9 HQ
D6 DQ DK D4
D7 DJ DT DA
D8 C3 CQ S7
{Classic slam hand: 6S makes 12 tricks even on a diamond finesse loss.}

[Event "DoubleDummySolver Sample Collection"]
[Site "NoServer Local"]
[Date "2026.12.20"]
[Board "2"]
[West "West"]
[North "North"]
[East "East"]
[South "South"]
[Dealer "E"]
[Vulnerable "NS"]
[Deal "N:A75.KJ94.Q83.AJ2 KQT92.62.KT6.Q84 J4.AQT85.A952.K7 863.73.J74.T9653"]
[Scoring "IMP"]
[Declarer "S"]
[Contract "4H"]
[Result "10"]
[Auction "E"]
Pass 1H Pass 2NT =1=
Pass 4H Pass Pass
Pass
[Note "1:Jacoby 2NT game-forcing Heart raise"]
[Play "W"]
S3 SA S9 S4
H3 H4 H2 HA
H7 H9 H6 H5
C5 C2 C4 CK
C3 CA C8 C7
C6 CJ CQ H8
S6 S5 SK SJ
S8 S7 SQ HT
D4 D3 D6 DA
D7 D8 DT D2
DJ DQ DK D5
C9 HJ S2 D9
CT HK ST HQ
{Clean 4H contract; explore DD play to find the 11th trick via diamonds.}

[Event "DoubleDummySolver Sample Collection"]
[Site "NoServer Local"]
[Date "2026.12.20"]
[Board "3"]
[West "West"]
[North "North"]
[East "East"]
[South "South"]
[Dealer "S"]
[Vulnerable "EW"]
[Deal "N:J943.AJ.A54.8762 72.842.KJT98.K43 KT865.Q63.32.T95 AQ.KT975.Q76.AQJ"]
[Scoring "IMP"]
[Declarer "W"]
[Contract "3NT"]
[Result "9"]
[Auction "S"]
Pass 1H Pass 2H
Pass 3NT =1= Pass Pass
Pass
[Note "1:Choice of games (18-19 balanced, 5-card major)"]
[Play "N"]
S3 S2 SK SA
D4 D8 D2 DQ
DA D9 D3 D6
S9 S7 ST SQ
D5 DK S5 D7
C2 DJ S6 H5
C6 DT S8 H7
C7 C3 C5 CA
C8 C4 C9 CQ
S4 CK CT CJ
HJ H2 H3 H9
HA H4 H6 HT
SJ H8 HQ HK
{Choice-of-games 3NT makes 9+ tricks while 4H goes down double-dummy.}

[Event "DoubleDummySolver Sample Collection"]
[Site "NoServer Local"]
[Date "2026.12.20"]
[Board "4"]
[West "West"]
[North "North"]
[East "East"]
[South "South"]
[Dealer "W"]
[Vulnerable "Both"]
[Deal "N:K85.Q92.KQJ6.A74 QJ72.AKJ7.T2.K93 AT93.64.A854.QJ2 64.T853.973.T865"]
[Scoring "IMP"]
[Declarer "N"]
[Contract "3NT"]
[Result "10"]
[Auction "W"]
Pass 1NT Pass 2C =1=
Pass 2D Pass 3NT
Pass Pass Pass
[Note "1:Stayman"]
[Play "E"]
SQ SA S4 S5
H7 H4 H3 H9
D2 D4 D3 DK
DT D5 D7 DQ
C3 CQ C5 C4
C9 CJ C6 C7
H6 H5 H2 HJ
HA S3 H8 HQ
HK S9 HT S8
S2 ST S6 SK
CK C2 C8 CA
S7 DA D9 D6
SJ D8 CT DJ
{Classic 3NT hold-up and timing problem.}
`;
