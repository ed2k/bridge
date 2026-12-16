export const NORTH = 0;
export const EAST = 1;
export const SOUTH = 2;
export const WEST = 3;

export const SEATS = ["North", "East", "South", "West"];
export const SEAT_LETTERS = ["N", "E", "S", "W"];
export const DENOMINATIONS = ["Clubs", "Diamonds", "Hearts", "Spades", "No Trump"];
export const DENOMINATION_SHORT = ["C", "D", "H", "S", "NT"];
export const SUIT_SYMBOLS = ["♣", "♦", "♥", "♠"];
export const RED_SUITS = new Set([1, 2]);

export function cardSuit(cardId) {
  return Math.floor(cardId / 13);
}

export function cardRank(cardId) {
  return (cardId % 13) + 2;
}

export function rankLabel(rank) {
  return ({ 11: "J", 12: "Q", 13: "K", 14: "A" })[rank] || String(rank);
}

export function cardLabel(cardId) {
  const suit = cardSuit(cardId);
  return `${rankLabel(cardRank(cardId))}${DENOMINATION_SHORT[suit]}`;
}

export function sortHand(cards) {
  const suitOrder = [3, 2, 1, 0];
  return cards.sort((a, b) => {
    const suitDifference = suitOrder.indexOf(cardSuit(a)) - suitOrder.indexOf(cardSuit(b));
    return suitDifference || cardRank(a) - cardRank(b);
  });
}

export function shuffleDeck(random = Math.random) {
  const deck = Array.from({ length: 52 }, (_, index) => index);
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(random() * (index + 1));
    [deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
  }
  return deck;
}

export function formatContract(contract, doubled = 0) {
  if (!contract) return "Passed out";
  const suffix = doubled === 1 ? " X" : doubled === 2 ? " XX" : "";
  return `${contract.level}${DENOMINATION_SHORT[contract.denomination]}${suffix}`;
}

export function handShape(cards) {
  const shape = [0, 0, 0, 0];
  cards.forEach((card) => {
    shape[cardSuit(card)] += 1;
  });
  return shape;
}

export function handDescription(cards) {
  const shape = handShape(cards).sort((a, b) => b - a);
  const text = shape.join("-");
  if (text === "4-3-3-3") return "Balanced · 4-3-3-3";
  if (text === "4-4-3-2") return "Balanced · 4-4-3-2";
  if (text === "5-3-3-2") return "Semi-balanced · 5-3-3-2";
  if (shape[0] >= 6) return `Long suit · ${shape[0]} cards`;
  if (shape[3] === 0) return "Void";
  if (shape[3] === 1) return "Singleton";
  return `${text} distribution`;
}

function trickWinner(trick, trump) {
  const leadSuit = cardSuit(trick[0].card);
  const power = (card) => {
    const suit = cardSuit(card);
    if (trump !== null && suit === trump) return 2;
    if (suit === leadSuit) return 1;
    return 0;
  };
  let winner = trick[0];
  for (let index = 1; index < trick.length; index += 1) {
    const candidate = trick[index];
    const candidatePower = power(candidate.card);
    const winnerPower = power(winner.card);
    if (
      candidatePower > winnerPower ||
      (candidatePower === winnerPower && cardRank(candidate.card) > cardRank(winner.card))
    ) {
      winner = candidate;
    }
  }
  return winner.seat;
}

function undertrickPenalty(count, doubled, vulnerable = false) {
  if (doubled === 0) return count * (vulnerable ? 100 : 50);
  const doubledPenalty = vulnerable
    ? 200 + Math.max(0, count - 1) * 300
    : 100 + Math.min(2, Math.max(0, count - 1)) * 200 + Math.max(0, count - 3) * 300;
  return doubled === 2 ? doubledPenalty * 2 : doubledPenalty;
}

const DUPLICATE_VUL_CYCLE = [
  "None", "NS", "EW", "Both",
  "NS", "EW", "Both", "None",
  "EW", "Both", "None", "NS",
  "Both", "None", "NS", "EW",
];

export function boardVulnerability(dealNumber = 1) {
  const idx = ((Math.max(1, Math.floor(Number(dealNumber) || 1)) - 1) % 16 + 16) % 16;
  return DUPLICATE_VUL_CYCLE[idx];
}

export function isSideVulnerable(vulnerability, side) {
  if (!vulnerability) return false;
  const normalized = String(vulnerability).trim().toUpperCase();
  if (normalized === "BOTH" || normalized === "ALL") return true;
  if (side === null || side === undefined) return false;
  return side % 2 === 0 ? normalized === "NS" || normalized === "N-S" : normalized === "EW" || normalized === "E-W";
}

export function scoreContract(contract, doubled, declarerTricks, vulnerable = false) {
  const required = 6 + contract.level;
  const difference = declarerTricks - required;
  const multiplier = 2 ** doubled;

  if (difference < 0) {
    const down = -difference;
    const penalty = undertrickPenalty(down, doubled, vulnerable);
    return {
      made: false,
      score: -penalty,
      required,
      declarerTricks,
      difference,
      down,
      title: `${down} down`,
      detail: `${penalty} penalty to the defenders`,
    };
  }

  const oddTrickValue = contract.denomination <= 1 ? 20 : 30;
  const trickPoints = contract.denomination === 4
    ? 40 + (contract.level - 1) * 30
    : oddTrickValue * contract.level;
  const contractPoints = trickPoints * multiplier;
  const overtrickPoints = doubled === 0
    ? difference * oddTrickValue
    : difference * (vulnerable ? 200 : 100) * doubled;
  const gameBonus = contractPoints >= 100 ? (vulnerable ? 500 : 300) : 50;
  const insultBonus = doubled === 1 ? 50 : doubled === 2 ? 100 : 0;
  const slamBonus = contract.level === 6
    ? (vulnerable ? 750 : 500)
    : contract.level === 7
      ? (vulnerable ? 1500 : 1000)
      : 0;
  const score = contractPoints + overtrickPoints + gameBonus + insultBonus + slamBonus;

  return {
    made: true,
    score,
    required,
    declarerTricks,
    difference,
    down: 0,
    title: difference === 0 ? "Contract made" : `Made ${difference} overtrick${difference === 1 ? "" : "s"}`,
    detail: `${contractPoints} contract + ${gameBonus} game${insultBonus ? ` + ${insultBonus} insult` : ""}${slamBonus ? ` + ${slamBonus} slam` : ""}`,
  };
}

export class BridgeGame {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.dealNumber = 0;
    this.startDeal();
  }

  startDeal(dealNumber = this.dealNumber + 1, { dealer = null, vulnerability = null } = {}) {
    this.dealNumber = dealNumber;
    this.dealer = dealer !== null && dealer !== undefined ? dealer : (dealNumber - 1) % 4;
    this.vulnerability = vulnerability || boardVulnerability(dealNumber);
    this.hands = [[], [], [], []];
    const deck = shuffleDeck(this.random);
    const firstSeat = (this.dealer + 1) % 4;
    let cardIndex = 0;
    for (let round = 0; round < 13; round += 1) {
      for (let offset = 0; offset < 4; offset += 1) {
        this.hands[(firstSeat + offset) % 4].push(deck[cardIndex]);
        cardIndex += 1;
      }
    }
    this.hands.forEach(sortHand);
    this.initialHands = this.hands.map((hand) => [...hand]);

    this.phase = "bidding";
    this.currentPlayer = this.dealer;
    this.highestBid = null;
    this.doubled = 0;
    this.passes = 0;
    this.auctionLog = [];
    this.contract = null;
    this.declarer = null;
    this.dummy = null;
    this.leader = null;
    this.trick = [];
    this.lastTrick = null;
    this.trickHistory = [];
    this.trickClosed = false;
    this.tricks = [0, 0];
    this.preset = null;
    this.result = null;
  }

  startCustomDeal({ hands, dealer = NORTH, vulnerability = "None" }, dealNumber = this.dealNumber + 1) {
    this.dealNumber = dealNumber;
    this.dealer = dealer ?? NORTH;
    this.vulnerability = vulnerability || "None";
    this.hands = hands.map((hand) => sortHand([...hand]));
    this.initialHands = this.hands.map((hand) => [...hand]);
    this.preset = null;

    this.phase = "bidding";
    this.currentPlayer = this.dealer;
    this.highestBid = null;
    this.doubled = 0;
    this.passes = 0;
    this.auctionLog = [];
    this.contract = null;
    this.declarer = null;
    this.dummy = null;
    this.leader = null;
    this.trick = [];
    this.lastTrick = null;
    this.trickHistory = [];
    this.trickClosed = false;
    this.tricks = [0, 0];
    this.result = null;
  }

  startPresetDeal(preset, dealNumber = this.dealNumber + 1) {
    this.dealNumber = dealNumber;
    this.dealer = preset.dealer ?? SOUTH;
    this.vulnerability = preset.vulnerability || "None";
    this.hands = preset.hands.map((hand) => sortHand([...hand]));
    this.initialHands = this.hands.map((hand) => [...hand]);
    this.preset = {
      id: preset.id,
      title: preset.title,
      technique: preset.technique,
      engineFeature: preset.engineFeature,
      contractLabel: preset.contractLabel,
      targetTricks: preset.targetTricks,
      ddTricks: preset.ddTricks,
      summary: preset.summary,
      keyMoveHint: preset.keyMoveHint,
    };

    this.phase = "bidding";
    this.currentPlayer = this.dealer;
    this.highestBid = null;
    this.doubled = 0;
    this.passes = 0;
    this.auctionLog = [];
    this.contract = null;
    this.declarer = null;
    this.dummy = null;
    this.leader = null;
    this.trick = [];
    this.lastTrick = null;
    this.trickHistory = [];
    this.trickClosed = false;
    this.tricks = [0, 0];
    this.result = null;

    if (Array.isArray(preset.auction)) {
      for (const action of preset.auction) {
        if (this.phase !== "bidding") break;
        this.bid(action);
      }
    }
  }

  get trump() {
    return this.contract && this.contract.denomination < 4 ? this.contract.denomination : null;
  }

  get declarerSide() {
    return this.declarer === null ? null : this.declarer % 2;
  }

  get userSide() {
    return SOUTH % 2;
  }

  get userIsDeclarer() {
    return this.phase !== "bidding" && this.declarerSide === this.userSide;
  }

  get currentPlayerIsUser() {
    if (this.phase === "bidding") return this.currentPlayer === SOUTH;
    if (this.phase !== "playing" || this.trickClosed) return false;
    return this.userControls(this.currentPlayer);
  }

  userControls(seat) {
    if (seat === SOUTH) return true;
    if (this.phase !== "playing") return false;
    return this.userIsDeclarer && (seat === this.declarer || seat === this.dummy);
  }

  userControlledHands() {
    if (this.phase === "playing" && this.userIsDeclarer) {
      return this.declarer === NORTH ? [NORTH, SOUTH] : [SOUTH, NORTH];
    }
    return [SOUTH];
  }

  canBid(level, denomination) {
    if (this.phase !== "bidding" || this.currentPlayer !== SOUTH) return false;
    if (!Number.isInteger(level) || level < 1 || level > 7) return false;
    if (!Number.isInteger(denomination) || denomination < 0 || denomination > 4) return false;
    if (!this.highestBid) return true;
    return level > this.highestBid.level || (level === this.highestBid.level && denomination > this.highestBid.denomination);
  }

  canDouble() {
    return (
      this.phase === "bidding" &&
      this.currentPlayer === SOUTH &&
      this.highestBid &&
      this.doubled === 0 &&
      SOUTH % 2 !== this.highestBid.seat % 2
    );
  }

  canRedouble() {
    return (
      this.phase === "bidding" &&
      this.currentPlayer === SOUTH &&
      this.highestBid &&
      this.doubled === 1 &&
      SOUTH % 2 === this.highestBid.seat % 2
    );
  }

  bid(action) {
    if (this.phase !== "bidding") return false;
    const seat = this.currentPlayer;
    let accepted = false;

    const meta = {};
    if (action?.alert) meta.alert = true;
    if (typeof action?.explanation === "string" && action.explanation.trim()) {
      meta.explanation = action.explanation.trim();
    }
    if (typeof action?.requires === "string" && action.requires.trim()) {
      meta.requires = action.requires.trim();
    }
    if (typeof action?.means === "string" && action.means.trim()) {
      meta.means = action.means.trim();
    }
    if (typeof action?.ruleSet === "string" && action.ruleSet.trim()) {
      meta.ruleSet = action.ruleSet.trim();
    }
    if (action?.parsedMeaning && typeof action.parsedMeaning === "object") {
      meta.parsedMeaning = action.parsedMeaning;
    }

    if (action?.type === "pass") {
      this.passes += 1;
      this.auctionLog.push({ seat, type: "pass", text: "Pass", ...meta });
      accepted = true;
    } else if (action?.type === "bid" && this.canBidForSeat(action.level, action.denomination, seat)) {
      this.highestBid = { level: action.level, denomination: action.denomination, seat };
      this.doubled = 0;
      this.passes = 0;
      this.auctionLog.push({
        seat,
        type: "bid",
        level: action.level,
        denomination: action.denomination,
        text: `${action.level}${DENOMINATION_SHORT[action.denomination]}`,
        ...meta,
      });
      accepted = true;
    } else if (action?.type === "double" && this.canDoubleForSeat(seat)) {
      this.doubled = 1;
      this.passes = 0;
      this.auctionLog.push({ seat, type: "double", text: "Double", ...meta });
      accepted = true;
    } else if (action?.type === "redouble" && this.canRedoubleForSeat(seat)) {
      this.doubled = 2;
      this.passes = 0;
      this.auctionLog.push({ seat, type: "redouble", text: "Redouble", ...meta });
      accepted = true;
    }

    if (!accepted) return false;

    if (!this.highestBid && this.passes >= 4) {
      this.phase = "passed";
      this.currentPlayer = null;
      this.auctionLog.push({ seat: null, type: "end", text: "Auction passed out" });
      return true;
    }
    if (this.highestBid && this.passes >= 3) {
      this.finishAuction();
      return true;
    }

    this.currentPlayer = (seat + 1) % 4;
    return true;
  }

  canBidForSeat(level, denomination, seat) {
    if (this.phase !== "bidding" || seat !== this.currentPlayer) return false;
    if (!Number.isInteger(level) || level < 1 || level > 7) return false;
    if (!Number.isInteger(denomination) || denomination < 0 || denomination > 4) return false;
    if (!this.highestBid) return true;
    return level > this.highestBid.level || (level === this.highestBid.level && denomination > this.highestBid.denomination);
  }

  canDoubleForSeat(seat) {
    return (
      this.phase === "bidding" &&
      seat === this.currentPlayer &&
      this.highestBid &&
      this.doubled === 0 &&
      seat % 2 !== this.highestBid.seat % 2
    );
  }

  canRedoubleForSeat(seat) {
    return (
      this.phase === "bidding" &&
      seat === this.currentPlayer &&
      this.highestBid &&
      this.doubled === 1 &&
      seat % 2 === this.highestBid.seat % 2
    );
  }

  finishAuction() {
    this.contract = { ...this.highestBid };
    const winningSide = this.highestBid.seat % 2;
    const firstStrainBidder = this.auctionLog.find(
      (entry) =>
        entry.type === "bid" &&
        entry.seat % 2 === winningSide &&
        entry.denomination === this.highestBid.denomination,
    );
    this.declarer = firstStrainBidder ? firstStrainBidder.seat : this.highestBid.seat;
    this.dummy = (this.declarer + 2) % 4;
    this.leader = (this.declarer + 1) % 4;
    this.currentPlayer = this.leader;
    this.phase = "playing";
    this.auctionLog.push({
      seat: null,
      type: "end",
      text: `Contract ${formatContract(this.contract, this.doubled)} by ${SEATS[this.declarer]}`,
    });
  }

  legalCards(seat = this.currentPlayer) {
    const hand = this.hands[seat] || [];
    if (this.trick.length === 0) return [...hand];
    const leadSuit = cardSuit(this.trick[0].card);
    const followers = hand.filter((card) => cardSuit(card) === leadSuit);
    return followers.length > 0 ? followers : [...hand];
  }

  play(cardId, seat = this.currentPlayer) {
    if (this.phase !== "playing" || this.trickClosed || seat !== this.currentPlayer) return false;
    if (!this.legalCards(seat).includes(cardId)) return false;

    const handIndex = this.hands[seat].indexOf(cardId);
    if (handIndex < 0) return false;
    this.hands[seat].splice(handIndex, 1);
    this.trick.push({ seat, card: cardId });

    if (this.trick.length < 4) {
      this.currentPlayer = (seat + 1) % 4;
      return true;
    }

    const winner = trickWinner(this.trick, this.trump);
    this.tricks[winner % 2] += 1;
    this.lastTrick = { cards: [...this.trick], winner };
    this.trickHistory.push(this.lastTrick);
    this.trickClosed = true;
    this.currentPlayer = winner;

    if (this.hands.every((hand) => hand.length === 0)) {
      const declarerTricks = this.tricks[this.declarer % 2];
      const declarerVul = isSideVulnerable(this.vulnerability, this.declarer);
      this.result = {
        ...scoreContract(this.contract, this.doubled, declarerTricks, declarerVul),
        declarer: this.declarer,
        contract: { ...this.contract },
        doubled: this.doubled,
        vulnerable: declarerVul,
      };
      this.phase = "complete";
      this.currentPlayer = null;
    }
    return true;
  }

  clearTrick() {
    if (!this.trickClosed || this.phase !== "playing") return false;
    this.trick = [];
    this.trickClosed = false;
    return true;
  }
}
