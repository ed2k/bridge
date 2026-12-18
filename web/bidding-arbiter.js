import { actionForBidId, bidIdForAction } from "./ben_features.js";
import { explainFallbackBid } from "./fallback-explanations.js";
import { cardRank, cardSuit } from "./game.js";

const ARTIFICIAL_NODE_RE = /(rkcb|gerber|stayman|jacoby|xfer|transfer|splinter|michaels|unusual|cue|5nt|blackwood|c2_|2c_)/i;

function basicHandStats(cards = []) {
  let hcp = 0;
  const shape = [0, 0, 0, 0];
  for (const card of cards) {
    const r = cardRank(card);
    if (r === 14) hcp += 4;
    else if (r === 13) hcp += 3;
    else if (r === 12) hcp += 2;
    else if (r === 11) hcp += 1;
    const s = cardSuit(card);
    if (s >= 0 && s < 4) shape[s] += 1;
  }
  return { hcp, shape };
}

function highestBidInAuction(auctionLog = []) {
  for (let i = auctionLog.length - 1; i >= 0; i -= 1) {
    if (auctionLog[i]?.type === "bid") return auctionLog[i];
  }
  return null;
}

/**
 * Decides whether a matched TDSL rule sits in a high-leverage judgment spot
 * where TDSL-constrained Hybrid DDS + BEN simulation should arbitrate among
 * strictly disclosure-safe candidates.
 *
 * Returns null for all routine/conventional bids (zero extra latency).
 */
export function planTdslHybridArbitration(tdslResult, context) {
  if (!tdslResult?.matched || !tdslResult.action) return null;
  if (tdslResult.action.alert) return null;
  if (ARTIFICIAL_NODE_RE.test(tdslResult.nodeName || "")) return null;

  const legalSet = new Set(context.legalBidIds || []);
  const anchorId = bidIdForAction(tdslResult.action);
  if (!legalSet.has(anchorId)) return null;

  const highest = highestBidInAuction(context.auctionLog);
  const oppHighest = Boolean(highest && highest.seat % 2 !== context.seat % 2);
  const tdslCandidates = (tdslResult.candidates || []).filter(
    (c) => c && !c.alert && legalSet.has(c.id),
  );

  const sideEverBid = (context.auctionLog || []).some(
    (call) => call?.type === "bid" && call.seat % 2 === context.seat % 2,
  );

  // Mode 1: High-level opponent competition (4+ level) — arbitrate anchor vs PASS vs X vs matched TDSL calls.
  if (oppHighest && highest.level >= 4) {
    const candidateMap = new Map();
    candidateMap.set(anchorId, { id: anchorId, tdslCandidate: tdslCandidates.find((c) => c.id === anchorId) || null, isAnchor: true });
    for (const cand of tdslCandidates) {
      if (!candidateMap.has(cand.id)) {
        candidateMap.set(cand.id, { id: cand.id, tdslCandidate: cand, isAnchor: false });
      }
    }
    if (legalSet.has(2) && !candidateMap.has(2)) {
      candidateMap.set(2, { id: 2, tdslCandidate: null, isAnchor: false });
    }
    if (legalSet.has(3) && !candidateMap.has(3)) {
      candidateMap.set(3, { id: 3, tdslCandidate: null, isAnchor: false });
    }
    if (candidateMap.size >= 2) {
      return {
        mode: "high_level_competitive",
        anchorId,
        highestBid: highest,
        candidateIds: [...candidateMap.keys()],
        candidateMap,
      };
    }
  }

  // Mode 2: Contested 3-level opponent bid after our side has entered the auction — arbitrate anchor vs PASS vs X vs matched TDSL calls.
  if (oppHighest && highest.level === 3 && sideEverBid) {
    const candidateMap = new Map();
    candidateMap.set(anchorId, { id: anchorId, tdslCandidate: tdslCandidates.find((c) => c.id === anchorId) || null, isAnchor: true });
    for (const cand of tdslCandidates) {
      if (!candidateMap.has(cand.id)) {
        candidateMap.set(cand.id, { id: cand.id, tdslCandidate: cand, isAnchor: false });
      }
    }
    if (legalSet.has(2) && !candidateMap.has(2)) {
      candidateMap.set(2, { id: 2, tdslCandidate: null, isAnchor: false });
    }
    if (legalSet.has(3) && !candidateMap.has(3)) {
      candidateMap.set(3, { id: 3, tdslCandidate: null, isAnchor: false });
    }
    if (candidateMap.size >= 2) {
      return {
        mode: "competitive_3_level",
        anchorId,
        highestBid: highest,
        candidateIds: [...candidateMap.keys()],
        candidateMap,
      };
    }
  }

  // Mode 3: Multiple non-artificial matched TDSL rules with close priority at terminal/game level (level >= 3).
  if (tdslCandidates.length >= 2) {
    const topPrio = tdslCandidates[0].priority ?? tdslCandidates[0].score ?? 0;
    const closeTds = tdslCandidates.filter(
      (c) => topPrio - (c.priority ?? c.score ?? 0) <= 12,
    );
    const hasHighLevel = Boolean(highest && highest.level >= 3)
      || closeTds.some((c) => c.action?.type === "bid" && c.action.level >= 3);
    if (closeTds.length >= 2 && hasHighLevel) {
      const candidateMap = new Map();
      for (const cand of closeTds) {
        candidateMap.set(cand.id, { id: cand.id, tdslCandidate: cand, isAnchor: cand.id === anchorId });
      }
      return {
        mode: "multi_rule_judgment",
        anchorId,
        highestBid: highest,
        candidateIds: [...candidateMap.keys()],
        candidateMap,
      };
    }
  }

  return null;
}

/**
 * Builds the restricted candidate list for Hybrid DDS evaluation, combining
 * BEN neural priors with a small floor so DDS evaluates every TDSL-safe option.
 */
export function buildArbitrationCandidates(plan, neuralRanked = []) {
  const neuralById = new Map();
  for (const item of neuralRanked || []) {
    if (item && Number.isInteger(item.id)) {
      neuralById.set(item.id, Number(item.score) || 0);
    }
  }
  return plan.candidateIds.map((id) => ({
    id,
    score: Math.max(0.02, neuralById.get(id) ?? 0.02),
  }));
}

/**
 * Evaluates the Hybrid DDS arbitration result against strict, IMP-calibrated
 * safety thresholds so TDSL is only overridden on clear high-confidence gains.
 */
export function selectArbitratedBid({ plan, tdslResult, searchResult, context }) {
  if (!plan || !searchResult?.candidates?.length) return null;
  const ddsSolves = searchResult.stats?.ddsSolves ?? 0;
  const isThreeLevelComp = plan.mode === "competitive_3_level";
  if (ddsSolves < (isThreeLevelComp ? 10 : 8)) return null;

  const anchorEntry = searchResult.candidates.find((c) => c.id === plan.anchorId);
  if (!anchorEntry) return null;

  const { hcp, shape } = basicHandStats(context.cards);
  const oppSuitLen = plan.highestBid && plan.highestBid.denomination < 4
    ? shape[plan.highestBid.denomination]
    : 0;

  let bestOverride = null;
  for (const cand of searchResult.candidates) {
    if (cand.id === plan.anchorId) continue;
    const gain = cand.pairwiseImpVsAnchor;
    if (!Number.isFinite(gain)) continue;

    const meta = plan.candidateMap.get(cand.id);
    let requiredGain = Infinity;
    let eligible = false;

    if (cand.id === 3) {
      // Switching TO a penalty double: require high set probability & clear IMP gain (stricter at 3-level).
      const goalProb = cand.goalProbability ?? 0;
      const neuralProb = cand.neuralProbability ?? 0;
      const hasDefensiveValues = isThreeLevelComp
        ? (hcp >= 10 || oppSuitLen >= 4)
        : (hcp >= 8 || oppSuitLen >= 4);
      const minGoal = isThreeLevelComp ? 0.74 : 0.72;
      const minGain = isThreeLevelComp ? 2.2 : 2.0;
      if (hasDefensiveValues && goalProb >= minGoal && (neuralProb >= 0.12 || gain >= (isThreeLevelComp ? 3.2 : 3.0))) {
        requiredGain = minGain;
        eligible = true;
      }
    } else if (plan.anchorId === 3 && cand.id === 2) {
      // Backing off from a risky TDSL penalty double to PASS.
      if ((anchorEntry.goalProbability ?? 1) < (isThreeLevelComp ? 0.60 : 0.62)) {
        requiredGain = 1.5;
        eligible = true;
      }
    } else if (meta?.tdslCandidate) {
      // Switching to another TDSL-matched rule (100% disclosure-safe by construction).
      const isGameOrSlam = meta.tdslCandidate.action?.type === "bid" && meta.tdslCandidate.action.level >= 4;
      requiredGain = isThreeLevelComp ? 1.6 : (isGameOrSlam ? 1.4 : 1.2);
      eligible = true;
    } else if (cand.id === 2) {
      // Backing off from a high-level competitive bid to PASS.
      requiredGain = isThreeLevelComp ? 1.6 : 1.8;
      eligible = true;
    }

    if (eligible && gain >= requiredGain) {
      if (!bestOverride || gain > bestOverride.gain) {
        bestOverride = { cand, gain, meta };
      }
    }
  }

  if (!bestOverride) return null;

  const { cand, gain, meta } = bestOverride;
  const deltaTag = `+${gain.toFixed(1)} IMP via DDS`;

  if (meta?.tdslCandidate?.action) {
    const tdslAct = meta.tdslCandidate.action;
    const action = {
      ...tdslAct,
      explanation: tdslAct.explanation
        ? `${tdslAct.explanation} [${deltaTag}]`
        : `${tdslAct.label || tdslAct.type} [${deltaTag}]`,
    };
    return {
      overridden: true,
      mode: plan.mode,
      deltaImp: gain,
      action,
      meta: {
        alert: Boolean(action.alert),
        means: action.means || "",
        requires: action.requires || "",
        ruleSet: `${action.ruleSet || "brill_minus"}:hybrid-arbiter`,
        explanation: action.explanation,
      },
    };
  }

  const rawAction = actionForBidId(cand.id);
  const syn = explainFallbackBid(rawAction, context.auctionLog, context.seat);
  const explanation = `${syn.explanation} [${deltaTag}]`;
  const action = {
    ...rawAction,
    alert: syn.alert,
    means: syn.means,
    requires: syn.requires,
    explanation,
    ruleSet: `${syn.ruleSet}:hybrid-arbiter`,
  };
  return {
    overridden: true,
    mode: plan.mode,
    deltaImp: gain,
    action,
    meta: {
      alert: syn.alert,
      means: syn.means,
      requires: syn.requires,
      ruleSet: action.ruleSet,
      explanation,
    },
  };
}
