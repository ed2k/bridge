import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  SEAT_LETTERS,
  DENOM_ASCII,
  DENOM_TO_DDS,
  computeHandMetrics,
  formatBidToken,
  formatContract,
  isSideVulnerable,
  scoreContract,
  scoreDiffToImps,
} from "./bridge-core.js";

export function defaultFilterCriteria() {
  return {
    playerQuery: "",
    declarerSeat: "any", // any | 0 | 1 | 2 | 3
    strain: "any",       // any | 0 | 1 | 2 | 3 | 4 | passed
    minLevel: "",
    maxLevel: "",
    doubled: "any",      // any | 0 | 1 | 2
    vulnerability: "any",// any | None | NS | EW | Both
    openingBid: "",      // e.g. "1NT", "1S"
    auctionPattern: "",  // substring in space-joined ascii auction e.g. "1NT Pass 2C"
    metricSeat: "0",     // 0=N,1=E,2=S,3=W
    metricType: "hcp",   // hcp | tp | kr | ltc | zar
    metricMin: "",
    metricMax: "",
    highlightedOnly: false,
  };
}

export function getOpeningBidAscii(deal) {
  for (const call of deal.auction || []) {
    if (call.type === "bid") return formatBidToken(call, { ascii: true });
  }
  return "Pass";
}

export function dealSummaryMetrics(deal) {
  const handMetrics = deal.hands.map(computeHandMetrics);
  const ddTricks = (deal.ddTable && deal.contract && deal.declarer != null)
    ? deal.ddTable[DENOM_TO_DDS[deal.contract.denomination] * 4 + deal.declarer]
    : null;
  const actualTricks = deal.result;
  const diff = (actualTricks != null && ddTricks != null) ? actualTricks - ddTricks : null;
  let actualNs = null;
  if (!deal.contract) {
    actualNs = 0;
  } else if (deal.declarer != null && actualTricks != null) {
    const vul = isSideVulnerable(deal.vulnerability, deal.declarer);
    const declScore = scoreContract(deal.contract, actualTricks, deal.contract.doubled, vul);
    actualNs = deal.declarer % 2 === 0 ? declScore : -declScore;
  }
  const parNs = deal.par ? deal.par.nsScore : null;
  const impsVsPar = (actualNs != null && parNs != null) ? scoreDiffToImps(actualNs - parNs) : null;
  const made = (deal.contract && actualTricks != null) ? actualTricks >= deal.contract.level + 6 : null;

  return {
    handMetrics,
    ddTricks,
    actualTricks,
    diff,
    actualNs,
    parNs,
    impsVsPar,
    made,
    openingBid: getOpeningBidAscii(deal),
  };
}

export function filterDeals(deals, criteria) {
  const c = { ...defaultFilterCriteria(), ...(criteria || {}) };
  const playerQ = c.playerQuery.trim().toLowerCase();
  const openQ = c.openingBid.trim().toUpperCase();
  const auctQ = c.auctionPattern.trim().toUpperCase();
  const minLvl = c.minLevel !== "" ? Number(c.minLevel) : null;
  const maxLvl = c.maxLevel !== "" ? Number(c.maxLevel) : null;
  const mMin = c.metricMin !== "" ? Number(c.metricMin) : null;
  const mMax = c.metricMax !== "" ? Number(c.metricMax) : null;
  const mSeat = Number(c.metricSeat) || 0;

  return deals.filter((deal) => {
    if (c.highlightedOnly && !deal.highlighted) return false;
    if (playerQ) {
      const joined = (deal.names || []).join(" ").toLowerCase();
      if (!joined.includes(playerQ)) return false;
    }
    if (c.vulnerability !== "any" && deal.vulnerability !== c.vulnerability) return false;
    if (c.strain === "passed") {
      if (deal.contract) return false;
    } else if (c.strain !== "any") {
      if (!deal.contract || deal.contract.denomination !== Number(c.strain)) return false;
    }
    if (c.declarerSeat !== "any") {
      if (deal.declarer !== Number(c.declarerSeat)) return false;
    }
    if (minLvl != null && (!deal.contract || deal.contract.level < minLvl)) return false;
    if (maxLvl != null && (!deal.contract || deal.contract.level > maxLvl)) return false;
    if (c.doubled !== "any") {
      if (!deal.contract || (deal.contract.doubled || 0) !== Number(c.doubled)) return false;
    }
    if (openQ) {
      const opening = getOpeningBidAscii(deal).toUpperCase();
      if (opening !== openQ) return false;
    }
    if (auctQ) {
      const seq = (deal.auction || []).map((b) => formatBidToken(b, { ascii: true }).toUpperCase()).join(" ");
      if (!seq.includes(auctQ)) return false;
    }
    if (mMin != null || mMax != null) {
      const hm = computeHandMetrics(deal.hands[mSeat]);
      const val = hm[c.metricType];
      if (mMin != null && val < mMin) return false;
      if (mMax != null && val > mMax) return false;
    }
    return true;
  });
}

export function buildFilterReport(deals, groupBy = "opening") {
  const groups = new Map();

  const bucketKey = (deal, summary) => {
    if (groupBy === "opening") return summary.openingBid;
    if (groupBy === "contract") {
      return deal.contract ? `${deal.contract.level}${DENOM_ASCII[deal.contract.denomination]}` : "Pass";
    }
    if (groupBy === "strain") {
      return deal.contract ? DENOM_ASCII[deal.contract.denomination] : "Pass";
    }
    if (groupBy === "declarer") {
      return deal.declarer != null ? `${SEAT_LETTERS[deal.declarer]} (${deal.names[deal.declarer]})` : "Passed";
    }
    if (groupBy === "vul") return deal.vulnerability || "None";
    if (groupBy === "hcp") {
      const seat = deal.declarer ?? NORTH;
      const hcp = summary.handMetrics[seat].hcp;
      if (hcp < 10) return "0–9 HCP";
      if (hcp <= 14) return "10–14 HCP";
      if (hcp <= 17) return "15–17 HCP";
      if (hcp <= 20) return "18–20 HCP";
      return "21+ HCP";
    }
    return "All Deals";
  };

  for (const deal of deals) {
    const summary = dealSummaryMetrics(deal);
    const key = bucketKey(deal, summary);
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        count: 0,
        playedCount: 0,
        madeCount: 0,
        diffSum: 0,
        diffCount: 0,
        impSum: 0,
        impCount: 0,
        hcpSum: 0,
        krSum: 0,
        ltcSum: 0,
        zarSum: 0,
      };
      groups.set(key, g);
    }
    g.count += 1;
    if (summary.made != null) {
      g.playedCount += 1;
      if (summary.made) g.madeCount += 1;
    }
    if (summary.diff != null) {
      g.diffSum += summary.diff;
      g.diffCount += 1;
    }
    if (summary.impsVsPar != null) {
      g.impSum += summary.impsVsPar;
      g.impCount += 1;
    }
    const focusSeat = deal.declarer ?? deal.dealer ?? NORTH;
    const m = summary.handMetrics[focusSeat];
    g.hcpSum += m.hcp;
    g.krSum += m.kr;
    g.ltcSum += m.ltc;
    g.zarSum += m.zar;
  }

  return [...groups.values()]
    .map((g) => ({
      group: g.key,
      count: g.count,
      madePct: g.playedCount ? Number(((g.madeCount / g.playedCount) * 100).toFixed(1)) : null,
      avgDiff: g.diffCount ? Number((g.diffSum / g.diffCount).toFixed(2)) : null,
      totalImps: g.impCount ? g.impSum : null,
      avgImps: g.impCount ? Number((g.impSum / g.impCount).toFixed(2)) : null,
      avgHcp: Number((g.hcpSum / g.count).toFixed(1)),
      avgKr: Number((g.krSum / g.count).toFixed(1)),
      avgLtc: Number((g.ltcSum / g.count).toFixed(1)),
      avgZar: Number((g.zarSum / g.count).toFixed(1)),
    }))
    .sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
}
