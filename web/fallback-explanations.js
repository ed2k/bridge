import { DENOMINATION_SHORT } from "./game.js";

const SUIT_LETTERS = ["C", "D", "H", "S"];
const SUIT_WORDS = ["Clubs", "Diamonds", "Hearts", "Spades"];

function formatCallLabel(action) {
  if (!action) return "Pass";
  if (action.type === "pass") return "Pass";
  if (action.type === "double") return "X";
  if (action.type === "redouble") return "XX";
  if (action.type === "bid") {
    return `${action.level}${DENOMINATION_SHORT[action.denomination] ?? "NT"}`;
  }
  return "Pass";
}

function getPriorCalls(auctionLog = []) {
  return (auctionLog || []).filter((entry) =>
    entry && ["bid", "pass", "double", "redouble"].includes(entry.type),
  );
}

function makeResult({ means, description, requires = "", alert = false, ruleSet = "hybrid_fallback" }) {
  const cleanReq = String(requires || "").trim();
  const cleanDesc = String(description || means || "").trim();
  const explanation = cleanReq ? `${cleanDesc} :: ${cleanReq}` : cleanDesc;
  return {
    means,
    alert: Boolean(alert),
    requires: cleanReq,
    explanation,
    ruleSet,
  };
}

/**
 * Synthesizes Brill-compatible structured bid disclosure `{ means, alert, requires, explanation, ruleSet }`
 * solely from the public auction history and chosen call (never leaking private hand info).
 */
export function explainFallbackBid(action, auctionLog = [], seat = 0) {
  if (!action || typeof action !== "object") {
    return makeResult({ means: "FALLBACK_PASS", description: "Pass" });
  }

  const calls = getPriorCalls(auctionLog);
  const priorBids = calls.filter((c) => c.type === "bid");
  const partnerSeat = (seat + 2) % 4;
  const ourBids = priorBids.filter((c) => c.seat % 2 === seat % 2);
  const partnerBids = priorBids.filter((c) => c.seat === partnerSeat);
  const myBids = priorBids.filter((c) => c.seat === seat);
  const oppBids = priorBids.filter((c) => c.seat % 2 !== seat % 2);
  const lastBid = priorBids[priorBids.length - 1] || null;
  const lastNonPass = [...calls].reverse().find((c) => c.type !== "pass") || null;

  // 1. PASS
  if (action.type === "pass") {
    if (priorBids.length === 0) {
      return makeResult({
        means: "PASS_OPEN",
        description: "Pass (below opening values)",
        requires: "hcp <= 13",
      });
    }
    if (lastBid && lastBid.seat === partnerSeat && myBids.length === 0 && oppBids.length === 0) {
      return makeResult({
        means: "PASS_RESPONSE",
        description: "Pass (signoff / weak response)",
        requires: lastBid.level === 1 ? "hcp <= 10" : "",
      });
    }
    return makeResult({
      means: "PASS",
      description: "Pass (no further action)",
      requires: "",
    });
  }

  // 2. DOUBLE
  if (action.type === "double") {
    if (lastBid && lastBid.seat % 2 !== seat % 2) {
      // Negative double: partner opened at 1-level, RHO overcalled up to 3S, we haven't bid yet
      if (
        partnerBids.length === 1
        && myBids.length === 0
        && partnerBids[0].level === 1
        && lastBid.level <= 3
        && lastBid.denomination < 4
        && lastBid.seat === (seat + 3) % 4
      ) {
        return makeResult({
          means: "NEGATIVE_DOUBLE",
          description: "Negative double (values and unbid suit(s))",
          requires: "hcp >= 6",
          alert: true,
        });
      }
      const partnerDoubled = calls.some((c) => c.seat === partnerSeat && c.type === "double");
      const myPassed = calls.some((c) => c.seat === seat && c.type === "pass");
      // Lead-directing / penalty double of opponent's 2-level+ suit after we already passed over their opening
      if (
        ourBids.length === 0
        && !partnerDoubled
        && myPassed
        && oppBids.length >= 2
        && lastBid.level >= 2
        && lastBid.denomination < 4
      ) {
        return makeResult({
          means: `LEAD_DIRECTING_X_${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          description: `Lead-directing / penalty double of ${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          requires: "",
          alert: true,
        });
      }
      // Takeout double: our side hasn't bid yet over opponent's 1- or 2-level suit bid
      if (ourBids.length === 0 && lastBid.level <= 2 && lastBid.denomination < 4) {
        return makeResult({
          means: "TAKEOUT_DOUBLE",
          description: `Takeout double of ${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          requires: "hcp >= 11",
          alert: false,
        });
      }
      // Takeout / optional double of an opponent's opening 3- or 4-level preempt (e.g. 4H - P - P - X)
      if (
        ourBids.length === 0 &&
        !partnerDoubled &&
        oppBids.length === 1 &&
        lastBid.level >= 3 &&
        lastBid.level <= 4 &&
        lastBid.denomination < 4
      ) {
        return makeResult({
          means: "TAKEOUT_DOUBLE",
          description: `Takeout / optional double of ${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          requires: "hcp >= 11",
          alert: false,
        });
      }
      // Lead-directing double: our side hasn't entered the auction and opponents bid a suit at the 3-level+ in a constructive auction
      if (ourBids.length === 0 && !partnerDoubled && oppBids.length >= 2 && lastBid.level >= 3 && lastBid.denomination < 4) {
        return makeResult({
          means: `LEAD_DIRECTING_X_${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          description: `Lead-directing double of ${lastBid.level}${SUIT_LETTERS[lastBid.denomination]}`,
          requires: "",
          alert: true,
        });
      }
      // Responsive / Competitive double (only when our side is already in the auction)
      if (lastBid.level <= 3 && oppBids.length >= 2 && (ourBids.length >= 1 || partnerDoubled)) {
        return makeResult({
          means: "COMPETITIVE_DOUBLE",
          description: "Competitive / responsive double (values)",
          requires: "hcp >= 8",
          alert: true,
        });
      }
      return makeResult({
        means: "PENALTY_DOUBLE",
        description: `Penalty double of ${formatCallLabel(lastBid)}`,
        requires: "",
        alert: false,
      });
    }
    return makeResult({
      means: "DOUBLE",
      description: "Double",
      requires: "",
      alert: false,
    });
  }

  // 3. REDOUBLE
  if (action.type === "redouble") {
    if (
      partnerBids.length === 1 &&
      partnerBids[0].level === 1 &&
      partnerBids[0].denomination !== 4 &&
      myBids.length === 0 &&
      lastNonPass?.type === "double"
    ) {
      return makeResult({
        means: "STRENGTH_REDOUBLE",
        description: "Redouble (10+ HCP, interest in penalizing opponents)",
        requires: "hcp >= 10",
        alert: false,
      });
    }
    return makeResult({
      means: "SOS_OR_PENALTY_XX",
      description: "Redouble (rescue / to play)",
      requires: "",
      alert: true,
    });
  }

  // 4. SUIT OR NT BID
  const { level, denomination } = action;
  const isNt = denomination === 4;
  const suitLetter = isNt ? "NT" : SUIT_LETTERS[denomination];
  const suitWord = isNt ? "No Trump" : SUIT_WORDS[denomination];

  // 4A. Opening bid (no prior bids)
  if (priorBids.length === 0) {
    if (level === 1 && isNt) {
      return makeResult({
        means: "OPEN_1NT",
        description: "Natural 1NT opening",
        requires: "hcp >= 15 and hcp <= 17 and balanced",
      });
    }
    if (level === 1 && (denomination === 2 || denomination === 3)) {
      return makeResult({
        means: `OPEN_1${suitLetter}`,
        description: `Natural 1${suitLetter} opening (5+ ${suitWord})`,
        requires: `hcp >= 11 and ${suitLetter} >= 5`,
      });
    }
    if (level === 1 && (denomination === 0 || denomination === 1)) {
      return makeResult({
        means: `OPEN_1${suitLetter}`,
        description: `Natural 1${suitLetter} opening (3+ ${suitWord})`,
        requires: `hcp >= 11 and ${suitLetter} >= 3`,
      });
    }
    if (level === 2 && denomination === 0) {
      return makeResult({
        means: "OPEN_2C_STRONG",
        description: "Strong artificial 2C opening",
        requires: "hcp >= 19",
        alert: true,
      });
    }
    if (level === 2 && isNt) {
      return makeResult({
        means: "OPEN_2NT",
        description: "Natural strong 2NT opening",
        requires: "hcp >= 20 and hcp <= 21 and balanced",
      });
    }
    if (level === 2 && denomination >= 1 && denomination <= 3) {
      return makeResult({
        means: `OPEN_WEAK_2${suitLetter}`,
        description: `Weak two opening (6+ ${suitWord})`,
        requires: `hcp >= 5 and hcp <= 11 and ${suitLetter} >= 6`,
      });
    }
    if (level >= 3 && !isNt) {
      return makeResult({
        means: `OPEN_PREEMPT_${level}${suitLetter}`,
        description: `Preemptive ${level}${suitLetter} opening`,
        requires: `${suitLetter} >= 6`,
      });
    }
    return makeResult({
      means: `OPEN_${level}${suitLetter}`,
      description: `Opening ${level}${suitLetter}`,
      requires: "",
    });
  }

  // 4B. Uncontested direct response to partner's 1NT opening
  if (
    priorBids.length === 1
    && partnerBids.length === 1
    && partnerBids[0].level === 1
    && partnerBids[0].denomination === 4
    && oppBids.length === 0
  ) {
    if (level === 2 && denomination === 0) {
      return makeResult({
        means: "STAYMAN",
        description: "Stayman (asking for 4-card major)",
        requires: "hcp >= 8",
        alert: true,
      });
    }
    if (level === 2 && denomination === 1) {
      return makeResult({
        means: "JACOBY_TRANSFER_H",
        description: "Jacoby transfer to Hearts (5+ Hearts)",
        requires: "H >= 5",
        alert: true,
      });
    }
    if (level === 2 && denomination === 2) {
      return makeResult({
        means: "JACOBY_TRANSFER_S",
        description: "Jacoby transfer to Spades (5+ Spades)",
        requires: "S >= 5",
        alert: true,
      });
    }
    if (level === 2 && denomination === 3) {
      return makeResult({
        means: "NT_2S_MINOR_TRF",
        description: "Artificial minor-suit relay / invitation over 1NT",
        requires: "",
        alert: true,
      });
    }
    if (level === 2 && isNt) {
      return makeResult({
        means: "NT_2NT_INV",
        description: "Natural invitational 2NT",
        requires: "hcp >= 8 and hcp <= 9",
      });
    }
    if (level === 3 && isNt) {
      return makeResult({
        means: "NT_3NT_TO_PLAY",
        description: "Natural 3NT to play",
        requires: "hcp >= 9",
      });
    }
    if (level === 4 && isNt) {
      return makeResult({
        means: "NT_4NT_QUANT",
        description: "Quantitative 4NT slam invitation",
        requires: "hcp >= 15",
      });
    }
  }

  // 4C. Advancer response to partner's takeout double (our side doubled, has not bid a suit yet)
  const partnerDoubled = calls.some((c) => c.seat === partnerSeat && c.type === "double");
  if (ourBids.length === 0 && partnerDoubled && oppBids.length >= 1) {
    if (!isNt) {
      const cheapestLevel = lastBid
        ? lastBid.level + (denomination > lastBid.denomination ? 0 : 1)
        : level;
      const isForcedCheapest = level <= cheapestLevel;
      return makeResult({
        means: `ADV_TKO_${level}${suitLetter}`,
        description: `Response to partner's takeout double (${suitWord})`,
        requires: level <= 2 || isForcedCheapest ? `${suitLetter} >= 4` : `${suitLetter} >= 5`,
      });
    }
    return makeResult({
      means: `ADV_TKO_${level}NT`,
      description: `Natural ${level}NT response to partner's double`,
      requires: level === 1 ? "hcp >= 6" : "hcp >= 9",
    });
  }

  // 4C2. Rebid of a suit after own takeout double (e.g. 1C - X - 1D - Pass - 1H - 1S)
  const myDoubled = calls.some((c) => c.seat === seat && c.type === "double");
  if (ourBids.length === 0 && myDoubled && oppBids.length >= 1) {
    if (!isNt) {
      return makeResult({
        means: `DBL_BID_${level}${suitLetter}`,
        description: `Competitive ${level}${suitLetter} after takeout double (${level === 1 ? "4+" : "5+"} ${suitWord})`,
        requires: level === 1 ? `${suitLetter} >= 4` : `${suitLetter} >= 5`,
      });
    }
    return makeResult({
      means: `DBL_BID_${level}NT`,
      description: `Natural ${level}NT after double (strong balanced)`,
      requires: "hcp >= 15",
    });
  }

  // 4D. Direct overcall (our side has not bid or doubled yet, opponent has)
  if (ourBids.length === 0 && oppBids.length >= 1) {
    const oppOpened = oppBids[0];
    // Over opponent's 1NT opening, 2C in Hybrid/BEN is typically conventional (Cappelletti/Landy)
    if (oppBids.length === 1 && oppOpened.level === 1 && oppOpened.denomination === 4 && level === 2 && denomination === 0) {
      return makeResult({
        means: "COMP_1NT_2C_CONV",
        description: "Conventional 2C overcall over 1NT",
        requires: "",
        alert: true,
      });
    }
    if (!isNt && oppBids.some((b) => b.denomination === denomination)) {
      return makeResult({
        means: `CUE_BID_${level}${suitLetter}`,
        description: `Cue-bid of opponents' ${suitWord} (two-suited or strong)`,
        requires: "",
        alert: true,
      });
    }
    if (level === 1 && isNt) {
      return makeResult({
        means: "OVERCALL_1NT",
        description: "Natural 1NT overcall with stopper",
        requires: "hcp >= 15 and hcp <= 18 and balanced",
      });
    }
    if (!isNt) {
      const refBid = lastBid || oppOpened;
      const isJump = level > refBid.level + (denomination > refBid.denomination ? 0 : 1);
      if (isJump) {
        return makeResult({
          means: `WJO_${level}${suitLetter}`,
          description: `Preemptive jump overcall in ${suitWord}`,
          requires: `${suitLetter} >= 6`,
        });
      }
      const myPassed = calls.some((c) => c.seat === seat && c.type === "pass");
      const overStrongNt = oppOpened.level >= 2 && oppOpened.denomination === 4;
      if (myPassed || overStrongNt) {
        const isLateLeadDir = myPassed && oppBids.length >= 3 && level >= 3;
        const minLen = isLateLeadDir ? 4 : 5;
        return makeResult({
          means: `COMP_OVERCALL_${level}${suitLetter}`,
          description: `Competitive / lead-directing ${level}${suitLetter} overcall (${minLen}+ ${suitWord})`,
          requires: `${suitLetter} >= ${minLen}`,
        });
      }
      const minHcp = level === 1 ? 8 : (level >= 3 ? 11 : 10);
      return makeResult({
        means: `OVERCALL_${level}${suitLetter}`,
        description: `Natural ${level}${suitLetter} overcall (5+ ${suitWord})`,
        requires: `hcp >= ${minHcp} and ${suitLetter} >= 5`,
      });
    }
    return makeResult({
      means: `OVERCALL_${level}NT`,
      description: `Natural ${level}NT overcall`,
      requires: "",
    });
  }

  // 4D. 4NT RKCB when our side already bid a suit
  if (level === 4 && isNt && ourBids.some((b) => b.denomination < 4)) {
    return makeResult({
      means: "RKCB_1430",
      description: "Roman Keycard Blackwood (1430)",
      requires: "",
      alert: true,
    });
  }

  // 4D2. RKCB keycard response (5C/5D/5H/5S) or 5NT King Ask after our side's 4NT
  if (
    level === 5 &&
    !isNt &&
    lastBid &&
    lastBid.seat === partnerSeat &&
    lastBid.level === 4 &&
    lastBid.denomination === 4 &&
    ourBids.some((b) => b.denomination < 4)
  ) {
    const respDesc = denomination === 0
      ? "RKCB response: 1 or 4 keycards"
      : denomination === 1
        ? "RKCB response: 0 or 3 keycards"
        : denomination === 2
          ? "RKCB response: 2 keycards without trump Queen"
          : "RKCB response: 2 keycards with trump Queen";
    return makeResult({
      means: `RKCB_RESP_5${suitLetter}`,
      description: respDesc,
      requires: "",
      alert: true,
    });
  }
  if (
    level === 5 &&
    isNt &&
    ourBids.some((b) => b.level === 4 && b.denomination === 4) &&
    ourBids.some((b) => b.denomination < 4)
  ) {
    return makeResult({
      means: "RKCB_5NT_KING_ASK",
      description: "5NT Grand Slam King Ask (all keycards held)",
      requires: "",
      alert: true,
    });
  }

  // 4E. Jacoby 2NT response over partner's uncontested 1H/1S opening
  if (
    level === 2
    && isNt
    && priorBids.length === 1
    && partnerBids.length === 1
    && partnerBids[0].level === 1
    && (partnerBids[0].denomination === 2 || partnerBids[0].denomination === 3)
  ) {
    const maj = SUIT_LETTERS[partnerBids[0].denomination];
    return makeResult({
      means: `JACOBY_2NT_${maj}`,
      description: `Jacoby 2NT game-forcing ${SUIT_WORDS[partnerBids[0].denomination]} raise`,
      requires: `hcp >= 12 and ${maj} >= 4`,
      alert: true,
    });
  }

  // 4F. Raise / return to partner's suit (including repeated raises when partner introduced the suit first)
  const firstPartnerSuitIdx = priorBids.findIndex((b) => b.seat === partnerSeat && b.denomination === denomination);
  const firstMySuitIdx = priorBids.findIndex((b) => b.seat === seat && b.denomination === denomination);
  const partnerIntroducedSuit = firstPartnerSuitIdx >= 0 && (firstMySuitIdx < 0 || firstPartnerSuitIdx < firstMySuitIdx);
  if (!isNt && partnerIntroducedSuit) {
    const partnerSuitBidCount = partnerBids.filter((b) => b.denomination === denomination).length;
    const partnerOpenedMajor = partnerBids.length > 0
      && partnerBids[0].level === 1
      && (partnerBids[0].denomination === 2 || partnerBids[0].denomination === 3)
      && partnerBids[0].denomination === denomination;
    const isDelayedPreference = partnerOpenedMajor
      && myBids.length >= 1
      && !myBids.some((b) => b.denomination === denomination);
    const isPartnerRebidSixPlus = partnerSuitBidCount >= 2;
    const firstPartnerSuitCallIdx = calls.findIndex((c) => c.seat === partnerSeat && c.type === "bid" && c.denomination === denomination);
    const partnerPassedBeforeSuit = firstPartnerSuitCallIdx > 0
      && calls.slice(0, firstPartnerSuitCallIdx).some((c) => c.seat === partnerSeat && c.type === "pass");
    const isPartnerPreempt = firstPartnerSuitCallIdx >= 0
      && calls[firstPartnerSuitCallIdx].level >= 3;
    const isPartnerBalancingTwoLevel = partnerPassedBeforeSuit
      && firstPartnerSuitCallIdx >= 0
      && calls[firstPartnerSuitCallIdx].level >= 2;
    const minSupp = (isPartnerRebidSixPlus && isDelayedPreference)
      ? 1
      : ((isPartnerRebidSixPlus || isDelayedPreference || isPartnerBalancingTwoLevel || isPartnerPreempt) ? 2 : 3);
    const isGame = (denomination >= 2 && level === 4) || (denomination < 2 && level === 5);
    return makeResult({
      means: isDelayedPreference
        ? (isGame ? `GAME_PREF_${level}${suitLetter}` : `PREF_${level}${suitLetter}`)
        : (isGame ? `GAME_RAISE_${level}${suitLetter}` : `RAISE_${level}${suitLetter}`),
      description: isDelayedPreference
        ? (isGame
          ? `Game preference in partner's ${isPartnerRebidSixPlus ? "6+" : "5+"} ${suitWord}`
          : `Preference to partner's ${isPartnerRebidSixPlus ? "6+" : "5+"} ${suitWord}`)
        : (isGame ? `Game raise in partner's ${suitWord}` : `Support raise in partner's ${suitWord}`),
      requires: `${suitLetter} >= ${minSupp}`,
    });
  }

  // 4G. Rebid / continuation of own suit (or accepting partner's raise in agreed suit)
  if (!isNt && myBids.some((b) => b.denomination === denomination)) {
    const partnerRaisedSuit = partnerBids.some((b) => b.denomination === denomination);
    const partnerDoubled = calls.some((c) => c.seat === partnerSeat && c.type === "double");
    if (partnerRaisedSuit) {
      const isGame = (denomination >= 2 && level === 4) || (denomination < 2 && level === 5);
      return makeResult({
        means: isGame ? `ACCEPT_GAME_${level}${suitLetter}` : `COMPETE_${level}${suitLetter}`,
        description: isGame
          ? `Accepting game invitation in agreed ${suitWord}`
          : `Continuing in agreed ${suitWord}`,
        requires: `${suitLetter} >= 4`,
      });
    }
    const minLen = partnerDoubled ? 4 : 5;
    return makeResult({
      means: `REBID_${level}${suitLetter}`,
      description: `Natural ${suitWord} rebid`,
      requires: `${suitLetter} >= ${minLen}`,
    });
  }

  // 4H. Cue-bid of opponents' suit in competitive auction
  if (!isNt && oppBids.some((b) => b.denomination === denomination) && ourBids.length >= 1) {
    return makeResult({
      means: `COMP_CUE_${level}${suitLetter}`,
      description: `Cue-bid of opponents' ${suitWord} (strong raise / stopper ask)`,
      requires: "",
      alert: true,
    });
  }

  // 4I. Natural new suit
  if (!isNt) {
    const minLen = level >= 2 && myBids.length === 0 && partnerBids.length === 1 && partnerBids[0].level === 1 && denomination < partnerBids[0].denomination
      ? 4
      : 4;
    return makeResult({
      means: `NATURAL_${level}${suitLetter}`,
      description: `Natural ${level}${suitLetter} (${minLen}+ ${suitWord})`,
      requires: level <= 4 ? `${suitLetter} >= ${minLen}` : "",
    });
  }

  // 4J. Natural NT bid
  return makeResult({
    means: `NATURAL_${level}NT`,
    description: level === 3
      ? "Natural 3NT (to play)"
      : level >= 6
        ? `Natural ${level}NT slam`
        : `Natural ${level}NT`,
    requires: level === 1 && myBids.length === 0 ? "hcp >= 6" : "",
  });
}
