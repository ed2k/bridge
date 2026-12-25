/* MicroBridge Web — Strategy, Carding Signals & IMP/MP Candidate Ranking
 * Pure-JS selective port of:
 *   - asm/asmStrat.pas          (opening-lead conventions, attitude/count/UDCA signals)
 *   - asm/asmMCloopNoThread.pas (FREQP/FTOP/FMAKE/FDOWN weighting, IMP vs MP, USEINFO safety check)
 *
 * Original source (MIT License):
 *   Copyright (C) 2026 Japan Contract Bridge League, Inc.
 *   https://github.com/ed2k/Micro-bridge/tree/main/vendor/MicroBridge_SourceCode/asm
 */

import { cardRank, cardSuit } from "./mb-core.js";
import { applyEndgameTieBreakers } from "./mb-finesse.js";

export const DEFAULT_CONVENTIONS = Object.freeze({
  leadAK: 0,          // 0 = K from AK, 1 = A from AK (opening lead)
  lenLeadNT: 0,       // 0 = 4th best, 1 = 3rd & lowest
  lenLeadTrump: 0,    // 0 = 4th best, 1 = 3rd & lowest
  countSignal: true,  // COUNTSG_
  udcaAttitude: false,// UPDWNA_
  udcaCount: false,   // UPDWNC_
  trustSignals: true, // TRSTSIGN_
  teamMode: 1,        // 1 = IMP, 0 = Matchpoints
});

function sortRanksDesc(cards) {
  return [...cards].sort((a, b) => cardRank(b) - cardRank(a));
}

function hasRank(cards, rank) {
  return cards.some((c) => cardRank(c) === rank);
}

/**
 * Port of asm_MCLOOP_NO_THREAD part-score X factor (lines 394-416).
 * Returns extra emphasis penalty when defending/playing non-doubled part-scores.
 */
export function computePartScoreFactor(contract) {
  if (!contract || contract.doubled) return 0;
  const { denomination, level } = contract;
  if (denomination <= 1) return level >= 5 ? 0 : 4; // Minor < 5
  if (denomination <= 3) return level >= 4 ? 0 : 4; // Major < 4
  return level >= 3 ? 0 : 2;                        // NT < 3
}

/**
 * Mirror asm_MCLOOP_NO_THREAD USEINFO_ safety check (lines 620-640):
 * when a single play dominates >= 15/16 of samples (for make/down or top rank),
 * return true indicating safety mode should relax aggressive bidding/signal assumptions.
 */
export function shouldRelaxInfoForSafety({ sampleCount, topCount, makeCount, downCount }) {
  if (!sampleCount || sampleCount < 4) return false;
  const threshold = Math.floor((sampleCount * 15) / 16);
  const dominantOutcome = makeCount >= threshold || downCount >= threshold;
  return dominantOutcome && topCount >= threshold;
}

/**
 * Select the conventional opening-lead card from a given suit holding
 * (following asmStrat.pas LEADAK_, LENLEADN_, LENLEADT_).
 *
 * @param {number[]} suitCards cards held in the chosen suit
 * @param {object} opts
 * @param {boolean} [opts.isTrumpContract=false]
 * @param {boolean} [opts.isTrumpSuit=false]
 * @param {object} [opts.conventions=DEFAULT_CONVENTIONS]
 * @returns {number | null}
 */
export function selectOpeningLeadCard(suitCards, {
  isTrumpContract = false,
  isTrumpSuit = false,
  conventions = DEFAULT_CONVENTIONS,
} = {}) {
  if (!suitCards || !suitCards.length) return null;
  if (suitCards.length === 1) return suitCards[0];

  const conv = { ...DEFAULT_CONVENTIONS, ...conventions };
  const sorted = sortRanksDesc(suitCards);
  const ranks = sorted.map(cardRank);
  const len = sorted.length;

  // AK combination: honor LEADAK_ convention (0 = King, 1 = Ace)
  if (ranks[0] === 14 && ranks[1] === 13) {
    return conv.leadAK === 1 ? sorted[0] : sorted[1];
  }
  // Top touching honors sequence (KQ, QJ, JT, T9)
  if (ranks[0] === 13 && ranks[1] === 12) return sorted[0];
  if (ranks[0] === 12 && ranks[1] === 11) return sorted[0];
  if (ranks[0] === 11 && ranks[1] === 10) return sorted[0];
  if (ranks[0] === 10 && ranks[1] === 9) return sorted[0];

  // Interior sequences: AJT, KJT, QJT9, KT9, QT9, JT9
  if (len >= 3) {
    if ((ranks[0] === 14 || ranks[0] === 13) && ranks[1] === 11 && ranks[2] === 10) {
      return sorted[1]; // Lead J from AJT/KJT
    }
    if ((ranks[0] === 13 || ranks[0] === 12) && ranks[1] === 10 && ranks[2] === 9) {
      return sorted[1]; // Lead T from KT9/QT9
    }
  }

  // Doubleton: top of doubleton
  if (len === 2) return sorted[0];

  // Length lead convention (4th best vs 3rd & lowest)
  const useThirdLow = isTrumpContract ? conv.lenLeadTrump === 1 : conv.lenLeadNT === 1;
  if (!isTrumpSuit && len >= 4) {
    if (useThirdLow) {
      // 3rd from 4 cards, lowest (5th) from 5+
      return len === 4 ? sorted[2] : sorted[sorted.length - 1];
    }
    return sorted[3]; // 4th best
  }

  // 3-card suit with no sequence: lowest (or top from three small in partner suit? low is safe default)
  if (len === 3) {
    if (ranks[0] <= 9) return sorted[1]; // MUD middle from 3 small
    return sorted[2];
  }

  // Long trump suit: lowest small card
  return sorted[sorted.length - 1];
}

/**
 * Choose a conventional defensive signal card among DDS-tied legal cards
 * in the led suit when unable to win the trick (attitude or count per asmStrat.pas).
 *
 * @param {number[]} tiedSuitCards DDS-tied cards in the led suit (same suit)
 * @param {object} params
 * @param {number[]} params.fullSuitHolding all cards defender holds in that suit
 * @param {boolean} params.partnerWinning true if partner currently wins the trick
 * @param {boolean} params.encourageAttitude true if defender wants this suit continued
 * @param {object} [params.conventions=DEFAULT_CONVENTIONS]
 * @returns {{ card: number, signalType: "attitude" | "count", meaning: string }}
 */
export function selectDefensiveSignal(tiedSuitCards, {
  fullSuitHolding,
  partnerWinning = false,
  encourageAttitude = false,
  conventions = DEFAULT_CONVENTIONS,
} = {}) {
  const conv = { ...DEFAULT_CONVENTIONS, ...conventions };
  const sorted = sortRanksDesc(tiedSuitCards);
  if (sorted.length <= 1) {
    return { card: sorted[0], signalType: "attitude", meaning: "forced" };
  }

  const high = sorted[0];
  const low = sorted[sorted.length - 1];

  // Attitude signal when partner is winning (or discarding first card in NT/trump)
  if (partnerWinning) {
    const pickHigh = conv.udcaAttitude ? !encourageAttitude : encourageAttitude;
    return {
      card: pickHigh ? high : low,
      signalType: "attitude",
      meaning: encourageAttitude
        ? (conv.udcaAttitude ? "UDCA encourage (low)" : "Encourage (high)")
        : (conv.udcaAttitude ? "UDCA discourage (high)" : "Discourage (low)"),
    };
  }

  // Count signal when following suit and declarer side is winning
  if (conv.countSignal) {
    const len = (fullSuitHolding || tiedSuitCards).length;
    const isEven = len % 2 === 0;
    const pickHigh = conv.udcaCount ? !isEven : isEven;
    return {
      card: pickHigh ? high : low,
      signalType: "count",
      meaning: isEven
        ? (conv.udcaCount ? "UDCA even (low)" : "Even count (high)")
        : (conv.udcaCount ? "UDCA odd (high)" : "Odd count (low)"),
    };
  }

  // Signal off: conserve higher spot card
  return { card: low, signalType: "attitude", meaning: "neutral (low)" };
}

/**
 * Infer basic partner attitude/count signals observed so far in trick history.
 * Respects TRSTSIGN_ (trustSignals = false returns empty map).
 */
export function inferPartnerSignals(trickHistory, seat, declarer, conventions = DEFAULT_CONVENTIONS) {
  const conv = { ...DEFAULT_CONVENTIONS, ...conventions };
  const signals = {};
  if (!conv.trustSignals || declarer == null || seat % 2 === declarer % 2) return signals;

  const partner = (seat + 2) % 4;
  for (const t of trickHistory || []) {
    const cards = t.cards || [];
    if (cards.length < 2) continue;
    const lead = cards[0];
    const ledSuit = cardSuit(lead.card);
    const partnerPlay = cards.find((pl) => pl.seat === partner);
    if (!partnerPlay || partnerPlay.seat === lead.seat) continue;
    if (cardSuit(partnerPlay.card) !== ledSuit) continue;
    const r = cardRank(partnerPlay.card);
    // Only record unambiguous spot signals (2..9)
    if (r >= 10) continue;

    if (lead.seat === seat) {
      // Attitude signal to our lead
      const isHigh = r >= 6;
      const enc = conv.udcaAttitude ? !isHigh : isHigh;
      if (!signals[ledSuit]) {
        signals[ledSuit] = {
          type: "attitude",
          value: enc ? "encourage" : "discourage",
          card: partnerPlay.card,
        };
      }
    } else if (!signals[ledSuit]) {
      // Count signal on declarer's lead
      const isHigh = r >= 6;
      const even = conv.udcaCount ? !isHigh : isHigh;
      signals[ledSuit] = {
        type: "count",
        value: even ? "even" : "odd",
        card: partnerPlay.card,
      };
    }
  }
  return signals;
}

/**
 * Re-rank play candidates from HybridWorkerCore using MicroBridge's
 * asmMCloopNoThread.pas IMP/MP weighting + asmStrat.pas opening-lead
 * and defensive signaling tie-breakers (strictly within DDS-close ties).
 *
 * @param {object[]} candidates ranked candidate list from HybridWorkerCore
 * @param {object} state current game state
 * @param {object} [conventions=DEFAULT_CONVENTIONS]
 * @returns {{
 *   selected: number,
 *   candidates: object[],
 *   strategyNote: string,
 *   signals: object,
 * }}
 */
export function rankCandidatesMicroBridge(candidates, state, conventions = DEFAULT_CONVENTIONS) {
  if (!Array.isArray(candidates) || !candidates.length) {
    return { selected: null, candidates: [], strategyNote: "", signals: {} };
  }
  const conv = { ...DEFAULT_CONVENTIONS, ...conventions };
  const isImp = conv.teamMode === 1;
  const seat = state.seat;
  const declarer = state.declarer;
  const contract = state.contract;
  const trick = state.trick || [];
  const trickHistory = state.trickHistory || [];
  const hand = state.currentHands?.[seat] || [];
  const isDefender = declarer != null && (seat % 2 !== declarer % 2);
  const isOpeningLead = isDefender && trickHistory.length === 0 && trick.length === 0;
  const signals = inferPartnerSignals(trickHistory, seat, declarer, conv);
  const partScoreX = computePartScoreFactor(contract);

  // Determine baseline values for normalization
  const baseScores = candidates.map((c) => Number(c.combinedScore ?? c.searchScore ?? c.score ?? 0));
  const bestBase = Math.max(...baseScores);
  const trickVals = candidates.map((c) => Number(c.actorTricks ?? c.expectedTricks ?? NaN)).filter(Number.isFinite);
  const maxTricks = trickVals.length ? Math.max(...trickVals) : null;
  const minTricks = trickVals.length ? Math.min(...trickVals) : null;

  const targetTricks = contract ? contract.level + 6 : 7;

  // asmMCloopNoThread.pas-inspired FREQP weight: top=4, 2nd=3, 3rd=2, others=1
  const enriched = candidates.map((c, idx) => {
    const base = baseScores[idx];
    const freqBonus = idx === 0 ? 4 : idx === 1 ? 3 : idx === 2 ? 2 : 1;
    const tr = Number.isFinite(Number(c.actorTricks)) ? Number(c.actorTricks) : null;
    const imp = Number.isFinite(Number(c.expectedImp)) ? Number(c.expectedImp) : null;
    let mbScore = base;

    if (isImp) {
      // IMP mode: emphasize expected IMP gain & contract make/set threshold
      if (imp != null) {
        mbScore += Math.tanh(imp / 3.5) * 0.06;
      }
      if (tr != null && partScoreX === 0 && Math.abs(tr - targetTricks) <= 1.2) {
        // Non-partscore game/slam/doubled: small extra cushion for reaching target
        mbScore += tr >= targetTricks ? 0.015 : 0;
      }
    } else if (maxTricks != null && minTricks != null && maxTricks > minTricks) {
      // Matchpoint mode: every overtrick matters equally
      const trickNorm = (tr - minTricks) / (maxTricks - minTricks);
      mbScore = base * 0.72 + trickNorm * 0.28;
    }

    // Small FREQP stabilization bonus on near-ties
    mbScore += freqBonus * 0.0005;

    return { ...c, mbScore, mbFreqWeight: freqBonus };
  });

  enriched.sort((a, b) => b.mbScore - a.mbScore);

  let selected = enriched[0].card;
  let strategyNote = isImp ? "IMP" : "MP";

  // Layer 1: Opening-lead convention strictly within the top-ranked suit & DDS-close ties
  if (isOpeningLead) {
    const best = enriched[0];
    const bestSuit = cardSuit(best.card);
    const suitTied = enriched.filter(
      (c) => cardSuit(c.card) === bestSuit && (best.mbScore - c.mbScore) <= 0.035,
    );
    if (suitTied.length >= 2) {
      const fullSuit = hand.filter((c) => cardSuit(c) === bestSuit);
      const convCard = selectOpeningLeadCard(fullSuit, {
        isTrumpContract: contract?.denomination < 4,
        isTrumpSuit: contract?.denomination === bestSuit,
        conventions: conv,
      });
      if (convCard != null && suitTied.some((c) => c.card === convCard)) {
        selected = convCard;
        const isAK = hasRank(fullSuit, 14) && hasRank(fullSuit, 13);
        strategyNote += isAK
          ? (conv.leadAK === 1 ? " · A from AK" : " · K from AK")
          : ((contract?.denomination < 4 ? conv.lenLeadTrump : conv.lenLeadNT) === 1 ? " · 3rd/Low" : " · 4th Best");
      }
    }
  }

  // Layer 2: Defensive carding signal strictly within DDS-tied spot cards (same suit, following suit)
  if (isDefender && trick.length > 0) {
    const ledSuit = cardSuit(trick[0].card);
    const best = enriched[0];
    if (cardSuit(best.card) === ledSuit) {
      const partner = (seat + 2) % 4;
      const partnerPlayed = trick.find((pl) => pl.seat === partner);
      const highestInTrick = trick.reduce((a, b) => (cardRank(b.card) > cardRank(a.card) ? b : a), trick[0]);
      const partnerWinning = Boolean(
        partnerPlayed && highestInTrick.seat === partner && cardSuit(highestInTrick.card) === ledSuit,
      );
      const spotTied = enriched.filter(
        (c) =>
          cardSuit(c.card) === ledSuit
          && cardRank(c.card) <= 9
          && (bestBase - Number(c.combinedScore ?? c.searchScore ?? c.score ?? 0)) <= 0.015,
      );
      if (spotTied.length >= 2 && cardRank(best.card) <= 9) {
        const fullSuit = hand.filter((c) => cardSuit(c) === ledSuit);
        const encourage = fullSuit.length >= 3 && fullSuit.some((c) => cardRank(c) >= 12);
        const sig = selectDefensiveSignal(spotTied.map((c) => c.card), {
          fullSuitHolding: fullSuit,
          partnerWinning,
          encourageAttitude: encourage,
          conventions: conv,
        });
        selected = sig.card;
        strategyNote += ` · ${sig.meaning}`;
      }
    }
  }

  // Layer 3: asmStrat @A6_5 (defer finesse) & @A6_10 (hold last trump) strictly on declarer-lead DDS ties
  if (!isDefender && trick.length === 0) {
    const endgamePick = applyEndgameTieBreakers(enriched, state);
    if (endgamePick.note && endgamePick.card != null) {
      selected = endgamePick.card;
      strategyNote += ` · ${endgamePick.note}`;
    }
  }

  return { selected, candidates: enriched, strategyNote, signals };
}
