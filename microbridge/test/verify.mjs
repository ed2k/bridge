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
import { computeSuitWinnerLoserRuns, evaluateClaimOrConcede, suitMasksForHand } from "../js/mb-claim.js";
import {
  DEFAULT_CONVENTIONS,
  computePartScoreFactor,
  inferPartnerSignals,
  rankCandidatesMicroBridge,
  selectDefensiveSignal,
  selectOpeningLeadCard,
  shouldRelaxInfoForSafety,
} from "../js/mb-strategy.js";
import {
  applyEndgameTieBreakers,
  buildFinesseCacheKey,
  detectTwoWayFinessePatterns,
  hasNoEightCardMajorFitViolation,
  neutralizeSpecialFinesseInWorld,
} from "../js/mb-finesse.js";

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
// Regression: silent defender after 1D-P-1S-P-3S (nopBids >= 4) must NOT read responder's 4S raise node
{
  const d4 = dealFromSeed(20261224, 4);
  bidder.reset();
  const seq4 = [
    { type: "bid", level: 1, denomination: DIAMONDS, seat: WEST },
    { type: "pass", seat: NORTH },
    { type: "bid", level: 1, denomination: SPADES, seat: EAST },
    { type: "pass", seat: SOUTH },
    { type: "bid", level: 3, denomination: SPADES, seat: WEST },
  ];
  for (const c of seq4) bidder.recordCall(c, c.seat);
  const nCall = bidder.chooseBid({ seat: NORTH, hand: d4.hands[NORTH], auctionLog: seq4, dealer: d4.dealer, vulnerability: d4.vulnerability });
  assert.equal(nCall.call.type, "pass", `Expected silent defender North to pass after 1D P 1S P 3S, got ${formatBidToken(nCall.call)} (${nCall.source})`);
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

// 4. Test ported asmNtwlcl.pas & asmClaim.pas (mb-claim.js)
{
  const declMask = suitMasksForHand([makeCard(SPADES, 14), makeCard(SPADES, 13), makeCard(SPADES, 10)])[SPADES];
  const oppMask = suitMasksForHand([makeCard(SPADES, 12), makeCard(SPADES, 11), makeCard(SPADES, 9)])[SPADES];
  const runs = computeSuitWinnerLoserRuns(declMask, oppMask);
  assert.deepEqual(runs.ntw, [2, 1, 0], "AK vs QJ109 -> 2 top winners, 1 later winner");
  assert.deepEqual(runs.ntl, [0, 2, 1], "0 quick losers, then QJ losers, then 9 loser (exact asmNtwlcl indexing)");

  // Guaranteed NT claim (declarer holds top A,K in spades & hearts)
  const claimRes = evaluateClaimOrConcede({
    currentHands: [
      [makeCard(SPADES, 13), makeCard(HEARTS, 13)], // N dummy
      [makeCard(CLUBS, 14), makeCard(DIAMONDS, 14)], // E
      [makeCard(SPADES, 14), makeCard(HEARTS, 14)], // S declarer
      [makeCard(CLUBS, 13), makeCard(DIAMONDS, 13)], // W
    ],
    declarer: SOUTH,
    contract: { level: 3, denomination: NT, doubled: 0 },
    leader: SOUTH,
  });
  assert.equal(claimRes.flag, 1, "Should allow NT claim with all top winners");
  assert.equal(claimRes.type, "claim");

  // Should NOT allow trump claim when opponent still holds a trump
  const noTrumpClaim = evaluateClaimOrConcede({
    currentHands: [
      [makeCard(SPADES, 13), makeCard(HEARTS, 14)],
      [makeCard(SPADES, 2), makeCard(CLUBS, 3)],
      [makeCard(SPADES, 14), makeCard(HEARTS, 13)],
      [makeCard(DIAMONDS, 4), makeCard(CLUBS, 4)],
    ],
    declarer: SOUTH,
    contract: { level: 4, denomination: SPADES, doubled: 0 },
    leader: SOUTH,
  });
  assert.equal(noTrumpClaim.flag, 0, "Must not claim while opponent still holds a trump");

  // Guaranteed trump-out double-trump edge case must NOT double-count trump winners
  const noFalseDoubleTrump = evaluateClaimOrConcede({
    currentHands: [
      [makeCard(SPADES, 13), makeCard(HEARTS, 2)],
      [makeCard(HEARTS, 14), makeCard(DIAMONDS, 2)],
      [makeCard(SPADES, 14), makeCard(HEARTS, 13)],
      [makeCard(CLUBS, 14), makeCard(DIAMONDS, 3)],
    ],
    declarer: SOUTH,
    contract: { level: 4, denomination: SPADES, doubled: 0 },
    leader: SOUTH,
  });
  assert.equal(noFalseDoubleTrump.flag, 0, "Must not double-count trump cards played to the same trick");

  // Guaranteed concede (opponents hold all top winners, declarer has no trump)
  const concedeRes = evaluateClaimOrConcede({
    currentHands: [
      [makeCard(SPADES, 2), makeCard(HEARTS, 2)],
      [makeCard(SPADES, 14), makeCard(HEARTS, 14)],
      [makeCard(SPADES, 3), makeCard(HEARTS, 3)],
      [makeCard(SPADES, 13), makeCard(HEARTS, 13)],
    ],
    declarer: SOUTH,
    contract: { level: 3, denomination: NT, doubled: 0 },
    leader: SOUTH,
  });
  assert.equal(concedeRes.flag, 2, "Should allow concede when defenders hold all top winners");
}
console.log("4. Ported asmNtwlcl & asmClaim tests OK");

// 5. Test ported asmStrat.pas & asmMCloopNoThread.pas (mb-strategy.js)
{
  const akSuit = [makeCard(SPADES, 14), makeCard(SPADES, 13), makeCard(SPADES, 7), makeCard(SPADES, 2)];
  assert.equal(selectOpeningLeadCard(akSuit, { conventions: { ...DEFAULT_CONVENTIONS, leadAK: 0 } }), makeCard(SPADES, 13), "LEADAK=0 -> King");
  assert.equal(selectOpeningLeadCard(akSuit, { conventions: { ...DEFAULT_CONVENTIONS, leadAK: 1 } }), makeCard(SPADES, 14), "LEADAK=1 -> Ace");

  const lenSuit = [makeCard(HEARTS, 10), makeCard(HEARTS, 8), makeCard(HEARTS, 6), makeCard(HEARTS, 4), makeCard(HEARTS, 2)];
  assert.equal(selectOpeningLeadCard(lenSuit, { conventions: { ...DEFAULT_CONVENTIONS, lenLeadNT: 0 } }), makeCard(HEARTS, 4), "4th best");
  assert.equal(selectOpeningLeadCard(lenSuit, { conventions: { ...DEFAULT_CONVENTIONS, lenLeadNT: 1 } }), makeCard(HEARTS, 2), "3rd/low from 5-card suit");

  const spots = [makeCard(CLUBS, 9), makeCard(CLUBS, 3)];
  assert.equal(selectDefensiveSignal(spots, { fullSuitHolding: spots, partnerWinning: true, encourageAttitude: true, conventions: { udcaAttitude: false } }).card, makeCard(CLUBS, 9), "Standard encourage high");
  assert.equal(selectDefensiveSignal(spots, { fullSuitHolding: spots, partnerWinning: true, encourageAttitude: true, conventions: { udcaAttitude: true } }).card, makeCard(CLUBS, 3), "UDCA encourage low");
  assert.equal(selectDefensiveSignal(spots, { fullSuitHolding: spots, partnerWinning: false, conventions: { countSignal: true, udcaCount: false } }).card, makeCard(CLUBS, 9), "Standard even count high");
  assert.equal(selectDefensiveSignal(spots, { fullSuitHolding: spots, partnerWinning: false, conventions: { countSignal: true, udcaCount: true } }).card, makeCard(CLUBS, 3), "UDCA even count low");

  assert.equal(computePartScoreFactor({ level: 2, denomination: HEARTS, doubled: 0 }), 4);
  assert.equal(computePartScoreFactor({ level: 4, denomination: HEARTS, doubled: 0 }), 0);
  assert.equal(computePartScoreFactor({ level: 2, denomination: NT, doubled: 0 }), 2);
  assert.equal(computePartScoreFactor({ level: 3, denomination: NT, doubled: 0 }), 0);
  assert.equal(shouldRelaxInfoForSafety({ sampleCount: 16, topCount: 15, makeCount: 15, downCount: 1 }), true);
  assert.equal(shouldRelaxInfoForSafety({ sampleCount: 16, topCount: 10, makeCount: 15, downCount: 1 }), false);

  const sigs = inferPartnerSignals(
    [{ cards: [{ seat: WEST, card: makeCard(SPADES, 4) }, { seat: NORTH, card: makeCard(SPADES, 5) }, { seat: EAST, card: makeCard(SPADES, 8) }, { seat: SOUTH, card: makeCard(SPADES, 13) }], winner: SOUTH }],
    WEST,
    SOUTH,
    { trustSignals: true, udcaAttitude: false },
  );
  assert.equal(sigs[SPADES]?.value, "encourage");

  // IMP vs MP ranking divergence on safe-make vs overtrick candidate
  const cands = [
    { card: makeCard(HEARTS, 14), combinedScore: 0.72, actorTricks: 9.0, expectedImp: 1.5 },
    { card: makeCard(HEARTS, 2), combinedScore: 0.70, actorTricks: 10.2, expectedImp: -0.8 },
  ];
  const st = { seat: SOUTH, declarer: SOUTH, contract: { level: 3, denomination: NT, doubled: 0 }, trick: [], trickHistory: [], currentHands: [[], [], [makeCard(HEARTS, 14), makeCard(HEARTS, 2)], []] };
  assert.equal(rankCandidatesMicroBridge(cands, st, { teamMode: 1 }).selected, makeCard(HEARTS, 14), "IMP prefers safer high-IMP play");
  assert.equal(rankCandidatesMicroBridge(cands, st, { teamMode: 0 }).selected, makeCard(HEARTS, 2), "MP prefers higher expected tricks");
}
console.log("5. Ported asmStrat & asmMCloopNoThread tests OK");

// 6. Test ported @SET_BOTH_FINESS_INFO, @CHK_SPECIAL_HAND, no-8-card-major-fit, and @A6_5/@A6_10 (mb-finesse.js)
{
  // @SET_BOTH_FINESS_INFO: AJT-Kx two-way finesse (Type 1) with Q held by East
  const handsBf = [
    [makeCard(SPADES, 13), makeCard(SPADES, 3), makeCard(CLUBS, 2)], // N dummy: Kx
    [makeCard(SPADES, 12), makeCard(SPADES, 5), makeCard(CLUBS, 3)], // E: Qx
    [makeCard(SPADES, 14), makeCard(SPADES, 11), makeCard(SPADES, 10)], // S decl: AJT
    [makeCard(SPADES, 9), makeCard(SPADES, 4), makeCard(CLUBS, 4)], // W: 9x
  ];
  const patterns = detectTwoWayFinessePatterns(handsBf, SOUTH, NT);
  assert.equal(patterns.length, 1);
  assert.equal(patterns[0].suit, SPADES);
  assert.equal(patterns[0].type, 1);
  assert.equal(patterns[0].keySide, EAST);
  assert.equal(buildFinesseCacheKey(handsBf, SOUTH, NT), "S:T1:E");

  // Swapping Q from East to West changes the cache key discriminator
  const handsBfWest = [
    handsBf[0],
    [makeCard(SPADES, 9), makeCard(SPADES, 5), makeCard(CLUBS, 3)],
    handsBf[2],
    [makeCard(SPADES, 12), makeCard(SPADES, 4), makeCard(CLUBS, 4)],
  ];
  assert.equal(buildFinesseCacheKey(handsBfWest, SOUTH, NT), "S:T1:W");

  // @CHK_SPECIAL_HAND: South leads H3, West plays H4 from Tx (T4), North holds K J 9, East holds Q 7 5
  const specialHands = [
    [makeCard(HEARTS, 13), makeCard(HEARTS, 11), makeCard(HEARTS, 9)], // N (3rd hand): KJ9
    [makeCard(HEARTS, 12), makeCard(HEARTS, 7), makeCard(HEARTS, 5)],  // E (4th hand): Q75
    [makeCard(HEARTS, 14), makeCard(HEARTS, 6)],                       // S (1st hand remaining): A6 (led H3)
    [makeCard(HEARTS, 10)],                                            // W (2nd hand remaining): T (played H4)
  ];
  const trickSpec = [
    { seat: SOUTH, card: makeCard(HEARTS, 3) },
    { seat: WEST, card: makeCard(HEARTS, 4) },
  ];
  const bypassed = neutralizeSpecialFinesseInWorld(specialHands, { declarer: SOUTH, trick: trickSpec, playLevel: 0 });
  assert.equal(bypassed.applied, false, "playLevel=0 must bypass @CHK_SPECIAL_HAND");

  const rewritten = neutralizeSpecialFinesseInWorld(specialHands, { declarer: SOUTH, trick: trickSpec, playLevel: 4 });
  assert.equal(rewritten.applied, true, "Should neutralize T doubleton opposite Qxx+");
  assert.ok(rewritten.hands[EAST].includes(makeCard(HEARTS, 10)), "10 moves into East's Q holding");
  assert.ok(rewritten.hands[WEST].includes(makeCard(HEARTS, 5)), "Lowest spot (5) moves into West's hand");
  assert.ok(specialHands[WEST].includes(makeCard(HEARTS, 10)), "Must not mutate original hands");

  // No 8-card major fit negative inference (defending 3NT)
  const majorFitWorld = [
    [makeCard(SPADES, 14), makeCard(SPADES, 13), makeCard(SPADES, 5), makeCard(SPADES, 2)], // N: 4 spades
    [makeCard(CLUBS, 14)],
    [makeCard(SPADES, 12), makeCard(SPADES, 11), makeCard(SPADES, 8), makeCard(SPADES, 3)], // S: 4 spades (total 8!)
    [makeCard(DIAMONDS, 14)],
  ];
  const viol = hasNoEightCardMajorFitViolation(majorFitWorld, {
    declarer: SOUTH,
    contract: { level: 3, denomination: NT },
    seat: WEST,
    auctionLog: [{ seat: SOUTH, type: "bid", denomination: NT }],
  });
  assert.equal(viol.violated, true);
  assert.equal(viol.majorSuit, SPADES);
  assert.ok(viol.penalty < 0);

  // Skip penalty when declarer's side actually raised the major or contract is a major
  assert.equal(hasNoEightCardMajorFitViolation(majorFitWorld, {
    declarer: SOUTH,
    contract: { level: 4, denomination: SPADES },
    seat: WEST,
  }).violated, false);
  assert.equal(hasNoEightCardMajorFitViolation(majorFitWorld, {
    declarer: SOUTH,
    contract: { level: 3, denomination: NT },
    seat: WEST,
    auctionLog: [
      { seat: SOUTH, type: "bid", denomination: SPADES },
      { seat: NORTH, type: "bid", denomination: SPADES },
    ],
  }).violated, false);

  // @A6_10: Hold last trump in last 3 tricks on DDS tie
  const lastTrumpState = {
    seat: SOUTH,
    declarer: SOUTH,
    contract: { level: 4, denomination: SPADES },
    trick: [],
    currentHands: [
      [makeCard(HEARTS, 14), makeCard(CLUBS, 13), makeCard(DIAMONDS, 2)],
      [],
      [makeCard(SPADES, 14), makeCard(HEARTS, 2), makeCard(CLUBS, 2)],
      [],
    ],
  };
  const ltPick = applyEndgameTieBreakers([
    { card: makeCard(SPADES, 14), mbScore: 0.90 },
    { card: makeCard(HEARTS, 2), mbScore: 0.899 },
  ], lastTrumpState);
  assert.equal(ltPick.card, makeCard(HEARTS, 2), "@A6_10 should defer last trump lead");
  assert.equal(ltPick.note, "Hold Last Trump");

  // @A6_5: Defer broken AQ finesse suit when an equal safe suit exists
  const aqState = {
    seat: SOUTH,
    declarer: SOUTH,
    contract: { level: 3, denomination: NT },
    trick: [],
    playedCards: [],
    currentHands: [
      [makeCard(HEARTS, 12), makeCard(HEARTS, 3), makeCard(CLUBS, 14), makeCard(CLUBS, 13), makeCard(DIAMONDS, 4)],
      [makeCard(HEARTS, 13), makeCard(HEARTS, 5), makeCard(DIAMONDS, 7), makeCard(DIAMONDS, 6), makeCard(SPADES, 2)],
      [makeCard(HEARTS, 14), makeCard(HEARTS, 4), makeCard(CLUBS, 2), makeCard(CLUBS, 3), makeCard(DIAMONDS, 5)],
      [makeCard(HEARTS, 9), makeCard(HEARTS, 6), makeCard(DIAMONDS, 8), makeCard(DIAMONDS, 9), makeCard(SPADES, 3)],
    ],
  };
  const aqPick = applyEndgameTieBreakers([
    { card: makeCard(HEARTS, 14), mbScore: 0.85 },
    { card: makeCard(CLUBS, 2), mbScore: 0.848 },
  ], aqState);
  assert.equal(aqPick.card, makeCard(CLUBS, 2), "@A6_5 should defer AQ finesse on DDS tie");
  assert.equal(aqPick.note, "Defer Finesse");
}
console.log("6. Ported @SET_BOTH_FINESS_INFO, @CHK_SPECIAL_HAND, no-8-card-major-fit & @A6_5/@A6_10 tests OK");
