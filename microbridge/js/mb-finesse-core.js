/* MicroBridge Web — Anti-Peeking Finesse, Keycard Tracking, Negative Inference & Endgame Tie-Breakers
 * Pure-JS selective port of:
 *   - asm/asmMCloopNoThread.pas @SET_BOTH_FINESS_INFO (lines 775-936)
 *   - asm/asmMCloopNoThread.pas @CHK_SPECIAL_HAND     (lines 963-1063)
 *   - asm/asmHgenp.pas          "NO 8-CARD MAJOR FIT" (lines 364-395)
 *   - asm/asmStrat.pas          @A6_5 & @A6_10        (lines 538-780)
 *
 * Original source (MIT License):
 *   Copyright (C) 2026 Japan Contract Bridge League, Inc.
 *   https://github.com/ed2k/Micro-bridge/tree/main/vendor/MicroBridge_SourceCode/asm
 */
(function (root) {
  const SUIT_LETTERS = ["C", "D", "H", "S"];
  const SEAT_LETTERS = ["N", "E", "S", "W"];

  // MicroBridge 13-bit mask: bit 0 = A, bit 1 = K, bit 2 = Q, bit 3 = J, bit 4 = T, bit 5 = 9, bit 6 = 8, ..., bit 12 = 2
  const BIT_A = 0x01;
  const BIT_K = 0x02;
  const BIT_Q = 0x04;
  const BIT_J = 0x08;
  const BIT_T = 0x10;
  const BIT_9 = 0x20;
  const BIT_KEY_QJT = BIT_Q | BIT_J | BIT_T; // $1C in asmMCloopNoThread.pas @SBF_5

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2;
  }

  function suitBit(rank) {
    return 1 << (14 - rank);
  }

  function buildSuitMasksAndCounts(hands) {
    const masks = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const counts = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    for (let seat = 0; seat < 4; seat += 1) {
      const h = hands?.[seat];
      if (!Array.isArray(h)) continue;
      for (const c of h) {
        const s = cardSuit(c);
        const r = cardRank(c);
        if (s < 0 || s > 3 || r < 2 || r > 14) continue;
        masks[seat][s] |= suitBit(r);
        counts[seat][s] += 1;
      }
    }
    return { masks, counts };
  }

  function matchesPair(a, b, mask, patA, patB) {
    const ma = a & mask;
    const mb = b & mask;
    return (ma === patA && mb === patB) || (ma === patB && mb === patA);
  }

  /**
   * Port of @SET_BOTH_FINESS_INFO (asmMCloopNoThread.pas lines 775-936).
   * Detects non-trump side suits holding two-way finesse patterns where both
   * declarer hands have 2+ cards (5+ combined) and both defenders have 1+ card
   * (4+ combined), and records which defender holds the missing Q/J/T keycard.
   *
   * @param {number[][]} hands 4 seat card arrays
   * @param {number} declarer declarer seat (0..3)
   * @param {number} trump trump denomination (0..3 = suit, 4 = NT)
   * @param {{ leadSuit?: number | null }} [opts]
   * @returns {Array<{ suit: number, type: 1 | 2 | 3, keySide: number, declLen: number, oppLen: number }>}
   */
  function detectTwoWayFinessePatterns(hands, declarer, trump, opts = {}) {
    if (!Array.isArray(hands) || hands.length !== 4 || declarer == null) return [];
    const leadSuit = opts.leadSuit != null ? opts.leadSuit : null;
    const dummy = (declarer + 2) % 4;
    const opp1 = (declarer + 1) % 4;
    const opp2 = (declarer + 3) % 4;
    const { masks, counts } = buildSuitMasksAndCounts(hands);
    const results = [];

    for (let suit = 3; suit >= 0; suit -= 1) {
      if (suit === trump) continue;
      if (leadSuit !== null && suit === leadSuit) continue;

      const dLen = counts[declarer][suit];
      const mLen = counts[dummy][suit];
      if (dLen < 2 || mLen < 2 || (dLen + mLen) < 5) continue;

      const o1Len = counts[opp1][suit];
      const o2Len = counts[opp2][suit];
      if (o1Len < 1 || o2Len < 1 || (o1Len + o2Len) < 4) continue;

      const dm = masks[declarer][suit];
      const mm = masks[dummy][suit];
      let bfType = 0;

      // Type 3 ($7F7F): Q9-J8, Q8-J9, Q98-Jx, Qx-J98
      if (
        matchesPair(dm, mm, 0x7f, 0x24, 0x48) ||
        matchesPair(dm, mm, 0x7f, 0x44, 0x28) ||
        matchesPair(dm, mm, 0x7f, 0x64, 0x08) ||
        matchesPair(dm, mm, 0x7f, 0x04, 0x68)
      ) {
        bfType = 3;
      } else if (
        // Type 2 ($3F3F): K10-Q9, K9-Q10, K109-Qx, Kx-Q109
        matchesPair(dm, mm, 0x3f, 0x12, 0x24) ||
        matchesPair(dm, mm, 0x3f, 0x22, 0x14) ||
        matchesPair(dm, mm, 0x3f, 0x32, 0x04) ||
        matchesPair(dm, mm, 0x3f, 0x02, 0x34)
      ) {
        bfType = 2;
      } else if (
        // Type 1 ($1F1F): AJ-K10, A10-KJ, AJ10-Kx, Ax-KJ10
        matchesPair(dm, mm, 0x1f, 0x09, 0x12) ||
        matchesPair(dm, mm, 0x1f, 0x11, 0x0a) ||
        matchesPair(dm, mm, 0x1f, 0x19, 0x02) ||
        matchesPair(dm, mm, 0x1f, 0x01, 0x1a)
      ) {
        bfType = 1;
      }

      if (!bfType) continue;

      let keySide = -1;
      if ((masks[opp1][suit] & BIT_KEY_QJT) !== 0) keySide = opp1;
      else if ((masks[opp2][suit] & BIT_KEY_QJT) !== 0) keySide = opp2;
      if (keySide === -1) continue;

      results.push({
        suit,
        type: bfType,
        keySide,
        declLen: dLen + mLen,
        oppLen: o1Len + o2Len,
      });
    }

    return results;
  }

  /**
   * Compact cache discriminator encoding active two-way finesse keycard holders
   * (e.g. "S:T1:E|H:T2:W"), matching @SET_BOTH_FINESS_INFO BFKSIDE_.
   */
  function buildFinesseCacheKey(hands, declarer, trump, opts = {}) {
    const patterns = detectTwoWayFinessePatterns(hands, declarer, trump, opts);
    if (!patterns.length) return "";
    return patterns
      .map((p) => `${SUIT_LETTERS[p.suit]}:T${p.type}:${SEAT_LETTERS[p.keySide]}`)
      .join("|");
  }

  /**
   * Port of @CHK_SPECIAL_HAND (asmMCloopNoThread.pas lines 963-1063).
   * Prevents DDS from peeking at the location of the 10 on declarer's 3rd-hand play
   * in two-way finesse patterns where 2nd hand holds Tx doubleton and 4th hand holds Qxx+.
   * Swaps the 10 from 2nd hand with the lowest spot card in 4th hand (pure/non-mutating).
   *
   * @param {number[][]} hands 4 seat card arrays
   * @param {object} ctx
   * @param {number} ctx.declarer declarer seat (0..3)
   * @param {Array<{ seat: number, card: number }>} ctx.trick current trick cards
   * @param {number} [ctx.playLevel=4] 0 disables rewrite (double-dummy mode)
   * @returns {{ hands: number[][], applied: boolean, suit: number | null, fromSeat: number | null, toSeat: number | null, movedCard: number | null, swappedCard: number | null }}
   */
  function neutralizeSpecialFinesseInWorld(hands, { declarer, trick, playLevel = 4 } = {}) {
    const unchanged = {
      hands,
      applied: false,
      suit: null,
      fromSeat: null,
      toSeat: null,
      movedCard: null,
      swappedCard: null,
    };

    if ((Number(playLevel) || 0) === 0) return unchanged;
    if (!Array.isArray(hands) || hands.length !== 4 || declarer == null) return unchanged;
    if (!Array.isArray(trick) || trick.length !== 2) return unchanged;

    const first = trick[0];
    const second = trick[1];
    // Must be declarer side on 1st/3rd hand play
    if ((first.seat % 2) !== (declarer % 2)) return unchanged;

    const suit = cardSuit(first.card);
    if (cardSuit(second.card) !== suit) return unchanged;

    const r1 = cardRank(first.card);
    const r2 = cardRank(second.card);
    // In asm: PRNK_ < 5 -> rank <= 8 (since PRNK_ 0..12 maps 14..2? Wait: PRNK_ 5 = 9).
    // If either played card is higher than 9, skip.
    if (r1 > 9 || r2 > 9) return unchanged;
    const playedNine = r1 === 9 || r2 === 9;

    const seat1 = first.seat;
    const seat2 = second.seat;
    const seat3 = (seat1 + 2) % 4;
    const seat4 = (seat2 + 2) % 4;

    const { masks, counts } = buildSuitMasksAndCounts(hands);

    // 2nd hand holds Tx doubleton (2 cards total including card already played on trick, OR 2 cards remaining?
    // Check both remaining-hand + trick-included views safely: if second.card is still in hands[seat2], use hands as-is;
    // otherwise include the played trick cards in length/mask check.)
    const trickIncluded = hands[seat2].includes(second.card);
    const effMasks = masks.map((row) => [...row]);
    const effCounts = counts.map((row) => [...row]);
    if (!trickIncluded) {
      effMasks[seat1][suit] |= suitBit(r1);
      effCounts[seat1][suit] += 1;
      effMasks[seat2][suit] |= suitBit(r2);
      effCounts[seat2][suit] += 1;
    }

    // Exact @CSH_2 preconditions:
    //   2nd hand has 10x doubleton (len === 2 and holds T)
    if (effCounts[seat2][suit] !== 2) return unchanged;
    if ((effMasks[seat2][suit] & BIT_T) === 0) return unchanged;
    //   4th hand has Qxx+ (len >= 3 and holds Q)
    if (effCounts[seat4][suit] < 3) return unchanged;
    if ((effMasks[seat4][suit] & BIT_Q) === 0) return unchanged;
    //   1st hand has 3+ cards with A or K
    if (effCounts[seat1][suit] < 3) return unchanged;
    if ((effMasks[seat1][suit] & (BIT_A | BIT_K)) === 0) return unchanged;
    //   3rd hand has 3+ cards with (A or K) AND J
    if (effCounts[seat3][suit] < 3) return unchanged;
    if ((effMasks[seat3][suit] & (BIT_A | BIT_K)) === 0) return unchanged;
    if ((effMasks[seat3][suit] & BIT_J) === 0) return unchanged;

    const combinedDeclMask = effMasks[seat1][suit] | effMasks[seat3][suit];
    // If neither played a 9, declarer side must hold 9; if a 9 was played, declarer side must hold 8.
    if (playedNine) {
      if ((effMasks[seat3][suit] & suitBit(8)) === 0) return unchanged;
    } else if ((combinedDeclMask & suitBit(9)) === 0) {
      return unchanged;
    }

    // Locate the actual 10 card in 2nd hand and the lowest spot card (< 10) in 4th hand
    const tenCard = suit * 13 + (10 - 2);
    if (!hands[seat2].includes(tenCard)) return unchanged;

    const seat4SuitCards = hands[seat4]
      .filter((c) => cardSuit(c) === suit && cardRank(c) < 10)
      .sort((a, b) => cardRank(a) - cardRank(b));
    if (!seat4SuitCards.length) return unchanged;

    const lowestSpot = seat4SuitCards[0];
    const nextHands = hands.map((h) => [...h]);
    nextHands[seat2] = nextHands[seat2].map((c) => (c === tenCard ? lowestSpot : c));
    nextHands[seat4] = nextHands[seat4].map((c) => (c === lowestSpot ? tenCard : c));

    return {
      hands: nextHands,
      applied: true,
      suit,
      fromSeat: seat2,
      toSeat: seat4,
      movedCard: tenCard,
      swappedCard: lowestSpot,
    };
  }

  /**
   * Port of asmHgenp.pas lines 364-395: "No 8-card major fit when NT or minor contract".
   * When defending a Notrump or minor contract where declarer's side never bid/agreed
   * a major fit, penalize sampled worlds giving declarer + dummy 8+ cards in Hearts or Spades.
   *
   * @param {number[][]} hands 4 seat card arrays (full 13-card worlds)
   * @param {object} ctx
   * @param {number} ctx.declarer declarer seat (0..3)
   * @param {{ denomination: number, level?: number }} ctx.contract
   * @param {number} [ctx.seat] perspective seat (only applied when defending)
   * @param {Array<{ seat?: number, type: string, denomination?: number }>} [ctx.auctionLog]
   * @returns {{ violated: boolean, majorSuit: number | null, combinedLength: number, penalty: number }}
   */
  function hasNoEightCardMajorFitViolation(hands, { declarer, contract, seat, auctionLog = [] } = {}) {
    const ok = { violated: false, majorSuit: null, combinedLength: 0, penalty: 0 };
    if (!Array.isArray(hands) || hands.length !== 4 || declarer == null || !contract) return ok;
    // Only applies when contract is Clubs (0), Diamonds (1), or NT (4)
    if (contract.denomination === 2 || contract.denomination === 3) return ok;
    // Only applies from a defender's perspective (if seat is provided)
    if (seat != null && (seat % 2) === (declarer % 2)) return ok;

    const dummy = (declarer + 2) % 4;
    const { counts } = buildSuitMasksAndCounts(hands);

    // Check if declarer side bid both majors or raised the same major
    const declMajorBids = { 2: 0, 3: 0 };
    for (const c of auctionLog || []) {
      if (c?.type === "bid" && (c.denomination === 2 || c.denomination === 3)) {
        if (c.seat == null || (c.seat % 2) === (declarer % 2)) {
          declMajorBids[c.denomination] += 1;
        }
      }
    }

    for (const major of [3, 2]) {
      // Skip if declarer's side actually raised/repeated that major
      if (declMajorBids[major] >= 2) continue;
      const combined = counts[declarer][major] + counts[dummy][major];
      if (combined >= 8) {
        return {
          violated: true,
          majorSuit: major,
          combinedLength: combined,
          // Soft log-likelihood penalty so impossible worlds drop out without risking 0 valid worlds
          penalty: -2.8 - (combined - 8) * 1.1,
        };
      }
    }

    return ok;
  }

  /**
   * Determine whether leading a suit on declarer's turn looks like a broken finesse
   * holding (matching asmStrat.pas @A6_5 AQ / broken-tenace check).
   */
  function isBrokenFinesseSuit(suit, declCombinedCards, oppCount) {
    if (oppCount < 2) return false;
    const ranks = declCombinedCards
      .filter((c) => cardSuit(c) === suit)
      .map(cardRank);
    if (ranks.length < 3) return false;
    const hasA = ranks.includes(14);
    const hasK = ranks.includes(13);
    const hasQ = ranks.includes(12);
    const hasJ = ranks.includes(11);
    const hasT = ranks.includes(10);
    // AQ without K (3+ combined, 2+ defender cards)
    if (hasA && hasQ && !hasK) return true;
    // AJ / KJ / QT tenaces without the intervening honor (4+ combined, 3+ defender cards)
    if (ranks.length >= 4 && oppCount >= 3) {
      if (hasA && hasJ && !hasK && !hasQ) return true;
      if (hasK && hasJ && !hasA && !hasQ) return true;
      if (hasQ && hasT && !hasA && !hasK && !hasJ) return true;
    }
    return false;
  }

  /**
   * Port of asmStrat.pas @A6_5 (avoid early finesse) and @A6_10 (avoid last trump lead).
   * Strictly acts as a tie-breaker among candidates within tieEpsilon of the top mbScore.
   *
   * @param {Array<{ card: number, mbScore?: number, combinedScore?: number, searchScore?: number, score?: number }>} rankedCandidates
   * @param {object} state current game state
   * @param {{ tieEpsilon?: number }} [opts]
   * @returns {{ card: number | null, note: string }}
   */
  function applyEndgameTieBreakers(rankedCandidates, state, { tieEpsilon = 0.008 } = {}) {
    if (!Array.isArray(rankedCandidates) || !rankedCandidates.length) {
      return { card: null, note: "" };
    }
    const top = rankedCandidates[0];
    const seat = state?.seat;
    const declarer = state?.declarer;
    const contract = state?.contract;
    const trick = state?.trick || [];
    const currentHands = state?.currentHands || [];

    // Both @A6_5 and @A6_10 apply when declarer side is on lead to a trick
    if (declarer == null || seat == null || (seat % 2) !== (declarer % 2) || trick.length !== 0) {
      return { card: top.card, note: "" };
    }

    const scoreOf = (item) => Number(item.mbScore ?? item.combinedScore ?? item.searchScore ?? item.score ?? 0);
    const bestScore = scoreOf(top);
    const tied = rankedCandidates.filter((item) => (bestScore - scoreOf(item)) <= tieEpsilon);
    if (tied.length < 2) return { card: top.card, note: "" };

    const dummy = (declarer + 2) % 4;
    const declCombined = [...(currentHands[declarer] || []), ...(currentHands[dummy] || [])];
    const remainingTricks = (currentHands[seat] || []).length;
    const trump = contract?.denomination ?? 4;
    const topSuit = cardSuit(top.card);

    // @A6_10: Avoid leading the sole remaining trump in the last 3 tricks if an equal side suit exists
    if (trump < 4 && topSuit === trump && remainingTricks >= 2 && remainingTricks <= 3) {
      const trumpsInOurSide = declCombined.filter((c) => cardSuit(c) === trump).length;
      if (trumpsInOurSide === 1) {
        const alt = tied.find((item) => cardSuit(item.card) !== trump);
        if (alt) return { card: alt.card, note: "Hold Last Trump" };
      }
    }

    // @A6_5: Defer initiating a broken finesse suit (AQ / AJ / KJ / QT) if an equal safe suit exists
    if (remainingTricks <= 6 && topSuit !== trump) {
      const trickHistory = state?.trickHistory;
      const playedCards = state?.playedCards;
      const hasPublicHistory = Array.isArray(playedCards) || (Array.isArray(trickHistory) && trickHistory.length > 0);
      const playedCounts = [0, 0, 0, 0];
      if (Array.isArray(playedCards)) {
        for (const c of playedCards) playedCounts[cardSuit(c)] += 1;
      } else if (Array.isArray(trickHistory)) {
        for (const th of trickHistory) {
          for (const pl of th.cards || []) playedCounts[cardSuit(pl.card)] += 1;
        }
      }
      const opp1Cards = currentHands[(declarer + 1) % 4] || [];
      const opp2Cards = currentHands[(declarer + 3) % 4] || [];
      const oppSuitCount = (s) => {
        if (hasPublicHistory) {
          const declInSuit = declCombined.filter((c) => cardSuit(c) === s).length;
          return Math.max(0, 13 - playedCounts[s] - declInSuit);
        }
        return (
          opp1Cards.filter((c) => cardSuit(c) === s).length +
          opp2Cards.filter((c) => cardSuit(c) === s).length
        );
      };
      if (isBrokenFinesseSuit(topSuit, declCombined, oppSuitCount(topSuit))) {
        const safeAlt = tied.find((item) => {
          const s = cardSuit(item.card);
          if (s === topSuit) return false;
          if (s === trump && remainingTricks <= 3) return false;
          return !isBrokenFinesseSuit(s, declCombined, oppSuitCount(s));
        });
        if (safeAlt) return { card: safeAlt.card, note: "Defer Finesse" };
      }
    }

    return { card: top.card, note: "" };
  }

  const api = {
    detectTwoWayFinessePatterns,
    buildFinesseCacheKey,
    neutralizeSpecialFinesseInWorld,
    hasNoEightCardMajorFitViolation,
    applyEndgameTieBreakers,
  };

  root.MicroBridgeFinesseCore = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
