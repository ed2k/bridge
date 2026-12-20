import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  NT,
  SUIT_SYMBOLS,
  DENOM_SYMBOLS,
  cardSuit,
  cardRank,
  formatBidToken,
} from "./bridge-core.js";
import { computeLcHandStats, isBalancedHand } from "./lc-eval.js";

/**
 * Convention Card presets inspired by Bridge Captain 6.2 (.cnvt files).
 */
export function createConventionCard(preset = "SAYC") {
  const base = {
    name: "Std American (SAYC)",
    system: "SAYC", // SAYC | 2/1 | PREC | KS | GOREN
    ntMin: 15,
    ntMax: 17,
    fiveCardMajors: true,
    stayman: true,
    jacobyTransfers: true,
    texasTransfers: true,
    weakTwos: true,
    strong2C: true,
    negDoubles: true,
    supportDoubles: true,
    michaels: true,
    unusualNT: true,
    rkcb1430: true,
    gerber: true,
    forcing1NT: false,
    invertedMinors: false,
    limitRaises: true,
  };

  if (preset === "2/1") {
    return {
      ...base,
      name: "Two Over One (2/1 GF)",
      system: "2/1",
      forcing1NT: true,
      invertedMinors: true,
    };
  }
  if (preset === "PREC") {
    return {
      ...base,
      name: "Precision Club",
      system: "PREC",
      ntMin: 14,
      ntMax: 16,
      strong2C: false,
    };
  }
  if (preset === "KS") {
    return {
      ...base,
      name: "Kaplan-Sheinwold",
      system: "KS",
      ntMin: 12,
      ntMax: 14,
    };
  }
  if (preset === "GOREN") {
    return {
      ...base,
      name: "Goren (4-Card Majors)",
      system: "GOREN",
      ntMin: 16,
      ntMax: 18,
      fiveCardMajors: false,
      weakTwos: false,
      jacobyTransfers: false,
      rkcb1430: false,
    };
  }
  return base;
}

/**
 * Mulberry32 deterministic PRNG so Bridge Captain's "Specify Random Seed (F5)"
 * produces reproducible deals.
 */
export function createSeededRng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dealFromSeed(seed) {
  const rng = createSeededRng(seed);
  const deck = Array.from({ length: 52 }, (_, i) => i);
  for (let i = 51; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return [
    deck.slice(0, 13),
    deck.slice(13, 26),
    deck.slice(26, 39),
    deck.slice(39, 52),
  ];
}

function getAuctionState(auction, dealer) {
  let highest = null;
  let doubled = 0;
  let passes = 0;
  let seat = dealer;
  const calls = [];
  for (const c of auction) {
    calls.push({ ...c, seat });
    if (c.type === "bid") {
      highest = { level: c.level, denomination: c.denomination, seat };
      doubled = 0;
      passes = 0;
    } else if (c.type === "double") {
      doubled = 1;
      passes = 0;
    } else if (c.type === "redouble") {
      doubled = 2;
      passes = 0;
    } else {
      passes += 1;
    }
    seat = (seat + 1) % 4;
  }
  const complete = (!highest && passes >= 4) || (highest && passes >= 3);
  return { calls, highest, doubled, passes, nextSeat: seat, complete };
}

export function isCallLegal(call, auction, dealer) {
  const st = getAuctionState(auction, dealer);
  if (st.complete) return false;
  if (call.type === "pass") return true;
  if (call.type === "double") {
    return Boolean(st.highest && st.doubled === 0 && (st.nextSeat % 2 !== st.highest.seat % 2));
  }
  if (call.type === "redouble") {
    return Boolean(st.highest && st.doubled === 1 && (st.nextSeat % 2 === st.highest.seat % 2));
  }
  if (call.type === "bid") {
    if (!st.highest) return true;
    return call.level > st.highest.level
      || (call.level === st.highest.level && call.denomination > st.highest.denomination);
  }
  return false;
}

function longestSuit(suitLen, minSuit = CLUBS, maxSuit = SPADES) {
  let best = minSuit;
  for (let s = minSuit + 1; s <= maxSuit; s += 1) {
    if (suitLen[s] > suitLen[best] || (suitLen[s] === suitLen[best] && s > best)) {
      best = s;
    }
  }
  return best;
}

function hasStopper(cards, suit) {
  const ranks = cards.filter((c) => cardSuit(c) === suit).map(cardRank);
  if (ranks.includes(14)) return true;
  if (ranks.includes(13) && ranks.length >= 2) return true;
  if (ranks.includes(12) && ranks.length >= 3) return true;
  if (ranks.includes(11) && ranks.length >= 4) return true;
  return false;
}

function makeLegal(candidate, auction, dealer) {
  if (candidate && isCallLegal(candidate, auction, dealer)) return candidate;
  return { type: "pass", alert: false, explanation: "Pass" };
}

/**
 * Choose a convention-card-aware AI bid with human-readable explanation and alert flag.
 */
export function chooseAiBid({ cards, seat, dealer, auction, cc }) {
  const st = getAuctionState(auction, dealer);
  if (st.complete) return { type: "pass", alert: false, explanation: "Auction complete" };

  const stats = computeLcHandStats(cards);
  const { hcp, suitLen, suitHcp, controls, aces } = stats;
  const bal = isBalancedHand(stats, { allow5Major: true });
  const partner = (seat + 2) % 4;
  const mySide = seat % 2;

  const nonPassCalls = st.calls.filter((c) => c.type !== "pass");
  const partnerCalls = st.calls.filter((c) => c.seat === partner && c.type !== "pass");
  const myCalls = st.calls.filter((c) => c.seat === seat && c.type !== "pass");
  const oppCalls = st.calls.filter((c) => c.seat % 2 !== mySide && c.type !== "pass");

  const bid = (level, denomination, explanation, alert = false) =>
    makeLegal({ type: "bid", level, denomination, explanation, alert }, auction, dealer);

  // 1. OPENING BID (no prior non-pass calls)
  if (nonPassCalls.length === 0) {
    // Precision 1C (16+ HCP)
    if (cc.system === "PREC" && hcp >= 16) {
      return bid(1, CLUBS, "Precision Strong 1♣ (16+ HCP, artificial, forcing)", true);
    }
    // Strong 2C (22+ HCP)
    if (cc.strong2C && hcp >= 22) {
      return bid(2, CLUBS, "Strong Artificial 2♣ (22+ HCP, game forcing)", true);
    }
    // 2NT (20-21 balanced)
    if (bal && hcp >= 20 && hcp <= 21) {
      return bid(2, NT, "Opening 2NT (20–21 HCP, balanced)");
    }
    // 1NT
    if (bal && hcp >= cc.ntMin && hcp <= cc.ntMax) {
      return bid(1, NT, `Opening 1NT (${cc.ntMin}–${cc.ntMax} HCP, balanced)`);
    }
    // Standard 1-level suit opening (12+ HCP or Rule of 20 with 11+)
    if (hcp >= 12 || (stats.rule20 && hcp >= 11)) {
      const majMin = cc.fiveCardMajors ? 5 : 4;
      if (suitLen[SPADES] >= majMin && suitLen[SPADES] >= suitLen[HEARTS]) {
        return bid(1, SPADES, `Natural 1♠ opening (${hcp} HCP, ${suitLen[SPADES]} spades)`);
      }
      if (suitLen[HEARTS] >= majMin) {
        return bid(1, HEARTS, `Natural 1♥ opening (${hcp} HCP, ${suitLen[HEARTS]} hearts)`);
      }
      if (cc.system === "PREC" && suitLen[CLUBS] >= 6) {
        return bid(2, CLUBS, "Precision 2♣ (11–15 HCP, 6+ clubs)", true);
      }
      if (suitLen[DIAMONDS] > suitLen[CLUBS] || (suitLen[DIAMONDS] === suitLen[CLUBS] && suitLen[DIAMONDS] >= 4)) {
        return bid(1, DIAMONDS, `Natural 1♦ opening (${hcp} HCP, ${suitLen[DIAMONDS]} diamonds)`);
      }
      return bid(1, CLUBS, `Natural 1♣ opening (${hcp} HCP, ${suitLen[CLUBS]} clubs)`);
    }
    // Preempts (3-level with 7+ card suit, 5-10 HCP)
    const longS = longestSuit(suitLen);
    if (hcp >= 5 && hcp <= 10 && suitLen[longS] >= 7 && suitHcp[longS] >= 4) {
      return bid(3, longS, `Preemptive 3${DENOM_SYMBOLS[longS]} (7+ cards, 5–10 HCP)`);
    }
    // Weak Twos (2D / 2H / 2S with 6-card suit, 5-10 HCP)
    if (cc.weakTwos && hcp >= 5 && hcp <= 10) {
      for (const s of [SPADES, HEARTS, DIAMONDS]) {
        if (suitLen[s] === 6 && suitHcp[s] >= 4) {
          return bid(2, s, `Weak Two 2${DENOM_SYMBOLS[s]} (6 cards, 5–10 HCP)`);
        }
      }
    }
    return { type: "pass", alert: false, explanation: `Pass (${hcp} HCP, below opening strength)` };
  }

  // 2. PARTNER OPENED, WE HAVEN'T BID YET (Responder)
  const partnerFirst = partnerCalls[0];
  if (partnerFirst?.type === "bid" && myCalls.length === 0) {
    // 2a. Responding to 1NT
    if (partnerFirst.level === 1 && partnerFirst.denomination === NT && oppCalls.length === 0) {
      if (cc.texasTransfers && hcp >= 10 && suitLen[HEARTS] >= 6) {
        return bid(4, DIAMONDS, "Texas Transfer to 4♥ (6+ hearts, game forcing)", true);
      }
      if (cc.texasTransfers && hcp >= 10 && suitLen[SPADES] >= 6) {
        return bid(4, HEARTS, "Texas Transfer to 4♠ (6+ spades, game forcing)", true);
      }
      if (cc.jacobyTransfers && suitLen[HEARTS] >= 5) {
        return bid(2, DIAMONDS, "Jacoby Transfer to ♥ (5+ hearts)", true);
      }
      if (cc.jacobyTransfers && suitLen[SPADES] >= 5) {
        return bid(2, HEARTS, "Jacoby Transfer to ♠ (5+ spades)", true);
      }
      if (cc.stayman && hcp >= 8 && (suitLen[HEARTS] === 4 || suitLen[SPADES] === 4)) {
        return bid(2, CLUBS, "Stayman (8+ HCP, asking for 4-card major)", true);
      }
      const combinedMin = hcp + cc.ntMin;
      if (combinedMin >= 33) return bid(6, NT, "Quantitative 6NT slam (33+ combined HCP)");
      if (combinedMin >= 25) return bid(3, NT, "Game raise to 3NT (25+ combined HCP)");
      if (combinedMin >= 23) return bid(2, NT, "Invitational 2NT raise (8–9 HCP)");
      return { type: "pass", alert: false, explanation: "Pass (insufficient values opposite 1NT)" };
    }

    // 2b. Responding to Strong 2C
    if (partnerFirst.level === 2 && partnerFirst.denomination === CLUBS && cc.strong2C && oppCalls.length === 0) {
      if (hcp >= 8 && suitLen[SPADES] >= 5 && suitHcp[SPADES] >= 4) return bid(2, SPADES, "Positive response (8+ HCP, 5+ spades)");
      if (hcp >= 8 && suitLen[HEARTS] >= 5 && suitHcp[HEARTS] >= 4) return bid(2, HEARTS, "Positive response (8+ HCP, 5+ hearts)");
      if (hcp >= 8 && bal) return bid(2, NT, "Positive 2NT response (8+ HCP, balanced)");
      return bid(2, DIAMONDS, "2♦ Waiting / Artificial response to 2♣", true);
    }

    // 2c. Responding to 1-level suit opening
    if (partnerFirst.level === 1 && partnerFirst.denomination < NT) {
      const pSuit = partnerFirst.denomination;
      const fit = suitLen[pSuit];
      const isMajor = pSuit === HEARTS || pSuit === SPADES;

      // Support for partner's major
      if (isMajor && fit >= 3 && oppCalls.length === 0) {
        if (hcp >= 13 && fit >= 4) return bid(4, pSuit, `Game raise to 4${DENOM_SYMBOLS[pSuit]} (13+ HCP, 4+ trump support)`);
        if (hcp >= 10 && hcp <= 12 && fit >= 3) {
          return bid(3, pSuit, `Limit raise to 3${DENOM_SYMBOLS[pSuit]} (10–12 pts, ${fit}+ trumps)`);
        }
        if (hcp >= 6 && hcp <= 9) {
          return bid(2, pSuit, `Single raise to 2${DENOM_SYMBOLS[pSuit]} (6–9 pts, ${fit}+ trumps)`);
        }
      }

      // Negative double over opponent's overcall
      if (cc.negDoubles && oppCalls.length === 1 && oppCalls[0].type === "bid" && oppCalls[0].level <= 3 && hcp >= 7) {
        const unbidMaj = [SPADES, HEARTS].find((s) => s !== pSuit && s !== oppCalls[0].denomination && suitLen[s] >= 4);
        if (unbidMaj != null && isCallLegal({ type: "double" }, auction, dealer)) {
          return {
            type: "double",
            alert: true,
            explanation: `Negative Double (7+ HCP, 4+ cards in unbid ${SUIT_SYMBOLS[unbidMaj]})`,
          };
        }
      }

      // New suit at 1-level (6+ HCP, 4+ cards)
      if (hcp >= 6) {
        for (const s of [DIAMONDS, HEARTS, SPADES]) {
          if (s > pSuit && suitLen[s] >= 4) {
            const candidate = { type: "bid", level: 1, denomination: s };
            if (isCallLegal(candidate, auction, dealer)) {
              return bid(1, s, `1-over-1 response (6+ HCP, ${suitLen[s]} ${SUIT_SYMBOLS[s]})`);
            }
          }
        }
      }

      // 2-over-1 response (10+ HCP, or 12+ for 2/1 GF)
      const twoOverOneMin = cc.system === "2/1" ? 12 : 10;
      if (hcp >= twoOverOneMin) {
        const bestNew = [SPADES, HEARTS, DIAMONDS, CLUBS].find((s) => s !== pSuit && suitLen[s] >= 4);
        if (bestNew != null) {
          const lvl = bestNew > pSuit ? 1 : 2;
          const cand = { type: "bid", level: lvl, denomination: bestNew };
          if (isCallLegal(cand, auction, dealer)) {
            return bid(lvl, bestNew, `${lvl}-over-1 response (${hcp} HCP, ${suitLen[bestNew]} ${SUIT_SYMBOLS[bestNew]})`);
          }
        }
      }

      // 1NT / 2NT / 3NT response
      if (hcp >= 13 && hcp <= 15 && bal) return bid(3, NT, "3NT response (13–15 HCP, balanced)");
      if (hcp >= 11 && hcp <= 12 && bal) return bid(2, NT, "Invitational 2NT response (11–12 HCP, balanced)");
      if (hcp >= 6 && hcp <= 10) {
        const ntNote = cc.forcing1NT && isMajor ? "Forcing 1NT response (6–12 HCP)" : "Natural 1NT response (6–10 HCP)";
        return bid(1, NT, ntNote, cc.forcing1NT && isMajor);
      }

      // Minor support
      if (!isMajor && fit >= 4 && hcp >= 6 && hcp <= 9) {
        return bid(2, pSuit, `Single minor raise to 2${DENOM_SYMBOLS[pSuit]} (6–9 HCP, ${fit}+ support)`);
      }
      return { type: "pass", alert: false, explanation: `Pass (${hcp} HCP, insufficient to respond)` };
    }
  }

  // 3. OVERCALLING / DEFENSIVE BIDDING (Opponents opened, our side hasn't bid)
  if (oppCalls.length >= 1 && partnerCalls.length === 0 && myCalls.length === 0 && st.highest) {
    const oppBid = st.highest;
    const oppSuit = oppBid.denomination;

    // 1NT Overcall (15-18 balanced with stopper)
    if (oppBid.level === 1 && bal && hcp >= 15 && hcp <= 18 && (oppSuit === NT || hasStopper(cards, oppSuit))) {
      return bid(1, NT, "1NT Overcall (15–18 HCP, balanced with stopper)");
    }

    // Michaels Cuebid (5-5 in majors over minor, or 5-5 other major + minor)
    if (cc.michaels && oppBid.level === 1 && oppSuit < NT && hcp >= 8 && hcp <= 16) {
      if ((oppSuit === CLUBS || oppSuit === DIAMONDS) && suitLen[SPADES] >= 5 && suitLen[HEARTS] >= 5) {
        return bid(2, oppSuit, "Michaels Cuebid (5–5 in Spades & Hearts)", true);
      }
    }

    // Unusual 2NT (5-5 in two lowest unbid suits)
    if (cc.unusualNT && oppBid.level === 1 && (oppSuit === HEARTS || oppSuit === SPADES) && suitLen[CLUBS] >= 5 && suitLen[DIAMONDS] >= 5 && hcp >= 8) {
      return bid(2, NT, "Unusual 2NT (5–5 in Clubs & Diamonds)", true);
    }

    // Simple suit overcall (1-level: 8+ HCP, 5+ suit; 2-level: 11+ HCP, 5+ good suit)
    const bestS = longestSuit(suitLen);
    if (bestS !== oppSuit && suitLen[bestS] >= 5 && suitHcp[bestS] >= 4) {
      const lvl = bestS > oppSuit ? oppBid.level : oppBid.level + 1;
      if (lvl === 1 && hcp >= 8) {
        return bid(1, bestS, `1-level overcall (${hcp} HCP, ${suitLen[bestS]} ${SUIT_SYMBOLS[bestS]})`);
      }
      if (lvl === 2 && hcp >= 11) {
        return bid(2, bestS, `2-level overcall (${hcp} HCP, ${suitLen[bestS]} ${SUIT_SYMBOLS[bestS]})`);
      }
    }

    // Takeout Double (12+ HCP, shortness in opponent's suit, 3+ in unbid suits)
    if (oppBid.level <= 3 && oppSuit < NT && hcp >= 12 && suitLen[oppSuit] <= 2) {
      const unbidOk = [CLUBS, DIAMONDS, HEARTS, SPADES].filter((s) => s !== oppSuit).every((s) => suitLen[s] >= 3);
      if (unbidOk && isCallLegal({ type: "double" }, auction, dealer)) {
        return {
          type: "double",
          alert: false,
          explanation: `Takeout Double (${hcp} HCP, short ${SUIT_SYMBOLS[oppSuit]}, support for unbid suits)`,
        };
      }
    }

    return { type: "pass", alert: false, explanation: `Pass (${hcp} HCP, no clear defensive action)` };
  }

  // 4. OPENER'S REBID (I opened, partner responded)
  if (myCalls.length === 1 && partnerCalls.length >= 1 && st.highest) {
    const myOpen = myCalls[0];
    const pResp = partnerCalls[partnerCalls.length - 1];

    // 4a. Opener's rebid after 1NT - 2C (Stayman)
    if (myOpen.type === "bid" && myOpen.level === 1 && myOpen.denomination === NT && pResp.type === "bid") {
      if (cc.stayman && pResp.level === 2 && pResp.denomination === CLUBS) {
        if (suitLen[HEARTS] >= 4) return bid(2, HEARTS, "Stayman response: 4+ hearts");
        if (suitLen[SPADES] >= 4) return bid(2, SPADES, "Stayman response: 4+ spades");
        return bid(2, DIAMONDS, "Stayman response: no 4-card major");
      }
      // Completing Jacoby Transfers
      if (cc.jacobyTransfers && pResp.level === 2 && pResp.denomination === DIAMONDS) {
        if (suitLen[HEARTS] >= 4 && hcp >= cc.ntMax) return bid(3, HEARTS, "Super-accept of Heart transfer (max, 4+ ♥)");
        return bid(2, HEARTS, "Completing Jacoby Transfer to ♥");
      }
      if (cc.jacobyTransfers && pResp.level === 2 && pResp.denomination === HEARTS) {
        if (suitLen[SPADES] >= 4 && hcp >= cc.ntMax) return bid(3, SPADES, "Super-accept of Spade transfer (max, 4+ ♠)");
        return bid(2, SPADES, "Completing Jacoby Transfer to ♠");
      }
      // Completing Texas Transfers
      if (cc.texasTransfers && pResp.level === 4 && pResp.denomination === DIAMONDS) {
        return bid(4, HEARTS, "Completing Texas Transfer to 4♥");
      }
      if (cc.texasTransfers && pResp.level === 4 && pResp.denomination === HEARTS) {
        return bid(4, SPADES, "Completing Texas Transfer to 4♠");
      }
      // Over invitational 2NT
      if (pResp.level === 2 && pResp.denomination === NT) {
        if (hcp >= cc.ntMax) return bid(3, NT, "Accepting 2NT invitation (maximum 1NT)");
        return { type: "pass", alert: false, explanation: "Declining 2NT invitation (minimum 1NT)" };
      }
    }

    // 4b. Opener's rebid after 1-suit opening
    if (myOpen.type === "bid" && myOpen.level === 1 && myOpen.denomination < NT && pResp.type === "bid") {
      const pDen = pResp.denomination;
      // Support partner's major if 4+ support
      if ((pDen === HEARTS || pDen === SPADES) && suitLen[pDen] >= 4) {
        if (hcp >= 18) return bid(4, pDen, `Game raise to 4${DENOM_SYMBOLS[pDen]} (18+ HCP, 4+ support)`);
        if (hcp >= 15) return bid(3, pDen, `Invitational jump raise to 3${DENOM_SYMBOLS[pDen]} (15–17 HCP, 4+ support)`);
        return bid(2, pDen, `Single raise to 2${DENOM_SYMBOLS[pDen]} (12–14 HCP, 4+ support)`);
      }
      // Accept limit raise
      if (pDen === myOpen.denomination && pResp.level === 3 && (pDen === HEARTS || pDen === SPADES)) {
        if (hcp >= 14) return bid(4, pDen, `Accepting limit raise to 4${DENOM_SYMBOLS[pDen]} (${hcp} HCP)`);
        return { type: "pass", alert: false, explanation: `Declining limit raise (minimum ${hcp} HCP)` };
      }
      // Rebid 6-card suit
      if (suitLen[myOpen.denomination] >= 6) {
        const lvl = hcp >= 16 ? 3 : 2;
        const cand = { type: "bid", level: lvl, denomination: myOpen.denomination };
        if (isCallLegal(cand, auction, dealer)) {
          return bid(lvl, myOpen.denomination, `Rebidding 6-card ${SUIT_SYMBOLS[myOpen.denomination]} (${hcp} HCP)`);
        }
      }
      // Balanced NT rebid
      if (bal && hcp >= 18 && hcp <= 19) return bid(2, NT, "Jump rebid to 2NT (18–19 HCP, balanced)");
      if (bal && hcp >= 12 && hcp <= 14 && st.highest.level === 1) {
        return bid(1, NT, "1NT rebid (12–14 HCP, balanced)");
      }
    }
  }

  // 5. LATE AUCTION / GAME / SLAM / PENALTY DOUBLE
  if (st.highest) {
    const hBid = st.highest;
    // RKCB 1430 response if partner just bid 4NT
    if (cc.rkcb1430 && hBid.seat === partner && hBid.level === 4 && hBid.denomination === NT) {
      const agreedSuit = [...st.calls].reverse().find((c) => c.type === "bid" && c.seat % 2 === mySide && c.denomination < NT)?.denomination ?? SPADES;
      const kc = stats.keyCardsFor(agreedSuit);
      if (kc === 1 || kc === 4) return bid(5, CLUBS, `RKCB 1430: ${kc} Key Cards (1 or 4)`, true);
      if (kc === 0 || kc === 3) return bid(5, DIAMONDS, `RKCB 1430: ${kc} Key Cards (0 or 3)`, true);
      if (kc === 2 || kc === 5) {
        return stats.hasTrumpQueen(agreedSuit)
          ? bid(5, SPADES, "RKCB 1430: 2 Key Cards with Trump Queen", true)
          : bid(5, HEARTS, "RKCB 1430: 2 Key Cards without Trump Queen", true);
      }
    }

    // Penalty double of high opponent contract with strong hand
    if (hBid.seat % 2 !== mySide && hBid.level >= 4 && hcp >= 15 && isCallLegal({ type: "double" }, auction, dealer)) {
      if (hBid.denomination < NT && suitLen[hBid.denomination] >= 4) {
        return { type: "double", alert: false, explanation: `Penalty Double (${hcp} HCP, ${suitLen[hBid.denomination]} trumps)` };
      }
    }

    // If partner made a forcing 2C/Stayman/Transfer or we have huge values and auction is below game
    if (hBid.seat === partner && hBid.level < 4 && hcp >= 14 && partnerCalls.length >= 1) {
      if (hBid.denomination === HEARTS || hBid.denomination === SPADES) {
        if (suitLen[hBid.denomination] >= 3) {
          return bid(4, hBid.denomination, `Bidding game in partner's major (${hcp} HCP, ${suitLen[hBid.denomination]} trumps)`);
        }
      }
      if (bal && hBid.level < 3) {
        return bid(3, NT, `Bidding 3NT game (${hcp} HCP, balanced)`);
      }
    }
  }

  return { type: "pass", alert: false, explanation: "Pass" };
}

/**
 * Run a full AI auction for a deal (used for Closed Room simulation & Auto-Bid).
 */
export function runAiAuction({ hands, dealer, ccNS, ccEW }) {
  const auction = [];
  let guard = 0;
  while (guard < 64) {
    const st = getAuctionState(auction, dealer);
    if (st.complete) break;
    const seat = st.nextSeat;
    const cc = seat % 2 === 0 ? ccNS : ccEW;
    const call = chooseAiBid({ cards: hands[seat], seat, dealer, auction, cc });
    auction.push(call);
    guard += 1;
  }
  return auction;
}

export function formatCallBrief(call) {
  return formatBidToken(call);
}
