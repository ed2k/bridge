/* MicroBridge Web — Main Application Controller
 * Combines MicroBridge's authentic binary SAYC bidding database (BIDTBL00..48.SAY)
 * with DDS WASM + SuitC WASM + JS single-dummy PIMC play search.
 */

import {
  NORTH, EAST, SOUTH, WEST,
  CLUBS, DIAMONDS, HEARTS, SPADES, NT,
  SEAT_LETTERS, SEAT_NAMES,
  SUIT_ORDER_DESC, SUIT_SYMBOLS, DENOM_SYMBOLS, RANK_CHARS,
  cardSuit, cardRank, sortHandDesc,
  dealFromSeed, auctionStatus, isCallLegal, legalCards, trickWinner,
  isSideVulnerable, scoreContract,
  formatCardSymbol, formatBidToken, formatContract, exportDealPbn,
} from "./mb-core.js";
import { evaluateMicroBridgeHand } from "./mb-hand-eval.js";
import { MicroBridgeBidder } from "./mb-bidding.js";
import { MicroBridgePlayClient } from "./mb-play-client.js";
import { evaluateClaimOrConcede } from "./mb-claim.js";
import { DEFAULT_CONVENTIONS } from "./mb-strategy.js";
import { renderCardSvg, renderCardBackSvg } from "./card-svg.js";

const bidder = new MicroBridgeBidder();
const playClient = new MicroBridgePlayClient({ onStatus: onPlayEngineStatus });

const state = {
  seed: 202612,
  board: 1,
  playLevel: 4,
  bidLevel: 2,
  teamMode: 1,
  conventions: { ...DEFAULT_CONVENTIONS },
  claimState: null,
  showAll: false,
  autoPlayAll: false, // false = Human South (+ North dummy), true = 4-AI Autoplay
  saycReady: false,
  ddsReady: false,
  suitcReady: false,
  phase: "loading", // loading | bidding | playing | finished
  dealer: NORTH,
  vulnerability: "None",
  initialHands: [[], [], [], []],
  currentHands: [[], [], [], []],
  auctionLog: [],
  contract: null,
  declarer: null,
  trick: [],
  trickHistory: [],
  currentSeat: null,
  nsTricks: 0,
  ewTricks: 0,
  hintCall: null,
  hintCard: null,
  lastAlert: "",
  aiBusy: false,
  logs: [],
};

let aiTimer = null;

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function suitCls(s) {
  return ["suit-c", "suit-d", "suit-h", "suit-s"][s] || "";
}

function addLog(msg) {
  state.logs.unshift(`[${new Date().toLocaleTimeString()}] ${msg}`);
  if (state.logs.length > 80) state.logs.length = 80;
  renderLog();
}

function setStatus(msg) {
  const el = document.getElementById("mbStatus");
  if (el) el.textContent = msg;
}

function updatePills() {
  const ps = document.getElementById("pillSayc");
  const pd = document.getElementById("pillDds");
  const pc = document.getElementById("pillSuitc");
  if (ps) {
    ps.textContent = state.saycReady ? "SAYC Table: Ready" : "SAYC Table: Error";
    ps.className = `pill ${state.saycReady ? "is-ok" : "is-err"}`;
  }
  if (pd) {
    pd.textContent = state.ddsReady ? "DDS WASM: Ready" : "DDS WASM: Loading...";
    pd.className = `pill ${state.ddsReady ? "is-ok" : ""}`;
  }
  if (pc) {
    pc.textContent = state.suitcReady ? "SuitC WASM: Ready" : "SuitC WASM: Loading...";
    pc.className = `pill ${state.suitcReady ? "is-ok" : ""}`;
  }
}

function onPlayEngineStatus({ dds, suitc }) {
  state.ddsReady = Boolean(dds);
  state.suitcReady = Boolean(suitc);
  updatePills();
}

function isHumanSeat(seat) {
  if (state.autoPlayAll) return false;
  if (state.phase === "bidding") return seat === SOUTH;
  if (state.phase === "playing" && state.declarer != null) {
    const dummy = (state.declarer + 2) % 4;
    if (state.declarer === SOUTH || state.declarer === NORTH) {
      return seat === SOUTH || seat === NORTH;
    }
    void dummy;
    return seat === SOUTH;
  }
  return false;
}

function shouldShowSeat(seat) {
  if (seat === SOUTH) return true;
  if (state.showAll || state.phase === "finished") return true;
  if (state.phase === "playing" && state.declarer != null) {
    const dummy = (state.declarer + 2) % 4;
    const dummyExposed = state.trickHistory.length > 0 || state.trick.length > 0;
    if (seat === dummy && dummyExposed) return true;
    if (state.declarer === NORTH && seat === NORTH) return true;
  }
  return false;
}

function cancelAiTimer() {
  if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
}

function startDeal({ board = state.board, seed = state.seed } = {}) {
  cancelAiTimer();
  state.board = Math.max(1, Number(board) || 1);
  state.seed = Math.max(1, Number(seed) || 202612);
  document.getElementById("inpBoard").value = String(state.board);
  document.getElementById("inpSeed").value = String(state.seed);

  const deal = dealFromSeed(state.seed, state.board);
  state.dealer = deal.dealer;
  state.vulnerability = deal.vulnerability;
  state.initialHands = deal.hands.map((h) => [...h]);
  state.currentHands = deal.hands.map((h) => [...h]);
  state.auctionLog = [];
  state.contract = null;
  state.declarer = null;
  state.trick = [];
  state.trickHistory = [];
  state.currentSeat = deal.dealer;
  state.nsTricks = 0;
  state.ewTricks = 0;
  state.hintCall = null;
  state.hintCard = null;
  state.lastAlert = "";
  state.claimState = null;
  state.aiBusy = false;
  state.phase = "bidding";

  bidder.reset();
  addLog(`Started Board #${state.board} (seed ${state.seed}, dealer ${SEAT_NAMES[state.dealer]}, vul ${state.vulnerability}).`);
  renderAll();
  scheduleAiIfNeeded();
}

function applyCall(call, { source = "Human", alert = "", rule = null } = {}) {
  if (state.phase !== "bidding") return false;
  if (!isCallLegal(call, state.auctionLog, state.dealer)) return false;

  const seat = state.currentSeat;
  bidder.recordCall(call, seat, { rule });
  state.auctionLog.push({ ...call, seat, alert, source });
  state.hintCall = null;
  if (alert) state.lastAlert = `${SEAT_NAMES[seat]} (${formatBidToken(call)}): ${alert}`;
  addLog(`${SEAT_NAMES[seat]} calls ${formatBidToken(call)} — ${source}${alert ? ` [Alert: ${alert}]` : ""}`);

  const st = auctionStatus(state.auctionLog, state.dealer);
  if (st.complete) {
    if (st.passedOut) {
      state.phase = "finished";
      state.contract = null;
      state.declarer = null;
      state.currentSeat = null;
      setStatus("Board passed out.");
    } else {
      state.phase = "playing";
      state.contract = st.contract;
      state.declarer = st.declarer;
      state.currentSeat = (st.declarer + 1) % 4;
      setStatus(`Contract: ${formatContract(state.contract, state.declarer)}. ${SEAT_NAMES[state.currentSeat]} on lead.`);
    }
  } else {
    state.currentSeat = st.nextSeat;
    setStatus(`${SEAT_NAMES[state.currentSeat]} to bid...`);
  }
  renderAll();
  scheduleAiIfNeeded();
  return true;
}

function applyPlayCard(cardId, { source = "Human" } = {}) {
  if (state.phase !== "playing" || state.currentSeat == null) return false;
  const seat = state.currentSeat;
  const legal = legalCards(state.currentHands[seat], state.trick);
  if (!legal.includes(cardId)) return false;

  state.currentHands[seat] = state.currentHands[seat].filter((c) => c !== cardId);
  state.trick.push({ seat, card: cardId });
  state.hintCard = null;
  addLog(`${SEAT_NAMES[seat]} plays ${formatCardSymbol(cardId)} (${source})`);

  if (state.trick.length === 4) {
    const winner = trickWinner(state.trick, state.contract.denomination);
    if (winner % 2 === 0) state.nsTricks += 1; else state.ewTricks += 1;
    state.trickHistory.push({ cards: [...state.trick], winner });
    state.trick = [];
    if (state.trickHistory.length >= 13) {
      state.phase = "finished";
      state.currentSeat = null;
      const declTricks = state.declarer % 2 === 0 ? state.nsTricks : state.ewTricks;
      const vul = isSideVulnerable(state.vulnerability, state.declarer);
      const rawScore = scoreContract(state.contract, declTricks, vul);
      const nsScore = state.declarer % 2 === 0 ? rawScore : -rawScore;
      setStatus(`Finished ${formatContract(state.contract, state.declarer)}: ${declTricks} tricks (NS ${nsScore >= 0 ? "+" : ""}${nsScore}).`);
    } else {
      state.currentSeat = winner;
      setStatus(`${SEAT_NAMES[winner]} wins trick ${state.trickHistory.length}.`);
    }
  } else {
    state.currentSeat = (seat + 1) % 4;
    setStatus(`${SEAT_NAMES[state.currentSeat]} to play...`);
  }
  updateClaimAvailability();
  renderAll();
  scheduleAiIfNeeded();
  return true;
}

function updateClaimAvailability() {
  if (state.phase !== "playing" || !state.contract || state.declarer == null || state.trick.length !== 0) {
    state.claimState = null;
    return;
  }
  const result = evaluateClaimOrConcede({
    currentHands: state.currentHands,
    declarer: state.declarer,
    contract: state.contract,
    leader: state.currentSeat,
    trickLength: state.trick.length,
  });
  state.claimState = result.flag !== 0 ? result : null;
}

function applyClaimOrConcede() {
  if (state.phase !== "playing" || !state.claimState || !state.contract || state.declarer == null) return;
  cancelAiTimer();
  const { type, remainingTricks, reason } = state.claimState;
  const declIsNs = state.declarer % 2 === 0;
  if (type === "claim") {
    if (declIsNs) state.nsTricks += remainingTricks; else state.ewTricks += remainingTricks;
  } else if (type === "concede") {
    if (declIsNs) state.ewTricks += remainingTricks; else state.nsTricks += remainingTricks;
  }
  state.phase = "finished";
  state.currentSeat = null;
  state.claimState = null;
  const declTricks = declIsNs ? state.nsTricks : state.ewTricks;
  const vul = isSideVulnerable(state.vulnerability, state.declarer);
  const rawScore = scoreContract(state.contract, declTricks, vul);
  const nsScore = declIsNs ? rawScore : -rawScore;
  const label = type === "claim" ? "Claimed" : "Conceded";
  addLog(`${label} remaining ${remainingTricks} trick(s) (asmClaim): ${reason}`);
  setStatus(`${label} ${formatContract(state.contract, state.declarer)}: ${declTricks} tricks (NS ${nsScore >= 0 ? "+" : ""}${nsScore}).`);
  renderAll();
}

function undoLastAction() {
  cancelAiTimer();
  if (state.phase === "bidding" && state.auctionLog.length) {
    const log = state.auctionLog.slice(0, -1);
    bidder.reset();
    state.auctionLog = [];
    state.currentSeat = state.dealer;
    for (const c of log) {
      bidder.recordCall(c, c.seat);
      state.auctionLog.push(c);
    }
    state.currentSeat = auctionStatus(state.auctionLog, state.dealer).nextSeat;
    state.hintCall = null;
    renderAll();
    return;
  }
  if (state.phase === "playing" || state.phase === "finished") {
    const played = [
      ...state.trickHistory.flatMap((t) => t.cards),
      ...state.trick,
    ];
    if (!played.length) return;
    state.currentHands = state.initialHands.map((h) => [...h]);
    state.trick = [];
    state.trickHistory = [];
    state.nsTricks = 0;
    state.ewTricks = 0;
    state.phase = "playing";
    state.currentSeat = (state.declarer + 1) % 4;
    const savedAuto = state.autoPlayAll;
    state.autoPlayAll = true;
    for (let i = 0; i < played.length - 1; i += 1) {
      const pl = played[i];
      state.currentHands[pl.seat] = state.currentHands[pl.seat].filter((c) => c !== pl.card);
      state.trick.push(pl);
      if (state.trick.length === 4) {
        const w = trickWinner(state.trick, state.contract.denomination);
        if (w % 2 === 0) state.nsTricks += 1; else state.ewTricks += 1;
        state.trickHistory.push({ cards: [...state.trick], winner: w });
        state.trick = [];
        state.currentSeat = w;
      } else {
        state.currentSeat = (pl.seat + 1) % 4;
      }
    }
    state.autoPlayAll = savedAuto;
    state.hintCard = null;
    updateClaimAvailability();
    renderAll();
  }
}

function scheduleAiIfNeeded() {
  cancelAiTimer();
  if (state.aiBusy) return;
  if (state.phase !== "bidding" && state.phase !== "playing") return;
  if (state.currentSeat == null || isHumanSeat(state.currentSeat)) return;

  const delay = state.phase === "bidding" ? 260 : (state.trick.length === 0 && state.trickHistory.length > 0 ? 520 : 280);
  aiTimer = setTimeout(() => runAiTurn(), delay);
}

async function runAiTurn() {
  if (state.aiBusy || state.currentSeat == null) return;
  if (state.phase === "bidding") {
    state.aiBusy = true;
    try {
      const res = bidder.chooseBid({
        seat: state.currentSeat,
        hand: state.currentHands[state.currentSeat],
        auctionLog: state.auctionLog,
        dealer: state.dealer,
        vulnerability: state.vulnerability,
        teamMode: state.teamMode,
        blevel: state.bidLevel,
      });
      state.aiBusy = false;
      applyCall(res.call, { source: res.source, alert: res.alert, rule: res.rule });
    } catch (err) {
      state.aiBusy = false;
      addLog(`Bid error: ${err?.message || err}`);
    }
    return;
  }

  if (state.phase === "playing") {
    state.aiBusy = true;
    setStatus(`${SEAT_NAMES[state.currentSeat]} thinking (DDS+SuitC+PIMC)...`);
    try {
      const res = await playClient.chooseCard(state, {
        playLevel: state.playLevel,
        conventions: { ...state.conventions, teamMode: state.teamMode },
      });
      state.aiBusy = false;
      applyPlayCard(res.card, { source: res.source });
    } catch (err) {
      state.aiBusy = false;
      addLog(`Play error: ${err?.message || err}`);
      const legal = legalCards(state.currentHands[state.currentSeat], state.trick);
      if (legal.length) applyPlayCard(legal[0], { source: "fallback" });
    }
  }
}

async function handleHint() {
  if (state.phase === "bidding" && state.currentSeat != null) {
    const res = bidder.chooseBid({
      seat: state.currentSeat,
      hand: state.currentHands[state.currentSeat],
      auctionLog: state.auctionLog,
      dealer: state.dealer,
      vulnerability: state.vulnerability,
      teamMode: state.teamMode,
      blevel: state.bidLevel,
    });
    state.hintCall = res.call;
    setStatus(`Hint: ${formatBidToken(res.call)} — ${res.source}`);
    renderCenter();
    return;
  }
  if (state.phase === "playing" && state.currentSeat != null) {
    setStatus("Computing single-dummy hint (DDS+SuitC+PIMC)...");
    const res = await playClient.chooseCard(state, {
      playLevel: Math.max(4, state.playLevel),
      conventions: { ...state.conventions, teamMode: state.teamMode },
    });
    state.hintCard = res.card;
    setStatus(`Hint: play ${formatCardSymbol(res.card)} (${res.source})`);
    renderHands();
  }
}

/* ===== Rendering ===== */

function renderCardHtml(cardId, { playable = false, hinted = false, faceDown = false, extraClass = "" } = {}) {
  if (faceDown) {
    return `<div class="bc-card is-back ${extraClass}">${renderCardBackSvg()}</div>`;
  }
  const suit = cardSuit(cardId);
  const rank = RANK_CHARS[cardId % 13];
  const isRed = suit === DIAMONDS || suit === HEARTS;
  return `
    <button type="button" class="bc-card ${isRed ? "suit-red" : "suit-black"} ${suitCls(suit)} ${playable ? "is-playable" : ""} ${hinted ? "is-hinted" : ""} ${extraClass}" data-play-card="${cardId}" title="${formatCardSymbol(cardId)}" ${playable ? "" : "disabled"}>
      ${renderCardSvg(cardId)}
      <span class="bc-jumbo-corner" aria-hidden="true">
        <span class="bc-jumbo-rank">${rank === "T" ? "10" : rank}</span>
        <span class="bc-jumbo-pip">${SUIT_SYMBOLS[suit]}</span>
      </span>
    </button>
  `;
}

function renderSeat(elId, seat, { stacked = false } = {}) {
  const el = document.getElementById(elId);
  const cards = sortHandDesc(state.currentHands[seat] || []);
  const show = shouldShowSeat(seat);
  const isTurn = state.currentSeat === seat && (state.phase === "bidding" || state.phase === "playing");
  const canPlay = state.phase === "playing" && state.currentSeat === seat && isHumanSeat(seat);
  const legal = canPlay ? new Set(legalCards(cards, state.trick)) : new Set();

  const isDecl = state.declarer === seat;
  const isDummy = state.declarer != null && ((state.declarer + 2) % 4) === seat;
  const roleTag = isDecl ? `<span class="role-badge">Decl</span>` : isDummy ? `<span class="role-badge role-dummy">Dummy</span>` : state.dealer === seat ? `<span class="role-badge role-dummy">D</span>` : "";
  const metrics = show && cards.length ? evaluateMicroBridgeHand(state.initialHands[seat]) : null;
  const hdr = `<div class="seat-hdr"><div><strong>${SEAT_NAMES[seat]}</strong>${roleTag}</div><span>${metrics ? `${metrics.hcp} HCP · ${metrics.shapeStr}` : `${cards.length} cards`}</span></div>`;

  let body;
  if (!show) {
    body = `<div class="fan-row">${Array.from({ length: Math.min(cards.length, stacked ? 6 : 13) }, () => renderCardHtml(0, { faceDown: true })).join("")}</div>`;
  } else if (stacked) {
    body = `<div class="stack-col">${SUIT_ORDER_DESC.map((suit) => {
      const sc = cards.filter((c) => cardSuit(c) === suit);
      if (!sc.length) return "";
      return `<div class="suit-row">${sc.map((c) => renderCardHtml(c, { playable: legal.has(c), hinted: state.hintCard === c })).join("")}</div>`;
    }).join("")}</div>`;
  } else {
    body = `<div class="fan-row">${cards.map((c, idx) => renderCardHtml(c, {
      playable: legal.has(c),
      hinted: state.hintCard === c,
      extraClass: idx > 0 && cardSuit(c) !== cardSuit(cards[idx - 1]) ? "is-suit-gap" : "",
    })).join("")}</div>`;
  }

  el.classList.toggle("is-turn", isTurn);
  el.innerHTML = hdr + body;
  el.querySelectorAll("[data-play-card]").forEach((btn) => {
    btn.addEventListener("click", () => applyPlayCard(Number(btn.dataset.playCard), { source: "Human" }));
  });
}

function renderHands() {
  renderSeat("seatNorth", NORTH);
  renderSeat("seatSouth", SOUTH);
  renderSeat("seatWest", WEST, { stacked: true });
  renderSeat("seatEast", EAST, { stacked: true });
}

function renderCorners() {
  document.getElementById("mbBoardInfo").innerHTML = `
    <div class="board-num">Board ${state.board}</div>
    <span class="vul-tag vul-${state.vulnerability.toLowerCase()}">Vul: ${state.vulnerability}</span>
    <span class="muted">Dealer: ${SEAT_NAMES[state.dealer]}</span>
  `;

  document.getElementById("mbScoreInfo").innerHTML = `
    <div class="score-row"><span>Contract</span><strong>${state.contract ? formatContract(state.contract, state.declarer) : "—"}</strong></div>
    <div class="score-row"><span>N-S</span><strong>${state.nsTricks}</strong></div>
    <div class="score-row"><span>E-W</span><strong>${state.ewTricks}</strong></div>
  `;

  const sEval = evaluateMicroBridgeHand(state.initialHands[SOUTH]);
  document.getElementById("mbSouthStats").innerHTML = `
    <div class="score-row"><span>HCP / TP</span><strong>${sEval.hcp} / ${sEval.tp}</strong></div>
    <div class="score-row"><span>Controls</span><strong>${sEval.controls}</strong></div>
    <div class="score-row"><span>Shape</span><strong>${sEval.shapeStr}</strong></div>
  `;

  const hintBtn = document.getElementById("btnHint");
  const undoBtn = document.getElementById("btnUndo");
  const claimBtn = document.getElementById("btnClaim");
  hintBtn.disabled = !(state.currentSeat != null && isHumanSeat(state.currentSeat));
  undoBtn.disabled = !(state.auctionLog.length > 0 && state.phase === "bidding") && !(state.trickHistory.length || state.trick.length);
  if (claimBtn) {
    const canOffer = state.phase === "playing" && Boolean(state.claimState);
    claimBtn.hidden = !canOffer;
    if (canOffer) {
      const { type, remainingTricks, reason } = state.claimState;
      claimBtn.textContent = type === "claim" ? `Claim ${remainingTricks}` : `Concede ${remainingTricks}`;
      claimBtn.title = reason;
    }
  }
  document.getElementById("btnStepAi").hidden = !state.autoPlayAll;
}

function renderCenter() {
  const el = document.getElementById("mbCenter");
  if (state.phase === "bidding") {
    const myTurn = isHumanSeat(state.currentSeat);
    const cells = [];
    for (let lvl = 1; lvl <= 7; lvl += 1) {
      for (let d = 0; d < 5; d += 1) {
        const call = { type: "bid", level: lvl, denomination: d };
        const ok = myTurn && isCallLegal(call, state.auctionLog, state.dealer);
        const hinted = state.hintCall?.type === "bid" && state.hintCall.level === lvl && state.hintCall.denomination === d;
        const red = d === DIAMONDS || d === HEARTS;
        cells.push(`<button class="bid-btn ${red ? "suit-red" : ""} ${d < 4 ? suitCls(d) : ""} ${hinted ? "is-hinted" : ""}" data-bid="${lvl}:${d}" ${ok ? "" : "disabled"}>${lvl}${DENOM_SYMBOLS[d]}</button>`);
      }
    }
    const pHint = state.hintCall?.type === "pass" ? "is-hinted" : "";
    const xHint = state.hintCall?.type === "double" ? "is-hinted" : "";
    const xxHint = state.hintCall?.type === "redouble" ? "is-hinted" : "";
    el.innerHTML = `
      <div class="bidbox-grid">${cells.join("")}</div>
      <div class="bid-actions">
        <button class="bid-btn bid-pass ${pHint}" data-special="pass" ${myTurn ? "" : "disabled"}>Pass</button>
        <button class="bid-btn bid-x ${xHint}" data-special="double" ${myTurn && isCallLegal({ type: "double" }, state.auctionLog, state.dealer) ? "" : "disabled"}>X</button>
        <button class="bid-btn bid-xx ${xxHint}" data-special="redouble" ${myTurn && isCallLegal({ type: "redouble" }, state.auctionLog, state.dealer) ? "" : "disabled"}>XX</button>
      </div>
      <div class="felt-note" style="text-align:center;margin-top:8px">${myTurn ? "Your turn to bid" : `${SEAT_NAMES[state.currentSeat]} bidding...`}</div>
    `;
    el.querySelectorAll("[data-bid]").forEach((b) => {
      b.addEventListener("click", () => {
        const [lvl, d] = b.dataset.bid.split(":").map(Number);
        applyCall({ type: "bid", level: lvl, denomination: d });
      });
    });
    el.querySelectorAll("[data-special]").forEach((b) => {
      b.addEventListener("click", () => applyCall({ type: b.dataset.special }));
    });
    return;
  }

  if (state.phase === "finished") {
    if (!state.contract) {
      el.innerHTML = `<div class="summary-box"><h2>Passed Out</h2><div class="summary-score">0</div><button class="btn btn-primary" id="btnNextFromEnd">Next Board ▶</button></div>`;
    } else {
      const declTricks = state.declarer % 2 === 0 ? state.nsTricks : state.ewTricks;
      const diff = declTricks - (state.contract.level + 6);
      const vul = isSideVulnerable(state.vulnerability, state.declarer);
      const raw = scoreContract(state.contract, declTricks, vul);
      const ns = state.declarer % 2 === 0 ? raw : -raw;
      el.innerHTML = `
        <div class="summary-box">
          <h2>${formatContract(state.contract, state.declarer)} ${diff === 0 ? "=" : diff > 0 ? `+${diff}` : diff}</h2>
          <div class="muted">Declarer made ${declTricks} tricks (Vul: ${state.vulnerability})</div>
          <div class="summary-score">NS ${ns >= 0 ? "+" : ""}${ns}</div>
          <button class="btn btn-primary" id="btnNextFromEnd">Next Board ▶</button>
        </div>
      `;
    }
    el.querySelector("#btnNextFromEnd")?.addEventListener("click", () => startDeal({ board: state.board + 1 }));
    return;
  }

  // Playing trick display
  const active = state.trick.length ? state.trick : (state.trickHistory.length ? state.trickHistory[state.trickHistory.length - 1].cards : []);
  const bySeat = {};
  for (const pl of active) bySeat[pl.seat] = pl.card;
  const feltSlot = (seat, cls) => {
    const c = bySeat[seat];
    if (c == null) return `<div class="${cls}"></div>`;
    const isRed = cardSuit(c) === DIAMONDS || cardSuit(c) === HEARTS;
    return `<div class="${cls}"><div class="bc-card felt-card ${isRed ? "suit-red" : "suit-black"} ${suitCls(cardSuit(c))} ${state.trick.length === 0 ? "is-last" : ""}">${renderCardSvg(c)}</div></div>`;
  };
  el.innerHTML = `
    <div class="felt-grid">
      ${feltSlot(NORTH, "felt-n")}
      ${feltSlot(WEST, "felt-w")}
      <div class="felt-mid">
        <div class="felt-contract">${formatContract(state.contract, state.declarer)}</div>
        <div class="felt-note">${state.currentSeat != null ? `${SEAT_NAMES[state.currentSeat]} to play` : ""}</div>
      </div>
      ${feltSlot(EAST, "felt-e")}
      ${feltSlot(SOUTH, "felt-s")}
    </div>
  `;
}

function renderSidebar() {
  const aucEl = document.getElementById("aucGrid");
  const cells = [`<div class="auc-hdr">N</div><div class="auc-hdr">E</div><div class="auc-hdr">S</div><div class="auc-hdr">W</div>`];
  for (let i = 0; i < state.dealer; i += 1) cells.push(`<div class="auc-cell muted">·</div>`);
  for (const c of state.auctionLog) {
    const red = c.type === "bid" && (c.denomination === DIAMONDS || c.denomination === HEARTS);
    const sCls = c.type === "bid" && c.denomination < 4 ? suitCls(c.denomination) : "";
    const alertMark = c.alert ? `<span class="alert-dot" title="${esc(c.alert)}">!</span>` : "";
    cells.push(`<div class="auc-cell ${red ? "suit-red" : ""} ${sCls}" title="${esc(c.source || "")}">${formatBidToken(c)}${alertMark}</div>`);
  }
  aucEl.innerHTML = cells.join("");

  const alertBox = document.getElementById("aucAlertBox");
  alertBox.hidden = !state.lastAlert;
  alertBox.textContent = state.lastAlert;

  document.getElementById("boundsBox").innerHTML = bidder.getBoundsSnapshot().map((b) => `
    <div class="bound-card">
      <strong>${b.name}</strong><br/>
      HCP: ${b.hcpMin}–${b.hcpMax < 40 ? b.hcpMax : "+"} · TP: ${b.tpMin}–${b.tpMax < 40 ? b.tpMax : "+"}<br/>
      <span class="muted">♠${b.suitMin[3]}+ ♥${b.suitMin[2]}+ ♦${b.suitMin[1]}+ ♣${b.suitMin[0]}+</span>
    </div>
  `).join("");

  document.getElementById("trickCount").textContent = String(state.trickHistory.length);
  document.getElementById("trickBody").innerHTML = state.trickHistory.map((t, idx) => `
    <tr>
      <td>${idx + 1}</td>
      <td>${t.cards.map((pl) => `<span class="${pl.seat === t.winner ? "trk-win" : ""}">${SEAT_LETTERS[pl.seat]}:${formatCardSymbol(pl.card)}</span>`).join(" ")}</td>
      <td><strong>${SEAT_LETTERS[t.winner]}</strong></td>
    </tr>
  `).join("") || `<tr><td colspan="3" class="muted">No tricks completed</td></tr>`;
}

function renderLog() {
  const el = document.getElementById("logBox");
  if (!el) return;
  el.innerHTML = state.logs.map((l) => `<div class="log-line">${esc(l)}</div>`).join("");
}

function renderAll() {
  renderHands();
  renderCorners();
  renderCenter();
  renderSidebar();
  renderLog();
}

async function bootstrap() {
  // Bind toolbar & controls
  document.getElementById("btnNewDeal").addEventListener("click", () => {
    startDeal({ board: state.board + 1, seed: Number(document.getElementById("inpSeed").value) || state.seed });
  });
  document.getElementById("btnReplayDeal").addEventListener("click", () => {
    startDeal({ board: Number(document.getElementById("inpBoard").value) || state.board, seed: Number(document.getElementById("inpSeed").value) || state.seed });
  });
  document.getElementById("btnAutoToggle").addEventListener("click", (e) => {
    state.autoPlayAll = !state.autoPlayAll;
    e.currentTarget.textContent = state.autoPlayAll ? "Mode: 4-AI Autoplay" : "Mode: Play South";
    renderAll();
    scheduleAiIfNeeded();
  });
  document.getElementById("btnExportPbn").addEventListener("click", () => {
    const pbn = exportDealPbn({
      board: state.board, seed: state.seed, hands: state.initialHands,
      dealer: state.dealer, vulnerability: state.vulnerability,
      auctionLog: state.auctionLog, contract: state.contract, declarer: state.declarer,
      result: state.phase === "finished" && state.declarer != null ? (state.declarer % 2 === 0 ? state.nsTricks : state.ewTricks) : null,
      scoring: state.teamMode ? "IMP" : "MP",
    });
    const blob = new Blob([pbn], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `microbridge-board-${state.board}.pbn`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  document.getElementById("selPlayLevel").addEventListener("change", (e) => { state.playLevel = Number(e.target.value); });
  document.getElementById("selBidLevel").addEventListener("change", (e) => { state.bidLevel = Number(e.target.value); });
  document.getElementById("selScoring").addEventListener("change", (e) => {
    state.teamMode = Number(e.target.value);
    state.conventions.teamMode = state.teamMode;
  });
  document.getElementById("selLeadAK")?.addEventListener("change", (e) => {
    state.conventions.leadAK = Number(e.target.value);
  });
  document.getElementById("selLenLead")?.addEventListener("change", (e) => {
    const v = Number(e.target.value);
    state.conventions.lenLeadNT = v;
    state.conventions.lenLeadTrump = v;
  });
  document.getElementById("chkUdca")?.addEventListener("change", (e) => {
    state.conventions.udcaAttitude = e.target.checked;
    state.conventions.udcaCount = e.target.checked;
  });
  document.getElementById("chkShowAll").addEventListener("change", (e) => { state.showAll = e.target.checked; renderHands(); });
  document.getElementById("chk4Color").addEventListener("change", (e) => { document.body.classList.toggle("suits-4color", e.target.checked); });
  document.getElementById("btnHint").addEventListener("click", handleHint);
  document.getElementById("btnUndo").addEventListener("click", undoLastAction);
  document.getElementById("btnClaim")?.addEventListener("click", applyClaimOrConcede);
  document.getElementById("btnStepAi").addEventListener("click", () => runAiTurn());

  // Load binary SAYC bidding tables + alert dictionary
  try {
    const [binResp, alertResp] = await Promise.all([
      fetch("./assets/bidtbl.say.bin"),
      fetch("./assets/alert.json"),
    ]);
    if (!binResp.ok) throw new Error(`bidtbl.say.bin HTTP ${binResp.status}`);
    const bin = new Uint8Array(await binResp.arrayBuffer());
    const alerts = alertResp.ok ? await alertResp.json() : {};
    bidder.loadData(bin, alerts);
    state.saycReady = true;
    addLog(`Loaded MicroBridge SAYC binary database (${(bin.length / 1024).toFixed(0)} KB, ${Object.keys(alerts).length} alerts).`);
  } catch (err) {
    state.saycReady = false;
    addLog(`Failed to load SAYC database: ${err?.message || err}`);
  }
  updatePills();

  // Start DDS + SuitC WASM worker in background
  playClient.init().then(({ dds, suitc }) => {
    addLog(`Play worker ready (DDS WASM=${dds}, SuitC WASM=${suitc}).`);
  }).catch((err) => {
    addLog(`Play worker error: ${err?.message || err}`);
  });

  startDeal({ board: 1, seed: 202612 });
}

bootstrap();
