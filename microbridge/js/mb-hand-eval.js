/* MicroBridge Hand Evaluation Engine
 * Direct port of MicroBridge's evaluation rules (Document/HandEvaluation.txt,
 * asm/asmClhdp.pas, asm/asmPlytrk.pas, asm/asmSheval.pas, asm/asmHeval.pas).
 */

import { cardSuit, cardRank } from "./mb-core.js";

// Build MicroBridge 13-bit mask per suit where bit 0 = A, bit 1 = K, ..., bit 12 = 2
export function suitMasksFromCards(cards) {
  const masks = [0, 0, 0, 0];
  for (const c of cards) {
    const s = cardSuit(c);
    const r = cardRank(c); // 2..14
    masks[s] |= 1 << (14 - r); // A(14)->bit 0, K(13)->bit 1, ..., 2(2)->bit 12
  }
  return masks;
}

// Compute suit strength code (0..6+) matching MicroBridge's STRG table:
//   0: no honors / weak
//   1: Jxx or Qx (1 honor weak)
//   2: Kxx, QJx, Q10x, J10x
//   3: Axx, KJx, KQx, QJ10, etc.
//   4: AQ+, KQJ, KJT9, QJT9, AJx
//   5: AKQ, AKJ, AQJ, solid 5+
//   6: AKQJ solid
function computeSuitStrength(mask, len) {
  const A = (mask & 1) !== 0;
  const K = (mask & 2) !== 0;
  const Q = (mask & 4) !== 0;
  const J = (mask & 8) !== 0;
  const T = (mask & 16) !== 0;
  const N9 = (mask & 32) !== 0;

  if (len === 0) return 0;
  const hcp = (A ? 4 : 0) + (K ? 3 : 0) + (Q ? 2 : 0) + (J ? 1 : 0);
  const top3 = (A ? 1 : 0) + (K ? 1 : 0) + (Q ? 1 : 0);
  const top5 = top3 + (J ? 1 : 0) + (T ? 1 : 0);

  if (top3 === 3 && J) return 6;
  if (top3 === 3 || (A && K && J) || (A && Q && J)) return 5;
  if ((A && K) || (A && Q) || (K && Q && (J || T)) || (A && J && T)) return 4;
  if ((K && J && T && N9) || (Q && J && T && N9)) return 4;
  if (top5 >= 3 && (A || K || Q)) return 4;
  if ((A && (J || T)) || (K && Q) || (K && J) || (Q && J && T)) return 3;
  if (A || (K && T) || (Q && J) || (Q && T && N9)) return 3;
  if (K || (Q && T) || (J && T)) return 2;
  if (Q || (J && N9) || (len >= 5 && J)) return 1;
  return hcp > 0 ? 1 : 0;
}

// Compute 2 * PlayingTricks for a single suit (integer half-tricks, matching asmPlytrk.pas)
function suitPlayingTricks2(mask, len) {
  if (len === 0) return 0;
  const A = (mask & 1) !== 0;
  const K = (mask & 2) !== 0;
  const Q = (mask & 4) !== 0;
  const J = (mask & 8) !== 0;
  const T = (mask & 16) !== 0;

  let pt2 = 0; // in half-tricks
  if (len === 1) {
    if (A) pt2 = 2;
  } else if (len === 2) {
    if (A && K) pt2 = 4;
    else if (A && Q) pt2 = 3;
    else if (A) pt2 = 2;
    else if (K && Q) pt2 = 2;
    else if (K) pt2 = 1;
  } else {
    // 3+ card suit
    if (A && K && Q) pt2 = 6;
    else if (A && K && J) pt2 = 5;
    else if (A && Q && J) pt2 = 5;
    else if (A && K) pt2 = 4;
    else if (A && Q && T) pt2 = 4;
    else if (A && Q) pt2 = 3;
    else if (K && Q && J) pt2 = 4;
    else if (K && Q && T) pt2 = 3;
    else if (K && Q) pt2 = 2;
    else if (A && J) pt2 = 3;
    else if (A) pt2 = 2;
    else if (K && J && T) pt2 = 3;
    else if (K && J) pt2 = 2;
    else if (K) pt2 = 1;
    else if (Q && J && T) pt2 = 2;
    else if (Q && J) pt2 = 1;
    // Extra length tricks beyond top 3
    if (len >= 4) pt2 += (len - 3) * 2;
  }
  return Math.min(pt2, len * 2);
}

export function evaluateMicroBridgeHand(cards) {
  const masks = suitMasksFromCards(cards);
  const len = [0, 0, 0, 0];
  const ace = [0, 0, 0, 0];
  const king = [0, 0, 0, 0];
  const queen = [0, 0, 0, 0];
  const strg = [0, 0, 0, 0];

  let rawHcp = 0;
  let hcp = 0;
  let dp = 0;
  let spotSum = 0;
  let aceSum = 0;
  let plyTrk2 = 0;
  let weakDblCount = 0;
  let controls = 0;
  let nAce = 0;
  let nKing = 0;

  for (let s = 0; s < 4; s += 1) {
    const m = masks[s];
    let cnt = 0;
    for (let b = 0; b < 13; b += 1) {
      if (m & (1 << b)) cnt += 1;
    }
    len[s] = cnt;

    const A = (m & 1) ? 1 : 0;
    const K = (m & 2) ? 1 : 0;
    const Q = (m & 4) ? 1 : 0;
    const J = (m & 8) ? 1 : 0;
    const T = (m & 16) ? 1 : 0;
    const N9 = (m & 32) ? 1 : 0;

    ace[s] = A;
    king[s] = K;
    queen[s] = Q;
    nAce += A;
    nKing += K;
    controls += A * 2 + (K && cnt > 1 ? 1 : 0);

    const suitRawHcp = A * 4 + K * 3 + Q * 2 + J;
    rawHcp += suitRawHcp;
    hcp += suitRawHcp;

    // Singleton honor penalty (-1 for singleton K/Q/J) and 0.5 spot adjustment
    if (cnt === 1 && (K || Q || J)) {
      hcp -= 1;
      spotSum += 0.5;
    }
    // 10 & 9 fractional spot weights (HandEvaluation.txt)
    if (T) {
      if (cnt === 2) spotSum += 0.2;
      else if (cnt >= 3) spotSum += 0.3;
    }
    if (N9 && cnt >= 3) {
      spotSum += 0.1;
    }

    // Distributional points (5/3/1 minus 1 total)
    if (cnt === 0) dp += 5;
    else if (cnt === 1) dp += 3;
    else if (cnt === 2) dp += 1;

    // Weak doubleton Qx or Jx penalty
    if (cnt === 2 && !A && !K && (Q || J)) weakDblCount += 1;

    // Ace point sum (ignoring singletons)
    if (cnt >= 2) {
      aceSum += A * 0.5 - Q * 0.25 - J * 0.25;
    } else if (cnt === 1 && A) {
      aceSum += 0.5;
    }

    strg[s] = computeSuitStrength(m, cnt);
    plyTrk2 += suitPlayingTricks2(m, cnt);
  }

  // Spot-card +1 HCP adjustment
  let hcpPlus = 0;
  if (spotSum >= 1.0 - 1e-9) {
    hcp += 1;
  } else if (spotSum >= 0.5 - 1e-9) {
    hcpPlus = 1;
  }

  dp = Math.max(0, dp - 1);
  const is4333 = len.slice().sort((a, b) => b - a).join("") === "4333" ? 1 : 0;

  // Long-suit point adjustment LP = (2*PT - 3*HCP/4 - a) / 2
  let maxLen = 0;
  let maxSuit = 0;
  for (let s = 0; s < 4; s += 1) {
    if (len[s] > maxLen) { maxLen = len[s]; maxSuit = s; }
  }
  let a = 0;
  if (maxLen >= 6 && strg[maxSuit] >= 5) a = 0;
  else if (maxLen >= 6 && strg[maxSuit] >= 3) a = 1;
  else if (maxLen >= 6 || (maxLen === 5 && strg[maxSuit] <= 2)) a = 2;

  const lpNum = plyTrk2 - 0.75 * hcp - a;
  let lp = Math.max(0, Math.floor(lpNum / 2));
  // Cap LP to avoid wild inflation on semi-balanced hands
  if (maxLen < 5) lp = 0;
  else if (lp > 3) lp = 3;

  const lpPlus = (lp === 0 && (plyTrk2 + 0.5 - 0.75 * hcp - a) / 2 >= 1.0) ? 1 : 0;

  // Ace points AP (only when DP > 0 and LP == 0)
  const ap = (dp > 0 && lp === 0 && aceSum >= 1.0 - 1e-9) ? 1 : 0;
  const b = weakDblCount >= 2 ? 1 : 0;

  const tp = Math.max(0, hcp + dp + ap - b);

  // Balanced shape check (4333, 4432, 5332)
  const sorted = [...len].sort((a2, b2) => b2 - a2);
  const balanced = sorted[3] >= 2 && sorted[2] >= 3 && sorted[0] <= 5 && (sorted[0] + sorted[1] <= 8);

  return {
    masks,
    len,
    ace,
    king,
    queen,
    strg,
    rawHcp,
    hcp,
    hcpPlus,
    dp,
    lp,
    lpPlus,
    ap,
    tp,
    plyTrk2,
    controls,
    nAce,
    nKing,
    is4333,
    balanced,
    shapeStr: `${len[3]}-${len[2]}-${len[1]}-${len[0]}`,
    goodHand: Boolean(hcpPlus || lpPlus),
  };
}
