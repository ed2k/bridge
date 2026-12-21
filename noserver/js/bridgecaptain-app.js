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
  SUIT_SYMBOLS,
  DENOM_SYMBOLS,
  DENOM_TO_DDS,
  RANK_CHARS,
  cardSuit,
  cardRank,
  sortHandDesc,
  defaultBoardMeta,
  deriveContractFromAuction,
  formatContract,
  formatBidToken,
  formatCardSymbol,
  isSideVulnerable,
  scoreContract,
  scoreDiffToImps,
  trickWinner,
  legalCards,
} from "./bridge-core.js";
import { parseBridgeText, exportPbn } from "./parsers.js";
import { DDSEngine } from "./dds-engine.js";
import { computeLcHandStats } from "./lc-eval.js";
import { createDefaultSeatConfig, generateConstrainedDeals } from "./lc-dealer.js";
import {
  createConventionCard,
  dealFromSeed,
  isCallLegal,
  chooseAiBid,
  runAiAuction,
} from "./bc-bidder.js";
import { ChmHelpViewer } from "./chm-viewer.js";

const BC_STORAGE_KEY = "bc62_noserver_state_v1";
const DDS_STORAGE_KEY = "dds_noserver_state_v1";

const dds = new DDSEngine();

const DEFAULT_PREFS = {
  theme: "classic", // classic | dark
  suits4Color: false,
  showSouthHcp: true,
  autoPlaySingletons: false,
  showBidDefs: true,
};

const state = {
  prefs: { ...DEFAULT_PREFS },
  ccNS: createConventionCard("SAYC"),
  ccEW: createConventionCard("SAYC"),
  practiceFilters: {
    enabled: false,
    southHcp: "0-37",
    northHcp: "0-37",
    southSpades: "0-13",
    southHearts: "0-13",
  },

  // Board archive (for Next/Prior/ScoreBook)
  boards: [],
  boardIdx: -1,
  nextSeed: 1506780368,

  // Active table state
  phase: "bidding", // bidding | playing | finished
  viewRoom: "open", // open | closed
  showAllHands: false,
  autoRunning: false,
  hintBid: null,
  hintCard: null,
  timerStart: null,
  elapsedSec: 0,
  timerHandle: null,

  // Live play state
  hands: [[], [], [], []],
  auction: [],
  contract: null,
  declarer: null,
  trick: [],
  trickHistory: [],
  currentSeat: NORTH,
  nsTricks: 0,
  ewTricks: 0,
  aiBusy: false,

  // Rubber Bridge scorecard
  rubber: {
    weAbove: [],
    theyAbove: [],
    weBelow: [],
    theyBelow: [],
    weGames: 0,
    theyGames: 0,
    weTotal: 0,
    theyTotal: 0,
  },
};

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escAttr(s) {
  return esc(s).replace(/"/g, "&quot;");
}

function setStatus(text) {
  const el = document.getElementById("bcStatusBar");
  if (el) el.textContent = text;
}

function setBidDef(text) {
  const el = document.getElementById("bcBidDefBody");
  if (el) el.textContent = text;
}

function currentBoard() {
  return state.boards[state.boardIdx] || null;
}

function persistState() {
  try {
    localStorage.setItem(BC_STORAGE_KEY, JSON.stringify({
      prefs: state.prefs,
      ccNS: state.ccNS,
      ccEW: state.ccEW,
      nextSeed: state.nextSeed,
      rubber: state.rubber,
      boards: state.boards.slice(-40),
      boardIdx: Math.min(state.boardIdx, Math.max(0, state.boards.slice(-40).length - 1)),
    }));
  } catch {
    // ignore quota
  }
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(BC_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.prefs) state.prefs = { ...DEFAULT_PREFS, ...saved.prefs };
    if (saved.ccNS) state.ccNS = { ...createConventionCard("SAYC"), ...saved.ccNS };
    if (saved.ccEW) state.ccEW = { ...createConventionCard("SAYC"), ...saved.ccEW };
    if (saved.nextSeed) state.nextSeed = saved.nextSeed;
    if (saved.rubber) state.rubber = { ...state.rubber, ...saved.rubber };
    if (Array.isArray(saved.boards) && saved.boards.length) {
      state.boards = saved.boards;
      state.boardIdx = Math.max(0, Math.min(saved.boardIdx ?? 0, saved.boards.length - 1));
    }
  } catch {
    // ignore
  }
}

function applyPrefsToDom() {
  document.body.classList.toggle("bc-classic", state.prefs.theme !== "dark");
  document.body.classList.toggle("bc-dark", state.prefs.theme === "dark");
  document.body.classList.toggle("suits-4color", Boolean(state.prefs.suits4Color));
  const bidDef = document.getElementById("bcBidDefPanel");
  if (bidDef) bidDef.hidden = !state.prefs.showBidDefs;
}

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

function startTimer() {
  stopTimer();
  state.timerStart = performance.now();
  state.elapsedSec = 0;
  state.timerHandle = setInterval(() => {
    if (state.phase === "finished") {
      stopTimer();
      return;
    }
    state.elapsedSec = (performance.now() - state.timerStart) / 1000;
    const el = document.getElementById("bcElapsedSpan");
    if (el) el.textContent = `${state.elapsedSec.toFixed(1)} seconds`;
  }, 200);
}

/* ===========================
   DEALING & BOARD LIFECYCLE
   =========================== */

async function createAndLoadNewBoard({ seed = null, hands = null, meta = null } = {}) {
  const boardNum = state.boards.length + 1;
  const usedSeed = seed != null ? (Number(seed) >>> 0) : state.nextSeed;
  state.nextSeed = ((usedSeed * 1664525 + 1013904223) >>> 0) || 1;

  let dealtHands = hands;
  if (!dealtHands) {
    if (state.practiceFilters.enabled) {
      setStatus("Dealing constrained practice hand...");
      const cfgs = [NORTH, EAST, SOUTH, WEST].map(createDefaultSeatConfig);
      cfgs[SOUTH].patterns[0].hcp = state.practiceFilters.southHcp || "0-37";
      cfgs[SOUTH].patterns[0].suits[SPADES].len = state.practiceFilters.southSpades || "0-13";
      cfgs[SOUTH].patterns[0].suits[HEARTS].len = state.practiceFilters.southHearts || "0-13";
      cfgs[NORTH].patterns[0].hcp = state.practiceFilters.northHcp || "0-37";
      const gen = await generateConstrainedDeals({ seatConfigs: cfgs, count: 1, maxAttempts: 150000 });
      dealtHands = gen.deals[0]?.hands || dealFromSeed(usedSeed).map(sortHandDesc);
    } else {
      dealtHands = dealFromSeed(usedSeed).map(sortHandDesc);
    }
  }

  const defMeta = meta || defaultBoardMeta(boardNum);
  const board = {
    id: `bc-${Date.now()}-${boardNum}`,
    board: String(boardNum),
    seed: usedSeed,
    dealer: defMeta.dealer,
    vulnerability: defMeta.vulnerability,
    hands: dealtHands.map(sortHandDesc),
    // Open Room results
    openAuction: [],
    openContract: null,
    openDeclarer: null,
    openTricks: null,
    openNsScore: null,
    openPlay: [],
    // First-time result (preserved on Rebid/Replay)
    firstResult: null,
    playedCount: 0,
    // Closed Room (AI robot comparison)
    closedAuction: null,
    closedContract: null,
    closedDeclarer: null,
    closedTricks: null,
    closedNsScore: null,
    // Double Dummy
    ddTable: null,
    par: null,
  };

  state.boards.push(board);
  state.boardIdx = state.boards.length - 1;
  startBoardAuction(board);
  persistState();
}

function startBoardAuction(board) {
  state.phase = "bidding";
  state.viewRoom = "open";
  state.autoRunning = false;
  state.hintBid = null;
  state.hintCard = null;
  state.hands = board.hands.map((h) => [...h]);
  state.auction = [];
  state.contract = null;
  state.declarer = null;
  state.trick = [];
  state.trickHistory = [];
  state.currentSeat = board.dealer;
  state.nsTricks = 0;
  state.ewTricks = 0;
  state.aiBusy = false;
  setBidDef("Click any bid in the auction table for its convention definition, or click Hint during bidding/play.");
  startTimer();
  renderAll();
  setStatus(`Board #${board.board} (Seed ${board.seed}) — Auction started. Dealer: ${SEAT_NAMES[board.dealer]}.`);
  maybeAdvanceAi();
}

function startBoardPlay(board, contract, declarer) {
  state.phase = "playing";
  state.viewRoom = "open";
  state.hintBid = null;
  state.hintCard = null;
  state.hands = board.hands.map((h) => [...h]);
  state.contract = { ...contract };
  state.declarer = declarer;
  state.trick = [];
  state.trickHistory = [];
  state.currentSeat = (declarer + 1) % 4;
  state.nsTricks = 0;
  state.ewTricks = 0;
  state.aiBusy = false;
  renderAll();
  setStatus(`Contract: ${formatContract(contract, declarer)}. ${SEAT_NAMES[state.currentSeat]} on opening lead.`);
  ensureClosedRoomAndDd(board);
  maybeAdvanceAi();
}

async function ensureClosedRoomAndDd(board) {
  if (!board) return;
  try {
    if (!board.ddTable && dds.status === "ready") {
      const { table, par } = await dds.calcTable(board.hands, board.vulnerability);
      board.ddTable = table;
      board.par = par;
    }
    if (!board.closedAuction) {
      const cAuc = runAiAuction({
        hands: board.hands,
        dealer: board.dealer,
        ccNS: state.ccNS,
        ccEW: state.ccEW,
      });
      const { contract, declarer } = deriveContractFromAuction(cAuc, board.dealer);
      board.closedAuction = cAuc;
      board.closedContract = contract;
      board.closedDeclarer = declarer;
      if (!contract) {
        board.closedTricks = 0;
        board.closedNsScore = 0;
      } else if (board.ddTable) {
        const trks = board.ddTable[DENOM_TO_DDS[contract.denomination] * 4 + declarer];
        const vul = isSideVulnerable(board.vulnerability, declarer);
        const declScore = scoreContract(contract, trks, contract.doubled || 0, vul);
        board.closedTricks = trks;
        board.closedNsScore = declarer % 2 === 0 ? declScore : -declScore;
      }
      persistState();
      if (state.phase === "finished" || state.viewRoom === "closed") renderAll();
    }
  } catch {
    // non-fatal
  }
}

function isHumanControlledSeat(seat) {
  if (state.autoRunning) return false;
  if (state.phase === "bidding") return seat === SOUTH;
  if (state.phase === "playing") {
    if (state.declarer === SOUTH) return seat === SOUTH || seat === NORTH;
    if (state.declarer === NORTH) return seat === NORTH || seat === SOUTH;
    return seat === SOUTH;
  }
  return false;
}

/* ===========================
   BIDDING & PLAY MECHANICS
   =========================== */

function submitBid(call) {
  const board = currentBoard();
  if (!board || state.phase !== "bidding") return false;
  if (!isCallLegal(call, state.auction, board.dealer)) return false;

  state.hintBid = null;
  state.auction.push({
    ...call,
    seat: state.currentSeat,
    alert: Boolean(call.alert),
    explanation: call.explanation || formatBidToken(call),
  });
  setBidDef(`${SEAT_NAMES[state.currentSeat]}: ${formatBidToken(call)} — ${call.explanation || "Natural call"}`);

  // Check auction completion
  let highest = null;
  let passes = 0;
  for (const c of state.auction) {
    if (c.type === "bid") { highest = c; passes = 0; }
    else if (c.type === "double" || c.type === "redouble") { passes = 0; }
    else { passes += 1; }
  }
  const complete = (!highest && passes >= 4) || (highest && passes >= 3);

  if (complete) {
    board.openAuction = state.auction.map((c) => ({ ...c }));
    const { contract, declarer } = deriveContractFromAuction(state.auction, board.dealer);
    if (!contract) {
      finishBoard(board, null, null, 0);
      return true;
    }
    board.openContract = contract;
    board.openDeclarer = declarer;
    startBoardPlay(board, contract, declarer);
    return true;
  }

  state.currentSeat = (state.currentSeat + 1) % 4;
  renderAll();
  maybeAdvanceAi();
  return true;
}

function submitCardPlay(cardId) {
  const board = currentBoard();
  if (!board || state.phase !== "playing" || state.currentSeat == null) return false;
  const seat = state.currentSeat;
  const legal = legalCards(state.hands[seat], state.trick);
  if (!legal.includes(cardId)) return false;

  state.hintCard = null;
  state.hands[seat] = state.hands[seat].filter((c) => c !== cardId);
  state.trick.push({ seat, card: cardId });

  if (state.trick.length === 4) {
    const winner = trickWinner(state.trick, state.contract.denomination);
    if (winner % 2 === 0) state.nsTricks += 1;
    else state.ewTricks += 1;
    state.trickHistory.push({ cards: [...state.trick], winner });
    renderAll();

    if (state.trickHistory.length >= 13) {
      const declTricks = state.declarer % 2 === 0 ? state.nsTricks : state.ewTricks;
      setTimeout(() => finishBoard(board, state.contract, state.declarer, declTricks), 350);
      return true;
    }

    state.currentSeat = null; // brief pause to see completed trick
    setTimeout(() => {
      if (state.phase !== "playing") return;
      state.trick = [];
      state.currentSeat = winner;
      renderAll();
      maybeAdvanceAi();
    }, state.autoRunning ? 90 : 520);
    return true;
  }

  state.currentSeat = (seat + 1) % 4;
  renderAll();
  maybeAdvanceAi();
  return true;
}

function finishBoard(board, contract, declarer, declTricks) {
  stopTimer();
  state.phase = "finished";
  state.autoRunning = false;
  state.currentSeat = null;

  let nsScore = 0;
  if (contract && declarer != null) {
    const vul = isSideVulnerable(board.vulnerability, declarer);
    const declScore = scoreContract(contract, declTricks, contract.doubled || 0, vul);
    nsScore = declarer % 2 === 0 ? declScore : -declScore;
    recordRubberScore(contract, declarer, declTricks, vul);
  }

  board.openContract = contract ? { ...contract } : null;
  board.openDeclarer = declarer;
  board.openTricks = declTricks;
  board.openNsScore = nsScore;
  board.openPlay = state.trickHistory.flatMap((t) => t.cards.map((x) => x.card));
  board.playedCount = (board.playedCount || 0) + 1;

  if (!board.firstResult) {
    board.firstResult = {
      contract: contract ? { ...contract } : null,
      declarer,
      tricks: declTricks,
      nsScore,
    };
  }

  ensureClosedRoomAndDd(board);
  persistState();
  renderAll();
  setStatus(
    contract
      ? `Hand complete: ${formatContract(contract, declarer)} made ${declTricks} tricks (NS ${nsScore >= 0 ? "+" : ""}${nsScore}).`
      : "Hand passed out (0).",
  );
}

function recordRubberScore(contract, declarer, tricks, vul) {
  const r = state.rubber;
  const req = contract.level + 6;
  const diff = tricks - req;
  const weDeclared = declarer % 2 === 0;

  if (diff < 0) {
    const pen = Math.abs(scoreContract(contract, tricks, contract.doubled || 0, vul));
    if (weDeclared) {
      r.theyAbove.push(pen);
      r.theyTotal += pen;
    } else {
      r.weAbove.push(pen);
      r.weTotal += pen;
    }
    return;
  }

  const dbl = contract.doubled || 0;
  const base = contract.denomination === NT
    ? 40 + (contract.level - 1) * 30
    : contract.level * (contract.denomination < 2 ? 20 : 30);
  const below = base * (dbl === 2 ? 4 : dbl === 1 ? 2 : 1);
  const overUnit = dbl === 0 ? (contract.denomination < 2 ? 20 : 30) : (vul ? 200 : 100) * (dbl === 2 ? 2 : 1);
  const above = diff * overUnit + (dbl === 2 ? 100 : dbl === 1 ? 50 : 0)
    + (contract.level === 6 ? (vul ? 750 : 500) : contract.level === 7 ? (vul ? 1500 : 1000) : 0);

  if (weDeclared) {
    r.weBelow.push(below);
    if (above > 0) r.weAbove.push(above);
    r.weTotal += below + above;
    const sumBelow = r.weBelow.reduce((a, b) => a + b, 0);
    if (sumBelow >= 100) {
      r.weGames += 1;
      r.weBelow = [];
      r.theyBelow = [];
      if (r.weGames >= 2) {
        const bonus = r.theyGames === 0 ? 700 : 500;
        r.weAbove.push(bonus);
        r.weTotal += bonus;
        r.weGames = 0;
        r.theyGames = 0;
      }
    }
  } else {
    r.theyBelow.push(below);
    if (above > 0) r.theyAbove.push(above);
    r.theyTotal += below + above;
    const sumBelow = r.theyBelow.reduce((a, b) => a + b, 0);
    if (sumBelow >= 100) {
      r.theyGames += 1;
      r.weBelow = [];
      r.theyBelow = [];
      if (r.theyGames >= 2) {
        const bonus = r.weGames === 0 ? 700 : 500;
        r.theyAbove.push(bonus);
        r.theyTotal += bonus;
        r.weGames = 0;
        r.theyGames = 0;
      }
    }
  }
}

async function maybeAdvanceAi() {
  const board = currentBoard();
  if (!board || state.aiBusy || state.currentSeat == null) return;

  // Auto-play singletons for human if enabled
  if (state.phase === "playing" && isHumanControlledSeat(state.currentSeat) && state.prefs.autoPlaySingletons) {
    const legal = legalCards(state.hands[state.currentSeat], state.trick);
    if (legal.length === 1) {
      state.aiBusy = true;
      setTimeout(() => {
        state.aiBusy = false;
        submitCardPlay(legal[0]);
      }, 150);
      return;
    }
  }

  if (isHumanControlledSeat(state.currentSeat)) return;

  state.aiBusy = true;
  const seat = state.currentSeat;
  const delay = state.autoRunning ? 60 : 220;

  setTimeout(async () => {
    try {
      if (state.phase === "bidding") {
        const cc = seat % 2 === 0 ? state.ccNS : state.ccEW;
        const call = chooseAiBid({
          cards: state.hands[seat],
          seat,
          dealer: board.dealer,
          auction: state.auction,
          cc,
        });
        state.aiBusy = false;
        submitBid(call);
      } else if (state.phase === "playing") {
        const legal = legalCards(state.hands[seat], state.trick);
        let chosen = legal[0];
        if (legal.length > 1 && dds.status === "ready") {
          try {
            const first = state.trick.length ? state.trick[0].seat : seat;
            const scores = await dds.solvePlays({
              hands: state.hands,
              denomination: state.contract.denomination,
              first,
              trick: state.trick,
            });
            let bestSc = -1;
            for (const c of legal) {
              const sc = scores[c] ?? -1;
              if (sc > bestSc || (sc === bestSc && cardRank(c) < cardRank(chosen))) {
                bestSc = sc;
                chosen = c;
              }
            }
          } catch {
            chosen = legal[0];
          }
        }
        state.aiBusy = false;
        submitCardPlay(chosen);
      } else {
        state.aiBusy = false;
      }
    } catch {
      state.aiBusy = false;
    }
  }, delay);
}

/* ===========================
   RENDERING
   =========================== */

const CARD_SUIT_LETTERS = ["C", "D", "H", "S"];

function cardSvgUrl(cardId) {
  const suit = CARD_SUIT_LETTERS[cardSuit(cardId)];
  const r = RANK_CHARS[cardId % 13];
  const rank = r === "T" ? "10" : r;
  return `./assets/cards/${rank}${suit}.svg?v=3`;
}

function renderCardHtml(cardId, { playable = false, hinted = false, faceDown = false, extraClass = "" } = {}) {
  if (faceDown) {
    return `<div class="bc-card bc-card-svg is-back ${extraClass}"><img src="./assets/cards/BACK.svg" alt="Card back" draggable="false" /></div>`;
  }
  const url = cardSvgUrl(cardId);
  const label = formatCardSymbol(cardId);
  const suit = cardSuit(cardId);
  const rank = RANK_CHARS[cardId % 13];
  const isRed = suit === DIAMONDS || suit === HEARTS;
  const sCls = ["suit-c", "suit-d", "suit-h", "suit-s"][suit];
  const sym = SUIT_SYMBOLS[suit];
  return `
    <button type="button" class="bc-card bc-card-svg ${isRed ? "suit-red" : "suit-black"} ${sCls} ${playable ? "is-playable" : ""} ${hinted ? "is-hinted" : ""} ${extraClass}" data-play-card="${cardId}" title="${label}" ${playable ? "" : "disabled"}>
      <img src="${url}" alt="${label}" draggable="false" />
      <span class="bc-jumbo-corner" aria-hidden="true">
        <span class="bc-jumbo-rank">${rank === "T" ? "10" : rank}</span>
        <span class="bc-jumbo-pip">${sym}</span>
      </span>
    </button>
  `;
}

function shouldShowSeat(seat) {
  if (seat === SOUTH) return true;
  if (state.showAllHands || state.phase === "finished") return true;
  if (state.phase === "playing" && state.declarer != null) {
    const dummy = (state.declarer + 2) % 4;
    const dummyExposed = state.trickHistory.length > 0 || state.trick.length > 0;
    if (seat === dummy && dummyExposed) return true;
    // If North is declarer and South is dummy, show North's hand to the human player
    if (state.declarer === NORTH && seat === NORTH) return true;
  }
  return false;
}

function renderHorizontalHand(el, seat) {
  const cards = sortHandDesc(state.hands[seat] || []);
  const show = shouldShowSeat(seat);
  const canPlay = state.phase === "playing" && state.currentSeat === seat && isHumanControlledSeat(seat);
  const legal = canPlay ? new Set(legalCards(cards, state.trick)) : new Set();

  el.innerHTML = `
    <div class="bc-fan-row">
      ${cards.map((c, idx) => {
        const suitGap = idx > 0 && cardSuit(c) !== cardSuit(cards[idx - 1]);
        return renderCardHtml(c, {
          faceDown: !show,
          playable: legal.has(c),
          hinted: state.hintCard === c,
          extraClass: suitGap ? "is-suit-gap" : "",
        });
      }).join("")}
    </div>
  `;
}

function renderStackedHand(el, seat) {
  const cards = state.hands[seat] || [];
  const show = shouldShowSeat(seat);
  if (!show) {
    // Show compact stacked card backs
    const count = cards.length;
    el.innerHTML = `<div class="bc-suit-stack-row">${Array.from({ length: Math.min(count, 7) }, () => renderCardHtml(0, { faceDown: true })).join("")}</div>`;
    return;
  }
  const rows = SUIT_ORDER_DESC.map((suit) => {
    const sc = cards.filter((c) => cardSuit(c) === suit).sort((a, b) => cardRank(b) - cardRank(a));
    if (!sc.length) return "";
    return `<div class="bc-suit-stack-row">${sc.map((c) => renderCardHtml(c)).join("")}</div>`;
  }).join("");
  el.innerHTML = rows;
}

function renderBoardInfo(board) {
  const el = document.getElementById("bcBoardBox");
  const vulCls = `vul-${board.vulnerability.toLowerCase()}`;
  el.innerHTML = `
    <div class="bc-board-card">
      <div class="bc-vul-diagram ${vulCls}">
        <div class="bc-vul-n"></div>
        <div class="bc-vul-w"></div>
        <div class="bc-vul-mid">
          <span>${esc(board.board)}</span>
          <span>${SEAT_LETTERS[board.dealer]}</span>
        </div>
        <div class="bc-vul-e"></div>
        <div class="bc-vul-s"></div>
      </div>
      <div class="bc-board-meta">
        <span>Board</span>
        <span>Dealer</span>
        <span>Vul: ${board.vulnerability}</span>
      </div>
    </div>
    <div class="bc-seed-line" title="Random Seed (press F5 to specify)">${board.seed}</div>
    ${board.playedCount > 0 ? `<div class="bc-played-before">Played Before (${board.playedCount}×)</div>` : ""}
  `;
}

function renderContractBox() {
  const el = document.getElementById("bcContractBox");
  const cLabel = state.contract ? formatContract(state.contract, state.declarer) : (state.phase === "bidding" ? "Bidding..." : "Passed Out");
  el.innerHTML = `
    <div class="bc-kv-row"><span>Contract</span><span class="bc-kv-val">${esc(cLabel)}</span></div>
    <div class="bc-kv-row"><span>N-S tricks</span><span class="bc-kv-val">${state.nsTricks}</span></div>
    <div class="bc-kv-row"><span>E-W tricks</span><span class="bc-kv-val">${state.ewTricks}</span></div>
    <div class="muted" id="bcElapsedSpan" style="font-size:12px;margin-top:4px">${state.elapsedSec.toFixed(1)} seconds</div>
  `;
}

function renderSouthInfo(board) {
  const el = document.getElementById("bcSouthInfo");
  const st = computeLcHandStats(board.hands[SOUTH]);
  el.innerHTML = `
    ${state.prefs.showSouthHcp ? `<div>South HCP<br/><span style="font-size:16px">${st.hcp}</span></div>` : ""}
    <div class="btn-group" style="flex-direction:column;align-items:stretch">
      <button class="bc-pad-btn" id="btnBcHint" ${state.phase === "finished" ? "disabled" : ""}>Hint</button>
      ${state.phase === "playing" ? `<button class="bc-pad-btn" id="btnBcUndo" ${state.trickHistory.length || state.trick.length ? "" : "disabled"}>Undo</button>` : ""}
      ${state.phase === "playing" && (state.declarer === SOUTH || state.declarer === NORTH) ? `<button class="bc-pad-btn" id="btnBcClaim">Claim DD</button>` : ""}
    </div>
  `;
  el.querySelector("#btnBcHint")?.addEventListener("click", handleHint);
  el.querySelector("#btnBcUndo")?.addEventListener("click", handleUndo);
  el.querySelector("#btnBcClaim")?.addEventListener("click", handleClaimDd);
}

function renderCenterStage(board) {
  const el = document.getElementById("bcCenterStage");

  if (state.phase === "bidding") {
    const isMyTurn = state.currentSeat === SOUTH && !state.autoRunning;
    const bidRows = [];
    for (let lvl = 1; lvl <= 7; lvl += 1) {
      for (let d = 0; d < 5; d += 1) {
        const call = { type: "bid", level: lvl, denomination: d };
        const ok = isMyTurn && isCallLegal(call, state.auction, board.dealer);
        const suitCls = d === CLUBS ? "suit-c" : d === DIAMONDS ? "suit-d suit-red" : d === HEARTS ? "suit-h suit-red" : d === SPADES ? "suit-s" : "";
        const isHint = state.hintBid?.type === "bid" && state.hintBid.level === lvl && state.hintBid.denomination === d;
        bidRows.push(`<button class="bc-bid-btn ${suitCls} ${isHint ? "is-hinted" : ""}" data-bid="${lvl}:${d}" ${ok ? "" : "disabled"}>${lvl}${DENOM_SYMBOLS[d]}</button>`);
      }
    }
    const canDbl = isMyTurn && isCallLegal({ type: "double" }, state.auction, board.dealer);
    const canRdbl = isMyTurn && isCallLegal({ type: "redouble" }, state.auction, board.dealer);

    el.innerHTML = `
      <div style="font-weight:700;font-size:12.5px;margin-bottom:6px;display:flex;justify-content:space-between">
        <span>${isMyTurn ? "Your turn to bid (South)" : `${SEAT_NAMES[state.currentSeat]} is thinking...`}</span>
        <span>CC: ${esc(state.ccNS.system)}</span>
      </div>
      <div class="bc-bidbox-grid">${bidRows.join("")}</div>
      <div class="bc-bidbox-actions">
        <button class="bc-bid-btn ${state.hintBid?.type === "pass" ? "is-hinted" : ""}" data-special="pass" ${isMyTurn ? "" : "disabled"}>Pass</button>
        <button class="bc-bid-btn ${state.hintBid?.type === "double" ? "is-hinted" : ""}" data-special="double" ${canDbl ? "" : "disabled"}>X</button>
        <button class="bc-bid-btn ${state.hintBid?.type === "redouble" ? "is-hinted" : ""}" data-special="redouble" ${canRdbl ? "" : "disabled"}>XX</button>
      </div>
    `;

    el.querySelectorAll("[data-bid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [lvl, d] = btn.dataset.bid.split(":").map(Number);
        submitBid({ type: "bid", level: lvl, denomination: d, explanation: `South bid ${lvl}${DENOM_SYMBOLS[d]}` });
      });
    });
    el.querySelectorAll("[data-special]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const t = btn.dataset.special;
        submitBid({ type: t, explanation: `South chose ${t.toUpperCase()}` });
      });
    });
    return;
  }

  if (state.phase === "playing") {
    const bySeat = { [NORTH]: null, [EAST]: null, [SOUTH]: null, [WEST]: null };
    for (const pl of state.trick) bySeat[pl.seat] = pl.card;
    const slot = (s, cls) => `<div class="${cls}">${bySeat[s] != null ? renderCardHtml(bySeat[s], { extraClass: "bc-trick-card" }) : ""}</div>`;
    el.innerHTML = `
      <div class="bc-trick-felt">
        ${slot(NORTH, "bc-felt-n")}
        ${slot(WEST, "bc-felt-w")}
        <div class="bc-felt-c">
          <div>${esc(formatContract(state.contract, state.declarer))}</div>
          <div>${state.currentSeat != null ? `${SEAT_NAMES[state.currentSeat]} to play` : "Trick complete"}</div>
        </div>
        ${slot(EAST, "bc-felt-e")}
        ${slot(SOUTH, "bc-felt-s")}
      </div>
    `;
    return;
  }

  // Finished: Classic Bridge Captain 6.2 Open Room / Closed Room Result Card
  const fmtOutcome = (contract, declarer, tricks) => {
    if (!contract) return "Passed Out";
    const diff = tricks - (contract.level + 6);
    const outcome = diff === 0 ? "made" : (diff > 0 ? `made +${diff}` : `down ${-diff}`);
    return `${SEAT_NAMES[declarer]} ${outcome} in ${formatContract(contract)}`;
  };

  const openLine = fmtOutcome(board.openContract, board.openDeclarer, board.openTricks);
  const closedLine = board.closedAuction
    ? fmtOutcome(board.closedContract, board.closedDeclarer, board.closedTricks)
    : "Computing Closed Room...";
  const impDiff = board.closedNsScore != null && board.openNsScore != null
    ? scoreDiffToImps(board.openNsScore - board.closedNsScore)
    : null;

  const first = board.firstResult;
  const firstLine = first
    ? (first.contract ? `${formatContract(first.contract)} by ${SEAT_NAMES[first.declarer]}` : "Passed Out")
    : "";

  el.innerHTML = `
    <div class="bc-result-card">
      <div class="bc-result-block">
        <strong>Open Room</strong>
        <div class="bc-result-row">
          <span>${esc(openLine)}</span>
          <span class="bc-result-score">${board.openNsScore >= 0 ? "+" : ""}${board.openNsScore}</span>
        </div>
      </div>

      <div class="bc-result-block">
        <strong>Closed Room (Robots)</strong>
        <div class="bc-result-row">
          <span>${esc(closedLine)}</span>
          <span class="bc-result-score">${board.closedNsScore != null ? `${board.closedNsScore >= 0 ? "+" : ""}${board.closedNsScore}` : "—"}</span>
        </div>
        ${impDiff != null ? `<div class="bc-result-row"><span>Match IMPs (N-S)</span><span class="bc-result-score">${impDiff >= 0 ? "+" : ""}${impDiff} IMPs</span></div>` : ""}
      </div>

      ${first ? `
      <div class="bc-result-block">
        <strong>Result the first time you played this hand</strong>
        <div class="bc-result-row">
          <span>${esc(firstLine)}</span>
          <span class="bc-result-score">${first.nsScore >= 0 ? "+" : ""}${first.nsScore}</span>
        </div>
      </div>` : ""}

      <div class="bc-result-row" style="margin-top:auto;padding-top:6px;border-top:1px solid rgba(0,0,0,0.15)">
        <span>Number of Tables</span>
        <span class="bc-result-score">2</span>
      </div>
    </div>
  `;
}

function renderAuctionPanel(board) {
  const tabOpen = document.getElementById("tabOpenRoom");
  const tabClosed = document.getElementById("tabClosedRoom");
  tabOpen.classList.toggle("is-active", state.viewRoom === "open");
  tabClosed.classList.toggle("is-active", state.viewRoom === "closed");

  const panel = document.getElementById("bcAuctionPanel");
  const auc = state.viewRoom === "open"
    ? (state.phase === "bidding" ? state.auction : board.openAuction)
    : (board.closedAuction || []);

  // Bridge Captain 6.2 column order: West | North | East | South
  const seatToCol = { [WEST]: 0, [NORTH]: 1, [EAST]: 2, [SOUTH]: 3 };
  const leadBlanks = seatToCol[board.dealer];
  const cells = [];
  for (let i = 0; i < leadBlanks; i += 1) cells.push(`<div class="bc-auc-cell"></div>`);

  const notes = [];
  auc.forEach((c, idx) => {
    const isRed = c.type === "bid" && (c.denomination === DIAMONDS || c.denomination === HEARTS);
    let noteTag = "";
    if (c.alert && c.explanation) {
      notes.push(`(${notes.length + 1}) ${c.explanation}`);
      noteTag = `(${notes.length})`;
    }
    cells.push(`<div class="bc-auc-cell ${isRed ? "suit-red" : ""}" data-auc-idx="${idx}" title="${escAttr(c.explanation || "")}">${formatBidToken(c)}${noteTag}</div>`);
  });

  panel.innerHTML = `
    <div class="bc-auc-grid">
      <div class="bc-auc-hdr">West</div>
      <div class="bc-auc-hdr">North</div>
      <div class="bc-auc-hdr">East</div>
      <div class="bc-auc-hdr">South</div>
      ${cells.join("")}
    </div>
    ${notes.length ? `<div class="bc-auc-notes">${notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : ""}
  `;

  panel.querySelectorAll("[data-auc-idx]").forEach((cell) => {
    cell.addEventListener("click", () => {
      const c = auc[Number(cell.dataset.aucIdx)];
      if (c) setBidDef(`${formatBidToken(c)}: ${c.explanation || "Natural call"}`);
    });
  });
}

function renderAll() {
  const board = currentBoard();
  if (!board) return;

  document.getElementById("bcWindowTitle").textContent =
    `Bridge Captain 6.2 — Board #${board.board} (${state.boards.length} deals)`;
  const ddsPill = document.getElementById("bcDdsStatus");
  if (ddsPill) ddsPill.textContent = dds.status === "ready" ? "DDS WASM Ready" : `DDS: ${dds.status}`;

  renderBoardInfo(board);
  renderContractBox();
  renderHorizontalHand(document.getElementById("bcHandNorth"), NORTH);
  renderStackedHand(document.getElementById("bcHandWest"), WEST);
  renderStackedHand(document.getElementById("bcHandEast"), EAST);
  renderHorizontalHand(document.getElementById("bcHandSouth"), SOUTH);
  renderSouthInfo(board);
  renderCenterStage(board);
  renderAuctionPanel(board);

  // Bind clickable cards on North & South
  document.querySelectorAll("[data-play-card]").forEach((btn) => {
    btn.addEventListener("click", () => submitCardPlay(Number(btn.dataset.playCard)));
  });

  document.getElementById("btnOpenRm").classList.toggle("is-active", state.viewRoom === "open");
  document.getElementById("btnClosedRm").classList.toggle("is-active", state.viewRoom === "closed");
}

/* ===========================
   HINTS, UNDO, CLAIM & MODALS
   =========================== */

async function handleHint() {
  const board = currentBoard();
  if (!board) return;
  if (state.phase === "bidding" && state.currentSeat === SOUTH) {
    const suggested = chooseAiBid({
      cards: state.hands[SOUTH],
      seat: SOUTH,
      dealer: board.dealer,
      auction: state.auction,
      cc: state.ccNS,
    });
    state.hintBid = suggested;
    setBidDef(`Suggested Bid: ${formatBidToken(suggested)} — ${suggested.explanation}`);
    renderCenterStage(board);
    return;
  }
  if (state.phase === "playing" && state.currentSeat != null && isHumanControlledSeat(state.currentSeat)) {
    const seat = state.currentSeat;
    const legal = legalCards(state.hands[seat], state.trick);
    if (!legal.length) return;
    let best = legal[0];
    if (legal.length > 1 && dds.status === "ready") {
      const first = state.trick.length ? state.trick[0].seat : seat;
      const scores = await dds.solvePlays({
        hands: state.hands,
        denomination: state.contract.denomination,
        first,
        trick: state.trick,
      });
      let bestSc = -1;
      for (const c of legal) {
        const sc = scores[c] ?? -1;
        if (sc > bestSc) { bestSc = sc; best = c; }
      }
      setBidDef(`Suggested Play: ${formatCardSymbol(best)} (double-dummy optimal: ${bestSc} remaining tricks for your side).`);
    } else {
      setBidDef(`Only legal play: ${formatCardSymbol(best)}.`);
    }
    state.hintCard = best;
    renderAll();
  }
}

function handleUndo() {
  const board = currentBoard();
  if (!board || state.phase !== "playing") return;
  const seq = [
    ...state.trickHistory.flatMap((t) => t.cards),
    ...state.trick,
  ];
  if (!seq.length) return;
  // Rewind to before the last human-played card (or start of play if none)
  let targetLen = seq.length - 1;
  while (targetLen > 0 && !isHumanControlledSeat(seq[targetLen].seat)) {
    targetLen -= 1;
  }
  state.hintCard = null;
  state.aiBusy = false;
  state.hands = board.hands.map((h) => [...h]);
  state.trick = [];
  state.trickHistory = [];
  state.nsTricks = 0;
  state.ewTricks = 0;
  state.currentSeat = (state.declarer + 1) % 4;
  for (let i = 0; i < targetLen; i += 1) {
    const s = state.currentSeat;
    const c = seq[i].card;
    state.hands[s] = state.hands[s].filter((x) => x !== c);
    state.trick.push({ seat: s, card: c });
    if (state.trick.length === 4) {
      const w = trickWinner(state.trick, state.contract.denomination);
      if (w % 2 === 0) state.nsTricks += 1; else state.ewTricks += 1;
      state.trickHistory.push({ cards: [...state.trick], winner: w });
      state.trick = [];
      state.currentSeat = w;
    } else {
      state.currentSeat = (s + 1) % 4;
    }
  }
  renderAll();
  setStatus("Undid back to your last play.");
  if (!isHumanControlledSeat(state.currentSeat)) {
    maybeAdvanceAi();
  }
}

async function handleClaimDd() {
  const board = currentBoard();
  if (!board || state.phase !== "playing" || !state.contract) return;
  if (dds.status !== "ready") return;
  const seat = state.currentSeat ?? (state.declarer + 1) % 4;
  const first = state.trick.length ? state.trick[0].seat : seat;
  const scores = await dds.solvePlays({
    hands: state.hands,
    denomination: state.contract.denomination,
    first,
    trick: state.trick,
  });
  const vals = Object.values(scores);
  if (!vals.length) return;
  const bestSideRem = Math.max(...vals);
  const remTricks = 13 - state.trickHistory.length;
  const actorIsDecl = seat % 2 === state.declarer % 2;
  const declRem = actorIsDecl ? bestSideRem : (remTricks - bestSideRem);
  const declSoFar = state.declarer % 2 === 0 ? state.nsTricks : state.ewTricks;
  const declTotal = declSoFar + declRem;
  if (state.declarer % 2 === 0) {
    state.nsTricks = declTotal;
    state.ewTricks = 13 - declTotal;
  } else {
    state.ewTricks = declTotal;
    state.nsTricks = 13 - declTotal;
  }
  finishBoard(board, state.contract, state.declarer, declTotal);
}

async function openDdModal() {
  const board = currentBoard();
  if (!board) return;
  const body = document.getElementById("ddModalBody");
  body.innerHTML = `<p class="muted">Computing 5×4 Double Dummy table...</p>`;
  document.getElementById("ddModal").showModal();

  if (!board.ddTable && dds.status === "ready") {
    const { table, par } = await dds.calcTable(board.hands, board.vulnerability);
    board.ddTable = table;
    board.par = par;
  }
  if (!board.ddTable) {
    body.innerHTML = `<p class="muted">DDS WebAssembly is not ready yet.</p>`;
    return;
  }
  const strains = [NT, SPADES, HEARTS, DIAMONDS, CLUBS];
  const rows = [NORTH, SOUTH, EAST, WEST].map((seat) => {
    const cells = strains.map((d) => {
      const tr = board.ddTable[DENOM_TO_DDS[d] * 4 + seat];
      return `<td>${tr >= 7 ? `${tr - 6} <small>(${tr})</small>` : `– <small>(${tr})</small>`}</td>`;
    }).join("");
    return `<tr><th>${SEAT_NAMES[seat]}</th>${cells}</tr>`;
  }).join("");
  body.innerHTML = `
    <table class="dd-matrix">
      <thead><tr><th></th><th>NT</th><th>♠</th><th class="suit-red">♥</th><th class="suit-red">♦</th><th>♣</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="par-line" style="margin-top:8px"><strong>Par:</strong> ${esc(board.par?.label || "—")}</div>
  `;
}

function openCcModal() {
  const renderSide = (prefix, title, cc) => `
    <fieldset class="settings-group">
      <legend>${title}</legend>
      <label class="field-col">System Preset
        <select id="${prefix}Preset">
          ${[["SAYC", "Std American (SAYC)"], ["2/1", "Two Over One (2/1 GF)"], ["PREC", "Precision Club"], ["KS", "Kaplan-Sheinwold"], ["GOREN", "Goren (4-Card Majors)"]].map(([k, l]) => `<option value="${k}" ${cc.system === k ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </label>
      <div style="display:flex;gap:8px;margin:8px 0">
        <label class="field-col" style="flex:1">1NT Min <input type="number" id="${prefix}NtMin" value="${cc.ntMin}" min="10" max="18" /></label>
        <label class="field-col" style="flex:1">1NT Max <input type="number" id="${prefix}NtMax" value="${cc.ntMax}" min="12" max="20" /></label>
      </div>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}5M" ${cc.fiveCardMajors ? "checked" : ""} /> 5-Card Majors</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Stay" ${cc.stayman ? "checked" : ""} /> Stayman</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Jac" ${cc.jacobyTransfers ? "checked" : ""} /> Jacoby Transfers</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Tex" ${cc.texasTransfers ? "checked" : ""} /> Texas Transfers</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Wk2" ${cc.weakTwos ? "checked" : ""} /> Weak Twos (2♦/2♥/2♠)</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}NegX" ${cc.negDoubles ? "checked" : ""} /> Negative Doubles</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Mich" ${cc.michaels ? "checked" : ""} /> Michaels &amp; Unusual 2NT</label>
      <label class="checkbox-inline"><input type="checkbox" id="${prefix}Rkcb" ${cc.rkcb1430 ? "checked" : ""} /> RKCB 1430</label>
    </fieldset>
  `;
  const body = document.getElementById("ccModalBody");
  body.innerHTML = `<div class="bc-cc-cols">${renderSide("ccNs", "North–South CC", state.ccNS)}${renderSide("ccEw", "East–West CC", state.ccEW)}</div>`;

  const wirePreset = (prefix) => {
    body.querySelector(`#${prefix}Preset`).addEventListener("change", (e) => {
      const p = createConventionCard(e.target.value);
      body.querySelector(`#${prefix}NtMin`).value = p.ntMin;
      body.querySelector(`#${prefix}NtMax`).value = p.ntMax;
      body.querySelector(`#${prefix}5M`).checked = p.fiveCardMajors;
      body.querySelector(`#${prefix}Stay`).checked = p.stayman;
      body.querySelector(`#${prefix}Jac`).checked = p.jacobyTransfers;
      body.querySelector(`#${prefix}Tex`).checked = p.texasTransfers;
      body.querySelector(`#${prefix}Wk2`).checked = p.weakTwos;
      body.querySelector(`#${prefix}NegX`).checked = p.negDoubles;
      body.querySelector(`#${prefix}Mich`).checked = p.michaels;
      body.querySelector(`#${prefix}Rkcb`).checked = p.rkcb1430;
    });
  };
  wirePreset("ccNs");
  wirePreset("ccEw");
  document.getElementById("ccModal").showModal();
}

function saveCcModal() {
  const readSide = (prefix) => {
    const g = (id) => document.getElementById(`${prefix}${id}`);
    const base = createConventionCard(g("Preset").value);
    return {
      ...base,
      ntMin: Number(g("NtMin").value) || 15,
      ntMax: Number(g("NtMax").value) || 17,
      fiveCardMajors: g("5M").checked,
      stayman: g("Stay").checked,
      jacobyTransfers: g("Jac").checked,
      texasTransfers: g("Tex").checked,
      weakTwos: g("Wk2").checked,
      negDoubles: g("NegX").checked,
      michaels: g("Mich").checked,
      unusualNT: g("Mich").checked,
      rkcb1430: g("Rkcb").checked,
    };
  };
  state.ccNS = readSide("ccNs");
  state.ccEW = readSide("ccEw");
  persistState();
  document.getElementById("ccModal").close();
  renderAll();
  setStatus(`Saved Convention Cards (N-S: ${state.ccNS.name}, E-W: ${state.ccEW.name}).`);
}

function openScoreBookModal() {
  const body = document.getElementById("scoreBookBody");
  let totalImps = 0;
  const rows = state.boards.map((b, i) => {
    const imp = (b.openNsScore != null && b.closedNsScore != null)
      ? scoreDiffToImps(b.openNsScore - b.closedNsScore)
      : null;
    if (imp != null) totalImps += imp;
    return `
      <tr>
        <td><button class="btn btn-sm" data-jump-board="${i}">#${esc(b.board)}</button></td>
        <td>${b.vulnerability}</td>
        <td>${b.openContract ? formatContract(b.openContract, b.openDeclarer) : (b.playedCount ? "Pass" : "—")}</td>
        <td>${b.openNsScore != null ? (b.openNsScore >= 0 ? `+${b.openNsScore}` : b.openNsScore) : "—"}</td>
        <td>${b.closedContract ? formatContract(b.closedContract, b.closedDeclarer) : "—"}</td>
        <td>${b.closedNsScore != null ? (b.closedNsScore >= 0 ? `+${b.closedNsScore}` : b.closedNsScore) : "—"}</td>
        <td><strong>${imp != null ? (imp >= 0 ? `+${imp}` : imp) : "—"}</strong></td>
      </tr>
    `;
  }).join("");
  body.innerHTML = `
    <p class="muted" style="margin-top:0">Total Session IMPs (N-S vs Closed Room Robots): <strong>${totalImps >= 0 ? `+${totalImps}` : totalImps} IMPs</strong></p>
    <table class="data-table">
      <thead><tr><th>Board</th><th>Vul</th><th>Open Rm</th><th>NS Score</th><th>Closed Rm</th><th>NS Score</th><th>IMPs</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="muted">No boards played yet.</td></tr>`}</tbody>
    </table>
  `;
  body.querySelectorAll("[data-jump-board]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.boardIdx = Number(btn.dataset.jumpBoard);
      document.getElementById("scoreBookModal").close();
      startBoardAuction(currentBoard());
    });
  });
  document.getElementById("scoreBookModal").showModal();
}

function openRubberModal() {
  const r = state.rubber;
  const body = document.getElementById("rubberBody");
  body.innerHTML = `
    <table class="bc-rubber-table">
      <thead><tr><th>We (N–S)</th><th>They (E–W)</th></tr></thead>
      <tbody>
        <tr>
          <td>${r.weAbove.length ? r.weAbove.join("<br/>") : "—"}</td>
          <td>${r.theyAbove.length ? r.theyAbove.join("<br/>") : "—"}</td>
        </tr>
        <tr class="bc-rubber-line">
          <td>${r.weBelow.length ? r.weBelow.join("<br/>") : "0"}<br/><small class="muted">Games: ${r.weGames}</small></td>
          <td>${r.theyBelow.length ? r.theyBelow.join("<br/>") : "0"}<br/><small class="muted">Games: ${r.theyGames}</small></td>
        </tr>
        <tr>
          <td><strong>Total: ${r.weTotal}</strong></td>
          <td><strong>Total: ${r.theyTotal}</strong></td>
        </tr>
      </tbody>
    </table>
  `;
  document.getElementById("rubberModal").showModal();
}

function openPracticeModal() {
  const pf = state.practiceFilters;
  document.getElementById("practiceModalBody").innerHTML = `
    <label class="checkbox-inline" style="margin-bottom:10px">
      <input type="checkbox" id="pracEnable" ${pf.enabled ? "checked" : ""} /> <strong>Enable Practice Hand Constraints on New Deals</strong>
    </label>
    <div class="modal-form-grid">
      <label>South HCP <input type="text" id="pracSHcp" value="${escAttr(pf.southHcp)}" placeholder="e.g. 15-17" /></label>
      <label>North HCP <input type="text" id="pracNHcp" value="${escAttr(pf.northHcp)}" placeholder="e.g. 8-12" /></label>
      <label>South ♠ Length <input type="text" id="pracSS" value="${escAttr(pf.southSpades)}" placeholder="e.g. 5-13" /></label>
      <label>South ♥ Length <input type="text" id="pracSH" value="${escAttr(pf.southHearts)}" placeholder="e.g. 0-13" /></label>
    </div>
  `;
  document.getElementById("practiceModal").showModal();
}

function openInfoModal(section) {
  const titleEl = document.getElementById("infoModalTitle");
  const bodyEl = document.getElementById("infoModalBody");
  const openTabEl = document.getElementById("btnInfoOpenTab");
  const board = currentBoard();
  openTabEl.hidden = true;

  if (section === "faq") {
    titleEl.textContent = "Bridge Captain Help — Frequently Asked Questions";
    openTabEl.href = "./help-viewer.html?doc=faq";
    openTabEl.hidden = false;
    const viewer = new ChmHelpViewer(bodyEl, { url: "./help/ANSWERS/ANSWERS.html", storageKey: "faq" });
    viewer.init().catch((err) => { bodyEl.innerHTML = `<p class="muted">${esc(err.message)}</p>`; });
  } else if (section === "biddefs") {
    titleEl.textContent = "Bridge Captain Help — Bid Definitions";
    openTabEl.href = "./help-viewer.html?doc=biddefs";
    openTabEl.hidden = false;
    const viewer = new ChmHelpViewer(bodyEl, { url: "./help/BIDDEF/BIDDEF.html", storageKey: "biddefs" });
    viewer.init().catch((err) => { bodyEl.innerHTML = `<p class="muted">${esc(err.message)}</p>`; });
  } else if (section === "report") {
    titleEl.textContent = "Report Bidding Problem";
    const pbn = board
      ? exportPbn([{
          ...board,
          names: ["North", "East", "South", "West"],
          contract: board.openContract || state.contract,
          declarer: board.openDeclarer ?? state.declarer,
          result: board.openTricks,
          auction: board.openAuction?.length ? board.openAuction : state.auction,
          play: board.openPlay || [],
        }])
      : "";
    bodyEl.innerHTML = `
      <p class="muted" style="margin-top:0">Copy the current board's PBN and seed below to include in a problem report:</p>
      <textarea id="bcReportPbn" rows="10" style="width:100%;font-family:Consolas,monospace;font-size:12px" readonly>${esc(pbn)}</textarea>
      <div class="btn-group" style="margin-top:8px">
        <button class="btn btn-primary" id="btnBcCopyReport">Copy PBN to Clipboard</button>
        <a class="btn" href="mailto:bob@uselessbay.us?subject=Bridge%20Captain%20Bidding%20Problem%20Report">Email Report ↗</a>
      </div>
    `;
    bodyEl.querySelector("#btnBcCopyReport")?.addEventListener("click", () => {
      navigator.clipboard?.writeText(pbn);
      setStatus("Copied bidding problem PBN to clipboard.");
    });
  } else {
    titleEl.textContent = "About Bridge Captain 6.2 — Standalone Web Edition";
    bodyEl.innerHTML = `
      <p><strong>Bridge Captain 6.2 (Standalone Web Edition)</strong> is a 100% client-side HTML/JS/WebAssembly recreation inspired by Bob Richardson's <em>Bridge Captain 6.2</em> desktop program.</p>
      <ul>
        <li><strong>Double Dummy Engine:</strong> Bo Haglund &amp; Soren Hein's DDS compiled to WebAssembly.</li>
        <li><strong>Original Bridge Captain:</strong> Bob Richardson (<a href="https://www.bridgecaptain.com/" target="_blank" rel="noopener noreferrer">bridgecaptain.com ↗</a>).</li>
        <li><strong>Companion Tools:</strong> <a href="./index.html">Double Dummy Solver</a> · <a href="./leadcaptain.html">Lead Captain Simulator</a>.</li>
      </ul>
    `;
  }

  document.getElementById("infoModal").showModal();
}

function openPrefsModal() {
  const p = state.prefs;
  document.getElementById("prefsBody").innerHTML = `
    <label class="field-col">Desktop Theme
      <select id="prefTheme">
        <option value="classic" ${p.theme === "classic" ? "selected" : ""}>Classic Bridge Captain 6.2 (Tan / Teal)</option>
        <option value="dark" ${p.theme === "dark" ? "selected" : ""}>Dark Slate</option>
      </select>
    </label>
    <label class="checkbox-inline"><input type="checkbox" id="pref4Color" ${p.suits4Color ? "checked" : ""} /> 4-Color Suit Symbols</label>
    <label class="checkbox-inline"><input type="checkbox" id="prefShowHcp" ${p.showSouthHcp ? "checked" : ""} /> Show South HCP</label>
    <label class="checkbox-inline"><input type="checkbox" id="prefAutoSing" ${p.autoPlaySingletons ? "checked" : ""} /> Auto-play singletons</label>
    <label class="checkbox-inline"><input type="checkbox" id="prefBidDefs" ${p.showBidDefs ? "checked" : ""} /> Show Bid Definition Box</label>
  `;
  document.getElementById("prefsModal").showModal();
}

function sendCurrentToDds() {
  const b = currentBoard();
  if (!b) return;
  try {
    const existing = JSON.parse(localStorage.getItem(DDS_STORAGE_KEY) || "{}");
    const deal = {
      id: b.id,
      board: b.board,
      event: "Bridge Captain 6.2",
      site: "Bridge Captain Web",
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      names: ["North", "East", "South", "West"],
      dealer: b.dealer,
      vulnerability: b.vulnerability,
      scoring: "IMP",
      hands: b.hands,
      contract: b.openContract || state.contract,
      declarer: b.openDeclarer ?? state.declarer,
      result: b.openTricks,
      auction: b.openAuction || state.auction,
      play: b.openPlay || [],
      comments: `Random Seed: ${b.seed}`,
      ddTable: b.ddTable,
      par: b.par,
    };
    localStorage.setItem(DDS_STORAGE_KEY, JSON.stringify({ ...existing, deals: [deal], currentDealId: deal.id }));
    window.open("./index.html", "_blank", "noopener");
  } catch (err) {
    setStatus(`Could not open in DD Solver: ${err.message}`);
  }
}

/* ===========================
   GLOBAL EVENTS & SHORTCUTS
   =========================== */

function bindEvents() {
  const closeMenus = () => {
    document.querySelectorAll("[data-menu-panel]").forEach((p) => { p.hidden = true; });
  };
  document.querySelectorAll("[data-menu-trigger]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const panel = document.querySelector(`[data-menu-panel="${btn.dataset.menuTrigger}"]`);
      const wasOpen = !panel.hidden;
      closeMenus();
      if (!wasOpen) panel.hidden = false;
    });
  });
  document.addEventListener("click", closeMenus);

  // Quick 2x3 Action Pad
  document.getElementById("btnNewHand").addEventListener("click", () => createAndLoadNewBoard());
  document.getElementById("btnDdResult").addEventListener("click", openDdModal);
  document.getElementById("btnOpenRm").addEventListener("click", () => { state.viewRoom = "open"; renderAll(); });
  document.getElementById("btnClosedRm").addEventListener("click", () => {
    state.viewRoom = "closed";
    ensureClosedRoomAndDd(currentBoard());
    renderAll();
  });
  document.getElementById("tabOpenRoom").addEventListener("click", () => { state.viewRoom = "open"; renderAll(); });
  document.getElementById("tabClosedRoom").addEventListener("click", () => {
    state.viewRoom = "closed";
    ensureClosedRoomAndDd(currentBoard());
    renderAll();
  });
  document.getElementById("btnRebid").addEventListener("click", () => {
    const b = currentBoard();
    if (b) startBoardAuction(b);
  });
  document.getElementById("btnReplay").addEventListener("click", () => {
    const b = currentBoard();
    if (b && (b.openContract || state.contract)) {
      startBoardPlay(b, b.openContract || state.contract, b.openDeclarer ?? state.declarer);
    }
  });

  // Menu items
  document.getElementById("miCcEditor").addEventListener("click", openCcModal);
  document.getElementById("miScoring").addEventListener("click", openScoreBookModal);
  document.getElementById("miScoreBook").addEventListener("click", openScoreBookModal);
  document.getElementById("miPrefs").addEventListener("click", openPrefsModal);
  document.getElementById("miPractice").addEventListener("click", openPracticeModal);
  document.getElementById("miNextHand").addEventListener("click", () => {
    if (state.boardIdx < state.boards.length - 1) {
      state.boardIdx += 1;
      startBoardAuction(currentBoard());
    } else {
      createAndLoadNewBoard();
    }
  });
  document.getElementById("miPriorHand").addEventListener("click", () => {
    if (state.boardIdx > 0) {
      state.boardIdx -= 1;
      startBoardAuction(currentBoard());
    }
  });
  document.getElementById("miDeleteHand").addEventListener("click", () => {
    if (state.boards.length <= 1) return;
    state.boards.splice(state.boardIdx, 1);
    state.boardIdx = Math.min(state.boardIdx, state.boards.length - 1);
    persistState();
    startBoardAuction(currentBoard());
  });
  document.getElementById("miSeed").addEventListener("click", () => {
    const val = prompt("Enter Random Seed integer:", String(currentBoard()?.seed || state.nextSeed));
    if (!val) return;
    const num = Number(val);
    if (Number.isFinite(num)) createAndLoadNewBoard({ seed: num });
  });
  document.getElementById("miLoadFile").addEventListener("click", () => document.getElementById("bcFileInput").click());
  document.getElementById("bcFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const deals = parseBridgeText(await file.text());
    if (deals.length) {
      for (const d of deals) {
        await createAndLoadNewBoard({
          hands: d.hands,
          meta: { dealer: d.dealer, vulnerability: d.vulnerability },
        });
      }
      setStatus(`Loaded ${deals.length} deals from ${file.name}.`);
    }
    e.target.value = "";
  });
  document.getElementById("miCopyDealPbn").addEventListener("click", () => {
    const b = currentBoard();
    if (!b) return;
    const pbn = exportPbn([{ ...b, names: ["North", "East", "South", "West"], contract: b.openContract, declarer: b.openDeclarer, result: b.openTricks, auction: b.openAuction, play: b.openPlay }]);
    navigator.clipboard?.writeText(pbn);
    setStatus(`Copied Board #${b.board} PBN to clipboard.`);
  });
  document.getElementById("miExportAllPbn").addEventListener("click", () => {
    const pbn = exportPbn(state.boards.map((b) => ({ ...b, names: ["North", "East", "South", "West"], contract: b.openContract, declarer: b.openDeclarer, result: b.openTricks, auction: b.openAuction, play: b.openPlay })));
    const blob = new Blob([pbn], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "bridge-captain-session.pbn";
    a.click();
  });
  document.getElementById("miRubberPad").addEventListener("click", openRubberModal);
  document.getElementById("miZeroRubber").addEventListener("click", () => {
    state.rubber = { weAbove: [], theyAbove: [], weBelow: [], theyBelow: [], weGames: 0, theyGames: 0, weTotal: 0, theyTotal: 0 };
    persistState();
    setStatus("Zeroed Rubber Bridge score pad.");
  });
  document.getElementById("miSendDds").addEventListener("click", sendCurrentToDds);
  document.getElementById("miReplay").addEventListener("click", () => document.getElementById("btnReplay").click());
  document.getElementById("miRebid").addEventListener("click", () => document.getElementById("btnRebid").click());
  document.getElementById("miShowAll").addEventListener("click", () => { state.showAllHands = true; renderAll(); });
  document.getElementById("miHideOther").addEventListener("click", () => { state.showAllHands = false; renderAll(); });
  document.getElementById("miDdResult").addEventListener("click", openDdModal);
  document.getElementById("miSwapCc").addEventListener("click", () => {
    [state.ccNS, state.ccEW] = [state.ccEW, state.ccNS];
    persistState();
    renderAll();
    setStatus(`Swapped Convention Cards (N-S: ${state.ccNS.name}, E-W: ${state.ccEW.name}).`);
  });
  document.getElementById("miAutoRun").addEventListener("click", () => {
    if (state.phase === "finished") return;
    state.autoRunning = true;
    setStatus("Auto-running remaining bidding and play...");
    maybeAdvanceAi();
  });

  // Info menu items
  document.getElementById("miFaq").addEventListener("click", () => openInfoModal("faq"));
  document.getElementById("miBidDefHelp").addEventListener("click", () => openInfoModal("biddefs"));
  document.getElementById("miReportProblem").addEventListener("click", () => openInfoModal("report"));
  document.getElementById("miAboutBc").addEventListener("click", () => openInfoModal("about"));
  document.getElementById("btnInfoCloseTop").addEventListener("click", () => document.getElementById("infoModal").close());
  document.getElementById("btnInfoClose").addEventListener("click", () => document.getElementById("infoModal").close());

  // Modal controls
  document.getElementById("btnCcCloseTop").addEventListener("click", () => document.getElementById("ccModal").close());
  document.getElementById("btnCcCancel").addEventListener("click", () => document.getElementById("ccModal").close());
  document.getElementById("btnCcSwap").addEventListener("click", () => {
    [state.ccNS, state.ccEW] = [state.ccEW, state.ccNS];
    openCcModal();
  });
  document.getElementById("btnCcSave").addEventListener("click", saveCcModal);

  document.getElementById("btnPracCloseTop").addEventListener("click", () => document.getElementById("practiceModal").close());
  document.getElementById("btnPracCancel").addEventListener("click", () => document.getElementById("practiceModal").close());
  document.getElementById("btnPracReset").addEventListener("click", () => {
    state.practiceFilters = { enabled: false, southHcp: "0-37", northHcp: "0-37", southSpades: "0-13", southHearts: "0-13" };
    openPracticeModal();
  });
  document.getElementById("btnPracDeal").addEventListener("click", () => {
    state.practiceFilters = {
      enabled: document.getElementById("pracEnable").checked,
      southHcp: document.getElementById("pracSHcp").value.trim() || "0-37",
      northHcp: document.getElementById("pracNHcp").value.trim() || "0-37",
      southSpades: document.getElementById("pracSS").value.trim() || "0-13",
      southHearts: document.getElementById("pracSH").value.trim() || "0-13",
    };
    document.getElementById("practiceModal").close();
    createAndLoadNewBoard();
  });

  document.getElementById("btnSbCloseTop").addEventListener("click", () => document.getElementById("scoreBookModal").close());
  document.getElementById("btnSbClose").addEventListener("click", () => document.getElementById("scoreBookModal").close());
  document.getElementById("btnSbClear").addEventListener("click", () => {
    state.boards = [];
    state.boardIdx = -1;
    document.getElementById("scoreBookModal").close();
    createAndLoadNewBoard();
  });

  document.getElementById("btnRubCloseTop").addEventListener("click", () => document.getElementById("rubberModal").close());
  document.getElementById("btnRubClose").addEventListener("click", () => document.getElementById("rubberModal").close());
  document.getElementById("btnRubZero").addEventListener("click", () => {
    document.getElementById("miZeroRubber").click();
    openRubberModal();
  });

  document.getElementById("btnDdCloseTop").addEventListener("click", () => document.getElementById("ddModal").close());
  document.getElementById("btnDdClose").addEventListener("click", () => document.getElementById("ddModal").close());

  document.getElementById("btnPrefCloseTop").addEventListener("click", () => document.getElementById("prefsModal").close());
  document.getElementById("btnPrefCancel").addEventListener("click", () => document.getElementById("prefsModal").close());
  document.getElementById("btnPrefSave").addEventListener("click", () => {
    state.prefs = {
      theme: document.getElementById("prefTheme").value,
      suits4Color: document.getElementById("pref4Color").checked,
      showSouthHcp: document.getElementById("prefShowHcp").checked,
      autoPlaySingletons: document.getElementById("prefAutoSing").checked,
      showBidDefs: document.getElementById("prefBidDefs").checked,
    };
    applyPrefsToDom();
    persistState();
    renderAll();
    document.getElementById("prefsModal").close();
  });

  // Keyboard shortcuts matching Bridge Captain 6.2
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const anyMenuOpen = [...document.querySelectorAll("[data-menu-panel]")].some((p) => !p.hidden);
      if (anyMenuOpen) {
        closeMenus();
        e.preventDefault();
        return;
      }
    }
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT") return;
    if (e.key === "F2") { e.preventDefault(); document.getElementById("miNextHand").click(); }
    else if (e.key === "F3") { e.preventDefault(); document.getElementById("miPriorHand").click(); }
    else if (e.key === "F5") { e.preventDefault(); document.getElementById("miSeed").click(); }
    else if (e.key === "F8") { e.preventDefault(); state.showAllHands = true; renderAll(); }
    else if (e.key === "F9") { e.preventDefault(); state.showAllHands = false; renderAll(); }
    else if (e.key === "F11") { e.preventDefault(); document.getElementById("miSwapCc").click(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "c") { e.preventDefault(); openCcModal(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "a") { e.preventDefault(); openScoreBookModal(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "p") { e.preventDefault(); openPrefsModal(); }
    else if (e.ctrlKey && e.key.toLowerCase() === "d") { e.preventDefault(); openPracticeModal(); }
  });
}

async function init() {
  loadSavedState();
  applyPrefsToDom();
  bindEvents();

  if (state.boards.length && state.boardIdx >= 0) {
    startBoardAuction(currentBoard());
  } else {
    await createAndLoadNewBoard({ seed: 1506780368 });
  }

  try {
    await dds.init();
    renderAll();
    ensureClosedRoomAndDd(currentBoard());
  } catch (err) {
    setStatus(`DDS WASM load error: ${err?.message || err}`);
  }
}

init();
