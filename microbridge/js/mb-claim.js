/* MicroBridge Web — Claim/Concede & Suit Winner-Loser Engine
 * Pure-JS port of:
 *   - asm/asmNtwlcl.pas (winner/loser run-length analysis per suit)
 *   - asm/asmClaim.pas  (declarer claim & concede verification)
 *
 * Original source (MIT License):
 *   Copyright (C) 2026 Japan Contract Bridge League, Inc.
 *   https://github.com/ed2k/Micro-bridge/tree/main/vendor/MicroBridge_SourceCode/asm
 */

import { cardRank, cardSuit } from "./mb-core.js";

/**
 * Build a compressed active-card bit vector for one suit, ordered from highest
 * rank (bit 0) to lowest rank (bit total-1), matching asm_NTWLCL's input format.
 * Bit value 1 = declarer side holds the card; 0 = defender side holds it.
 */
function buildCompressedSuitRuns(declMask, oppMask) {
  let total = 0;
  let combinedBits = 0;
  for (let bit = 0; bit < 13; bit += 1) {
    const m = 1 << bit;
    const dHas = (declMask & m) !== 0;
    const oHas = (oppMask & m) !== 0;
    if (!dHas && !oHas) continue;
    if (dHas) combinedBits |= 1 << total;
    total += 1;
  }
  return { total, combinedBits };
}

/**
 * Compute alternating winner/loser run lengths for one suit (port of asm_NTWLCL).
 *
 * @param {number} declMask 13-bit mask (bit 0 = A, bit 12 = 2) for declarer+dummy
 * @param {number} oppMask  13-bit mask (bit 0 = A, bit 12 = 2) for defenders
 * @returns {{
 *   ntw: number[],
 *   ntl: number[],
 *   ntwStart: number[],
 *   ntlStart: number[],
 *   total: number,
 *   startsWithWinner: boolean,
 * }}
 */
export function computeSuitWinnerLoserRuns(declMask, oppMask) {
  const { total, combinedBits } = buildCompressedSuitRuns(declMask, oppMask);
  const ntw = [0, 0, 0];
  const ntl = [0, 0, 0];
  const ntwStart = [0, 0, 0];
  const ntlStart = [0, 0, 0];

  if (total === 0) {
    return { ntw, ntl, ntwStart, ntlStart, total: 0, startsWithWinner: false };
  }

  let pos = 0;
  const startsWithWinner = (combinedBits & 1) !== 0;
  let isWinner = startsWithWinner;
  // Exact asm_NTWLCL indexing:
  //   startsWithWinner === true  -> ntw[0] = top winners, ntl[0] = 0, ntl[1] = first loser run
  //   startsWithWinner === false -> ntw[0] = 0, ntl[0] = top losers, ntw[1] = first winner run
  let wIdx = startsWithWinner ? 0 : 1;
  let lIdx = startsWithWinner ? 1 : 0;

  while (pos < total && (wIdx < 3 || lIdx < 3)) {
    let runLen = 0;
    const startPos = pos;
    while (pos < total && (((combinedBits >>> pos) & 1) === 1) === isWinner) {
      runLen += 1;
      pos += 1;
    }
    if (isWinner) {
      if (wIdx < 3) {
        ntw[wIdx] = runLen;
        ntwStart[wIdx] = startPos;
        wIdx += 1;
      }
    } else if (lIdx < 3) {
      ntl[lIdx] = runLen;
      ntlStart[lIdx] = startPos;
      lIdx += 1;
    }
    isWinner = !isWinner;
  }

  return { ntw, ntl, ntwStart, ntlStart, total, startsWithWinner };
}

/**
 * Convenience wrapper building 13-bit suit masks (bit 0 = A, bit 12 = 2)
 * directly from card arrays (card = suit * 13 + (rank - 2)).
 */
export function suitMasksForHand(cards) {
  const masks = [0, 0, 0, 0];
  for (const c of cards || []) {
    const s = cardSuit(c);
    const r = cardRank(c);
    masks[s] |= 1 << (14 - r);
  }
  return masks;
}

/**
 * Check whether the declarer side has a guaranteed claim (win all remaining
 * tricks) or concede (lose all remaining tricks) at the start of a trick.
 * Direct JS port of asm/asmClaim.pas.
 *
 * Note: Returns flag 0 if mid-trick, not declarer side's lead, or no claim/concede
 * is provable from the static suit run analysis.
 *
 * @param {object} params
 * @param {number[][]} params.currentHands 4 arrays of remaining cards
 * @param {number} params.declarer declarer seat (0..3)
 * @param {{ denomination: number, level: number }} params.contract
 * @param {number} params.leader seat on lead to the current trick (0..3)
 * @param {number} [params.trickLength=0] cards already played to current trick
 * @returns {{
 *   flag: 0 | 1 | 2,
 *   type: "none" | "claim" | "concede",
 *   winners: number,
 *   losers: number,
 *   remainingTricks: number,
 *   reason: string,
 * }}
 */
export function evaluateClaimOrConcede({
  currentHands,
  declarer,
  contract,
  leader,
  trickLength = 0,
}) {
  const remainingTricks = Math.max(
    0,
    ...(currentHands || []).map((h) => (h ? h.length : 0)),
  );
  const none = {
    flag: 0,
    type: "none",
    winners: 0,
    losers: 0,
    remainingTricks,
    reason: "",
  };

  if (!contract || declarer == null || leader == null || remainingTricks === 0) {
    return none;
  }
  // asm_CLAIM runs at trick start when declarer side is on lead
  if (trickLength !== 0 || (leader % 2) !== (declarer % 2)) {
    return none;
  }

  const dummy = (declarer + 2) % 4;
  const opp1 = (declarer + 1) % 4;
  const opp2 = (declarer + 3) % 4;
  const trump = contract.denomination; // 0..3 = suit, 4 = NT

  const masks = [0, 1, 2, 3].map((s) => suitMasksForHand(currentHands[s]));
  const counts = [0, 1, 2, 3].map((s) => {
    const out = [0, 0, 0, 0];
    for (const c of currentHands[s] || []) out[cardSuit(c)] += 1;
    return out;
  });

  // --- Check CLAIM (flag = 1): all remaining tricks won by declarer side ---
  let claimPossible = true;
  let totalClaimWinners = 0;
  let hasUncoveredLow = false;

  for (let suit = 3; suit >= 0; suit -= 1) {
    const dLen = counts[declarer][suit];
    const mLen = counts[dummy][suit];
    const declMax = Math.max(dLen, mLen);
    const declMin = Math.min(dLen, mLen);
    const oppSum = counts[opp1][suit] + counts[opp2][suit];

    const declMask = masks[declarer][suit] | masks[dummy][suit];
    const oppMask = masks[opp1][suit] | masks[opp2][suit];

    const { ntw } = computeSuitWinnerLoserRuns(declMask, oppMask);

    if (suit === trump && oppSum > 0) {
      claimPossible = false;
      break;
    }

    const ntw0 = ntw[0] >= oppSum ? declMax : Math.min(ntw[0], declMax);
    totalClaimWinners += ntw0;
    if (declMin > ntw0) {
      hasUncoveredLow = true;
    }
  }

  if (claimPossible && !hasUncoveredLow && totalClaimWinners >= remainingTricks) {
    return {
      flag: 1,
      type: "claim",
      winners: Math.min(totalClaimWinners, remainingTricks),
      losers: 0,
      remainingTricks,
      reason: trump < 4
        ? "Opponents are out of trump and declarer side holds all top winners."
        : "Declarer side holds guaranteed top winners for all remaining tricks.",
    };
  }

  // --- Check CONCEDE (flag = 2): all remaining tricks lost by declarer side ---
  let concedePossible = true;
  let totalConcedeLosers = 0;

  for (let suit = 3; suit >= 0; suit -= 1) {
    const dLen = counts[declarer][suit];
    const mLen = counts[dummy][suit];
    const declSum = dLen + mLen;
    const o1Len = counts[opp1][suit];
    const o2Len = counts[opp2][suit];
    const oppMax = Math.max(o1Len, o2Len);
    const oppSum = o1Len + o2Len;

    const declMask = masks[declarer][suit] | masks[dummy][suit];
    const oppMask = masks[opp1][suit] | masks[opp2][suit];

    const { ntw, ntl } = computeSuitWinnerLoserRuns(declMask, oppMask);

    if (suit === trump && declSum > 0) {
      concedePossible = false;
      break;
    }
    // asmClaim.pas @B3_3: if declarer holds a top winner and opponents hold cards, cannot concede
    if (ntw[0] > 0 && oppMax > 0) {
      concedePossible = false;
      break;
    }
    // asmClaim.pas @B3_3B: if declarer has a second-run winner after a single top loser
    if (ntw[1] > 0 && ntl[0] === 1 && oppSum > 1) {
      concedePossible = false;
      break;
    }

    const ntl0 = ntl[0] >= declSum ? oppMax : Math.min(ntl[0], oppMax);
    totalConcedeLosers += ntl0;
  }

  if (concedePossible && totalConcedeLosers >= remainingTricks) {
    return {
      flag: 2,
      type: "concede",
      winners: 0,
      losers: totalConcedeLosers,
      remainingTricks,
      reason: "Defenders control all remaining tricks with no declarer top winners.",
    };
  }

  return none;
}
