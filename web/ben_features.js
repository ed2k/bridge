/*
 * BEN-compatible bridge feature encoders.
 *
 * Derived from BEN by Lars Serker (lorserker), GPL-3.0:
 * https://github.com/lorserker/ben
 * Pinned revision: 91e06e634612fc1667427772c47b749473281cfb
 *
 * Modified for Bridge Room on 2026-11-23: Python algorithms ported to
 * JavaScript, with external legality checks and deterministic card selection.
 * See ./licenses/THIRD-PARTY-NOTICES.txt and ./licenses/BEN-GPL-3.0.txt.
 */

export const BID_PAD_START = 0;
export const BID_PAD_END = 1;
export const BID_PASS = 2;
export const BID_DOUBLE = 3;
export const BID_REDOUBLE = 4;

export const AUCTION_FEATURES = 193;
export const PLAYER_FEATURES = 298;
export const LEAD_FEATURES = 42;
export const BID_INFO_FEATURES = 15;

const STRAIN_BY_DENOMINATION = [4, 3, 2, 1, 0];
const PLAYER_NAMES_NT = ["lefty_nt", "dummy_nt", "righty_nt", "decl_nt"];
const PLAYER_NAMES_SUIT = ["lefty_suit", "dummy_suit", "righty_suit", "decl_suit"];
const FLOAT_BITS = new DataView(new ArrayBuffer(4));

function roundFloat16(value) {
  FLOAT_BITS.setFloat32(0, value, true);
  const bits = FLOAT_BITS.getUint32(0, true);
  const sign = (bits >>> 16) & 0x8000;
  const exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  const mantissa = bits & 0x7fffff;
  if (exponent <= 0) return exponent < -10 ? Math.sign(value) * 0 : Math.sign(value) * 2 ** -14 * (mantissa / 0x800000);
  if (exponent >= 31) return (sign ? -1 : 1) * Infinity;
  let halfExponent = exponent;
  let halfMantissa = mantissa >>> 13;
  const remainder = mantissa & 0x1fff;
  if (remainder > 0x1000 || (remainder === 0x1000 && (halfMantissa & 1))) {
    halfMantissa += 1;
    if (halfMantissa === 0x400) {
      halfMantissa = 0;
      halfExponent += 1;
    }
  }
  if (halfExponent >= 31) return (sign ? -1 : 1) * Infinity;
  return (sign ? -1 : 1) * 2 ** (halfExponent - 15) * (1 + halfMantissa / 1024);
}

function benSuit(cardId) {
  return 3 - Math.floor(cardId / 13);
}

function benRank(cardId) {
  return 12 - (cardId % 13);
}

export function card52to32(cardId) {
  return benSuit(cardId) * 8 + Math.min(7, benRank(cardId));
}

export function card52to24(cardId) {
  return benSuit(cardId) * 6 + Math.min(5, benRank(cardId));
}

export function encodeHand(cards, cardCount = 32) {
  if (cardCount !== 24 && cardCount !== 32) throw new RangeError("BEN hands use 24 or 32 cells");
  const perSuit = cardCount / 4;
  const encoded = new Float32Array(cardCount);
  for (const card of cards) {
    const suit = benSuit(card);
    const rank = benRank(card);
    encoded[suit * perSuit + Math.min(perSuit - 1, rank)] += 1;
  }
  return encoded;
}

export function handHcp(encoded24) {
  const points = [4, 3, 2, 1];
  let hcp = 0;
  for (let suit = 0; suit < 4; suit += 1) {
    for (let rank = 0; rank < 4; rank += 1) hcp += encoded24[suit * 6 + rank] * points[rank];
  }
  return hcp;
}

export function handShape(encoded24) {
  const shape = [0, 0, 0, 0];
  for (let suit = 0; suit < 4; suit += 1) {
    for (let rank = 0; rank < 6; rank += 1) shape[suit] += encoded24[suit * 6 + rank];
  }
  return shape;
}

export function bidIdForAction(action) {
  if (!action) return BID_PAD_END;
  if (action.type === "pass") return BID_PASS;
  if (action.type === "double") return BID_DOUBLE;
  if (action.type === "redouble") return BID_REDOUBLE;
  if (action.type === "bid") return 5 + (action.level - 1) * 5 + action.denomination;
  return BID_PAD_END;
}

export function actionForBidId(bidId) {
  if (bidId === BID_PASS) return { type: "pass" };
  if (bidId === BID_DOUBLE) return { type: "double" };
  if (bidId === BID_REDOUBLE) return { type: "redouble" };
  if (bidId >= 5 && bidId < 40) {
    const contract = bidId - 5;
    return { type: "bid", level: Math.floor(contract / 5) + 1, denomination: contract % 5 };
  }
  throw new RangeError(`Not a playable BEN bid id: ${bidId}`);
}

export function auctionFromLog(dealer, auctionLog = []) {
  const auction = Array.from({ length: dealer }, () => BID_PAD_START);
  for (const event of auctionLog) {
    if (event.type === "end") continue;
    auction.push(bidIdForAction(event));
  }
  return auction;
}

export function actualCallCount(auction) {
  return auction.reduce((count, bidId) => count + (bidId > BID_PAD_END ? 1 : 0), 0);
}

export function bidStepCount(auction, seat) {
  let bidIndex = seat;
  while (auction[bidIndex] === BID_PAD_START) bidIndex += 4;
  return 1 + Math.floor((auction.length - bidIndex) / 4);
}

function writeAuctionStep(target, step, auction, bidIndex) {
  const blockStarts = [33, 73, 113, 153];
  const offsets = [-4, -3, -2, -1];
  for (let block = 0; block < 4; block += 1) {
    const sourceIndex = bidIndex + offsets[block];
    const bidId = sourceIndex < 0 ? BID_PAD_START : (auction[sourceIndex] ?? BID_PAD_END);
    target[step * AUCTION_FEATURES + blockStarts[block] + bidId] = 1;
  }
}

export function encodeAuction({
  cards,
  seat,
  auction,
  steps,
  vulnerability = [false, false],
  biddingSystem = [1, 1],
}) {
  if (!Array.isArray(auction)) throw new TypeError("auction must be an array of BEN bid ids");
  const nSteps = steps ?? bidStepCount(auction, seat);
  if (!Number.isInteger(nSteps) || nSteps < 1) throw new RangeError("Invalid auction step count");
  const data = new Float32Array(nSteps * AUCTION_FEATURES);
  const hand = encodeHand(cards, 24);
  const shape = handShape(hand);
  const normalizedHcp = roundFloat16((handHcp(hand) - 10) / 4);
  const nsFirst = seat % 2 === 0;
  const systems = nsFirst ? biddingSystem : [biddingSystem[1], biddingSystem[0]];
  let vulPair = [false, false];
  if (Array.isArray(vulnerability)) {
    vulPair = [Boolean(vulnerability[0]), Boolean(vulnerability[1])];
  } else if (typeof vulnerability === "string") {
    const v = vulnerability.trim().toUpperCase();
    vulPair = [v === "NS" || v === "BOTH" || v === "ALL", v === "EW" || v === "BOTH" || v === "ALL"];
  }
  const ourVulnerability = Number(vulPair[seat % 2]);
  const theirVulnerability = Number(vulPair[(seat + 1) % 2]);

  let bidIndex = seat;
  while (auction[bidIndex] === BID_PAD_START) bidIndex += 4;

  for (let step = 0; step < nSteps; step += 1) {
    const base = step * AUCTION_FEATURES;
    data[base] = systems[0];
    data[base + 1] = systems[1];
    data[base + 2] = ourVulnerability;
    data[base + 3] = theirVulnerability;
    data[base + 4] = normalizedHcp;
    for (let suit = 0; suit < 4; suit += 1) data[base + 5 + suit] = roundFloat16((shape[suit] - 3.25) / 1.75);
    data.set(hand, base + 9);
    writeAuctionStep(data, step, auction, bidIndex);
    bidIndex += 4;
  }

  return { data, dims: [1, nSteps, AUCTION_FEATURES] };
}

export function encodeBidInfoAuction({ cards, leader, auction, vulnerability = [false, false] }) {
  return encodeAuction({
    cards,
    seat: leader,
    auction,
    steps: 1 + Math.floor(actualCallCount(auction) / 4),
    vulnerability,
  });
}

export function encodeOpeningLead({ cards, level, denomination, doubled = 0 }) {
  const data = new Float32Array(LEAD_FEATURES);
  const strain = STRAIN_BY_DENOMINATION[denomination];
  data[0] = level;
  data[1 + strain] = 1;
  data[6] = doubled === 1 ? 1 : 0;
  data[7] = doubled === 2 ? 1 : 0;
  data.set(encodeHand(cards, 32), 10);
  return { data, dims: [1, LEAD_FEATURES] };
}

export function relativeSeat(seat, declarer) {
  // BEN orders players as LHO, dummy, RHO, declarer.
  return (seat - declarer + 3) % 4;
}

export function playerModelName(denomination, playerIndex) {
  return (denomination === 4 ? PLAYER_NAMES_NT : PLAYER_NAMES_SUIT)[playerIndex];
}

function cardsPlayedBefore(tricks, endExclusive) {
  const played = new Set();
  for (let trickIndex = 0; trickIndex < endExclusive; trickIndex += 1) {
    for (const play of tricks[trickIndex].cards) played.add(play.card);
  }
  return played;
}

function writeHand(target, offset, initialHand, played) {
  for (const card of initialHand) {
    if (!played.has(card)) target[offset + card52to32(card)] += 1;
  }
}

export function encodePlayer({
  cards,
  seat,
  declarer,
  dummy,
  denomination,
  level,
  trickHistory = [],
  trick = [],
  initialHands,
}) {
  if (!Array.isArray(initialHands) || initialHands.length !== 4) {
    throw new TypeError("initialHands must contain all four opening hands");
  }
  if (trickHistory.length >= 13) throw new RangeError("No player tensor exists after the final trick");
  const playerIndex = relativeSeat(seat, declarer);
  const publicSeat = playerIndex === 1 ? declarer : dummy;
  const strain = STRAIN_BY_DENOMINATION[denomination];
  const steps = trickHistory.length + 1;
  const data = new Float32Array(steps * PLAYER_FEATURES);

  for (let step = 0; step < steps; step += 1) {
    const base = step * PLAYER_FEATURES;
    const playedBefore = cardsPlayedBefore(trickHistory, step);
    writeHand(data, base, initialHands[seat], playedBefore);
    writeHand(data, base + 32, initialHands[publicSeat], playedBefore);

    if (step > 0) {
      const previousTrick = trickHistory[step - 1];
      for (let index = 0; index < previousTrick.cards.length; index += 1) {
        const play = previousTrick.cards[index];
        data[base + 64 + index * 32 + card52to32(play.card)] = 1;
      }
      const previousLeader = previousTrick.cards[0]?.seat;
      if (previousLeader !== undefined) data[base + 288 + relativeSeat(previousLeader, declarer)] = 1;
    }

    data[base + 292] = level;
    data[base + 293 + strain] = 1;
  }

  const currentBase = (steps - 1) * PLAYER_FEATURES;
  for (const play of trick) {
    if (play.seat === publicSeat) data[currentBase + 32 + card52to32(play.card)] -= 1;
    if (play.seat !== seat) {
      const otherPlayer = relativeSeat(play.seat, declarer);
      const slot = (otherPlayer - playerIndex + 3) % 4;
      data[currentBase + 192 + slot * 32 + card52to32(play.card)] = 1;
    }
  }

  // The current player's supplied hand is authoritative and guards against
  // stale history in test or replay contexts.
  const authoritative = encodeHand(cards, 32);
  for (let index = 0; index < 32; index += 1) data[currentBase + index] = authoritative[index];

  return { data, dims: [1, steps, PLAYER_FEATURES], playerIndex };
}

export function selectBid(scores, legalBidIds) {
  const legal = legalBidIds instanceof Set ? legalBidIds : new Set(legalBidIds);
  let bestId = BID_PASS;
  let bestScore = -Infinity;
  for (const bidId of legal) {
    const score = scores[bidId] ?? -Infinity;
    if (score > bestScore) {
      bestScore = score;
      bestId = bidId;
    }
  }
  return actionForBidId(bestId);
}

function neuralCardScore(card, scores, trick, trickHistory) {
  const score = scores[card52to32(card)] ?? 0;
  if (trick.length > 0 || trickHistory.length <= 8) return score;
  const suit = Math.floor(card / 13);
  const rank = benRank(card);
  let higherCards = rank;
  for (const completed of trickHistory) {
    for (const play of completed.cards) {
      if (Math.floor(play.card / 13) === suit && benRank(play.card) < rank) higherCards -= 1;
    }
  }
  return higherCards === 0 ? Math.max(score, 0.5) : score;
}

export function rankCardCandidates(scores, legalCards, { trick = [], trickHistory = [] } = {}) {
  if (!legalCards.length) throw new Error("No legal cards supplied");
  return legalCards.map((card) => ({
    card,
    score: neuralCardScore(card, scores, trick, trickHistory),
  })).sort((left, right) => {
    const scoreDifference = right.score - left.score;
    if (scoreDifference !== 0) return scoreDifference;
    // BEN's 32-card buckets share a score. Its NN-only tie-break chooses the
    // highest 52-card code: lower physical rank first, then higher suit.
    const rankDifference = left.card % 13 - right.card % 13;
    return rankDifference || right.card - left.card;
  });
}

export function selectCard(scores, legalCards, options = {}) {
  return rankCardCandidates(scores, legalCards, options)[0].card;
}
