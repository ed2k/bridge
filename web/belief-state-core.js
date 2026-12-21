(function (root) {
  "use strict";

  const FORCING_NONE = "NONE";
  const FORCING_ONE_ROUND = "ONE_ROUND";
  const FORCING_GAME = "GAME_FORCING";
  const FORCING_RANK = {
    [FORCING_NONE]: 0,
    [FORCING_ONE_ROUND]: 1,
    [FORCING_GAME]: 2,
  };
  const SUIT_LETTERS = ["C", "D", "H", "S"];
  const STRAIN_LETTERS = ["C", "D", "H", "S", "NT"];

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2; // 2..14
  }

  function handHcpAndShape(cards) {
    let hcp = 0;
    const shape = [0, 0, 0, 0];
    for (const c of cards || []) {
      const s = cardSuit(c);
      const r = cardRank(c);
      if (s >= 0 && s < 4) shape[s] += 1;
      if (r >= 11) hcp += r - 10;
    }
    return { hcp, shape };
  }

  function narrowInterval(lo, hi, newLo, newHi) {
    const cLo = Math.max(lo, newLo);
    const cHi = Math.min(hi, newHi);
    return cLo <= cHi ? [cLo, cHi] : [lo, hi];
  }

  function isBidCall(call) {
    return Boolean(call && call.type === "bid" && Number.isInteger(call.level) && Number.isInteger(call.denomination));
  }

  function normalizedCalls(auctionLog) {
    return (auctionLog || []).filter(
      (c) => c && c.seat != null && ["bid", "pass", "double", "redouble"].includes(c.type),
    );
  }

  // -------------------------------------------------------------------------
  // Conventions FSM (ported from ed2k/bid src/bid/conventions_fsm.py)
  // -------------------------------------------------------------------------

  function partnershipSuitAgreement(calls, side, endIndex) {
    const bySeat = new Map();
    for (let i = 0; i < endIndex; i += 1) {
      const c = calls[i];
      if (!isBidCall(c) || c.denomination >= 4) continue;
      if ((c.seat % 2) !== side) continue;
      let set = bySeat.get(c.seat);
      if (!set) {
        set = new Set();
        bySeat.set(c.seat, set);
      }
      set.add(c.denomination);
    }
    const sA = side;
    const sB = side + 2;
    const setA = bySeat.get(sA);
    const setB = bySeat.get(sB);
    const agreed = new Set();
    if (setA && setB) {
      for (const s of setA) {
        if (setB.has(s)) agreed.add(s);
      }
    }
    return agreed;
  }

  function firstBid(calls) {
    for (const c of calls) {
      if (isBidCall(c)) return c;
    }
    return null;
  }

  function last4ntIndex(calls) {
    let found = -1;
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if (isBidCall(c) && c.level === 4 && c.denomination === 4) found = i;
    }
    return found;
  }

  function classify4ntIntentAt(auctionLog, index) {
    const calls = normalizedCalls(auctionLog);
    if (index < 0 || index >= calls.length) return "NONE";
    const call = calls[index];
    if (!isBidCall(call) || call.level !== 4 || call.denomination !== 4) return "NONE";
    const side = call.seat % 2;
    let oppLast = null;
    let ourLast = null;
    let ourBidBefore = false;
    for (let i = 0; i < index; i += 1) {
      const prev = calls[i];
      if (!isBidCall(prev)) continue;
      if ((prev.seat % 2) === side) {
        ourBidBefore = true;
        ourLast = prev;
      } else {
        oppLast = prev;
      }
    }
    // Unusual 4NT: non-bidding side over opponent's 4M shows minors two-suiter.
    if (!ourBidBefore && oppLast && oppLast.level === 4 && (oppLast.denomination === 2 || oppLast.denomination === 3)) {
      return "MINORS";
    }
    if (partnershipSuitAgreement(calls, side, index).size > 0) {
      return "RKCB";
    }
    if (ourLast && ourLast.denomination === 4) {
      return "QUANTITATIVE";
    }
    const opening = firstBid(calls);
    if (opening && opening.denomination === 4) {
      return "QUANTITATIVE";
    }
    return "RKCB";
  }

  function classify4ntIntent(auctionLog) {
    const calls = normalizedCalls(auctionLog);
    const idx = last4ntIndex(calls);
    return idx < 0 ? "NONE" : classify4ntIntentAt(calls, idx);
  }

  function rkcbInterference(auctionLog) {
    const calls = normalizedCalls(auctionLog);
    const idx = last4ntIndex(calls);
    if (idx < 0 || classify4ntIntentAt(calls, idx) !== "RKCB") {
      return { interfered: false, interference: null, rkcbIndex: -1, rkcbSide: null, agreedTrump: null };
    }
    const side = calls[idx].seat % 2;
    const agreed = partnershipSuitAgreement(calls, side, idx);
    let agreedTrump = agreed.size ? [...agreed][agreed.size - 1] : null;
    if (agreedTrump == null) {
      for (let i = idx - 1; i >= 0; i -= 1) {
        const prev = calls[i];
        if (isBidCall(prev) && (prev.seat % 2) === side && prev.denomination < 4) {
          agreedTrump = prev.denomination;
          break;
        }
      }
    }
    let interference = null;
    let interferenceIdx = -1;
    for (let i = idx + 1; i < calls.length; i += 1) {
      const c = calls[i];
      if ((c.seat % 2) !== side && isBidCall(c) && c.level >= 5) {
        interference = c;
        interferenceIdx = i;
      }
    }
    return {
      interfered: interference !== null,
      interference,
      interferenceIndex: interferenceIdx,
      rkcbIndex: idx,
      rkcbSide: side,
      agreedTrump,
    };
  }

  function nextContract(level, denomination) {
    if (denomination === 4) return { level: level + 1, denomination: 0 };
    return { level, denomination: denomination + 1 };
  }

  function isDopiInterference(interference) {
    return Boolean(
      isBidCall(interference) && interference.level === 5 && interference.denomination >= 0 && interference.denomination <= 3,
    );
  }

  function dopiStepCalls(interference) {
    if (!isDopiInterference(interference)) return [null, null];
    const s1 = nextContract(interference.level, interference.denomination);
    const s2 = nextContract(s1.level, s1.denomination);
    return [
      { type: "bid", level: s1.level, denomination: s1.denomination },
      { type: "bid", level: s2.level, denomination: s2.denomination },
    ];
  }

  function dopiResponse(interference, keycards, hasTrumpQ) {
    if (!isDopiInterference(interference)) return null;
    if (keycards === 0 || keycards === 3) return { type: "double" };
    if (keycards === 1 || keycards === 4) return { type: "pass" };
    const [stepNoQ, stepQ] = dopiStepCalls(interference);
    if (!stepNoQ) return null;
    return hasTrumpQ ? stepQ : stepNoQ;
  }

  function decodeDopiResponse(interference, call) {
    if (!isDopiInterference(interference) || !call) return null;
    if (call.type === "double") return { keycardMod3: 0, keycards: [0, 3], hasTrumpQ: null };
    if (call.type === "pass") return { keycardMod3: 1, keycards: [1, 4], hasTrumpQ: null };
    const [stepNoQ, stepQ] = dopiStepCalls(interference);
    if (isBidCall(call) && stepNoQ && call.level === stepNoQ.level && call.denomination === stepNoQ.denomination) {
      return { keycardMod3: 2, keycards: [2, 5], hasTrumpQ: false };
    }
    if (isBidCall(call) && stepQ && call.level === stepQ.level && call.denomination === stepQ.denomination) {
      return { keycardMod3: 2, keycards: [2, 5], hasTrumpQ: true };
    }
    return null;
  }

  function detectForcingPass(auctionLog, mySeat) {
    const calls = normalizedCalls(auctionLog);
    if (!calls.length) return false;
    const last = calls[calls.length - 1];
    const expectedTurn = (last.seat + 1) % 4;
    if (mySeat != null && expectedTurn !== mySeat) return false;
    const side = expectedTurn % 2;
    let slamTryIdx = -1;
    for (let i = 0; i < calls.length; i += 1) {
      const c = calls[i];
      if ((c.seat % 2) !== side || !isBidCall(c)) continue;
      if (c.level === 4 && c.denomination === 4 && classify4ntIntentAt(calls, i) === "RKCB") {
        slamTryIdx = i;
      } else if ((c.level === 3 || c.level === 4) && c.denomination < 4) {
        const agreed = partnershipSuitAgreement(calls, side, i);
        if (agreed.size > 0 && !agreed.has(c.denomination)) {
          slamTryIdx = i;
        }
      }
    }
    if (slamTryIdx < 0) return false;
    if ((last.seat % 2) === side) return false;
    return isBidCall(last) && last.level >= 5;
  }

  // -------------------------------------------------------------------------
  // Declined-rule single-bound pass carving (ported from ed2k/bid web/belief.js)
  // -------------------------------------------------------------------------

  function inferDeclinedPassBounds(seatBelief, declinedRules) {
    if (!seatBelief || !Array.isArray(declinedRules) || !declinedRules.length) return;
    const suitKeyMap = {
      club_len: 0,
      diamond_len: 1,
      heart_len: 2,
      spade_len: 3,
      C: 0,
      D: 1,
      H: 2,
      S: 3,
    };
    for (const rule of declinedRules) {
      if (!rule || rule.isNegative) continue;
      const conds = Array.isArray(rule.conditions) ? rule.conditions : [];
      if (conds.length !== 1) continue;
      const c = conds[0];
      if (!c || c.op !== ">=" || typeof c.value !== "number") continue;
      if (c.key === "hcp") {
        const [lo, hi] = narrowInterval(seatBelief.hcpLo, seatBelief.hcpHi, 0, c.value - 1);
        seatBelief.hcpLo = lo;
        seatBelief.hcpHi = hi;
      } else if (Object.prototype.hasOwnProperty.call(suitKeyMap, c.key)) {
        const s = suitKeyMap[c.key];
        const [lo, hi] = narrowInterval(seatBelief.minLen[s], seatBelief.maxLen[s], 0, c.value - 1);
        seatBelief.minLen[s] = lo;
        seatBelief.maxLen[s] = hi;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4-Seat Sequential AuctionBeliefState (ported from ed2k/bid belief_state.py)
  // -------------------------------------------------------------------------

  function createSeatBelief(seat) {
    return {
      seat,
      hcpLo: 0,
      hcpHi: 37,
      minLen: [0, 0, 0, 0],
      maxLen: [13, 13, 13, 13],
      stoppersShown: new Set(),
      deniedSuits: new Set(),
      naturalSuits: [],
      passedHand: false,
      acted: false,
      dopiConstraint: null,
      meanings: [],
    };
  }

  function applyHcp(sb, lo, hi) {
    const [nLo, nHi] = narrowInterval(sb.hcpLo, sb.hcpHi, lo, hi);
    sb.hcpLo = nLo;
    sb.hcpHi = nHi;
  }

  function applySuitLen(sb, suit, lo, hi) {
    if (suit == null || suit < 0 || suit > 3) return;
    const [nLo, nHi] = narrowInterval(sb.minLen[suit], sb.maxLen[suit], lo, hi);
    sb.minLen[suit] = nLo;
    sb.maxLen[suit] = nHi;
  }

  function createSideState(side) {
    return {
      side,
      forcing: FORCING_NONE,
      agreedSuit: null,
      naturalSuits: [],
      preempted: false,
      openedBy: null,
      openingCall: null,
      lastTransferSuit: null,
      staymanPending: false,
      rkcbTrump: null,
      rkcbInterferenceCall: null,
    };
  }

  function setForcing(sideState, level) {
    if ((FORCING_RANK[level] ?? 0) > (FORCING_RANK[sideState.forcing] ?? 0)) {
      sideState.forcing = level;
    }
  }

  function analyzeAuctionBeliefs(auctionLog) {
    const calls = normalizedCalls(auctionLog);
    const seats = [0, 1, 2, 3].map(createSeatBelief);
    const sides = [createSideState(0), createSideState(1)];

    let opening = null;
    let highest = null;
    let lastBidSeat = null;
    let lastXSeat = null;

    for (let i = 0; i < calls.length; i += 1) {
      const call = calls[i];
      const seat = call.seat;
      const side = seat % 2;
      const partner = (seat + 2) % 4;
      const sb = seats[seat];
      const pb = seats[partner];
      const mySide = sides[side];
      const oppSide = sides[1 - side];

      // Check DOPI response immediately after opponent interference over our RKCB 4NT
      if (mySide.rkcbInterferenceCall && mySide.rkcbTrump != null && seat !== lastBidSeat) {
        const dopi = decodeDopiResponse(mySide.rkcbInterferenceCall, call);
        if (dopi) {
          sb.dopiConstraint = { trump: mySide.rkcbTrump, ...dopi };
          sb.meanings.push({
            idx: i,
            category: "DOPI_RESPONSE",
            summary: `DOPI response (${dopi.keycards.join("/")} keycards${dopi.hasTrumpQ == null ? "" : dopi.hasTrumpQ ? " + trump Q" : " no trump Q"})`,
          });
          mySide.rkcbInterferenceCall = null;
        }
      }

      if (call.type === "pass") {
        if (!opening) {
          sb.passedHand = true;
          applyHcp(sb, 0, 12);
          sb.meanings.push({ idx: i, category: "INITIAL_PASS", summary: "Passed hand (0-12 HCP)" });
        } else if (call.declinedRules) {
          inferDeclinedPassBounds(sb, call.declinedRules);
        }
        continue;
      }

      if (call.type === "double") {
        const oppJustBid = highest && (highest.seat % 2) !== side;
        if (oppJustBid && highest.level === 1 && highest.denomination < 4 && !sb.acted) {
          if (pb.acted) {
            // Negative double
            applyHcp(sb, 6, 37);
            if (highest.denomination === 3) applySuitLen(sb, 2, 4, 13);
            else if (highest.denomination === 2) applySuitLen(sb, 3, 4, 13);
            sb.meanings.push({ idx: i, category: "NEGATIVE_DOUBLE", summary: "Negative double (6+ HCP)" });
          } else {
            // Takeout double
            applyHcp(sb, 12, 37);
            applySuitLen(sb, highest.denomination, 0, 2);
            sb.meanings.push({ idx: i, category: "TAKEOUT_DOUBLE", summary: `Takeout double of ${highest.level}${SUIT_LETTERS[highest.denomination]}` });
          }
        } else if (oppJustBid && highest.level === 2 && highest.denomination >= 1 && highest.denomination <= 3 && !sb.acted && !pb.acted) {
          applyHcp(sb, 13, 37);
          applySuitLen(sb, highest.denomination, 0, 2);
          sb.meanings.push({ idx: i, category: "TAKEOUT_DOUBLE", summary: "Takeout double of weak two" });
        }
        sb.acted = true;
        lastXSeat = seat;
        continue;
      }

      if (call.type === "redouble") {
        if (!sb.acted && pb.acted) {
          applyHcp(sb, 10, 37);
          sb.meanings.push({ idx: i, category: "SOS_OR_POWER_XX", summary: "Redouble (10+ HCP)" });
        }
        sb.acted = true;
        continue;
      }

      // Bid call
      const lvl = call.level;
      const denom = call.denomination;
      const isOpening = !opening;
      const oppIntervened = Boolean(highest && (highest.seat % 2) !== side);

      // Record interference over opponents' active RKCB 4NT
      if (oppSide.rkcbTrump != null && lvl >= 5 && denom < 4) {
        oppSide.rkcbInterferenceCall = call;
      }

      if (isOpening) {
        opening = call;
        mySide.openedBy = seat;
        mySide.openingCall = call;
        if (lvl === 1 && denom === 4) {
          applyHcp(sb, 15, 17);
          for (let s = 0; s < 4; s += 1) applySuitLen(sb, s, 2, 5);
        } else if (lvl === 2 && denom === 4) {
          applyHcp(sb, 20, 21);
          for (let s = 0; s < 4; s += 1) applySuitLen(sb, s, 2, 5);
        } else if (lvl === 2 && denom === 0) {
          applyHcp(sb, 21, 37);
          setForcing(mySide, FORCING_GAME);
        } else if (lvl === 1 && (denom === 2 || denom === 3)) {
          applyHcp(sb, sb.passedHand ? 10 : 11, 21);
          applySuitLen(sb, denom, 5, 13);
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        } else if (lvl === 1 && (denom === 0 || denom === 1)) {
          applyHcp(sb, sb.passedHand ? 10 : 11, 21);
          applySuitLen(sb, denom, 3, 13);
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        } else if (lvl === 2 && denom >= 1 && denom <= 3) {
          applyHcp(sb, 5, 11);
          applySuitLen(sb, denom, 6, 7);
          mySide.preempted = true;
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        } else if (lvl === 3 && denom < 4) {
          applyHcp(sb, 4, 11);
          applySuitLen(sb, denom, 6, 8);
          mySide.preempted = true;
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        } else if (lvl >= 4 && denom < 4) {
          applyHcp(sb, 4, 11);
          applySuitLen(sb, denom, 7, 10);
          mySide.preempted = true;
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        }
      } else if (lvl === 4 && denom === 4) {
        const intent = classify4ntIntentAt(calls, i);
        if (intent === "RKCB") {
          applyHcp(sb, 13, 37);
          setForcing(mySide, FORCING_GAME);
          mySide.rkcbTrump = mySide.agreedSuit ?? (mySide.naturalSuits.length ? mySide.naturalSuits[mySide.naturalSuits.length - 1] : null);
          sb.meanings.push({ idx: i, category: "RKCB_4NT", summary: "RKCB 4NT keycard ask" });
        } else if (intent === "QUANTITATIVE") {
          applyHcp(sb, 14, 17);
          sb.meanings.push({ idx: i, category: "QUANT_4NT", summary: "Quantitative 4NT slam invite" });
        } else if (intent === "MINORS") {
          applySuitLen(sb, 0, 5, 13);
          applySuitLen(sb, 1, 5, 13);
          sb.meanings.push({ idx: i, category: "UNUSUAL_4NT", summary: "Unusual 4NT (5-5 minors)" });
        }
      } else if (mySide.openedBy === partner && !sb.acted && mySide.openingCall) {
        // First response to partner's opening
        const op = mySide.openingCall;
        if (op.denomination === 4 && (op.level === 1 || op.level === 2)) {
          const base = op.level;
          if (lvl === base + 1 && denom === 0 && !oppIntervened) {
            // Stayman
            applyHcp(sb, base === 1 ? 8 : 4, 37);
            mySide.staymanPending = true;
          } else if (lvl === base + 1 && (denom === 1 || denom === 2) && !oppIntervened) {
            // Jacoby Transfer
            const targetSuit = denom + 1;
            applySuitLen(sb, targetSuit, 5, 13);
            mySide.lastTransferSuit = targetSuit;
            if (!mySide.naturalSuits.includes(targetSuit)) mySide.naturalSuits.push(targetSuit);
          } else if (lvl === 4 && (denom === 1 || denom === 2) && !oppIntervened) {
            // Texas Transfer
            const targetSuit = denom + 1;
            applySuitLen(sb, targetSuit, 6, 13);
            applyHcp(sb, base === 1 ? 8 : 4, 37);
            mySide.lastTransferSuit = targetSuit;
            if (!mySide.naturalSuits.includes(targetSuit)) mySide.naturalSuits.push(targetSuit);
          } else if (lvl === 3 && denom === 4) {
            applyHcp(sb, base === 1 ? 9 : 4, base === 1 ? 15 : 10);
          } else if (lvl === 2 && denom === 4 && base === 1) {
            applyHcp(sb, 8, 9);
          }
        } else if (op.level === 1 && op.denomination < 4) {
          const opS = op.denomination;
          if (denom === opS) {
            const minSup = opS >= 2 ? 3 : 4;
            if (lvl === 2) {
              applyHcp(sb, 6, 10);
              applySuitLen(sb, opS, minSup, 13);
              mySide.agreedSuit = opS;
            } else if (lvl === 3 && !oppIntervened) {
              applyHcp(sb, 10, 12);
              applySuitLen(sb, opS, minSup, 13);
              mySide.agreedSuit = opS;
            } else if (lvl === 4 && opS >= 2) {
              applySuitLen(sb, opS, 4, 13);
              mySide.agreedSuit = opS;
            }
          } else if (lvl === 2 && denom === 4 && opS >= 2 && !oppIntervened && !sb.passedHand) {
            // Jacoby 2NT GF raise
            applyHcp(sb, 13, 37);
            applySuitLen(sb, opS, 4, 13);
            setForcing(mySide, FORCING_GAME);
            mySide.agreedSuit = opS;
          } else if (lvl === 1 && denom < 4) {
            applyHcp(sb, 6, 37);
            applySuitLen(sb, denom, 4, 13);
            if (!oppIntervened) setForcing(mySide, FORCING_ONE_ROUND);
            sb.naturalSuits.push(denom);
            if (!mySide.naturalSuits.includes(denom)) mySide.naturalSuits.push(denom);
          } else if (lvl === 2 && denom < 4 && denom < opS && !oppIntervened && !sb.passedHand) {
            // 2/1 GF
            applyHcp(sb, 12, 37);
            applySuitLen(sb, denom, denom === 2 ? 5 : 4, 13);
            setForcing(mySide, FORCING_GAME);
            sb.naturalSuits.push(denom);
            if (!mySide.naturalSuits.includes(denom)) mySide.naturalSuits.push(denom);
          } else if (lvl === 1 && denom === 4) {
            applyHcp(sb, 6, 10);
          }
        }
      } else if (mySide.openedBy === seat && mySide.staymanPending && lvl === (mySide.openingCall?.level ?? 1) + 1) {
        // Stayman reply by NT opener
        mySide.staymanPending = false;
        if (denom === 1) {
          applySuitLen(sb, 2, 0, 3);
          applySuitLen(sb, 3, 0, 3);
        } else if (denom === 2 || denom === 3) {
          applySuitLen(sb, denom, 4, 5);
          if (!mySide.naturalSuits.includes(denom)) mySide.naturalSuits.push(denom);
        }
      } else if (mySide.openedBy === seat && mySide.lastTransferSuit != null && denom === mySide.lastTransferSuit) {
        const tr = mySide.lastTransferSuit;
        mySide.lastTransferSuit = null;
        if (lvl === (mySide.openingCall?.level ?? 1) + 2) {
          // Super-accept shows 4+ support
          applySuitLen(sb, tr, 4, 5);
          mySide.agreedSuit = tr;
        }
      } else if (!sb.acted && !pb.acted && oppIntervened) {
        // Direct overcall
        const isMichaels = highest.level === 1 && highest.denomination < 4 && lvl === 2 && denom === highest.denomination;
        const isUnusual2nt = highest.level === 1 && highest.denomination < 4 && lvl === 2 && denom === 4;
        if (isMichaels) {
          if (highest.denomination <= 1) {
            applySuitLen(sb, 2, 5, 13);
            applySuitLen(sb, 3, 5, 13);
          } else {
            const otherM = highest.denomination === 2 ? 3 : 2;
            applySuitLen(sb, otherM, 5, 13);
          }
        } else if (isUnusual2nt) {
          if (highest.denomination >= 2) {
            applySuitLen(sb, 0, 5, 13);
            applySuitLen(sb, 1, 5, 13);
          } else if (highest.denomination === 0) {
            applySuitLen(sb, 1, 5, 13);
            applySuitLen(sb, 2, 5, 13);
          } else {
            applySuitLen(sb, 0, 5, 13);
            applySuitLen(sb, 2, 5, 13);
          }
        } else if (lvl === 1 && denom === 4) {
          applyHcp(sb, 15, 18);
          for (let s = 0; s < 4; s += 1) applySuitLen(sb, s, 2, 5);
          if (highest.denomination < 4) sb.stoppersShown.add(highest.denomination);
        } else if (lvl === 1 && denom < 4) {
          applyHcp(sb, 8, 17);
          applySuitLen(sb, denom, 5, 13);
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        } else if (lvl === 2 && denom < 4) {
          const isJump = highest.level === 1 && denom > highest.denomination;
          if (isJump) {
            applyHcp(sb, 5, 11);
            applySuitLen(sb, denom, 6, 8);
          } else {
            applyHcp(sb, 10, 17);
            applySuitLen(sb, denom, 5, 13);
          }
          sb.naturalSuits.push(denom);
          mySide.naturalSuits.push(denom);
        }
      } else if (denom < 4 && pb.naturalSuits.includes(denom) && !sb.naturalSuits.includes(denom)) {
        // Raising partner's natural suit establishes trump agreement
        mySide.agreedSuit = denom;
        applySuitLen(sb, denom, 3, 13);
      }

      sb.acted = true;
      highest = call;
      lastBidSeat = seat;
    }

    return {
      seats,
      sides,
      lastXSeat,
      intent4nt: classify4ntIntent(calls),
      rkcbInfo: rkcbInterference(calls),
    };
  }

  function toSeatConstraints(beliefState, { hcpSlack = 1 } = {}) {
    const out = {};
    for (const sb of beliefState.seats) {
      out[sb.seat] = {
        hcpLo: Math.max(0, sb.hcpLo - hcpSlack),
        hcpHi: Math.min(37, sb.hcpHi + hcpSlack),
        minLen: [...sb.minLen],
        maxLen: [...sb.maxLen],
        dopiConstraint: sb.dopiConstraint || null,
      };
    }
    return out;
  }

  function countKeycards(cards, trumpSuit) {
    let kc = 0;
    for (const c of cards || []) {
      const r = cardRank(c);
      if (r === 14 || (r === 13 && cardSuit(c) === trumpSuit)) kc += 1;
    }
    return kc;
  }

  function beliefStateLogLikelihood(world, constraints, hiddenSeats = null, options = null) {
    if (!constraints) return 0;
    const supplementalOnly = Boolean(options?.supplementalOnly);
    let logL = 0;
    const seats = hiddenSeats || [0, 1, 2, 3];
    for (const seat of seats) {
      const sc = constraints[seat];
      if (!sc || !world[seat]) continue;
      if (!supplementalOnly) {
        const { hcp, shape } = handHcpAndShape(world[seat]);
        if (hcp < sc.hcpLo) logL -= (sc.hcpLo - hcp) * 0.35;
        else if (hcp > sc.hcpHi) logL -= (hcp - sc.hcpHi) * 0.35;
        for (let s = 0; s < 4; s += 1) {
          if (shape[s] < sc.minLen[s]) logL -= (sc.minLen[s] - shape[s]) * 0.75;
          else if (shape[s] > sc.maxLen[s]) logL -= (shape[s] - sc.maxLen[s]) * 0.75;
        }
      }
      if (sc.dopiConstraint && sc.dopiConstraint.trump != null) {
        const dc = sc.dopiConstraint;
        const kc = countKeycards(world[seat], dc.trump);
        if (!dc.keycards.includes(kc)) {
          const dist = Math.min(...dc.keycards.map((v) => Math.abs(v - kc)));
          logL -= dist * 2.2;
        }
        if (dc.hasTrumpQ != null) {
          const hasQ = world[seat].some((c) => cardSuit(c) === dc.trump && cardRank(c) === 12);
          if (hasQ !== dc.hasTrumpQ) logL -= 1.6;
        }
      }
    }
    return logL;
  }

  const api = {
    FORCING_NONE,
    FORCING_ONE_ROUND,
    FORCING_GAME,
    classify4ntIntentAt,
    classify4ntIntent,
    rkcbInterference,
    dopiStepCalls,
    dopiResponse,
    decodeDopiResponse,
    detectForcingPass,
    inferDeclinedPassBounds,
    analyzeAuctionBeliefs,
    toSeatConstraints,
    beliefStateLogLikelihood,
  };

  root.BeliefStateCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
