import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  SEAT_LETTERS,
  SEAT_NAMES,
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  NT,
  SUIT_ORDER_DESC,
  DENOM_TO_DDS,
  cardSuit,
  cardRank,
  formatCardSymbol,
  formatCardAscii,
  formatContract,
  handsToPbn,
  isSideVulnerable,
  scoreContract,
  scoreDiffToImps,
  computePar,
} from "./bridge-core.js";
import { computeLcHandStats } from "./lc-eval.js";
import { generateConstrainedDeals, parseTechContract } from "./lc-dealer.js";

/**
 * Group South's fixed hand into non-equivalent opening lead candidates
 * (touching ranks in the same suit are collapsed into a single representative lead).
 */
export function getLeadCandidates(southHand) {
  const groups = [];
  for (const suit of SUIT_ORDER_DESC) {
    const cards = southHand
      .filter((c) => cardSuit(c) === suit)
      .sort((a, b) => cardRank(b) - cardRank(a));
    let curGroup = null;
    let prevRank = -1;
    for (const c of cards) {
      const r = cardRank(c);
      if (curGroup && r === prevRank - 1) {
        curGroup.equiv.push(c);
      } else {
        curGroup = { card: c, suit, rank: r, equiv: [c] };
        groups.push(curGroup);
      }
      prevRank = r;
    }
  }
  return groups;
}

/**
 * Run Opening Lead Monte Carlo simulation.
 */
export async function runOpeningLeadSim({
  dds,
  seatConfigs,
  contract,
  vulnerability = "None",
  dealer = NORTH,
  count = 50,
  adjustments,
  bruteForce = false,
  signal = null,
  onProgress = null,
}) {
  const startTime = performance.now();
  const southHand = seatConfigs[SOUTH].fixedCards;
  const candidates = getLeadCandidates(southHand);
  const ewVul = isSideVulnerable(vulnerability, EAST);
  const declNeed = contract.level + 6;
  const defNeedToSet = 14 - declNeed; // defTricks >= defNeedToSet sets contract

  // Tally per candidate
  const stats = candidates.map((cand) => ({
    card: cand.card,
    label: formatCardSymbol(cand.card),
    ascii: formatCardAscii(cand.card),
    equiv: cand.equiv,
    deals: 0,
    setCount: 0,
    defTricksSum: 0,
    declTricksSum: 0,
    nsScoreSum: 0,
  }));

  // Phase 1: Deal constrained hands
  const genRes = await generateConstrainedDeals({
    seatConfigs,
    count,
    adjustments,
    keyTrump: contract.denomination,
    bruteForce,
    signal,
    onProgress: (p) => {
      onProgress?.({
        phase: "dealing",
        done: p.matched,
        total: count,
        attempts: p.attempts,
      });
    },
  });

  if (genRes.aborted || !genRes.deals.length) {
    return {
      mode: "lead",
      deals: [],
      leadRows: [],
      attempts: genRes.attempts,
      elapsedMs: performance.now() - startTime,
      aborted: genRes.aborted,
      maxedOut: genRes.maxedOut,
    };
  }

  // Phase 2: Solve opening leads via DDS WASM
  const simDeals = [];
  for (let i = 0; i < genRes.deals.length; i += 1) {
    if (signal?.aborted) break;
    const item = genRes.deals[i];
    const scores = await dds.solvePlays({
      hands: item.hands,
      denomination: contract.denomination,
      first: SOUTH,
      trick: [],
    });

    const leadScores = {};
    let bestDef = -1;
    let bestLeadCard = candidates[0]?.card ?? null;

    for (let k = 0; k < stats.length; k += 1) {
      const st = stats[k];
      let defTricks = null;
      for (const c of st.equiv) {
        if (scores[c] != null) {
          defTricks = scores[c];
          break;
        }
      }
      if (defTricks == null) continue;
      const declTricks = 13 - defTricks;
      const declScore = scoreContract(contract, declTricks, contract.doubled || 0, ewVul);
      const nsScore = -declScore;

      st.deals += 1;
      if (defTricks >= defNeedToSet) st.setCount += 1;
      st.defTricksSum += defTricks;
      st.declTricksSum += declTricks;
      st.nsScoreSum += nsScore;
      leadScores[st.card] = defTricks;

      if (defTricks > bestDef) {
        bestDef = defTricks;
        bestLeadCard = st.card;
      }
    }

    simDeals.push({
      id: `lc-lead-${i + 1}`,
      board: String(i + 1),
      event: "Lead Captain - Opening Leads",
      site: "Lead Captain Web",
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      names: ["North", "East", "South", "West"],
      dealer,
      vulnerability,
      scoring: "IMP",
      hands: item.hands,
      patNos: item.patNos,
      contract: { ...contract },
      declarer: EAST,
      result: bestDef >= 0 ? 13 - bestDef : null,
      auction: [],
      play: bestLeadCard != null ? [bestLeadCard] : [],
      comments: `Best DD lead: ${formatCardSymbol(bestLeadCard)} (holds declarer to ${13 - bestDef} tricks)`,
      ddTable: null,
      par: null,
      leadScores,
    });

    onProgress?.({
      phase: "solving",
      done: i + 1,
      total: genRes.deals.length,
      attempts: genRes.attempts,
      leadRows: formatLeadRows(stats),
    });
  }

  return {
    mode: "lead",
    deals: simDeals,
    leadRows: formatLeadRows(stats),
    attempts: genRes.attempts,
    elapsedMs: performance.now() - startTime,
    aborted: Boolean(signal?.aborted),
    maxedOut: genRes.maxedOut,
  };
}

function formatLeadRows(stats) {
  return stats
    .filter((s) => s.deals > 0)
    .map((s) => ({
      card: s.card,
      label: s.label,
      ascii: s.ascii,
      deals: s.deals,
      setPct: (100 * s.setCount) / s.deals,
      avgDefTricks: s.defTricksSum / s.deals,
      avgDeclTricks: s.declTricksSum / s.deals,
      avgNsScore: s.nsScoreSum / s.deals,
    }))
    .sort((a, b) => b.avgDefTricks - a.avgDefTricks || b.setPct - a.setPct);
}

/**
 * Run Bidding Decisions Monte Carlo simulation (or solve imported deals).
 */
export async function runBiddingSim({
  dds,
  seatConfigs,
  importedDeals = null,
  vulnerability = "None",
  dealer = NORTH,
  count = 50,
  adjustments,
  keyTrump = NT,
  bruteForce = false,
  signal = null,
  onProgress = null,
}) {
  const startTime = performance.now();
  let rawDeals = [];
  let attempts = 0;
  let maxedOut = false;

  if (Array.isArray(importedDeals) && importedDeals.length) {
    rawDeals = importedDeals.slice(0, count).map((d) => ({
      hands: d.hands,
      patNos: [0, 0, 0, 0],
      existingDdTable: d.ddTable || null,
      board: d.board,
      vulnerability: d.vulnerability || vulnerability,
      dealer: d.dealer ?? dealer,
    }));
  } else {
    const genRes = await generateConstrainedDeals({
      seatConfigs,
      count,
      adjustments,
      keyTrump,
      bruteForce,
      signal,
      onProgress: (p) => {
        onProgress?.({
          phase: "dealing",
          done: p.matched,
          total: count,
          attempts: p.attempts,
        });
      },
    });
    attempts = genRes.attempts;
    maxedOut = genRes.maxedOut;
    if (genRes.aborted || !genRes.deals.length) {
      return {
        mode: "bidding",
        deals: [],
        attempts,
        elapsedMs: performance.now() - startTime,
        aborted: genRes.aborted,
        maxedOut,
      };
    }
    rawDeals = genRes.deals;
  }

  const simDeals = [];
  for (let i = 0; i < rawDeals.length; i += 1) {
    if (signal?.aborted) break;
    const item = rawDeals[i];
    let table = item.existingDdTable;
    let par = null;
    if (!table) {
      const res = await dds.calcTable(item.hands, vulnerability);
      table = res.table;
      par = res.par;
    } else {
      par = computePar(table, vulnerability);
    }

    simDeals.push({
      id: `lc-bid-${i + 1}`,
      board: String(item.board || i + 1),
      event: "Lead Captain - Bidding Decisions",
      site: "Lead Captain Web",
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      names: ["North", "East", "South", "West"],
      dealer: item.dealer ?? dealer,
      vulnerability,
      scoring: "IMP",
      hands: item.hands,
      patNos: item.patNos || [0, 0, 0, 0],
      contract: null,
      declarer: null,
      result: null,
      auction: [],
      play: [],
      comments: "",
      ddTable: table,
      par,
    });

    onProgress?.({
      phase: "solving",
      done: i + 1,
      total: rawDeals.length,
      attempts,
    });
  }

  return {
    mode: "bidding",
    deals: simDeals,
    attempts,
    elapsedMs: performance.now() - startTime,
    aborted: Boolean(signal?.aborted),
    maxedOut,
  };
}

/**
 * Score a contract for NS given a deal's DD table.
 */
function evalContractNs(deal, contract, declarer, vulnerability, { forceDoubled = false, xIfDown2 = false } = {}) {
  if (!contract || !deal.ddTable) return { tricks: 0, nsScore: 0, made: false, down2: false };
  const tricks = deal.ddTable[DENOM_TO_DDS[contract.denomination] * 4 + declarer];
  const required = contract.level + 6;
  const down = required - tricks;
  const down2 = down >= 2;
  const dbl = forceDoubled
    ? Math.max(1, contract.doubled || 0)
    : (xIfDown2 && down2 ? Math.max(1, contract.doubled || 0) : (contract.doubled || 0));
  const vul = isSideVulnerable(vulnerability, declarer);
  const declScore = scoreContract({ ...contract, doubled: dbl }, tricks, dbl, vul);
  const nsScore = declarer % 2 === 0 ? declScore : -declScore;
  return {
    tricks,
    nsScore,
    made: tricks >= required,
    down2,
    doubledUsed: dbl,
  };
}

/**
 * Compute Made Exactly and At Least 0..13 x 5-strain tables for a given declarer.
 */
export function computeTrickDistribution(deals, declarer) {
  const n = deals.length;
  const exact = Array.from({ length: 14 }, () => [0, 0, 0, 0, 0]); // [tricks][denom C,D,H,S,NT]
  for (const deal of deals) {
    if (!deal.ddTable) continue;
    for (let denom = 0; denom < 5; denom += 1) {
      const t = deal.ddTable[DENOM_TO_DDS[denom] * 4 + declarer];
      if (t >= 0 && t <= 13) exact[t][denom] += 1;
    }
  }
  const atLeast = Array.from({ length: 14 }, () => [0, 0, 0, 0, 0]);
  for (let denom = 0; denom < 5; denom += 1) {
    let running = 0;
    for (let t = 13; t >= 0; t -= 1) {
      running += exact[t][denom];
      atLeast[t][denom] = running;
    }
  }
  return { total: n, exact, atLeast };
}

/**
 * Compute Compare Bids / Sacrifice table: A, A X, B, B X, B X if -2.
 */
export function computeCompareBids(deals, contractA, decA, contractB, decB, vulnerability) {
  const n = deals.length;
  const rows = [
    { key: "A", label: formatContract(contractA, decA), made: 0, scoreSum: 0, impSum: 0 },
    { key: "AX", label: formatContract({ ...contractA, doubled: 1 }, decA), made: 0, scoreSum: 0, impSum: 0 },
    { key: "B", label: formatContract(contractB, decB), made: 0, scoreSum: 0, impSum: 0 },
    { key: "BX", label: formatContract({ ...contractB, doubled: 1 }, decB), made: 0, scoreSum: 0, impSum: 0 },
    { key: "BX2", label: `${formatContract(contractB, decB)} X if -2`, made: 0, scoreSum: 0, impSum: 0 },
  ];
  if (!n) return rows.map((r) => ({ ...r, pctMade: 0, avgScore: 0, avgImps: 0 }));

  for (const deal of deals) {
    const rA = evalContractNs(deal, contractA, decA, vulnerability);
    const rAX = evalContractNs(deal, contractA, decA, vulnerability, { forceDoubled: true });
    const rB = evalContractNs(deal, contractB, decB, vulnerability);
    const rBX = evalContractNs(deal, contractB, decB, vulnerability, { forceDoubled: true });
    const rBX2 = evalContractNs(deal, contractB, decB, vulnerability, { xIfDown2: true });

    const list = [rA, rAX, rB, rBX, rBX2];
    for (let i = 0; i < 5; i += 1) {
      if (list[i].made) rows[i].made += 1;
      rows[i].scoreSum += list[i].nsScore;
      rows[i].impSum += scoreDiffToImps(list[i].nsScore - rA.nsScore);
    }
  }

  return rows.map((r) => ({
    ...r,
    pctMade: (100 * r.made) / n,
    avgScore: r.scoreSum / n,
    avgImps: r.impSum / n,
  }));
}

/**
 * Helper to extract North's game-try metric value for a deal.
 * gameTry: 'tp' | 'lsgt' | 'ssgt' | 'cc' | 'ltc'
 */
export function getNorthTryMetric(deal, { gameTry, trySuit, trumpB, dummyPt, adjustments }) {
  const nStats = computeLcHandStats(deal.hands[NORTH], { trump: trumpB, dummyPt, adjustments });
  const sStats = computeLcHandStats(deal.hands[SOUTH], { trump: trumpB, dummyPt: false, adjustments });
  let val = nStats.tp;
  if (gameTry === "lsgt") val = nStats.lsgtFor(trySuit);
  else if (gameTry === "ssgt") val = nStats.ssgtFor(trySuit);
  else if (gameTry === "cc") val = nStats.coverCardsFor(trumpB);
  else if (gameTry === "ltc") val = nStats.ltc;
  return { val, nStats, sStats };
}

/**
 * Compute Invitational Auctions / Game Try analysis + Accept Threshold Optimizer.
 */
export function computeInviteAnalysis({
  deals,
  seatConfigs,
  contractA,
  decA,
  contractB,
  decB,
  vulnerability,
  gameTry = "tp", // tp | lsgt | ssgt | cc | ltc
  trySuit = CLUBS,
  acceptThreshold = null,
  xIfDown2 = true,
  adjustments,
  acceptMetric = "imps", // imps | score | made | count
}) {
  const n = deals.length;
  const wimpContract = {
    level: Math.max(1, contractB.level - 1),
    denomination: contractB.denomination,
    doubled: contractA.doubled || 0,
  };
  const northCfg = seatConfigs[NORTH];
  const northIncPats = northCfg.usePatterns ? northCfg.patterns.filter((p) => !p.excluded) : [];
  const techMode = northIncPats.length > 0 && northIncPats.every((p) => Boolean(parseTechContract(p.techContract)));
  const dummyPt = northIncPats[0]?.dummyPt ?? true;
  const trumpB = contractB.denomination;

  if (!n) {
    return {
      techMode,
      rows: [],
      range: { min: 0, max: 0 },
      optimumThreshold: 0,
      usedThreshold: 0,
      acceptMatrix: null,
    };
  }

  // Gather per-deal data
  const records = deals.map((deal) => {
    const { val, nStats, sStats } = getNorthTryMetric(deal, {
      gameTry,
      trySuit,
      trumpB,
      dummyPt,
      adjustments,
    });
    const rA = evalContractNs(deal, contractA, decA, vulnerability);
    const rW = evalContractNs(deal, wimpContract, decB, vulnerability);
    const rB = evalContractNs(deal, contractB, decB, vulnerability, { xIfDown2 });
    const patIdx = deal.patNos?.[NORTH] ?? 0;
    const patObj = northCfg.patterns?.[patIdx];
    const techSpec = techMode && patObj ? parseTechContract(patObj.techContract) : null;
    const rTech = techSpec
      ? evalContractNs(deal, techSpec.contract, techSpec.declarer, vulnerability, { xIfDown2 })
      : null;

    return {
      deal,
      val,
      nStats,
      sStats,
      sTpInt: Math.round(sStats.tp),
      rA,
      rW,
      rB,
      rTech,
      patIdx,
      impB: scoreDiffToImps(rB.nsScore - rA.nsScore),
      impW: scoreDiffToImps(rW.nsScore - rA.nsScore),
    };
  });

  const vals = records.map((r) => r.val);
  const minVal = Math.min(...vals);
  const maxVal = Math.max(...vals);

  // Find optimum threshold maximizing Avg IMPs vs Contract A
  const isLtc = gameTry === "ltc";
  const step = gameTry === "cc" ? 1 : 0.5;
  let bestImp = -Infinity;
  let optimumThreshold = isLtc ? maxVal : minVal;

  const loScan = Math.floor(minVal / step) * step;
  const hiScan = Math.ceil(maxVal / step) * step;
  for (let t = loScan; t <= hiScan + 1e-9; t += step) {
    const thr = Number(t.toFixed(1));
    let impSum = 0;
    for (const rec of records) {
      const go = isLtc ? rec.val <= thr : rec.val >= thr;
      impSum += go ? rec.impB : rec.impW;
    }
    const avg = impSum / n;
    if (avg > bestImp) {
      bestImp = avg;
      optimumThreshold = thr;
    }
  }

  const usedThreshold = (acceptThreshold != null && Number.isFinite(acceptThreshold))
    ? acceptThreshold
    : optimumThreshold;

  // Build Invite summary rows
  const makeRow = (label, highlight = false) => ({
    label,
    highlight,
    count: 0,
    made: 0,
    tricksSum: 0,
    scoreSum: 0,
    impSum: 0,
  });
  const addRec = (row, res, aScore) => {
    row.count += 1;
    if (res.made) row.made += 1;
    row.tricksSum += res.tricks;
    row.scoreSum += res.nsScore;
    row.impSum += scoreDiffToImps(res.nsScore - aScore);
  };

  const rowA = makeRow(formatContract(contractA, decA));
  const rowInvite = makeRow("Invite (Total)", true);
  const rowDeclined = makeRow(`  Declined (${formatContract(wimpContract, decB)})`);
  const rowAccepted = makeRow(`  Accepted (${formatContract(contractB, decB)})`);
  const rowBlast = makeRow(`Blast to ${formatContract(contractB, decB)}`);
  const rowDown2 = makeRow(`${formatContract(contractB, decB)} Down 2+`);

  for (const rec of records) {
    addRec(rowA, rec.rA, rec.rA.nsScore);
    addRec(rowBlast, rec.rB, rec.rA.nsScore);
    if (techMode && rec.rTech) {
      addRec(rowInvite, rec.rTech, rec.rA.nsScore);
      if (rec.rTech.down2) addRec(rowDown2, rec.rTech, rec.rA.nsScore);
    } else {
      const go = isLtc ? rec.val <= usedThreshold : rec.val >= usedThreshold;
      const chosen = go ? rec.rB : rec.rW;
      addRec(rowInvite, chosen, rec.rA.nsScore);
      if (go) {
        addRec(rowAccepted, rec.rB, rec.rA.nsScore);
        if (rec.rB.down2) addRec(rowDown2, rec.rB, rec.rA.nsScore);
      } else {
        addRec(rowDeclined, rec.rW, rec.rA.nsScore);
      }
    }
  }

  const finalizeRow = (r) => ({
    label: r.label,
    highlight: r.highlight,
    count: r.count,
    pctMade: r.count ? (100 * r.made) / r.count : 0,
    avgTricks: r.count ? r.tricksSum / r.count : 0,
    avgScore: r.count ? r.scoreSum / r.count : 0,
    avgImps: r.count ? r.impSum / r.count : 0,
  });

  const rows = techMode
    ? [rowA, rowInvite, rowBlast, rowDown2].map(finalizeRow)
    : [rowA, rowInvite, rowDeclined, rowAccepted, rowBlast, rowDown2].map(finalizeRow);

  // Build Accept Threshold Optimizer 2D Matrix (North threshold rows x South exact TP cols + Total)
  const sTps = [...new Set(records.map((r) => r.sTpInt))].sort((a, b) => a - b);
  const thrSet = new Set();
  for (let v = Math.floor(minVal); v <= Math.ceil(maxVal); v += 1) thrSet.add(v);
  thrSet.add(optimumThreshold);
  const thrList = [...thrSet].sort((a, b) => (isLtc ? b - a : a - b));

  const matrixRows = thrList.map((thr) => {
    const isOpt = Math.abs(thr - optimumThreshold) < 0.01;
    let acceptCount = 0;
    const byCol = new Map();
    for (const sTp of sTps) byCol.set(sTp, { tot: 0, made: 0, scoreSum: 0, impSum: 0 });
    const allCol = { tot: 0, made: 0, scoreSum: 0, impSum: 0 };

    for (const rec of records) {
      const go = isLtc ? rec.val <= thr : rec.val >= thr;
      if (go) acceptCount += 1;
      const chosen = go ? rec.rB : rec.rW;
      const imps = go ? rec.impB : rec.impW;

      const bucket = byCol.get(rec.sTpInt);
      for (const b of [bucket, allCol]) {
        b.tot += 1;
        if (chosen.made) b.made += 1;
        b.scoreSum += chosen.nsScore;
        b.impSum += imps;
      }
    }

    const fmtCell = (b) => {
      if (!b.tot) return "—";
      if (acceptMetric === "imps") return (b.impSum / b.tot).toFixed(2);
      if (acceptMetric === "score") return Math.round(b.scoreSum / b.tot).toString();
      if (acceptMetric === "made") return `${((100 * b.made) / b.tot).toFixed(1)}%`;
      return String(b.tot);
    };

    return {
      threshold: thr,
      label: isLtc ? `${thr} or ≤` : `${thr}+`,
      isOpt,
      acceptCount,
      cells: sTps.map((sTp) => fmtCell(byCol.get(sTp))),
      totalCell: fmtCell(allCol),
    };
  });

  return {
    techMode,
    rows,
    range: { min: minVal, max: maxVal },
    optimumThreshold,
    usedThreshold,
    acceptMatrix: {
      southTps: sTps,
      rows: matrixRows,
    },
  };
}

/**
 * Compute Slam Decisions / RKC analysis.
 */
export function computeSlamAnalysis({
  deals,
  contractA,
  decA,
  contractB,
  decB,
  vulnerability,
  keysNeeded = 4,
  needQueen = false,
  adjustments,
}) {
  const n = deals.length;
  const noGoContract = {
    level: Math.max(1, contractB.level - 1),
    denomination: contractB.denomination,
    doubled: 0,
  };
  const trumpB = contractB.denomination;

  const makeRow = (label, highlight = false) => ({
    label,
    highlight,
    count: 0,
    made: 0,
    scoreSum: 0,
    impVsASum: 0,
    impVsParSum: 0,
  });

  const rowA = makeRow(formatContract(contractA, decA));
  const rowBlast = makeRow(`Blast to ${formatContract(contractB, decB)}`);
  const rowBX2 = makeRow(`${formatContract(contractB, decB)} X if -2`);
  const rowRkc = makeRow("Use RKC (Total)", true);
  const rowNoGo = makeRow(`  Declined (${formatContract(noGoContract, decB)})`);
  const rowGo = makeRow(`  Accepted (${formatContract(contractB, decB)})`);

  if (!n) {
    return [rowA, rowBlast, rowBX2, rowRkc, rowNoGo, rowGo].map((r) => ({
      ...r,
      pctMade: 0,
      avgScore: 0,
      avgImpA: 0,
      avgImpPar: 0,
    }));
  }

  const add = (row, res, aScore, parNs) => {
    row.count += 1;
    if (res.made) row.made += 1;
    row.scoreSum += res.nsScore;
    row.impVsASum += scoreDiffToImps(res.nsScore - aScore);
    if (parNs != null) row.impVsParSum += scoreDiffToImps(res.nsScore - parNs);
  };

  for (const deal of deals) {
    const rA = evalContractNs(deal, contractA, decA, vulnerability);
    const rB = evalContractNs(deal, contractB, decB, vulnerability);
    const rBX2 = evalContractNs(deal, contractB, decB, vulnerability, { xIfDown2: true });
    const rNoGo = evalContractNs(deal, noGoContract, decB, vulnerability);
    const parNs = deal.par?.nsScore ?? 0;

    // Combined NS key cards + trump queen (or North's if checking partner's keys)
    const nStats = computeLcHandStats(deal.hands[NORTH], { trump: trumpB, adjustments });
    const sStats = computeLcHandStats(deal.hands[SOUTH], { trump: trumpB, adjustments });
    const totalKeys = nStats.keyCardsFor(trumpB) + sStats.keyCardsFor(trumpB);
    const hasQ = trumpB === NT || nStats.hasTrumpQueen(trumpB) || sStats.hasTrumpQueen(trumpB);
    const goSlam = totalKeys >= keysNeeded && (!needQueen || hasQ);

    add(rowA, rA, rA.nsScore, parNs);
    add(rowBlast, rB, rA.nsScore, parNs);
    add(rowBX2, rBX2, rA.nsScore, parNs);
    const chosen = goSlam ? rB : rNoGo;
    add(rowRkc, chosen, rA.nsScore, parNs);
    if (goSlam) add(rowGo, rB, rA.nsScore, parNs);
    else add(rowNoGo, rNoGo, rA.nsScore, parNs);
  }

  return [rowA, rowBlast, rowBX2, rowRkc, rowNoGo, rowGo].map((r) => ({
    label: r.label,
    highlight: r.highlight,
    count: r.count,
    pctMade: r.count ? (100 * r.made) / r.count : 0,
    avgScore: r.count ? r.scoreSum / r.count : 0,
    avgImpA: r.count ? r.impVsASum / r.count : 0,
    avgImpPar: r.count ? r.impVsParSum / r.count : 0,
  }));
}

/**
 * Compute 14x14 Expected IMPs Matrix (Contract A tricks vs Contract B tricks, ported from DetailUnit.pas).
 */
export function computeAllImpsMatrix(deals, contractA, decA, contractB, decB, vulnerability) {
  const vulA = isSideVulnerable(vulnerability, decA);
  const vulB = isSideVulnerable(vulnerability, decB);
  const counts = Array.from({ length: 14 }, () => Array(14).fill(0));
  for (const deal of deals) {
    if (!deal.ddTable) continue;
    const tA = deal.ddTable[DENOM_TO_DDS[contractA.denomination] * 4 + decA];
    const tB = deal.ddTable[DENOM_TO_DDS[contractB.denomination] * 4 + decB];
    if (tA >= 0 && tA <= 13 && tB >= 0 && tB <= 13) counts[tB][tA] += 1;
  }

  const n = Math.max(1, deals.length);
  const grid = [];
  for (let tB = 0; tB <= 13; tB += 1) {
    const scoreBDecl = scoreContract(contractB, tB, contractB.doubled || 0, vulB);
    const scoreBNs = decB % 2 === 0 ? scoreBDecl : -scoreBDecl;
    const row = [];
    for (let tA = 0; tA <= 13; tA += 1) {
      const scoreADecl = scoreContract(contractA, tA, contractA.doubled || 0, vulA);
      const scoreANs = decA % 2 === 0 ? scoreADecl : -scoreADecl;
      const imp = scoreDiffToImps(scoreANs - scoreBNs);
      const hitCount = counts[tB][tA];
      row.push({
        imp,
        hitCount,
        expectedImp: (imp * hitCount) / n,
      });
    }
    grid.push(row);
  }
  return grid;
}

/**
 * Export simulated deals + metrics to CSV.
 */
export function exportSimDealsCsv({ mode, deals, contractA, decA, contractB, decB, vulnerability, adjustments }) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [];
  if (mode === "lead") {
    lines.push("Board,Deal,Vul,Contract,BestLead,BestDeclTricks,N_HCP,E_HCP,S_HCP,W_HCP");
    for (const d of deals) {
      const hcps = d.hands.map((h) => computeLcHandStats(h, { adjustments }).hcp);
      lines.push([
        d.board,
        handsToPbn(d.hands, NORTH),
        d.vulnerability,
        formatContract(d.contract, d.declarer, { ascii: true }),
        d.play?.[0] != null ? formatCardAscii(d.play[0]) : "",
        d.result ?? "",
        ...hcps,
      ].map(esc).join(","));
    }
  } else {
    lines.push("Board,Deal,Vul,N_HCP,N_TP,N_KR,N_LTC,S_HCP,S_TP,ContractA,A_Tricks,A_NS,ContractB,B_Tricks,B_NS,IMPs_B_vs_A,Par");
    for (const d of deals) {
      const nSt = computeLcHandStats(d.hands[NORTH], { trump: contractB.denomination, dummyPt: true, adjustments });
      const sSt = computeLcHandStats(d.hands[SOUTH], { trump: contractB.denomination, dummyPt: false, adjustments });
      const rA = evalContractNs(d, contractA, decA, vulnerability);
      const rB = evalContractNs(d, contractB, decB, vulnerability);
      lines.push([
        d.board,
        handsToPbn(d.hands, NORTH),
        vulnerability,
        nSt.hcp,
        nSt.tp,
        nSt.kr,
        nSt.ltc,
        sSt.hcp,
        sSt.tp,
        formatContract(contractA, decA, { ascii: true }),
        rA.tricks,
        rA.nsScore,
        formatContract(contractB, decB, { ascii: true }),
        rB.tricks,
        rB.nsScore,
        scoreDiffToImps(rB.nsScore - rA.nsScore),
        d.par?.label || "",
      ].map(esc).join(","));
    }
  }
  return lines.join("\r\n");
}
