import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "web");
const MB_DIR = path.join(ROOT, "microbridge");
const WEB_BASE_URL = pathToFileURL(WEB_DIR + "/").href;

globalThis.document = { baseURI: WEB_BASE_URL };

// Local file:// fetch shim for BenEngine, TdslBidder, and WASM assets
const origFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
  if (urlStr.startsWith("file://")) {
    const filePath = fileURLToPath(urlStr);
    const buf = fs.readFileSync(filePath);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      url: urlStr,
      headers: new Headers({ "content-type": filePath.endsWith(".wasm") ? "application/wasm" : "text/plain" }),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      text: async () => buf.toString("utf8"),
      json: async () => JSON.parse(buf.toString("utf8")),
    };
  }
  return origFetch(input, init);
};

function loadScript(relPath, extraGlobals = {}) {
  const fullPath = path.join(ROOT, relPath);
  const code = fs.readFileSync(fullPath, "utf8");
  const prev = {};
  const injected = { require, __dirname: path.dirname(fullPath), __filename: fullPath, ...extraGlobals };
  for (const [k, v] of Object.entries(injected)) {
    prev[k] = globalThis[k];
    globalThis[k] = v;
  }
  try {
    vm.runInThisContext(code, { filename: fullPath });
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
}

// Load shared WASM/search cores (identical between web/ and microbridge/js/)
loadScript("web/dds-core.js");
loadScript("web/suitc-core.js");
loadScript("web/belief-state-core.js");
loadScript("microbridge/js/mb-finesse-core.js");
loadScript("web/hybrid-worker-core.js");
globalThis.require = require;
globalThis.__dirname = path.join(WEB_DIR, "assets/dds");
globalThis.__filename = path.join(WEB_DIR, "assets/dds/dds_web_wasm.js");
vm.runInThisContext(fs.readFileSync(path.join(WEB_DIR, "assets/dds/dds_web_wasm.js"), "utf8"), { filename: "dds_web_wasm.js" });
vm.runInThisContext(fs.readFileSync(path.join(WEB_DIR, "assets/suitc/suitc_web_wasm.js"), "utf8"), { filename: "suitc_web_wasm.js" });

const ddsBridge = new globalThis.DDSBridgeCore.DDSBridge({
  factory: globalThis.createDdsModule,
  wasmBinary: fs.readFileSync(path.join(WEB_DIR, "assets/dds/dds_web_wasm.wasm")),
});
await ddsBridge.init();

const suitcBridge = new globalThis.SuitCBridgeCore.SuitCBridge({
  factory: globalThis.createSuitCModule,
  wasmBinary: fs.readFileSync(path.join(WEB_DIR, "assets/suitc/suitc_web_wasm.wasm")),
});
await suitcBridge.init();

// Import Web modules
const {
  BridgeGame,
  SEAT_LETTERS,
  cardSuit,
  cardRank,
  scoreContract: webScoreContract,
  isSideVulnerable: webIsVul,
} = await import(pathToFileURL(path.join(WEB_DIR, "game.js")).href);
const { TdslBidder, annotateAuctionWithTdsl } = await import(pathToFileURL(path.join(WEB_DIR, "tdsl.js")).href);
const { explainFallbackBid } = await import(pathToFileURL(path.join(WEB_DIR, "fallback-explanations.js")).href);
const {
  buildArbitrationCandidates,
  planTdslHybridArbitration,
  selectArbitratedBid,
} = await import(pathToFileURL(path.join(WEB_DIR, "bidding-arbiter.js")).href);
const { BenEngine } = await import(pathToFileURL(path.join(WEB_DIR, "ben.js")).href);
const { actionForBidId, bidIdForAction } = await import(pathToFileURL(path.join(WEB_DIR, "ben_features.js")).href);
const { normalizeHybridOptions } = await import(pathToFileURL(path.join(WEB_DIR, "hybrid.js")).href);

// Import MicroBridge modules
const {
  dealFromSeed,
  auctionStatus,
  isCallLegal,
  legalCards,
  trickWinner,
  formatBidToken,
  formatContract: mbFormatContract,
  scoreContract: mbScoreContract,
  scoreDiffToImps,
} = await import(pathToFileURL(path.join(MB_DIR, "js/mb-core.js")).href);
const { MicroBridgeBidder } = await import(pathToFileURL(path.join(MB_DIR, "js/mb-bidding.js")).href);
const { DEFAULT_CONVENTIONS, rankCandidatesMicroBridge } = await import(pathToFileURL(path.join(MB_DIR, "js/mb-strategy.js")).href);

// Initialize Web TDSL + BEN ONNX
const tdsl = new TdslBidder({ url: new URL("assets/systems/brill_minus.tdsl", WEB_BASE_URL).href });
await tdsl.init();

let benReady = false;
const ben = new BenEngine({ baseURL: WEB_BASE_URL });
try {
  const ortMod = await import(pathToFileURL(path.join(WEB_DIR, "assets/ort/ort.wasm.min.mjs")).href);
  const nmOrt = path.join(ROOT, "node_modules/onnxruntime-web/dist");
  const ortDir = fs.existsSync(path.join(nmOrt, "ort-wasm-simd-threaded.wasm")) ? nmOrt : path.join(WEB_DIR, "assets/ort");
  ben.configureRuntime = () => {
    ortMod.env.wasm.numThreads = 1;
    ortMod.env.wasm.wasmPaths = ortDir + "/";
  };
  await ben.init();
  benReady = ben.status === "ready";
} catch (err) {
  console.warn("BEN ONNX unavailable, using uniform priors for Web:", err?.message || err);
}

// Initialize MicroBridge binary SAYC bidder
const bidtblBytes = new Uint8Array(fs.readFileSync(path.join(MB_DIR, "assets/bidtbl.say.bin")));
const alerts = JSON.parse(fs.readFileSync(path.join(MB_DIR, "assets/alert.json"), "utf8"));
const mbBidder = new MicroBridgeBidder({ bidtblBytes, alerts });

// Equal search budget for both engines in team (IMP) mode
const MATCH_OPTIONS = normalizeHybridOptions({
  enabled: true,
  dds: true,
  suitc: true,
  pimc: true,
  search: true,
  samples: 8,
  candidateCount: 13,
  timeBudgetMs: 450,
  searchWeight: 0.85,
  pimcWeight: 0.1,
  playouts: 1,
  maxExactWorlds: 512,
});

const telemetry = {
  mbSpecialFinesseRewrites: 0,
  mbTwoWayFinesseWorlds: 0,
  mbNoMajorFitPenalties: 0,
  mbDeferFinesse: 0,
  mbHoldLastTrump: 0,
  mbLeadOrSignalNotes: 0,
  webTdslBids: 0,
  webFallbackBids: 0,
  webArbiterOverrides: 0,
  mbSaycBids: 0,
  mbFallbackBids: 0,
};

function stableSeed(boardNum, roomTag, ply, seat) {
  let h = (boardNum * 2654435761 + (roomTag === "open" ? 17 : 97) * 40503 + ply * 131 + seat) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  return h || 1;
}

function buildWebContext(state, seat) {
  const { initialHands, currentHands, auctionLog, dealer, board, vulnerability, contract, declarer, trick, trickHistory } = state;
  const partnerSeat = (seat + 2) % 4;
  const highest = auctionStatus(auctionLog, dealer).highest;
  const doubled = auctionStatus(auctionLog, dealer).doubled;
  const curRank = highest ? (highest.level - 1) * 5 + highest.denomination : -1;
  const legalBidIds = [bidIdForAction({ type: "pass" })];
  if (isCallLegal({ type: "double" }, auctionLog, dealer)) legalBidIds.push(bidIdForAction({ type: "double" }));
  if (isCallLegal({ type: "redouble" }, auctionLog, dealer)) legalBidIds.push(bidIdForAction({ type: "redouble" }));
  for (let l = 1; l <= 7; l += 1) {
    for (let d = 0; d < 5; d += 1) {
      if ((l - 1) * 5 + d > curRank) legalBidIds.push(bidIdForAction({ type: "bid", level: l, denomination: d }));
    }
  }
  return {
    seat,
    cards: [...currentHands[seat]],
    initialHands,
    dealer,
    dealNumber: board,
    vulnerability,
    auctionLog: auctionLog.map((c, idx) => ({
      seat: c.seat ?? ((dealer + idx) % 4),
      type: c.type,
      ...(c.type === "bid" ? { level: c.level, denomination: c.denomination } : {}),
    })),
    legalBidIds,
    currentLevel: highest?.level ?? 0,
    currentDenomination: highest?.denomination ?? -1,
    doubled,
    currentBidder: highest?.seat ?? -1,
    partnerBid: auctionLog.some((e) => e.seat === partnerSeat && e.type === "bid"),
    contract: contract ? { ...contract, declarer } : null,
    declarer,
    dummy: declarer != null ? (declarer + 2) % 4 : null,
    trick: trick.map((x) => ({ ...x })),
    trickHistory: trickHistory.map((t) => ({ winner: t.winner, cards: t.cards.map((x) => ({ ...x })) })),
  };
}

function buildSearchContext(ctx, phase) {
  const played = [];
  for (const t of ctx.trickHistory || []) for (const pl of t.cards || []) played.push(pl.card);
  for (const pl of ctx.trick || []) played.push(pl.card);
  const playedSet = new Set(played);
  const visibleHands = [null, null, null, null];
  visibleHands[ctx.seat] = [...ctx.cards];
  if (phase === "play" && ctx.contract && ctx.declarer != null && ctx.dummy != null) {
    const exposed = (ctx.trickHistory?.length ?? 0) > 0 || (ctx.trick?.length ?? 0) > 0;
    const declCurrent = ctx.initialHands[ctx.declarer].filter((c) => !playedSet.has(c));
    const dummyCurrent = ctx.initialHands[ctx.dummy].filter((c) => !playedSet.has(c));
    if ((ctx.seat % 2) === (ctx.declarer % 2)) {
      visibleHands[ctx.declarer] = declCurrent;
      visibleHands[ctx.dummy] = dummyCurrent;
    } else if (exposed) {
      visibleHands[ctx.dummy] = dummyCurrent;
    }
  }
  const handSizes = ctx.initialHands.map((h) => h.filter((c) => !playedSet.has(c)).length);
  const annotatedLog = tdsl?.tree ? annotateAuctionWithTdsl(tdsl.tree, ctx.auctionLog) : ctx.auctionLog;
  return {
    phase,
    seat: ctx.seat,
    cards: [...ctx.cards],
    dealer: ctx.dealer,
    vulnerability: ctx.vulnerability,
    auctionLog: annotatedLog,
    legalBidIds: ctx.legalBidIds,
    currentLevel: ctx.currentLevel,
    currentDenomination: ctx.currentDenomination,
    doubled: ctx.doubled,
    currentBidder: ctx.currentBidder,
    partnerBid: ctx.partnerBid,
    contract: ctx.contract,
    declarer: ctx.declarer,
    dummy: ctx.dummy,
    trick: ctx.trick || [],
    trickHistory: ctx.trickHistory || [],
    visibleHands,
    handSizes,
    playedCards: played,
  };
}

function buildUniformCandidates(legal) {
  return legal.map((card, i) => ({
    id: card,
    card,
    score: Math.max(0.01, 0.5 + (15 - cardRank(card)) * 0.001 - i * 0.0001),
    probability: 1 / Math.max(1, legal.length),
    source: "legal",
  }));
}

async function chooseWebBid(state, seat, roomTag) {
  const ctx = buildWebContext(state, seat);
  const seed = stableSeed(state.board, roomTag, state.auctionLog.length, seat);
  const tdslRes = await tdsl.evaluate(ctx);
  if (tdslRes?.matched) {
    telemetry.webTdslBids += 1;
    const plan = planTdslHybridArbitration(tdslRes, ctx);
    if (plan && benReady) {
      try {
        const neural = await ben.bidEvaluation(ctx);
        const arbiterCandidates = buildArbitrationCandidates(plan, neural.ranked);
        const searchResult = await globalThis.HybridWorkerCore.evaluateDecision(
          {
            phase: "bid",
            seed,
            candidates: arbiterCandidates,
            anchorId: plan.anchorId,
            restrictedPool: true,
            context: buildSearchContext(ctx, "bid"),
            options: MATCH_OPTIONS,
          },
          ddsBridge,
          suitcBridge,
        );
        const arb = selectArbitratedBid({ plan, tdslResult: tdslRes, searchResult, context: ctx });
        if (arb?.overridden) {
          telemetry.webArbiterOverrides += 1;
          return arb.action;
        }
      } catch {
        // Keep TDSL bid on arbitration failure
      }
    }
    return tdslRes.action;
  }
  telemetry.webFallbackBids += 1;
  if (benReady) {
    try {
      const neural = await ben.bidEvaluation(ctx);
      const res = await globalThis.HybridWorkerCore.evaluateDecision(
        {
          phase: "bid",
          seed,
          candidates: neural.ranked,
          context: buildSearchContext(ctx, "bid"),
          options: MATCH_OPTIONS,
        },
        ddsBridge,
        suitcBridge,
      );
      return actionForBidId(res.selected);
    } catch {
      // Fall through to pass
    }
  }
  return { type: "pass" };
}

async function chooseWebCard(state, seat, roomTag) {
  const legal = legalCards(state.currentHands[seat], state.trick);
  if (legal.length === 1) return legal[0];
  const ctx = buildWebContext(state, seat);
  const seed = stableSeed(state.board, roomTag, state.trickHistory.length * 4 + state.trick.length, seat);
  const candidates = benReady ? (await ben.playEvaluation(ctx)).ranked : buildUniformCandidates(legal);
  const res = await globalThis.HybridWorkerCore.evaluateDecision(
    {
      phase: "play",
      seed,
      candidates,
      context: buildSearchContext(ctx, "play"),
      options: MATCH_OPTIONS,
    },
    ddsBridge,
    suitcBridge,
  );
  return legal.includes(res.selected) ? res.selected : legal[0];
}

async function chooseMicroBridgeBid(state, seat) {
  const res = mbBidder.chooseBid({
    seat,
    hand: state.currentHands[seat],
    auctionLog: state.auctionLog,
    dealer: state.dealer,
    vulnerability: state.vulnerability,
    teamMode: 1,
    blevel: 2,
  });
  if (res.source?.startsWith("SAYC Table")) telemetry.mbSaycBids += 1;
  else telemetry.mbFallbackBids += 1;
  return { call: res.call, rule: res.rule };
}

async function chooseMicroBridgeCard(state, seat, roomTag) {
  const legal = legalCards(state.currentHands[seat], state.trick);
  if (legal.length === 1) return legal[0];
  const finesseCore = globalThis.MicroBridgeFinesseCore;
  const ctx = buildWebContext(state, seat);
  const searchCtx = buildSearchContext(ctx, "play");
  const seed = stableSeed(state.board, roomTag, state.trickHistory.length * 4 + state.trick.length, seat);
  const bfKeys = new Set();

  const ddsProxy = {
    get available() { return ddsBridge.available; },
    get cacheHits() { return ddsBridge.cacheHits; },
    get error() { return ddsBridge.error; },
    beginEvaluation() {},
    toPbn(hands) {
      const bfKey = finesseCore.buildFinesseCacheKey(hands, state.declarer, state.contract?.denomination, {
        leadSuit: state.trick.length ? cardSuit(state.trick[0].card) : null,
      });
      if (bfKey) bfKeys.add(bfKey);
      const rewritten = finesseCore.neutralizeSpecialFinesseInWorld(hands, {
        declarer: state.declarer,
        trick: state.trick,
        playLevel: 4,
      });
      if (rewritten.applied) telemetry.mbSpecialFinesseRewrites += 1;
      return ddsBridge.toPbn(rewritten.hands);
    },
    calcTable(pbn, timeoutMs) { return ddsBridge.calcTable(pbn, timeoutMs); },
    solvePlays(position, timeoutMs) { return ddsBridge.solvePlays(position, timeoutMs); },
  };

  const origLogL = globalThis.BeliefStateCore.beliefStateLogLikelihood;
  globalThis.BeliefStateCore.beliefStateLogLikelihood = (fullWorld, constraints, seats, opts) => {
    const base = origLogL(fullWorld, constraints, seats, opts);
    const check = finesseCore.hasNoEightCardMajorFitViolation(fullWorld, {
      declarer: state.declarer,
      contract: state.contract,
      seat,
      auctionLog: state.auctionLog,
    });
    if (check.violated) {
      telemetry.mbNoMajorFitPenalties += 1;
      return base + check.penalty;
    }
    return base;
  };

  let res;
  try {
    res = await globalThis.HybridWorkerCore.evaluateDecision(
      {
        phase: "play",
        seed,
        candidates: buildUniformCandidates(legal),
        context: searchCtx,
        options: { ...MATCH_OPTIONS, playLevel: 4 },
      },
      ddsProxy,
      suitcBridge,
    );
  } finally {
    globalThis.BeliefStateCore.beliefStateLogLikelihood = origLogL;
  }

  telemetry.mbTwoWayFinesseWorlds += bfKeys.size;
  const strat = rankCandidatesMicroBridge(res.candidates || [], { ...state, seat }, {
    ...DEFAULT_CONVENTIONS,
    teamMode: 1,
  });
  if (strat.strategyNote.includes("Defer Finesse")) telemetry.mbDeferFinesse += 1;
  if (strat.strategyNote.includes("Hold Last Trump")) telemetry.mbHoldLastTrump += 1;
  if (strat.strategyNote.includes("from AK") || strat.strategyNote.includes("4th Best") || strat.strategyNote.includes("Encourage") || strat.strategyNote.includes("Discourage") || strat.strategyNote.includes("count")) {
    telemetry.mbLeadOrSignalNotes += 1;
  }
  return legal.includes(strat.selected) ? strat.selected : (legal.includes(res.selected) ? res.selected : legal[0]);
}

async function playRoom(deal, nsEngine, roomTag) {
  const ewEngine = nsEngine === "MB" ? "WEB" : "MB";
  const engineForSeat = (seat) => ((seat % 2 === 0) ? nsEngine : ewEngine);

  const state = {
    board: deal.board,
    dealer: deal.dealer,
    vulnerability: deal.vulnerability,
    initialHands: deal.hands.map((h) => [...h]),
    currentHands: deal.hands.map((h) => [...h]),
    auctionLog: [],
    contract: null,
    declarer: null,
    trick: [],
    trickHistory: [],
    nsTricks: 0,
    ewTricks: 0,
  };

  mbBidder.reset();
  let st = auctionStatus(state.auctionLog, state.dealer);
  let guard = 0;
  while (!st.complete && guard < 60) {
    guard += 1;
    const seat = st.nextSeat;
    const eng = engineForSeat(seat);
    let call;
    let rule = null;
    if (eng === "MB") {
      const r = await chooseMicroBridgeBid(state, seat);
      call = r.call;
      rule = r.rule;
    } else {
      call = await chooseWebBid(state, seat, roomTag);
    }
    if (!isCallLegal(call, state.auctionLog, state.dealer)) call = { type: "pass" };
    mbBidder.recordCall(call, seat, { rule });
    state.auctionLog.push({ ...call, seat });
    st = auctionStatus(state.auctionLog, state.dealer);
  }

  if (!st.contract) {
    return {
      contractStr: "Pass",
      declarer: null,
      declTricks: 0,
      nsScore: 0,
      auction: state.auctionLog.map((c) => formatBidToken(c, { ascii: true })).join(" "),
    };
  }

  state.contract = st.contract;
  state.declarer = st.declarer;
  let leader = (state.declarer + 1) % 4;

  for (let t = 0; t < 13; t += 1) {
    state.trick = [];
    for (let i = 0; i < 4; i += 1) {
      const seat = (leader + i) % 4;
      const eng = engineForSeat(seat);
      const card = eng === "MB"
        ? await chooseMicroBridgeCard(state, seat, roomTag)
        : await chooseWebCard(state, seat, roomTag);
      state.currentHands[seat] = state.currentHands[seat].filter((c) => c !== card);
      state.trick.push({ seat, card });
    }
    const winner = trickWinner(state.trick, state.contract.denomination);
    if (winner % 2 === 0) state.nsTricks += 1; else state.ewTricks += 1;
    state.trickHistory.push({ winner, cards: [...state.trick] });
    leader = winner;
  }

  const declIsNs = state.declarer % 2 === 0;
  const declTricks = declIsNs ? state.nsTricks : state.ewTricks;
  const vul = webIsVul(state.vulnerability, declIsNs ? 0 : 1);
  const webRes = webScoreContract(state.contract, state.contract.doubled || 0, declTricks, vul);
  const mbRaw = mbScoreContract(state.contract, declTricks, vul);
  const rawScore = typeof webRes === "number" ? webRes : webRes.score;
  if (rawScore !== mbRaw) {
    console.warn(`SCORE MISMATCH bd ${deal.board} ${roomTag}: web=${rawScore} mb=${mbRaw}`);
  }
  const nsScore = declIsNs ? rawScore : -rawScore;

  return {
    contractStr: mbFormatContract(state.contract, state.declarer, { ascii: true }),
    declarer: SEAT_LETTERS[state.declarer],
    declTricks,
    nsScore,
    auction: state.auctionLog.map((c) => formatBidToken(c, { ascii: true })).join(" "),
  };
}

const SEED = 20261224;
const BOARDS = 16;
console.log(`Starting ${BOARDS}-board Duplicate IMP Team Match: MicroBridge vs Web (BEN ONNX=${benReady}, TDSL=brill_minus, DDS+SuitC WASM)`);
console.log("Open Room: MicroBridge N/S vs Web E/W | Closed Room: Web N/S vs MicroBridge E/W");
console.log("IMP sign: + = MicroBridge wins IMPs, - = Web wins IMPs\n");

let totalMbImps = 0;
let totalWebImps = 0;
const rows = [];
const t0 = Date.now();

for (let board = 1; board <= BOARDS; board += 1) {
  const deal = dealFromSeed(SEED, board);
  const bt0 = Date.now();
  const open = await playRoom(deal, "MB", "open");
  const closed = await playRoom(deal, "WEB", "closed");
  const diff = open.nsScore - closed.nsScore;
  const imps = scoreDiffToImps(diff);
  if (imps > 0) totalMbImps += imps;
  else if (imps < 0) totalWebImps += Math.abs(imps);
  rows.push({ board, vul: deal.vulnerability, dealer: SEAT_LETTERS[deal.dealer], open, closed, diff, imps });
  const sec = ((Date.now() - bt0) / 1000).toFixed(1);
  console.log(
    `Bd ${board} (${deal.vulnerability.padEnd(4)}, D:${SEAT_LETTERS[deal.dealer]}) | ` +
    `Open [MB NS]: ${open.contractStr.padEnd(7)} ${String(open.declTricks).padStart(2)}t (${String(open.nsScore).padStart(5)}) | ` +
    `Closed [Web NS]: ${closed.contractStr.padEnd(7)} ${String(closed.declTricks).padStart(2)}t (${String(closed.nsScore).padStart(5)}) | ` +
    `IMP: ${imps >= 0 ? "+" : ""}${imps} (${sec}s)`,
  );
  console.log(`   Open auction:   ${open.auction}`);
  console.log(`   Closed auction: ${closed.auction}`);
}

console.log("\n=== FINAL TEAM SCORE ===");
console.log(`MicroBridge: ${totalMbImps} IMPs | Web: ${totalWebImps} IMPs | Net (MB - Web): ${totalMbImps - totalWebImps >= 0 ? "+" : ""}${totalMbImps - totalWebImps} IMPs (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
console.log("Telemetry:", JSON.stringify(telemetry));
process.exit(0);
