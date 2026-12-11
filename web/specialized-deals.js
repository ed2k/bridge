import {
  DENOMINATIONS,
  DENOMINATION_SHORT,
  EAST,
  NORTH,
  SEATS,
  SOUTH,
  SUIT_SYMBOLS,
  WEST,
  cardLabel,
  cardRank,
  cardSuit,
  sortHand,
} from "./game.js";

const SUIT_INDEX = { C: 0, D: 1, H: 2, S: 3 };
const RANK_INDEX = {
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  "7": 7,
  "8": 8,
  "9": 9,
  T: 10,
  J: 11,
  Q: 12,
  K: 13,
  A: 14,
};

function parseHandPbn(pbnHand) {
  const parts = pbnHand.trim().split(".");
  const order = ["S", "H", "D", "C"];
  const cards = [];
  parts.forEach((ranks, idx) => {
    for (const ch of ranks) {
      if (ch === "-") continue;
      cards.push(SUIT_INDEX[order[idx]] * 13 + (RANK_INDEX[ch] - 2));
    }
  });
  return sortHand(cards);
}

function makeDirectAuction(dealer, opener, level, denomination) {
  const actions = [];
  let seat = dealer;
  while (seat !== opener) {
    actions.push({ type: "pass" });
    seat = (seat + 1) % 4;
  }
  actions.push({
    type: "bid",
    level,
    denomination,
    explanation: "Preset practice contract",
  });
  actions.push({ type: "pass" });
  actions.push({ type: "pass" });
  actions.push({ type: "pass" });
  return actions;
}

export const SPECIALIZED_DEALS = [
  {
    id: "vienna-coup",
    title: "Vienna Coup",
    technique: "Unblock + Simple Squeeze",
    engineFeature: "Unpruned DDS candidate evaluation + exact endgame",
    contractLabel: "6NT by South",
    targetTricks: 12,
    ddTricks: 12,
    dealer: SOUTH,
    declarer: SOUTH,
    summary: "Eleven top tricks with a blocked spade threat. Cash dummy's ♠A first (Vienna Coup) before running the last club to squeeze West between ♠K and ♦K.",
    keyMoveHint: "Unblock ♠A before cashing your final club winner so West cannot discard safely.",
    handsPbn: [
      "A65.KQ43.A43.652",
      "T973.765.J765.43",
      "Q82.AJ2.Q2.AKQJT",
      "KJ4.T98.KT98.987",
    ],
    auction: makeDirectAuction(SOUTH, SOUTH, 6, 4),
    describeMove({ seat, card, trick, trickHistory, stats }) {
      const s = cardSuit(card);
      const r = cardRank(card);
      const declSide = seat === SOUTH || seat === NORTH;
      if (!declSide) return null;
      if (seat === NORTH && s === 3 && r === 14 && trick.length === 0) {
        return "Vienna Coup: unblocked ♠A early to establish South's ♠Q as a live menace before running the clubs to squeeze West between ♠K and ♦K.";
      }
      if (seat === SOUTH && s === 0 && trick.length === 0 && trickHistory.length >= 6) {
        return "Squeeze pressure: running the long club winners forces West to release either the spade guard or diamond guard.";
      }
      if (stats?.exactWorlds > 0 && trickHistory.length >= 7) {
        return `Exact squeeze ending: solved all ${stats.exactWorlds} remaining distributions to execute the Vienna Coup finish.`;
      }
      return null;
    },
  },
  {
    id: "simple-squeeze",
    title: "Rectifying the Count",
    technique: "Duck + 6-Card Simple Squeeze",
    engineFeature: "Expanded 6-card exact endgame (up to 1,024 worlds)",
    contractLabel: "6NT by South",
    targetTricks: 12,
    ddTricks: 12,
    dealer: SOUTH,
    declarer: SOUTH,
    summary: "Eleven top tricks and one unavoidable loser. Concede one heart early to rectify the count, then run diamonds and clubs to squeeze West in spades and hearts.",
    keyMoveHint: "Give up your lone heart loser early so running the minors tightens the 6-card ending.",
    handsPbn: [
      "Q84.AK53.843.754",
      "762.96.JT975.863",
      "AK3.742.AKQ.AKQ2",
      "JT95.QJT8.62.JT9",
    ],
    auction: makeDirectAuction(SOUTH, SOUTH, 6, 4),
    describeMove({ seat, card, trick, trickHistory, stats }) {
      const s = cardSuit(card);
      const r = cardRank(card);
      const declSide = seat === SOUTH || seat === NORTH;
      if (!declSide) return null;
      const trickNum = trickHistory.length + 1;
      if (s === 2 && r <= 7 && trickNum <= 5) {
        return "Rectifying the count: ducked a heart early to give up the lone unavoidable loser while preserving entries and threats for the squeeze.";
      }
      if (seat === SOUTH && (s === 0 || s === 1) && trick.length === 0 && trickNum >= 6) {
        return `Running the squeeze winners (${cardLabel(card)}): tightening West's guards across spades and hearts.`;
      }
      if (stats?.exactWorlds > 0 && trickNum >= 7) {
        return `Exact endgame (${stats.exactWorlds} worlds): locking in the spade–heart simple squeeze against West.`;
      }
      return null;
    },
  },
  {
    id: "test-before-finesse",
    title: "Test Before Finesse",
    technique: "Count Discovery (2-Ply Lookahead)",
    engineFeature: "Triggered 2-ply observation-grouped lookahead",
    contractLabel: "6NT by South",
    targetTricks: 12,
    ddTricks: 12,
    dealer: SOUTH,
    declarer: SOUTH,
    summary: "Eleven top tricks plus a two-way spade finesse for ♠Q. Cash hearts and diamonds first to read West's short hearts before deciding which defender holds ♠Q.",
    keyMoveHint: "Test hearts and diamonds first — West's early discard exposes spade length and locates ♠Q.",
    handsPbn: [
      "KT43.AK3.AQ2.A54",
      "7.J9876.J876.J98",
      "AJ52.Q54.K54.KQ2",
      "Q986.T2.T93.T763",
    ],
    auction: makeDirectAuction(SOUTH, SOUTH, 6, 4),
    describeMove({ seat, card, trick, trickHistory }) {
      const s = cardSuit(card);
      const declSide = seat === SOUTH || seat === NORTH;
      if (!declSide) return null;
      const spadesPlayed = trickHistory.some((t) => t.cards.some((p) => cardSuit(p.card) === 3));
      if (!spadesPlayed && trick.length === 0 && (s === 2 || s === 1 || s === 0)) {
        return `Information discovery: cashing ${DENOMINATIONS[s].toLowerCase()} (${cardLabel(card)}) before touching spades to count defenders' shapes and avoid a blind two-way guess for ♠Q.`;
      }
      if (s === 3 && trick.length === 0 && trickHistory.length >= 4) {
        return `Informed spade finesse: after testing the side suits for count, attacking spades (${cardLabel(card)}) toward the defender shown to have spade length.`;
      }
      return null;
    },
  },
  {
    id: "suit-combination",
    title: "SuitC Trump Safety Play",
    technique: "Single-Suit Combination Solver",
    engineFeature: "SuitC WebAssembly solver (JS fallback)",
    contractLabel: "6♠ by South",
    targetTricks: 12,
    ddTricks: 12,
    dealer: SOUTH,
    declarer: SOUTH,
    summary: "Holding ♠AJ972 opposite ♠K53 with one diamond loser, cashing ♠A first loses to East's ♠QT86. Lead low to dummy's ♠K first so you can finesse East's spades twice.",
    keyMoveHint: "Lead a low spade toward dummy's ♠K instead of cashing ♠A to guard against 4–1 trumps in East.",
    handsPbn: [
      "K53.K632.7532.76",
      "QT86.Q87.QJ8.JT8",
      "AJ972.A5.AK4.AKQ",
      "4.JT94.T96.95432",
    ],
    auction: makeDirectAuction(SOUTH, SOUTH, 6, 3),
    describeMove({ seat, card, trick, trickHistory }) {
      const s = cardSuit(card);
      const r = cardRank(card);
      const declSide = seat === SOUTH || seat === NORTH;
      if (!declSide) return null;
      const spadesPlayed = trickHistory.filter((t) => t.cards.some((p) => cardSuit(p.card) === 3)).length;
      if (seat === SOUTH && s === 3 && r <= 9 && trick.length === 0 && spadesPlayed === 0) {
        return `SuitC safety play: led low spade (${cardLabel(card)}) toward dummy's ♠K rather than cashing ♠A, keeping the double finesse open if East holds ♠QT86.`;
      }
      if (seat === SOUTH && s === 3 && (r === 9 || r === 11) && trick.length >= 2 && spadesPlayed >= 1) {
        return `Trump finesse (${cardLabel(card)}): after West showed out on the first round, trapping East's remaining ♠QT honors for zero trump losers.`;
      }
      return null;
    },
  },
  {
    id: "pseudo-squeeze",
    title: "Dead-Contract Pseudo-Squeeze",
    technique: "Blind-Defender Discard Pressure",
    engineFeature: "Imperfect-information rollout + running-winner pressure",
    contractLabel: "3NT by South",
    targetTricks: 9,
    ddTricks: 8,
    dealer: SOUTH,
    declarer: SOUTH,
    summary: "Only 8 top tricks and down 1 against double-dummy defense. Run your six solid clubs (♣AKQJT6) immediately to force blind defenders into awkward discards across guarded suits.",
    keyMoveHint: "Run your club winners first instead of leading into defenders' spades or diamonds.",
    handsPbn: [
      "Q84.7532.J743.32",
      "AJ53.QJT8.986.98",
      "62.A4.A52.AKQJT6",
      "KT97.K96.KQT.754",
    ],
    auction: makeDirectAuction(SOUTH, SOUTH, 3, 4),
    describeMove({ seat, card, trick }) {
      const s = cardSuit(card);
      const declSide = seat === SOUTH || seat === NORTH;
      if (!declSide) return null;
      if (seat === SOUTH && s === 0 && trick.length === 0) {
        return `Pseudo-squeeze pressure: contract is down 1 double-dummy, so cashing ${cardLabel(card)} runs the long club suit and forces blind defenders to discard from guarded suits.`;
      }
      return null;
    },
  },
];

export function getSpecializedDeal(id) {
  return SPECIALIZED_DEALS.find((deal) => deal.id === id) || null;
}

export function materializeSpecializedDeal(deal) {
  return {
    id: deal.id,
    title: deal.title,
    technique: deal.technique,
    engineFeature: deal.engineFeature,
    contractLabel: deal.contractLabel,
    targetTricks: deal.targetTricks,
    ddTricks: deal.ddTricks,
    summary: deal.summary,
    keyMoveHint: deal.keyMoveHint,
    dealer: deal.dealer,
    hands: deal.handsPbn.map(parseHandPbn),
    auction: deal.auction.map((call) => ({ ...call })),
  };
}

function pct(value) {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

export function buildPlayTechniqueExplanation({ decision, context, activeDeal }) {
  if (!decision || decision.phase !== "play" || decision.failed || decision.selected == null) {
    return null;
  }

  const card = decision.selected;
  const seat = decision.seat;
  const stats = decision.stats || null;
  const tech = stats?.techniques || null;
  const trick = context?.trick || [];
  const trickHistory = context?.trickHistory || [];
  const isDeclarerSide = context?.declarer != null && (seat % 2 === context.declarer % 2);
  const parts = [];

  // 1. Check deal-specific tactical commentary first when a specialized deal is active.
  if (activeDeal) {
    const dealObj = getSpecializedDeal(activeDeal.id);
    const dealNote = dealObj?.describeMove?.({
      seat,
      card,
      trick,
      trickHistory,
      stats,
      decision,
    });
    if (dealNote) parts.push(dealNote);
  }

  // 2. Append high-signal live engine technique signals from HybridWorkerCore.
  if (tech?.pseudoSqueeze?.used && isDeclarerSide && trick.length === 0) {
    const p = tech.pseudoSqueeze;
    const pressureText = p.pressure > 0 ? `running-winner pressure ${pct(p.pressure)}` : "imperfect-info rollout";
    const makeText = p.imperfectMakeRate > 0 ? `, blind-defender make chance ${pct(p.imperfectMakeRate)}` : "";
    parts.push(`Pseudo-squeeze fallback: down 1 double-dummy, led ${cardLabel(card)} (${pressureText}${makeText}).`);
  }

  const sc = tech?.suitC || tech?.suitCLite;
  if (sc?.used && isDeclarerSide && trick.length === 0) {
    if (sc.runnerUpCard == null || (sc.selectedExp - sc.runnerUpExp) > 0.04 || (sc.selectedSafe - sc.runnerUpSafe) > 0.02) {
      const label = sc.source === "suitc-wasm" ? "SuitC WASM" : "SuitC-Lite";
      const safeLabel = sc.targetTricks ? `${pct(sc.selectedSafe)} for ${sc.targetTricks}+ tr` : `${pct(sc.selectedSafe)} safety`;
      const alt = sc.runnerUpCard != null
        ? ` vs ${cardLabel(sc.runnerUpCard)} (${sc.runnerUpExp.toFixed(2)} tr / ${pct(sc.runnerUpSafe)})`
        : "";
      parts.push(
        `${label} (${SUIT_SYMBOLS[sc.suit]}): ${cardLabel(card)} averages ${sc.selectedExp.toFixed(2)} tricks / ${safeLabel}${alt}.`,
      );
    }
  }

  if (tech?.twoPlyLookahead?.used && isDeclarerSide) {
    const tp = tech.twoPlyLookahead;
    const separated = tp.runnerUpGoal != null && (tp.selectedGoal - tp.runnerUpGoal) >= 0.04;
    if (separated) {
      parts.push(
        `2-ply observation lookahead: ${cardLabel(card)} holds ${pct(tp.selectedGoal)} make rate across grouped info sets vs ${cardLabel(tp.runnerUpCard)} (${pct(tp.runnerUpGoal)}).`,
      );
    }
  }

  if (tech?.unprunedCandidate?.used && (isDeclarerSide || trick.length === 0)) {
    const up = tech.unprunedCandidate;
    parts.push(
      `Unpruned DDS override: ${cardLabel(card)} ranked #${up.neuralRank} in neural prior (${pct(up.neuralPrior)}) but won full DDS evaluation.`,
    );
  }

  if (!parts.length && tech?.exactEndgame?.used && isDeclarerSide && trick.length === 0 && stats?.exactWorlds > 0) {
    parts.push(
      `Exact endgame solver: enumerated all ${stats.exactWorlds} remaining opponent distributions (${tech.exactEndgame.unseenCards} unseen cards) to select ${cardLabel(card)}.`,
    );
  }

  if (!parts.length && isDeclarerSide && trick.length === 0 && tech?.adaptiveSampling?.slamBoost && trickHistory.length <= 2) {
    parts.push(
      `Slam-depth search: expanded sampling to ${tech.adaptiveSampling.worlds} worlds for ${DENOMINATION_SHORT[context?.contract?.denomination ?? 4]} slam accuracy.`,
    );
  }

  if (!parts.length) return null;
  return parts.slice(0, 2).join(" ");
}
