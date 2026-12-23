import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import {
  NORTH, EAST, SOUTH, WEST,
  CLUBS, DIAMONDS, HEARTS, SPADES, NT,
  makeCard,
  dealFromSeed,
  auctionStatus,
  isCallLegal,
  legalCards,
  trickWinner,
  formatBidToken,
  formatContract,
  formatCardSymbol,
} from "../js/mb-core.js";
import { evaluateMicroBridgeHand } from "../js/mb-hand-eval.js";
import { MicroBridgeBidder } from "../js/mb-bidding.js";

// 1. Hand evaluation unit tests
const hand4333 = [
  makeCard(SPADES, 14), makeCard(SPADES, 10), makeCard(SPADES, 5), makeCard(SPADES, 2),
  makeCard(HEARTS, 13), makeCard(HEARTS, 8), makeCard(HEARTS, 3),
  makeCard(DIAMONDS, 12), makeCard(DIAMONDS, 7), makeCard(DIAMONDS, 4),
  makeCard(CLUBS, 11), makeCard(CLUBS, 6), makeCard(CLUBS, 2),
];
const e4333 = evaluateMicroBridgeHand(hand4333);
assert.equal(e4333.rawHcp, 10);
assert.equal(e4333.dp, 0, "4333 has 0 DP (clamped from -1)");
assert.equal(e4333.balanced, true);
assert.equal(e4333.shapeStr, "4-3-3-3");

const handSingK = [
  makeCard(SPADES, 13),
  makeCard(HEARTS, 14), makeCard(HEARTS, 13), makeCard(HEARTS, 12), makeCard(HEARTS, 5),
  makeCard(DIAMONDS, 14), makeCard(DIAMONDS, 9), makeCard(DIAMONDS, 6), makeCard(DIAMONDS, 3),
  makeCard(CLUBS, 8), makeCard(CLUBS, 7), makeCard(CLUBS, 5), makeCard(CLUBS, 2),
];
const eSingK = evaluateMicroBridgeHand(handSingK);
assert.equal(eSingK.rawHcp, 16);
assert.equal(eSingK.hcp, 15, "Singleton K should deduct 1 HCP");
console.log("1. Hand evaluation tests OK (4333, singleton K)");

// 2. Binary BIDTBL00..48.SAY bidding engine tests
const bidtblBytes = new Uint8Array(fs.readFileSync(path.resolve("microbridge/assets/bidtbl.say.bin")));
const alerts = JSON.parse(fs.readFileSync(path.resolve("microbridge/assets/alert.json"), "utf8"));
const bidder = new MicroBridgeBidder({ bidtblBytes, alerts });

// Classic 16 HCP balanced hand -> should open 1NT from SAYC table!
const hand1NT = [
  makeCard(SPADES, 14), makeCard(SPADES, 10), makeCard(SPADES, 6), makeCard(SPADES, 3),
  makeCard(HEARTS, 13), makeCard(HEARTS, 12), makeCard(HEARTS, 5),
  makeCard(DIAMONDS, 14), makeCard(DIAMONDS, 11), makeCard(DIAMONDS, 4),
  makeCard(CLUBS, 12), makeCard(CLUBS, 7), makeCard(CLUBS, 2),
];
bidder.reset();
const open1 = bidder.chooseBid({ seat: NORTH, hand: hand1NT, auctionLog: [], dealer: NORTH, vulnerability: "None" });
console.log(`   16 HCP balanced opening: ${formatBidToken(open1.call)} (${open1.source})`);
assert.equal(formatBidToken(open1.call), "1NT", `Expected 1NT, got ${formatBidToken(open1.call)}`);

// 14 HCP 5-card Spade suit -> 1S
const hand1S = [
  makeCard(SPADES, 14), makeCard(SPADES, 13), makeCard(SPADES, 11), makeCard(SPADES, 6), makeCard(SPADES, 2),
  makeCard(HEARTS, 12), makeCard(HEARTS, 8), makeCard(HEARTS, 3),
  makeCard(DIAMONDS, 14), makeCard(DIAMONDS, 5), makeCard(DIAMONDS, 2),
  makeCard(CLUBS, 9), makeCard(CLUBS, 4),
];
bidder.reset();
const open2 = bidder.chooseBid({ seat: NORTH, hand: hand1S, auctionLog: [], dealer: NORTH, vulnerability: "None" });
console.log(`   14 HCP 5-card Spades opening: ${formatBidToken(open2.call)} (${open2.source})`);
assert.equal(formatBidToken(open2.call), "1♠", `Expected 1♠, got ${formatBidToken(open2.call)}`);

// 1NT - Pass - 10 HCP 4-4 majors -> Stayman 2C
const handStayman = [
  makeCard(SPADES, 13), makeCard(SPADES, 10), makeCard(SPADES, 5), makeCard(SPADES, 2),
  makeCard(HEARTS, 14), makeCard(HEARTS, 11), makeCard(HEARTS, 6), makeCard(HEARTS, 3),
  makeCard(DIAMONDS, 9), makeCard(DIAMONDS, 4), makeCard(DIAMONDS, 2),
  makeCard(CLUBS, 11), makeCard(CLUBS, 7),
];
bidder.reset();
const auct = [];
const bOpen = bidder.chooseBid({ seat: NORTH, hand: hand1NT, auctionLog: auct, dealer: NORTH, vulnerability: "None" });
bidder.recordCall(bOpen.call, NORTH, { rule: bOpen.rule });
auct.push(bOpen.call);
const bPass = { type: "pass" };
bidder.recordCall(bPass, EAST);
auct.push(bPass);
const bResp = bidder.chooseBid({ seat: SOUTH, hand: handStayman, auctionLog: auct, dealer: NORTH, vulnerability: "None" });
console.log(`   1NT - Pass - 10 HCP 4-4 majors: ${formatBidToken(bResp.call)} (${bResp.source}) alert="${bResp.alert}"`);

// Run full 4-AI auctions on 6 seeded deals
let playableDeal = null;
for (let board = 1; board <= 6; board += 1) {
  const deal = dealFromSeed(202612, board);
  const flat = deal.hands.flat();
  assert.equal(flat.length, 52);
  assert.equal(new Set(flat).size, 52);
  bidder.reset();
  const log = [];
  let st = auctionStatus(log, deal.dealer);
  let guard = 0;
  while (!st.complete && guard < 60) {
    guard += 1;
    const res = bidder.chooseBid({
      seat: st.nextSeat,
      hand: deal.hands[st.nextSeat],
      auctionLog: log,
      dealer: deal.dealer,
      vulnerability: deal.vulnerability,
    });
    assert.ok(isCallLegal(res.call, log, deal.dealer), `Illegal call ${formatBidToken(res.call)} on board ${board}`);
    bidder.recordCall(res.call, st.nextSeat, { rule: res.rule });
    log.push({ ...res.call, alert: res.alert });
    st = auctionStatus(log, deal.dealer);
  }
  assert.ok(st.complete, `Auction on board ${board} did not terminate`);
  console.log(`   Board ${board} (${deal.vulnerability}): ${log.map((c) => formatBidToken(c)).join(" ")} -> ${formatContract(st.contract, st.declarer)}`);
  if (!playableDeal && st.contract) {
    playableDeal = { ...deal, auctionLog: log, contract: st.contract, declarer: st.declarer };
  }
}
console.log("2. Binary SAYC bidding engine tests OK");

// 3. Test DDS WASM + SuitC WASM + HybridWorkerCore single-dummy play loop (full 13 tricks!)
const ctx = {
  console, WebAssembly, Uint8Array, Int32Array, Uint32Array, Float64Array, Float32Array,
  ArrayBuffer, DataView, TextDecoder, TextEncoder, performance, URL, Math, JSON,
  setTimeout, clearTimeout, Promise,
  WorkerGlobalScope: function WorkerGlobalScope() {},
  importScripts: () => {},
  location: { href: "http://localhost/microbridge/js/search-worker.js" },
};
ctx.self = ctx;
ctx.globalThis = ctx;
for (const file of [
  "microbridge/assets/dds/dds_web_wasm.js",
  "microbridge/js/dds-core.js",
  "microbridge/assets/suitc/suitc_web_wasm.js",
  "microbridge/js/suitc-core.js",
  "microbridge/js/belief-state-core.js",
  "microbridge/js/hybrid-worker-core.js",
]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), ctx, { filename: file });
}
const ddsMod = await ctx.createDdsModule({ wasmBinary: fs.readFileSync("microbridge/assets/dds/dds_web_wasm.wasm") });
const dds = new ctx.DDSBridgeCore.DDSBridge({ module: ddsMod });
await dds.init();

const suitc = new ctx.SuitCBridgeCore.SuitCBridge({
  factory: ctx.createSuitCModule,
  wasmBinary: fs.readFileSync("microbridge/assets/suitc/suitc_web_wasm.wasm"),
});
await suitc.init();

const curHands = playableDeal.hands.map((h) => [...h]);
const trickHistory = [];
let trick = [];
let leader = (playableDeal.declarer + 1) % 4;
let nsTricks = 0;
let ewTricks = 0;

for (let t = 0; t < 13; t += 1) {
  for (let i = 0; i < 4; i += 1) {
    const seat = (leader + i) % 4;
    const legal = legalCards(curHands[seat], trick);
    let card;
    if (legal.length === 1) {
      card = legal[0];
    } else {
      const dummy = (playableDeal.declarer + 2) % 4;
      const exposed = trickHistory.length > 0 || trick.length > 0;
      const vis = [null, null, null, null];
      vis[seat] = [...curHands[seat]];
      if (seat % 2 === playableDeal.declarer % 2) {
        vis[playableDeal.declarer] = [...curHands[playableDeal.declarer]];
        vis[dummy] = [...curHands[dummy]];
      } else if (exposed) {
        vis[dummy] = [...curHands[dummy]];
      }
      const res = await ctx.HybridWorkerCore.evaluateDecision({
        phase: "play",
        seed: 777 + t * 4 + i,
        candidates: legal.map((c, idx) => ({ id: c, card: c, score: 0.5 - idx * 0.001, probability: 1 / legal.length })),
        context: {
          phase: "play",
          seat,
          cards: [...curHands[seat]],
          dealer: playableDeal.dealer,
          auctionLog: playableDeal.auctionLog.map((c, idx) => ({ seat: (playableDeal.dealer + idx) % 4, type: c.type, ...(c.type === "bid" ? { level: c.level, denomination: c.denomination } : {}) })),
          contract: playableDeal.contract,
          declarer: playableDeal.declarer,
          dummy,
          trick: trick.map((x) => ({ ...x })),
          trickHistory: trickHistory.map((th) => ({ winner: th.winner, cards: th.cards.map((x) => ({ ...x })) })),
          visibleHands: vis,
          handSizes: curHands.map((h) => h.length),
          playedCards: [...trickHistory.flatMap((th) => th.cards.map((x) => x.card)), ...trick.map((x) => x.card)],
          vulnerability: playableDeal.vulnerability,
        },
        options: {
          enabled: true, dds: true, suitc: true, pimc: true, search: true,
          samples: 6, candidateCount: 13, timeBudgetMs: 400,
          searchWeight: 0.85, pimcWeight: 0.1, playouts: 1, maxExactWorlds: 512,
        },
      }, dds, suitc);
      card = res.selected;
      assert.ok(legal.includes(card), `Illegal card returned on trick ${t + 1} seat ${seat}`);
    }
    curHands[seat] = curHands[seat].filter((c) => c !== card);
    trick.push({ seat, card });
  }
  const winner = trickWinner(trick, playableDeal.contract.denomination);
  if (winner % 2 === 0) nsTricks += 1; else ewTricks += 1;
  trickHistory.push({ winner, cards: [...trick] });
  trick = [];
  leader = winner;
}
assert.equal(nsTricks + ewTricks, 13);
console.log(`3. DDS WASM + SuitC WASM + HybridWorkerCore 13-trick play OK! Contract ${formatContract(playableDeal.contract, playableDeal.declarer)} -> NS ${nsTricks} / EW ${ewTricks} (last trick: ${trickHistory[12].cards.map((x) => formatCardSymbol(x.card)).join(" ")})`);
