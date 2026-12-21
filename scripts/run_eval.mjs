import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "web");
const WEB_BASE_URL = pathToFileURL(WEB_DIR + "/").href;
globalThis.document = { baseURI: WEB_BASE_URL };

// Local file:// fetch shim for BenEngine, TdslBidder, and WASM files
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
  const injected = {
    require,
    __dirname: path.dirname(fullPath),
    __filename: fullPath,
    ...extraGlobals,
  };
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

loadScript("web/dds-core.js");
loadScript("web/suitc-core.js");
loadScript("web/belief-state-core.js");
loadScript("web/hybrid-worker-core.js");
loadScript("web/postmortem-core.js");

globalThis.require = require;
globalThis.__dirname = path.join(WEB_DIR, "assets/dds");
globalThis.__filename = path.join(WEB_DIR, "assets/dds/dds_web_wasm.js");
vm.runInThisContext(fs.readFileSync(path.join(WEB_DIR, "assets/dds/dds_web_wasm.js"), "utf8"), { filename: "dds_web_wasm.js" });
vm.runInThisContext(fs.readFileSync(path.join(WEB_DIR, "assets/suitc/suitc_web_wasm.js"), "utf8"), { filename: "suitc_web_wasm.js" });

const createDdsModule = globalThis.createDdsModule;
const createSuitCModule = globalThis.createSuitCModule;

const { BridgeGame, SEAT_LETTERS, DENOMINATION_SHORT, shuffleDeck, sortHand, cardSuit } = await import(pathToFileURL(path.join(WEB_DIR, "game.js")).href);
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
const { auditAuctionExplanations } = await import(pathToFileURL(path.join(WEB_DIR, "explanation-audit.js")).href);
const {
  DEFAULT_SEAT_API_URL,
  formatSeatHand,
  formatSeatAuction,
  formatSeatMeanings,
  formatSeatPlayed,
  parseSeatBid,
  parseSeatCard,
} = await import(pathToFileURL(path.join(WEB_DIR, "seat-api.js")).href);

const VUL_CYCLE = [
  "None", "NS", "EW", "Both",
  "NS", "EW", "Both", "None",
  "EW", "Both", "None", "NS",
  "Both", "None", "NS", "EW",
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateDeal(boardNum) {
  const rng = mulberry32(Math.imul(boardNum, 2654435761) >>> 0);
  const deck = shuffleDeck(rng);
  const dealer = (boardNum - 1) % 4;
  const hands = [[], [], [], []];
  const first = (dealer + 1) % 4;
  let k = 0;
  for (let r = 0; r < 13; r += 1) {
    for (let o = 0; o < 4; o += 1) {
      hands[(first + o) % 4].push(deck[k++]);
    }
  }
  for (let s = 0; s < 4; s += 1) hands[s] = sortHand(hands[s]);
  return {
    boardNum,
    dealer,
    vulnerability: VUL_CYCLE[(boardNum - 1) % 16],
    hands,
  };
}

function stableSeed(ctx) {
  let h = 2166136261 >>> 0;
  const key = `${ctx.dealNumber}|${ctx.seat}|${ctx.auctionLog.length}|${ctx.trickHistory.length}|${ctx.trick.length}`;
  for (let i = 0; i < key.length; i += 1) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

function buildSearchContext(context, phase) {
  const played = [];
  const playedBySeat = [0, 0, 0, 0];
  for (const trick of context.trickHistory || []) {
    for (const play of trick.cards || []) {
      played.push(play.card);
      playedBySeat[play.seat] += 1;
    }
  }
  for (const play of context.trick || []) {
    played.push(play.card);
    playedBySeat[play.seat] += 1;
  }
  const playedSet = new Set(played);
  const initial = context.initialHands;
  const currentHand = (seat) => (initial ? initial[seat].filter((card) => !playedSet.has(card)) : null);
  const visibleHands = [null, null, null, null];
  visibleHands[context.seat] = [...context.cards];
  if (context.contract && context.declarer != null && context.dummy != null) {
    const dummyExposed = (context.trickHistory?.length ?? 0) > 0 || (context.trick?.length ?? 0) > 0;
    if (context.seat % 2 === context.declarer % 2) {
      visibleHands[context.declarer] = currentHand(context.declarer) || visibleHands[context.declarer];
      visibleHands[context.dummy] = currentHand(context.dummy) || visibleHands[context.dummy];
    } else if (dummyExposed) {
      visibleHands[context.dummy] = currentHand(context.dummy);
    }
  }
  const handSizes = initial
    ? initial.map((hand, seat) => hand.length - playedBySeat[seat])
    : Array(4).fill(context.cards.length);

  const rawLog = context.auctionLog || [];
  const annotatedLog = tdsl?.tree ? annotateAuctionWithTdsl(tdsl.tree, rawLog) : rawLog;

  return {
    phase,
    seat: context.seat,
    cards: [...context.cards],
    dealer: context.dealer,
    vulnerability: context.vulnerability,
    auctionLog: annotatedLog,
    legalBidIds: context.legalBidIds,
    currentLevel: context.currentLevel,
    currentDenomination: context.currentDenomination,
    doubled: context.doubled,
    currentBidder: context.currentBidder,
    partnerBid: context.partnerBid,
    contract: context.contract,
    declarer: context.declarer,
    dummy: context.dummy,
    trick: context.trick || [],
    trickHistory: context.trickHistory || [],
    visibleHands,
    handSizes,
    playedCards: played,
  };
}

async function fetchBrill(endpoint, params) {
  const url = new URL(`${DEFAULT_SEAT_API_URL}/${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const resp = await origFetch(url.href, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(45000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      return await resp.json();
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
  }
  throw lastErr;
}

const ddsBridge = new globalThis.DDSBridgeCore.DDSBridge({
  factory: createDdsModule,
  wasmBinary: fs.readFileSync(path.join(WEB_DIR, "assets/dds/dds_web_wasm.wasm")),
});
await ddsBridge.init();

const suitcBridge = new globalThis.SuitCBridgeCore.SuitCBridge({
  factory: createSuitCModule,
  wasmBinary: fs.readFileSync(path.join(WEB_DIR, "assets/suitc/suitc_web_wasm.wasm")),
});
await suitcBridge.init();

const tdsl = new TdslBidder({ url: new URL("assets/systems/brill_minus.tdsl", WEB_BASE_URL).href });
await tdsl.init();

const ben = new BenEngine({ baseURL: WEB_BASE_URL });
const ortMod = await import(pathToFileURL(path.join(WEB_DIR, "assets/ort/ort.wasm.min.mjs")).href);
const nmOrt = path.join(ROOT, "node_modules/onnxruntime-web/dist");
const ortDir = fs.existsSync(path.join(nmOrt, "ort-wasm-simd-threaded.wasm")) ? nmOrt : path.join(WEB_DIR, "assets/ort");
ben.configureRuntime = () => {
  ortMod.env.wasm.numThreads = 1;
  ortMod.env.wasm.wasmPaths = ortDir + "/";
};
await ben.init();

const hybridOptions = normalizeHybridOptions();

function buildGameContext(game, deal, seat) {
  const partnerSeat = (seat + 2) % 4;
  const partnerBid = game.auctionLog.some((e) => e.seat === partnerSeat && e.type === "bid");
  return {
    seat,
    cards: [...game.hands[seat]],
    initialHands: game.initialHands,
    dealer: game.dealer,
    dealNumber: deal.boardNum,
    vulnerability: deal.vulnerability,
    auctionLog: game.auctionLog,
    legalBidIds: (() => {
      const ids = [bidIdForAction({ type: "pass" })];
      if (game.canDoubleForSeat(seat)) ids.push(bidIdForAction({ type: "double" }));
      if (game.canRedoubleForSeat(seat)) ids.push(bidIdForAction({ type: "redouble" }));
      const curRank = game.highestBid ? (game.highestBid.level - 1) * 5 + game.highestBid.denomination : -1;
      for (let l = 1; l <= 7; l += 1) {
        for (let d = 0; d < 5; d += 1) {
          if ((l - 1) * 5 + d > curRank) ids.push(bidIdForAction({ type: "bid", level: l, denomination: d }));
        }
      }
      return ids;
    })(),
    currentLevel: game.highestBid?.level ?? 0,
    currentDenomination: game.highestBid?.denomination ?? -1,
    doubled: game.doubled,
    currentBidder: game.highestBid?.seat ?? -1,
    partnerBid,
    contract: game.contract ? { ...game.contract, declarer: game.declarer } : null,
    declarer: game.declarer,
    dummy: game.dummy,
    trick: game.trick,
    trickHistory: game.trickHistory,
  };
}

let arbiterEnabled = true;
let arbiterTriggers = 0;
let arbiterOverrides = 0;

async function chooseLocalBid(ctx) {
  const tdslRes = await tdsl.evaluate(ctx);
  if (tdslRes?.matched) {
    if (arbiterEnabled) {
      const plan = planTdslHybridArbitration(tdslRes, ctx);
      if (plan) {
        arbiterTriggers += 1;
        try {
          const neural = await ben.bidEvaluation(ctx);
          const arbiterCandidates = buildArbitrationCandidates(plan, neural.ranked);
          const searchResult = await globalThis.HybridWorkerCore.evaluateDecision(
            {
              phase: "bid",
              seed: stableSeed(ctx),
              candidates: arbiterCandidates,
              anchorId: plan.anchorId,
              restrictedPool: true,
              context: buildSearchContext(ctx, "bid"),
              options: hybridOptions,
            },
            ddsBridge,
            suitcBridge,
          );
          const arbitrated = selectArbitratedBid({ plan, tdslResult: tdslRes, searchResult, context: ctx });
          if (arbitrated?.overridden) {
            arbiterOverrides += 1;
            return arbitrated.action;
          }
        } catch {
          // Keep TDSL call on arbitration failure
        }
      }
    }
    return tdslRes.action;
  }
  const neural = await ben.bidEvaluation(ctx);
  const res = await globalThis.HybridWorkerCore.evaluateDecision(
    {
      phase: "bid",
      seed: stableSeed(ctx),
      candidates: neural.ranked,
      context: buildSearchContext(ctx, "bid"),
      options: hybridOptions,
    },
    ddsBridge,
    suitcBridge,
  );
  const rawAction = actionForBidId(res.selected);
  const syn = explainFallbackBid(rawAction, ctx.auctionLog, ctx.seat);
  return { ...rawAction, alert: syn.alert, means: syn.means, requires: syn.requires, explanation: syn.explanation };
}

async function chooseLocalCard(ctx) {
  const legal = ctx.trick.length
    ? (() => {
        const ls = cardSuit(ctx.trick[0].card);
        const f = ctx.cards.filter((c) => cardSuit(c) === ls);
        return f.length ? f : [...ctx.cards];
      })()
    : [...ctx.cards];
  if (legal.length === 1) return { card: legal[0], suitcSolves: 0, suitcTiebreak: 0 };
  const neural = await ben.playEvaluation(ctx);
  const res = await globalThis.HybridWorkerCore.evaluateDecision(
    {
      phase: "play",
      seed: stableSeed(ctx),
      candidates: neural.ranked,
      context: buildSearchContext(ctx, "play"),
      options: hybridOptions,
    },
    ddsBridge,
    suitcBridge,
  );
  return {
    card: res.selected,
    suitcSolves: res.stats?.suitcSolves || 0,
    suitcTiebreak: res.stats?.suitcTiebreak ? 1 : 0,
  };
}

async function chooseBrillBid(ctx) {
  const params = {
    hand: formatSeatHand(ctx.initialHands[ctx.seat]),
    seat: SEAT_LETTERS[ctx.seat],
    dealer: SEAT_LETTERS[ctx.dealer],
    ctx: formatSeatAuction(ctx.auctionLog),
    vul: ctx.vulnerability || "None",
    matchtype: "IMP",
    board: String(ctx.dealNumber),
  };
  const meanings = formatSeatMeanings(ctx.auctionLog, ctx.seat, false);
  if (meanings) params.meanings = meanings;
  const data = await fetchBrill("bid", params);
  const action = parseSeatBid(data.bid);
  return {
    ...action,
    ...(data.explanation ? { explanation: String(data.explanation).trim() } : {}),
    ...(data.requires ? { requires: String(data.requires).trim() } : {}),
    ...(data.alert ? { alert: true } : {}),
  };
}

async function chooseBrillCard(ctx) {
  const isOpeningLead = ctx.trickHistory.length === 0 && ctx.trick.length === 0;
  const dealer = SEAT_LETTERS[ctx.dealer];
  const auctionStr = formatSeatAuction(ctx.auctionLog);
  const vul = ctx.vulnerability || "None";
  const board = String(ctx.dealNumber);
  let endpoint;
  let params;
  let askingSeat;
  if (isOpeningLead) {
    endpoint = "lead";
    askingSeat = ctx.seat;
    params = {
      hand: formatSeatHand(ctx.initialHands[ctx.seat]),
      seat: SEAT_LETTERS[ctx.seat],
      dealer,
      ctx: auctionStr,
      vul,
      matchtype: "IMP",
      board,
    };
  } else {
    endpoint = "play";
    askingSeat = ctx.seat === ctx.dummy ? ctx.declarer : ctx.seat;
    params = {
      hand: formatSeatHand(ctx.initialHands[askingSeat]),
      dummy: formatSeatHand(ctx.initialHands[ctx.dummy]),
      played: formatSeatPlayed(ctx.trickHistory, ctx.trick),
      seat: SEAT_LETTERS[askingSeat],
      dealer,
      ctx: auctionStr,
      vul,
      matchtype: "IMP",
      board,
    };
  }
  const meanings = formatSeatMeanings(ctx.auctionLog, askingSeat, false);
  if (meanings) params.meanings = meanings;
  const data = await fetchBrill(endpoint, params);
  return parseSeatCard(data.card);
}

async function playRoom(deal, localSide, roomLabel) {
  const game = new BridgeGame();
  game.startPresetDeal({ dealer: deal.dealer, hands: deal.hands.map((h) => [...h]) }, deal.boardNum);
  let suitcSolves = 0;
  let suitcWasmDecisions = 0;

  while (game.phase === "bidding") {
    const seat = game.currentPlayer;
    const ctx = buildGameContext(game, deal, seat);
    const action = seat % 2 === localSide ? await chooseLocalBid(ctx) : await chooseBrillBid(ctx);
    if (!game.bid(action)) {
      game.bid({ type: "pass" });
    }
  }

  while (game.phase === "playing") {
    if (game.trickClosed) {
      game.clearTrick();
      continue;
    }
    const seat = game.currentPlayer;
    const ctx = buildGameContext(game, deal, seat);
    let card;
    if (seat % 2 === localSide) {
      const res = await chooseLocalCard(ctx);
      card = res.card;
      suitcSolves += res.suitcSolves;
      suitcWasmDecisions += res.suitcTiebreak;
    } else {
      card = await chooseBrillCard(ctx);
    }
    if (!game.play(card, seat)) {
      const fallback = game.legalCards(seat)[0];
      game.play(fallback, seat);
    }
  }

  const localSeats = localSide === 0 ? [0, 2] : [1, 3];
  const audit = auditAuctionExplanations(game.auctionLog, game.initialHands, localSeats);
  const auctionStr = game.auctionLog
    .filter((e) => e.seat != null)
    .map((e) => `${SEAT_LETTERS[e.seat]}:${e.type === "pass" ? "P" : e.type === "double" ? "X" : e.type === "redouble" ? "XX" : e.text}`)
    .join(" ");

  const analysis = await globalThis.PostmortemCore.analyzeBoard(
    {
      hands: game.initialHands,
      vulnerability: deal.vulnerability,
      contract: game.contract ? { ...game.contract, declarer: game.declarer } : null,
      doubled: game.doubled,
      trickHistory: game.trickHistory,
    },
    ddsBridge,
  );

  const contract = game.contract
    ? `${game.contract.level}${DENOMINATION_SHORT[game.contract.denomination]}${game.doubled === 1 ? " X" : game.doubled === 2 ? " XX" : ""}`
    : "Pass";
  const declarer = game.declarer != null ? SEAT_LETTERS[game.declarer] : "-";
  const tricks = game.contract ? game.tricks[game.declarer % 2] : 0;
  const nsScore = game.contract ? analysis.play.actualScoreNs : 0;
  const mistakes = (analysis.play?.mistakes || [])
    .filter((m) => (m.seat % 2) === localSide)
    .map((m) => ({ ...m, room: roomLabel }));

  return {
    contract,
    declarer,
    tricks,
    nsScore,
    auctionStr,
    audit,
    par: analysis.par,
    ddTricks: analysis.play?.ddTricks ?? 0,
    mistakes,
    suitcSolves,
    suitcWasmDecisions,
  };
}

// Parse CLI args
const args = process.argv.slice(2);
let outPath = null;
const boardNums = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--out") {
    outPath = args[++i];
  } else if (args[i] === "--no-arbiter") {
    arbiterEnabled = false;
  } else {
    const n = Number(args[i]);
    if (Number.isInteger(n) && n > 0) boardNums.push(n);
  }
}

let totalImp = 0;
let totalConsistent = 0;
let totalChecked = 0;
let totalSuitcSolves = 0;
let totalSuitcWasmDecisions = 0;
const results = [];

for (const boardNum of boardNums) {
  const deal = generateDeal(boardNum);
  const open = await playRoom(deal, 0, "Open");
  const closed = await playRoom(deal, 1, "Closed");
  const imp = globalThis.PostmortemCore.scoreDiffToImps(open.nsScore - closed.nsScore);
  totalImp += imp;
  const consistent = open.audit.consistentCount + closed.audit.consistentCount;
  const checked = open.audit.checkedCount + closed.audit.checkedCount;
  totalConsistent += consistent;
  totalChecked += checked;
  totalSuitcSolves += open.suitcSolves + closed.suitcSolves;
  totalSuitcWasmDecisions += open.suitcWasmDecisions + closed.suitcWasmDecisions;

  const allMistakes = [...open.mistakes, ...closed.mistakes];
  const mistakeNote = allMistakes.length
    ? `\n   [PLAY MISTAKES] ${allMistakes.map((m) => `${m.room} T${m.trick}:${m.role}(${m.seatShort}) ${m.playedLabel}->${(m.bestLabels || []).join("/")} (-${m.costImps} IMP)`).join(" | ")}`
    : "";

  const auditFails = [
    ...open.audit.items.filter((x) => x.status === "inconsistent").map((x) => `Open ${x.seatLetter}:${x.callText} (${x.violations.join("; ")})`),
    ...closed.audit.items.filter((x) => x.status === "inconsistent").map((x) => `Closed ${x.seatLetter}:${x.callText} (${x.violations.join("; ")})`),
  ];
  const auditNote = auditFails.length ? `\n   [AUDIT FAIL] ${auditFails.join(" | ")}` : "";

  console.log(
    `#${boardNum} (${SEAT_LETTERS[deal.dealer]}/${deal.vulnerability}) | Open(NS): ${open.contract} ${open.declarer} (${open.tricks}t, ${open.nsScore >= 0 ? "+" : ""}${open.nsScore}) | Closed(EW): ${closed.contract} ${closed.declarer} (${closed.tricks}t, ${closed.nsScore >= 0 ? "+" : ""}${closed.nsScore}) | IMP: ${imp >= 0 ? "+" : ""}${imp} | Audit: ${consistent}/${checked} | Par: ${open.par.label}${mistakeNote}${auditNote}`,
  );

  results.push({
    boardNum,
    dealer: SEAT_LETTERS[deal.dealer],
    vulnerability: deal.vulnerability,
    hands: deal.hands.map((h) => formatSeatHand(h)),
    open,
    closed,
    imp,
    par: open.par,
  });
}

console.log(
  `\n=== SUMMARY (${boardNums[0]}–${boardNums[boardNums.length - 1]}) ===\nTotal IMP: ${totalImp >= 0 ? "+" : ""}${totalImp} | Audit: ${totalConsistent}/${totalChecked} | SuitC solves: ${totalSuitcSolves} (WASM tiebreaks: ${totalSuitcWasmDecisions}) | Arbiter: ${arbiterOverrides}/${arbiterTriggers} overrides`,
);

if (outPath) {
  fs.writeFileSync(
    outPath,
    JSON.stringify({ boardNums, totalImp, totalConsistent, totalChecked, totalSuitcSolves, totalSuitcWasmDecisions, arbiterTriggers, arbiterOverrides, results }, null, 2),
  );
}
