import {
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  NT,
  SUIT_ORDER_DESC,
  cardSuit,
  cardRank,
} from "./bridge-core.js";

/**
 * Default Total Points (TP) adjustment settings ported from LeadCaptain's AdjUnit.pas.
 * Numeric weights:
 *  - dummy3: [void, singleton, doubleton] when dummy has 3 trumps
 *  - dummy4: [void, singleton, doubleton] when dummy has 4+ trumps
 *  - declShort: [void, singleton, doubleton] for declarer short suits
 *  - stiffHonor: { A, K, Q, J } adjustments for singleton honors
 *  - dblHonor: { AK, AQ, AJ, KQ, KJ, QJ, Ax, Kx, Qx, Jx } adjustments for doubleton honors
 * Flags:
 *  - useHcp, useLongNt, useLongSuit, useShortSuit, useHonorNt, useHonorSuit, useOther
 *  - other: noAces, fourAces, fourTens, acesPlusTens4, shape4333, top5In4, bergenAdjust3
 */
export function defaultTpAdjustments() {
  return {
    // 7 TP components (default: HCP, LP-NT, LP-Suit=off, SSP, HA-NT, HA-Suit, Other)
    useHcp: true,
    useLongNt: true,
    useLongSuit: false,
    useShortSuit: true,
    useHonorNt: true,
    useHonorSuit: true,
    useOther: true,

    // Short suit points (void, singleton, doubleton)
    dummy3: [3, 2, 1],
    dummy4: [5, 3, 1],
    declShort: [4, 2, 0],

    // Singleton honor adjustments (Adjr[6..9]: A, K, Q, J -> default -1,-1,-1,-1)
    stiffHonor: { A: -1, K: -1, Q: -1, J: -1 },

    // Doubleton honor adjustments (Adjr[10..19]: AK, AQ, AJ, KQ, KJ, QJ, Ax, Kx, Qx, Jx)
    dblHonor: {
      AK: 0,
      AQ: 0,
      AJ: -1,
      KQ: -1,
      KJ: -1,
      QJ: -1,
      Ax: 0,
      Kx: 0,
      Qx: -1,
      Jx: -1,
    },

    // Other adjustments (Adjr[23..30])
    other: {
      noAces: false,        // -1 if 0 aces
      fourAces: false,      // +1 if 4 aces
      fourTens: false,      // +1 if 4 tens
      acesPlusTens4: false, // +1 if Aces + Tens >= 4
      shape4333: false,     // -1 if 4333
      top5In4: false,       // +1 for each 4+ suit with 3+ of AKQJT
      bergenAdjust3: false, // +1 if (A+T)-(Q+J) > 2, -1 if < -2
    },
  };
}

export function cloneTpAdjustments(adj) {
  const base = defaultTpAdjustments();
  if (!adj) return base;
  return {
    ...base,
    ...adj,
    dummy3: Array.isArray(adj.dummy3) ? [...adj.dummy3] : [...base.dummy3],
    dummy4: Array.isArray(adj.dummy4) ? [...adj.dummy4] : [...base.dummy4],
    declShort: Array.isArray(adj.declShort) ? [...adj.declShort] : [...base.declShort],
    stiffHonor: { ...base.stiffHonor, ...(adj.stiffHonor || {}) },
    dblHonor: { ...base.dblHonor, ...(adj.dblHonor || {}) },
    other: { ...base.other, ...(adj.other || {}) },
  };
}

/**
 * Compute detailed LeadCaptain hand statistics for a 13-card (or partial) hand.
 * @param {number[]} cards - array of card IDs (0..51)
 * @param {object} opts
 * @param {number} [opts.trump=NT] - 0..3 suit or 4=NT
 * @param {boolean} [opts.dummyPt=false] - true for Dummy Points, false for Declarer Points
 * @param {object} [opts.adjustments] - TP adjustment config
 */
export function computeLcHandStats(cards, { trump = NT, dummyPt = false, adjustments = null } = {}) {
  const adj = adjustments || defaultTpAdjustments();
  const suits = [[], [], [], []];
  for (const c of cards || []) {
    const s = cardSuit(c);
    if (s >= 0 && s < 4) suits[s].push(cardRank(c));
  }
  for (let s = 0; s < 4; s += 1) {
    suits[s].sort((a, b) => b - a);
  }

  let hcp = 0;
  let aces = 0;
  let kings = 0;
  let queens = 0;
  let jacks = 0;
  let tens = 0;
  let ltc = 0;
  let longPts = 0;
  let quickTricks = 0;
  let krRaw = 0;
  const suitHcp = [0, 0, 0, 0];
  const suitLen = [0, 0, 0, 0];
  const suitLtc = [0, 0, 0, 0];
  const suitTop3 = [0, 0, 0, 0];
  const suitTop5 = [0, 0, 0, 0];

  for (let s = 0; s < 4; s += 1) {
    const ranks = suits[s];
    const len = ranks.length;
    suitLen[s] = len;
    const has = (r) => ranks.includes(r);
    const hasA = has(14);
    const hasK = has(13);
    const hasQ = has(12);
    const hasJ = has(11);
    const hasT = has(10);

    let shcp = 0;
    for (const r of ranks) {
      if (r === 14) { shcp += 4; aces += 1; krRaw += 3.0; }
      else if (r === 13) { shcp += 3; kings += 1; krRaw += 2.0; }
      else if (r === 12) { shcp += 2; queens += 1; krRaw += 1.0; }
      else if (r === 11) { shcp += 1; jacks += 1; krRaw += 0.5; }
      else if (r === 10) { tens += 1; krRaw += 0.25; }
    }
    suitHcp[s] = shcp;
    hcp += shcp;

    suitTop3[s] = (hasA ? 1 : 0) + (hasK ? 1 : 0) + (hasQ ? 1 : 0);
    suitTop5[s] = suitTop3[s] + (hasJ ? 1 : 0) + (hasT ? 1 : 0);

    // Long points: 1 per card beyond 4 in a suit
    if (len >= 5) {
      longPts += len - 4;
      krRaw += (len - 4) * 1.0;
    }

    // Quick Tricks
    if (hasA && hasK) quickTricks += 2;
    else if (hasA && hasQ) quickTricks += 1.5;
    else if (hasA) quickTricks += 1;
    else if (hasK && hasQ) quickTricks += 1;
    else if (hasK && len >= 2) quickTricks += 0.5;

    // Losing Trick Count (per suit)
    let sltc = 0;
    if (len === 1) {
      if (!hasA) sltc = 1;
    } else if (len === 2) {
      if (!hasA) sltc += 1;
      if (!hasK) sltc += 1;
    } else if (len >= 3) {
      if (!hasA) sltc += 1;
      if (!hasK) sltc += 1;
      if (!hasQ) sltc += 1;
    }
    suitLtc[s] = sltc;
    ltc += sltc;

    // Kaplan-Rubens short honor & shortness adjustments
    if (len === 1 && (hasK || hasQ || hasJ)) krRaw -= 0.75;
    if (len === 2 && hasQ && !hasA && !hasK) krRaw -= 0.5;
    if (len === 0) krRaw += 2.0;
    else if (len === 1) krRaw += 1.0;
  }

  const controls = aces * 2 + kings;
  const sortedDesc = [...suitLen].sort((a, b) => b - a);
  const shapeNum = sortedDesc[0] * 1000 + sortedDesc[1] * 100 + sortedDesc[2] * 10 + sortedDesc[3];
  const zar = hcp + controls + (sortedDesc[0] + sortedDesc[1]) + (sortedDesc[0] - sortedDesc[3]);
  const kr = Number((krRaw * 1.33).toFixed(2));

  // Short Suit Points (in suit contracts with 3+ trumps)
  let shortPts = 0;
  if (trump !== NT && adj.useHcp && suitLen[trump] > 2) {
    for (let s = 0; s < 4; s += 1) {
      if (s === trump) continue;
      const len = suitLen[s];
      if (len < 3) {
        if (dummyPt) {
          shortPts += suitLen[trump] === 3 ? (adj.dummy3[len] || 0) : (adj.dummy4[len] || 0);
        } else {
          shortPts += adj.declShort[len] || 0;
        }
      }
    }
  }

  // Short Suit Honor Adjustments
  let honorAdjs = 0;
  const doHonorAdj = (trump === NT && adj.useHonorNt) || (trump !== NT && adj.useHonorSuit);
  if (doHonorAdj) {
    for (let s = 0; s < 4; s += 1) {
      if (s === trump) continue;
      const ranks = suits[s];
      const len = ranks.length;
      if (len === 1) {
        const top = ranks[0];
        if (top === 14) honorAdjs += adj.stiffHonor.A || 0;
        else if (top === 13) honorAdjs += adj.stiffHonor.K || 0;
        else if (top === 12) honorAdjs += adj.stiffHonor.Q || 0;
        else if (top === 11) honorAdjs += adj.stiffHonor.J || 0;
      } else if (len === 2) {
        const top = ranks[0];
        const sec = ranks[1];
        if (top === 14 && sec === 13) honorAdjs += adj.dblHonor.AK || 0;
        else if (top === 14 && sec === 12) honorAdjs += adj.dblHonor.AQ || 0;
        else if (top === 14 && sec === 11) honorAdjs += adj.dblHonor.AJ || 0;
        else if (top === 13 && sec === 12) honorAdjs += adj.dblHonor.KQ || 0;
        else if (top === 13 && sec === 11) honorAdjs += adj.dblHonor.KJ || 0;
        else if (top === 12 && sec === 11) honorAdjs += adj.dblHonor.QJ || 0;
        else if (sec < 11) {
          if (top === 14) honorAdjs += adj.dblHonor.Ax || 0;
          else if (top === 13) honorAdjs += adj.dblHonor.Kx || 0;
          else if (top === 12) honorAdjs += adj.dblHonor.Qx || 0;
          else if (top === 11) honorAdjs += adj.dblHonor.Jx || 0;
        }
      }
    }
  }

  // Other Adjustments
  let otherAdjs = 0;
  if (adj.useOther) {
    const o = adj.other;
    const keyScore = aces + tens - queens - jacks;
    if (o.noAces && aces === 0) otherAdjs -= 1;
    if (o.fourAces && aces === 4) otherAdjs += 1;
    if (o.fourTens && tens === 4) otherAdjs += 1;
    if (o.acesPlusTens4 && aces + tens >= 4) otherAdjs += 1;
    if (o.shape4333 && shapeNum === 4333) otherAdjs -= 1;
    if (o.top5In4) {
      for (let s = 0; s < 4; s += 1) {
        if (suitLen[s] >= 4 && suitTop5[s] >= 3) otherAdjs += 1;
      }
    }
    if (o.bergenAdjust3) {
      if (keyScore > 2) otherAdjs += 1;
      else if (keyScore < -2) otherAdjs -= 1;
    }
  }

  // Final Total Points (TP)
  let tp = adj.useHcp ? hcp : 0;
  if (trump === NT) {
    if (adj.useLongNt) tp += longPts;
    if (adj.useHonorNt) tp += honorAdjs;
  } else {
    if (adj.useLongSuit) tp += longPts;
    if (adj.useHonorSuit) tp += honorAdjs;
    if (adj.useShortSuit) tp += shortPts;
  }
  if (adj.useOther) tp += otherAdjs;

  // Cover Cards (for trump contract: Aces, Kings, plus Queens in 3+ card suits or trump suit)
  const keyCardsFor = (tr) => {
    if (tr === NT || tr < 0 || tr > 3) return aces;
    return aces + (suits[tr].includes(13) ? 1 : 0);
  };
  const hasTrumpQueen = (tr) => (tr >= 0 && tr <= 3 ? suits[tr].includes(12) : false);

  // Standard Cover Cards: A/K in any suit + Q in trump suit (or 3+ card suit with A/K)
  const coverCardsFor = (tr) => {
    let cc = 0;
    for (let s = 0; s < 4; s += 1) {
      const ranks = suits[s];
      const len = ranks.length;
      if (ranks.includes(14)) cc += 1;
      if (ranks.includes(13) && (s === tr || len >= 2)) cc += 1;
      if (ranks.includes(12) && s === tr) cc += 1;
      else if (ranks.includes(12) && len >= 3 && (ranks.includes(14) || ranks.includes(13))) cc += 0.5;
    }
    return Math.round(cc);
  };

  // Long Suit Game Try (LSGT) & Short Suit Game Try (SSGT) adjustments from LCMain.pas
  const lsgtFor = (trySuit) => {
    const len = suitLen[trySuit];
    let lsAdj = 0;
    if (len <= 3) {
      if (suitLtc[trySuit] <= 1.5) lsAdj = 1;
      else if (suitLtc[trySuit] <= 2.5) lsAdj = 0;
      else lsAdj = -1;
    } else if (len > 4) {
      lsAdj = 1;
    }
    return tp + lsAdj;
  };

  const ssgtFor = (trySuit) => {
    const hasA = suits[trySuit].includes(14) ? 1 : 0;
    const honorsAbove10 = (suits[trySuit].includes(14) ? 1 : 0)
      + (suits[trySuit].includes(13) ? 1 : 0)
      + (suits[trySuit].includes(12) ? 1 : 0)
      + (suits[trySuit].includes(11) ? 1 : 0);
    // LeadCaptain formula: (HaveAce - HonorsIn) + 1.0
    const ssAdj = (hasA - honorsAbove10) + 1;
    return tp + ssAdj;
  };

  return {
    suits,
    suitLen,
    suitHcp,
    suitLtc,
    suitTop3,
    suitTop5,
    hcp,
    aces,
    kings,
    queens,
    jacks,
    tens,
    controls,
    ltc,
    longPts,
    shortPts,
    honorAdjs,
    otherAdjs,
    tp: Number(tp.toFixed(2)),
    kr,
    zar,
    quickTricks,
    shapeNum,
    shapeStr: `${suitLen[SPADES]}-${suitLen[HEARTS]}-${suitLen[DIAMONDS]}-${suitLen[CLUBS]}`,
    rule20: hcp + sortedDesc[0] + sortedDesc[1] >= 20,
    rule22: hcp + sortedDesc[0] + sortedDesc[1] + Math.floor(quickTricks) >= 22,
    keyCardsFor,
    hasTrumpQueen,
    coverCardsFor,
    lsgtFor,
    ssgtFor,
  };
}

export function isBalancedHand(stats, {
  allow5422 = false,
  allowSingHonor = false,
  allow6Minor = false,
  allow5Major = false,
} = {}) {
  const { suitLen, suits, shapeNum } = stats;
  const minLen = Math.min(...suitLen);
  if (minLen === 0) return false;

  if (minLen === 1) {
    if (!allowSingHonor) return false;
    // Allow 4441 or 5331/4431? LeadCaptain checks 4441 or xx31 with singleton A/K/Q
    const isSingShape = shapeNum === 4441 || (shapeNum % 100 === 31);
    if (!isSingShape) return false;
    const singSuit = suitLen.findIndex((l) => l === 1);
    const top = suits[singSuit]?.[0] || 0;
    if (top < 12) return false; // must be A, K, or Q
  }

  if (shapeNum === 5422 && !allow5422) return false;

  const has6Minor = suitLen[CLUBS] >= 6 || suitLen[DIAMONDS] >= 6;
  if (has6Minor && !allow6Minor) return false;

  const has6Major = suitLen[HEARTS] >= 6 || suitLen[SPADES] >= 6;
  if (has6Major) return false;

  const has5Major = suitLen[HEARTS] === 5 || suitLen[SPADES] === 5;
  if (has5Major && !allow5Major) return false;

  return true;
}

export function suitOrderDesc() {
  return SUIT_ORDER_DESC;
}
