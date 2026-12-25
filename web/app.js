import {
  BridgeGame,
  DENOMINATIONS,
  DENOMINATION_SHORT,
  EAST,
  NORTH,
  RED_SUITS,
  SEATS,
  SOUTH,
  SUIT_SYMBOLS,
  WEST,
  cardLabel,
  cardRank,
  cardSuit,
  formatContract,
  handDescription,
  isSideVulnerable,
  rankLabel,
  shuffleDeck,
  sortHand,
} from "./game.js";
import { BridgeBot } from "./bot.js";
import { DEFAULT_HYBRID_OPTIONS } from "./hybrid.js";
import { DEFAULT_SEAT_API_URL, RemoteSeatBot, validateSeatApiBaseUrl } from "./seat-api.js";
import { actionForBidId, bidIdForAction } from "./ben_features.js";
import { auditAuctionExplanations } from "./explanation-audit.js";
import { estimateSeatFromAuction } from "./bid-estimation.js";
import { formatBidSuggestion, formatPlaySuggestion } from "./suggestion-explain.js";
import { formatPostmortemText } from "./postmortem-export.js";
import { annotateAuctionWithTdsl, getTdslSystemMeta, normalizeTdslSystemId } from "./tdsl.js";
import {
  extractPbnMetadata,
  formatDealPbn,
  handHcp,
  initOddsCalculator,
  parseDealInput,
} from "./odds-calculator.js";
import { initSuitCTool } from "./suitc-tool.js";
import { initTdslEditor } from "./tdsl-editor.js";
import {
  SPECIALIZED_DEALS,
  getSpecializedDeal,
  materializeSpecializedDeal,
} from "./specialized-deals.js";
import { BridgeRtcRoom, normalizeRole } from "./webrtc-room.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const OPPONENT_STORAGE_KEY = "bridgeRoom.opponentConfig.v1";
const BIDDING_SYSTEM_STORAGE_KEY = "bridgeRoom.biddingSystem.v1";
const SHOW_ALL_HANDS_STORAGE_KEY = "bridgeRoom.showAllHands.v1";
const BOT_HINTS_STORAGE_KEY = "bridgeRoom.botHints.v1";

function loadSavedBotHints() {
  try {
    const raw = window.localStorage?.getItem(BOT_HINTS_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {
    // Ignore storage errors
  }
  return true;
}

function saveBotHints(enabled) {
  try {
    window.localStorage?.setItem(BOT_HINTS_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

function loadSavedShowAllHands() {
  try {
    const raw = window.localStorage?.getItem(SHOW_ALL_HANDS_STORAGE_KEY);
    if (raw === "false") return false;
    if (raw === "true") return true;
  } catch {
    // Ignore storage errors
  }
  return true;
}

function saveShowAllHands(enabled) {
  try {
    window.localStorage?.setItem(SHOW_ALL_HANDS_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

function loadSavedBiddingSystem() {
  try {
    const raw = window.localStorage?.getItem(BIDDING_SYSTEM_STORAGE_KEY);
    if (raw) return normalizeTdslSystemId(raw);
  } catch {
    // Ignore storage errors
  }
  return "brill_minus";
}

function saveBiddingSystem(system) {
  try {
    window.localStorage?.setItem(BIDDING_SYSTEM_STORAGE_KEY, system);
  } catch {
    // Ignore storage errors
  }
}

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function loadSavedOpponentConfig() {
  try {
    const raw = window.localStorage?.getItem(OPPONENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveOpponentConfig() {
  try {
    window.localStorage?.setItem(
      OPPONENT_STORAGE_KEY,
      JSON.stringify({
        mode: remoteBot.mode,
        baseUrl: remoteBot.baseUrl,
        matchtype: remoteBot.matchtype,
      }),
    );
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

const game = new BridgeGame();
const bot = new BridgeBot({
  onStatus: (_status, detail) => {
    renderEngine();
    renderHybridStatus(detail);
    renderBiddingSystemControls();
    if (booted) refreshHumanSuggestion();
  },
  onDecision: (decision) => recordBotDecision(decision),
});
const remoteBot = new RemoteSeatBot({
  onStatus: () => {
    renderOpponentControls();
    renderSeat(EAST, "seat-east");
    renderSeat(WEST, "seat-west");
  },
  onDecision: (decision) => recordBotDecision(decision),
});
const sessionScore = { NS: 0, EW: 0 };

let selectedLevel = 1;
let selectedDenomination = 0;
let driveToken = 0;
let thinkingSeat = null;
let playEvents = [];
let botDecisions = [];
let latestTechniqueNote = null;
let southAutoPlay = false;
let showAllHands = loadSavedShowAllHands();
let showBotHints = loadSavedBotHints();
let suggestionToken = 0;

// WebRTC multiplayer state
let rtcActiveTab = "host";
let rtcSelectedJoinRole = "watch";
let rtcHiddenSeats = new Set();
let rtcHandCounts = [0, 0, 0, 0];
let rtcRosterState = { roster: [], seatClaims: null, openTableForWatchers: true };
let rtcStatusMessage = "Playing solo on this browser.";
let rtcStatusKind = "idle"; // "idle" | "connected" | "error"

const rtcRoom = new BridgeRtcRoom({
  onStatus: (info) => {
    if (info.status === "connected") {
      rtcStatusKind = "connected";
      rtcStatusMessage = info.text || `Connected to room ${info.code}.`;
    } else if (info.status === "error") {
      rtcStatusKind = "error";
      rtcStatusMessage = info.text || "Connection error.";
    } else if (info.status === "connecting") {
      rtcStatusKind = "idle";
      rtcStatusMessage = info.text || "Connecting…";
    } else {
      rtcStatusKind = "idle";
      rtcStatusMessage = info.text || "Playing solo on this browser.";
      if (!rtcRoom.isActive) {
        rtcHiddenSeats.clear();
      }
    }
    if (rtcRoom.isJoiner) {
      rtcSelectedJoinRole = rtcRoom.role;
    }
    renderRtcUi();
    render();
  },
  onRoster: (state) => {
    rtcRosterState = state;
    renderRtcUi();
    render();
  },
  onState: ({ snapshot }) => {
    applyRtcSnapshot(snapshot);
  },
  onGetSnapshot: (viewer) => buildRtcSnapshot(viewer),
  onPeerAction: (actionMsg) => handleHostPeerAction(actionMsg),
  onPeerSeatChange: (change) => handleHostPeerSeatChange(change),
  onError: (err) => {
    if (err?.message) {
      rtcStatusKind = "error";
      rtcStatusMessage = err.message;
      renderRtcUi();
    }
  },
});

function localSeat() {
  if (rtcRoom.isJoiner) return rtcRoom.mySeat;
  return SOUTH;
}

function isLocalAutoPlay() {
  return rtcRoom.isJoiner ? false : southAutoPlay;
}

function hostRemoteHumanControls(seat) {
  if (!rtcRoom.isHost || seat === null || seat === undefined) return false;
  if (game.phase !== "playing") return rtcRoom.isRemoteHumanSeat(seat);
  if (seat === game.dummy) {
    return rtcRoom.isRemoteHumanSeat(game.declarer);
  }
  return rtcRoom.isRemoteHumanSeat(seat);
}

function localControlsSeat(seat) {
  const me = localSeat();
  if (me === null || seat === null || seat === undefined) return false;
  if (!rtcRoom.isActive) return game.userControls(seat);
  if (game.phase !== "playing") return seat === me;

  if (rtcRoom.isHost) {
    if (hostRemoteHumanControls(seat)) return false;
    if (seat === SOUTH) return true;
    // If South (host) declares, play dummy (North) even if North is claimed by a peer
    if (seat === game.dummy && game.declarer === SOUTH) return true;
    // Keep solo convenience if North is a bot and North declared
    if (game.userIsDeclarer && !rtcRoom.isRemoteHumanSeat(NORTH)) {
      return seat === game.declarer || seat === game.dummy;
    }
    return false;
  }

  // Joiner (North, East, or West)
  if (seat === game.dummy) return game.declarer === me;
  return seat === me;
}

function isLocalBidTurn() {
  const me = localSeat();
  if (me === null || game.phase !== "bidding" || game.currentPlayer !== me) return false;
  if (isLocalAutoPlay() || !booted || remotePausedError) return false;
  if (rtcRoom.isJoiner && !rtcRoom.isConnected) return false;
  return true;
}

function canLocalPlaySeat(seat) {
  if (game.phase !== "playing" || game.trickClosed) return false;
  if (!localControlsSeat(seat) || isLocalAutoPlay()) return false;
  if (rtcRoom.isJoiner && !rtcRoom.isConnected) return false;
  return true;
}

function buildRtcSnapshot({ role, seat, openTableForWatchers }) {
  const hiddenSeats = [];
  const hands = [];
  const initialHands = [];
  const handCounts = [];
  const dummyExposed =
    game.phase === "playing" &&
    (game.trickHistory.length > 0 || game.trick.length > 0 || (seat !== null && game.declarer === seat));

  for (let s = 0; s < 4; s += 1) {
    let visible = false;
    if (game.phase === "complete" || game.phase === "passed") {
      visible = true;
    } else if (role === "watch") {
      visible = Boolean(openTableForWatchers) || (game.phase === "playing" && s === game.dummy && dummyExposed);
    } else {
      visible = s === seat || (game.phase === "playing" && s === game.dummy && dummyExposed);
    }
    handCounts.push((game.hands[s] || []).length);
    if (visible) {
      hands.push([...(game.hands[s] || [])]);
      initialHands.push([...(game.initialHands?.[s] || [])]);
    } else {
      hiddenSeats.push(s);
      hands.push([]);
      initialHands.push([]);
    }
  }

  return {
    dealNumber: game.dealNumber,
    dealer: game.dealer,
    vulnerability: game.vulnerability,
    phase: game.phase,
    currentPlayer: game.currentPlayer,
    highestBid: game.highestBid ? { ...game.highestBid } : null,
    doubled: game.doubled,
    passes: game.passes,
    auctionLog: (game.auctionLog || []).map((entry) => ({ ...entry })),
    contract: game.contract ? { ...game.contract } : null,
    declarer: game.declarer,
    dummy: game.dummy,
    leader: game.leader,
    trick: (game.trick || []).map((play) => ({ ...play })),
    lastTrick: game.lastTrick
      ? { winner: game.lastTrick.winner, cards: game.lastTrick.cards.map((play) => ({ ...play })) }
      : null,
    trickHistory: (game.trickHistory || []).map((entry) => ({
      winner: entry.winner,
      cards: entry.cards.map((play) => ({ ...play })),
    })),
    trickClosed: Boolean(game.trickClosed),
    tricks: [...(game.tricks || [0, 0])],
    result: game.result ? { ...game.result } : null,
    preset: game.preset ? { ...game.preset } : null,
    thinkingSeat,
    playEvents: playEvents.slice(-24).map((entry) => ({ ...entry })),
    hiddenSeats,
    handCounts,
    hands,
    initialHands,
  };
}

function applyRtcSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return;
  game.dealNumber = Number(snapshot.dealNumber) || 1;
  game.dealer = Number(snapshot.dealer) || 0;
  game.vulnerability = snapshot.vulnerability || "None";
  game.phase = snapshot.phase || "bidding";
  game.currentPlayer = snapshot.currentPlayer === null || snapshot.currentPlayer === undefined ? null : Number(snapshot.currentPlayer);
  game.highestBid = snapshot.highestBid ? { ...snapshot.highestBid } : null;
  game.doubled = Number(snapshot.doubled) || 0;
  game.passes = Number(snapshot.passes) || 0;
  game.auctionLog = Array.isArray(snapshot.auctionLog) ? snapshot.auctionLog.map((e) => ({ ...e })) : [];
  game.contract = snapshot.contract ? { ...snapshot.contract } : null;
  game.declarer = snapshot.declarer === null || snapshot.declarer === undefined ? null : Number(snapshot.declarer);
  game.dummy = snapshot.dummy === null || snapshot.dummy === undefined ? null : Number(snapshot.dummy);
  game.leader = snapshot.leader === null || snapshot.leader === undefined ? null : Number(snapshot.leader);
  game.trick = Array.isArray(snapshot.trick) ? snapshot.trick.map((p) => ({ ...p })) : [];
  game.lastTrick = snapshot.lastTrick
    ? { winner: snapshot.lastTrick.winner, cards: (snapshot.lastTrick.cards || []).map((p) => ({ ...p })) }
    : null;
  game.trickHistory = Array.isArray(snapshot.trickHistory)
    ? snapshot.trickHistory.map((t) => ({ winner: t.winner, cards: (t.cards || []).map((p) => ({ ...p })) }))
    : [];
  game.trickClosed = Boolean(snapshot.trickClosed);
  game.tricks = Array.isArray(snapshot.tricks) ? [...snapshot.tricks] : [0, 0];
  game.result = snapshot.result ? { ...snapshot.result } : null;
  game.preset = snapshot.preset ? { ...snapshot.preset } : null;
  game.hands = Array.isArray(snapshot.hands) ? snapshot.hands.map((h) => [...(h || [])]) : [[], [], [], []];
  game.initialHands = Array.isArray(snapshot.initialHands) ? snapshot.initialHands.map((h) => [...(h || [])]) : [[], [], [], []];

  rtcHiddenSeats = new Set(Array.isArray(snapshot.hiddenSeats) ? snapshot.hiddenSeats : []);
  rtcHandCounts = Array.isArray(snapshot.handCounts)
    ? snapshot.handCounts.map((n) => Number(n) || 0)
    : game.hands.map((h) => h.length);
  thinkingSeat = snapshot.thinkingSeat === null || snapshot.thinkingSeat === undefined ? null : Number(snapshot.thinkingSeat);
  playEvents = Array.isArray(snapshot.playEvents) ? snapshot.playEvents.map((e) => ({ ...e })) : [];
  clearHumanSuggestion();
  booted = true;
  render();
  if (isLocalBidTurn() || (game.phase === "playing" && !game.trickClosed && canLocalPlaySeat(game.currentPlayer))) {
    refreshHumanSuggestion();
  }
}

function broadcastRtcIfHost() {
  if (rtcRoom.isHost) {
    rtcRoom.broadcastState();
  }
}

function handleHostPeerAction({ peerId, peerSeat, type, payload }) {
  if (!rtcRoom.isHost) return;
  if (type === "action:bid") {
    const action = payload?.action;
    if (game.phase !== "bidding" || game.currentPlayer !== peerSeat) {
      rtcRoom.notifyActionRejected(peerId, "It is not your turn to bid.");
      return;
    }
    if (!isLegalBidAction(action, peerSeat)) {
      rtcRoom.notifyActionRejected(peerId, "That bid is not legal.");
      return;
    }
    if (!game.bid(action)) {
      rtcRoom.notifyActionRejected(peerId, "Could not apply bid.");
      return;
    }
    thinkingSeat = null;
    if (game.phase === "passed") maybeNotifyRemoteBoardOver();
    broadcastRtcIfHost();
    render();
    driveToken += 1;
    drive(driveToken);
    return;
  }

  if (type === "action:play") {
    const cardId = Number(payload?.cardId);
    const seat = Number(payload?.seat);
    if (game.phase !== "playing" || game.trickClosed || seat !== game.currentPlayer) {
      rtcRoom.notifyActionRejected(peerId, "It is not your turn to play.");
      return;
    }
    const allowed = seat === peerSeat || (seat === game.dummy && game.declarer === peerSeat);
    if (!allowed) {
      rtcRoom.notifyActionRejected(peerId, "You do not control that hand.");
      return;
    }
    if (!game.play(cardId, seat)) {
      rtcRoom.notifyActionRejected(peerId, "That card is not a legal play.");
      return;
    }
    addPlayEvent(seat, cardId);
    addTrickEvent();
    thinkingSeat = null;
    if (game.phase === "complete") maybeNotifyRemoteBoardOver();
    broadcastRtcIfHost();
    render();
    driveToken += 1;
    drive(driveToken);
  }
}

function handleHostPeerSeatChange() {
  if (!rtcRoom.isHost) return;
  driveToken += 1;
  bot.cancel();
  remoteBot.cancel();
  thinkingSeat = null;
  broadcastRtcIfHost();
  render();
  if (booted && (game.phase === "bidding" || game.phase === "playing")) {
    drive(driveToken);
  }
}

function setRtcTab(tab) {
  rtcActiveTab = tab === "join" ? "join" : "host";
  const hostBtn = $("#rtc-tab-host");
  const joinBtn = $("#rtc-tab-join");
  const hostPanel = $("#rtc-panel-host");
  const joinPanel = $("#rtc-panel-join");
  if (hostBtn && joinBtn) {
    hostBtn.classList.toggle("is-active", rtcActiveTab === "host");
    hostBtn.setAttribute("aria-selected", String(rtcActiveTab === "host"));
    joinBtn.classList.toggle("is-active", rtcActiveTab === "join");
    joinBtn.setAttribute("aria-selected", String(rtcActiveTab === "join"));
  }
  if (hostPanel) hostPanel.hidden = rtcActiveTab !== "host";
  if (joinPanel) joinPanel.hidden = rtcActiveTab !== "join";
}

function renderRtcUi() {
  const topBtn = $("#open-rtc-room");
  if (topBtn) {
    topBtn.classList.toggle("is-live", rtcRoom.isActive);
    if (rtcRoom.isHost) {
      topBtn.textContent = `Room ${rtcRoom.code}`;
    } else if (rtcRoom.isJoiner) {
      const roleLabel = rtcRoom.mySeat === null ? "Watch" : SEATS[rtcRoom.mySeat];
      topBtn.textContent = `${rtcRoom.code} · ${roleLabel}`;
    } else {
      topBtn.textContent = "Multiplayer";
    }
  }

  const hostIdleActions = $("#rtc-host-idle-actions");
  const hostActiveBox = $("#rtc-host-active-box");
  const hostCode = $("#rtc-host-code");
  const hostNameInput = $("#rtc-host-name");
  const openWatchersBox = $("#rtc-open-watchers");
  if (hostIdleActions) hostIdleActions.hidden = rtcRoom.isHost;
  if (hostActiveBox) hostActiveBox.hidden = !rtcRoom.isHost;
  if (hostCode) hostCode.textContent = rtcRoom.isHost ? (rtcRoom.code || "------") : "------";
  if (hostNameInput) hostNameInput.disabled = rtcRoom.isHost;
  if (openWatchersBox) openWatchersBox.checked = rtcRoom.openTableForWatchers;

  const joinStart = $("#rtc-join-start");
  const joinLeave = $("#rtc-join-leave");
  const joinCode = $("#rtc-join-code");
  const joinName = $("#rtc-join-name");
  if (joinStart) joinStart.hidden = rtcRoom.isJoiner;
  if (joinLeave) joinLeave.hidden = !rtcRoom.isJoiner;
  if (joinCode) joinCode.disabled = rtcRoom.isJoiner;
  if (joinName) joinName.disabled = rtcRoom.isJoiner;

  $$("[data-rtc-role]").forEach((btn) => {
    const selected = btn.dataset.rtcRole === rtcSelectedJoinRole;
    btn.classList.toggle("is-selected", selected);
    btn.setAttribute("aria-pressed", String(selected));
  });

  const statusEl = $("#rtc-status");
  if (statusEl) {
    statusEl.textContent = rtcStatusMessage;
    statusEl.classList.toggle("is-connected", rtcStatusKind === "connected");
    statusEl.classList.toggle("is-error", rtcStatusKind === "error");
  }

  const rosterWrap = $("#rtc-roster-wrap");
  const rosterGrid = $("#rtc-roster-grid");
  const watcherCountEl = $("#rtc-watcher-count");
  if (rosterWrap && rosterGrid) {
    rosterWrap.hidden = !rtcRoom.isActive;
    if (rtcRoom.isActive) {
      const seats = [SOUTH, WEST, NORTH, EAST];
      rosterGrid.innerHTML = "";
      for (const s of seats) {
        const holder = rtcRoom.getSeatHolder(s);
        const row = document.createElement("div");
        row.className = "rtc-seat-row";
        if (holder) row.classList.add("is-human");
        if (holder?.isSelf) row.classList.add("is-self");
        const label = document.createElement("strong");
        label.textContent = SEATS[s];
        const value = document.createElement("span");
        value.textContent = holder
          ? `${holder.name}${holder.isSelf ? " (you)" : ""}`
          : "Bot";
        row.appendChild(label);
        row.appendChild(value);
        rosterGrid.appendChild(row);
      }
      if (watcherCountEl) {
        const watchers = (rtcRosterState.roster || []).filter((p) => p.role === "watch");
        watcherCountEl.textContent = watchers.length
          ? `${watchers.length} watching: ${watchers.map((w) => w.name).join(", ")}`
          : "0 watching";
      }
    }
  }

  // Disable host-only controls while joined to another player's board
  const selectDealBtn = $("#select-deal");
  const nextDealBtn = $("#next-deal");
  if (selectDealBtn) selectDealBtn.disabled = rtcRoom.isJoiner;
  if (nextDealBtn) nextDealBtn.disabled = rtcRoom.isJoiner;
}
let humanSuggestion = {
  key: null,
  status: "idle",
  phase: null,
  seat: null,
  action: null,
  card: null,
  decision: null,
  formatted: null,
  error: null,
};
let scoredDeal = null;
let resultShownDeal = null;
let postmortemState = { dealNumber: null, status: "idle", report: null, error: null };
let remoteUsedOnDeal = false;
let boardOverNotifiedDeal = null;
let remotePausedError = null;
let booted = false;

function secureRandom() {
  if (globalThis.crypto?.getRandomValues) {
    const value = new Uint32Array(1);
    globalThis.crypto.getRandomValues(value);
    return value[0] / 4294967296;
  }
  return Math.random();
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function signedScore(value) {
  if (value > 0) return `+${value}`;
  return String(value);
}

function cardHTML(cardId, options = {}) {
  const suit = cardSuit(cardId);
  const rank = rankLabel(cardRank(cardId));
  const symbol = SUIT_SYMBOLS[suit];
  const classes = [
    "card",
    RED_SUITS.has(suit) ? "is-red" : "is-black",
    options.playable ? "is-playable" : "",
    options.illegal ? "is-illegal" : "",
    options.className || "",
  ].filter(Boolean).join(" ");
  const corner = `<span class="card-corner">${rank}<span>${symbol}</span></span>`;
  const content = `${corner}<span class="card-suit" aria-hidden="true">${symbol}</span>`;
  const label = options.playable ? `Play ${cardLabel(cardId)}` : cardLabel(cardId);
  if (options.button) {
    return `<button type="button" class="${classes}" data-card="${cardId}" ${options.hand ? `data-hand="${options.hand}"` : ""} aria-label="${label}" ${options.playable ? "" : "disabled"}>${content}</button>`;
  }
  return `<div class="${classes}" role="img" aria-label="${label}">${content}</div>`;
}

function miniHandHTML(count, estimation = null, { inTrickSet = new Set() } = {}) {
  if (!estimation || !estimation.hasEstimate) {
    const backs = Array.from({ length: Math.min(count, 6) }, () => '<span class="mini-card" aria-hidden="true"></span>').join("");
    return `<div class="hidden-hand"><div class="mini-hand">${backs}</div><span class="hidden-hand-count">${count} hidden</span></div>`;
  }

  const primaryText = estimation.hcpLabel || estimation.bidTrail || `${count} hidden`;
  const usedTrailAsPrimary = !estimation.hcpLabel && Boolean(estimation.bidTrail);
  const secondaryText = estimation.shapeLabel
    || (!usedTrailAsPrimary && estimation.bidTrail === "Passed" ? "Passed" : "");

  const titleAttr = estimation.tooltip ? ` title="${escapeHTML(estimation.tooltip)}"` : "";

  if (estimation.isPlayView) {
    const rowsHtml = estimation.suits.map((s) => {
      const rowCls = [
        "bid-est-row",
        s.isRed ? "is-red" : "is-black",
        s.exhausted ? "is-exhausted" : "",
        s.isVoid ? "is-void-row" : "",
      ].filter(Boolean).join(" ");

      let lenTitle = `Estimated ${s.symbol} length: ${s.text}`;
      if (s.playedCount > 0 && s.remainingMax !== null) {
        const remText = s.remainingMin === s.remainingMax
          ? `${s.remainingMin}`
          : `${s.remainingMin}–${s.remainingMax}`;
        lenTitle = `${s.symbol} total ${s.text} (${s.playedCount} played, ${remText} left)`;
      } else if (s.playedCount > 0) {
        lenTitle = `${s.symbol} total ${s.text} (${s.playedCount} played)`;
      }

      const lenCls = `est-suit-len${s.constrained ? " is-known" : ""}${s.showedOut ? " is-exact" : ""}`;
      let cardsHtml = "";
      if (s.cards.length > 0) {
        cardsHtml = s.cards.map((c) => {
          if (c.status === "played") {
            const inTrick = inTrickSet.has(c.cardId);
            const cls = `est-card is-played${inTrick ? " is-in-trick" : ""}`;
            const label = inTrick ? `In trick: ${s.symbol}${c.label}` : `Played: ${s.symbol}${c.label}`;
            return `<span class="${cls}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}">${escapeHTML(c.label)}</span>`;
          }
          if (c.status === "certain") {
            const label = `Certain: ${s.symbol}${c.label}`;
            return `<span class="est-card is-certain" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}">${escapeHTML(c.label)}</span>`;
          }
          const pct = Math.round((c.prob || 0) * 100);
          const label = `Likely: ${s.symbol}${c.label} (${pct}%)`;
          return `<span class="est-card is-likely" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}">${escapeHTML(c.label)}</span>`;
        }).join("");
      } else if (s.isVoid) {
        cardsHtml = '<span class="est-void" aria-label="Void">—</span>';
      }

      return `<div class="${rowCls}" data-suit="${s.suit}"><span class="est-suit-glyph" aria-hidden="true">${s.symbol}</span><span class="${lenCls}" title="${escapeHTML(lenTitle)}">${escapeHTML(s.text)}</span><div class="est-suit-cards">${cardsHtml}</div></div>`;
    }).join("");

    let footText = "";
    if (estimation.noHonorsLeft) {
      footText = estimation.bidTrail && estimation.bidTrail !== "Passed"
        ? `${estimation.bidTrail} · No honors left`
        : "No honors left";
    } else if (estimation.note) {
      footText = !usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed"
        ? `${estimation.bidTrail} · ${estimation.note}`
        : estimation.note;
    } else if (!usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed") {
      footText = `Bid ${estimation.bidTrail}`;
    }

    const footHtml = footText
      ? `<div class="bid-est-foot"${titleAttr}>${escapeHTML(footText)}</div>`
      : "";

    return `<div class="hidden-hand has-estimate is-play-view"${titleAttr}><div class="bid-est-head"><div class="bid-est-summary"><span class="bid-est-hcp">${escapeHTML(primaryText)}</span>${secondaryText ? `<span class="bid-est-sep" aria-hidden="true">·</span><span class="bid-est-shape">${escapeHTML(secondaryText)}</span>` : ""}</div></div><div class="bid-est-rows" aria-label="Estimated hand by suit">${rowsHtml}</div>${footHtml}</div>`;
  }

  const backs = Array.from({ length: Math.min(count, 4) }, () => '<span class="mini-card" aria-hidden="true"></span>').join("");

  const suitsHtml = estimation.hasSuitBounds
    ? `<div class="bid-est-suits" aria-label="Estimated suit lengths">${estimation.suits.map((s) => {
        const cls = `bid-est-suit ${s.isRed ? "is-red" : "is-black"}${s.constrained ? " is-known" : ""}`;
        return `<span class="${cls}"><span class="bid-est-glyph" aria-hidden="true">${s.symbol}</span><span class="bid-est-len">${escapeHTML(s.text)}</span></span>`;
      }).join("")}</div>`
    : "";

  let honorsHtml = "";
  if (estimation.hasLikelyHonors) {
    const label = estimation.allHonorsCertain ? "Holds" : "Likely";
    const chips = estimation.likelyHonors.map((s) => {
      const ranks = s.honors.map((h) => {
        const cls = h.certain ? "bid-est-honor-rank is-certain" : "bid-est-honor-rank";
        return `<span class="${cls}">${escapeHTML(h.label)}</span>`;
      }).join("");
      const cls = `bid-est-honor-suit ${s.isRed ? "is-red" : "is-black"}`;
      return `<span class="${cls}"><span class="bid-est-honor-glyph" aria-hidden="true">${s.symbol}</span>${ranks}</span>`;
    }).join("");
    const honorsTitle = estimation.honorsTooltip ? ` title="${escapeHTML(estimation.honorsTooltip)}"` : "";
    honorsHtml = `<div class="bid-est-honors" aria-label="${escapeHTML(estimation.honorsTooltip || "Likely honors")}"${honorsTitle}><span class="bid-est-honors-label">${label}</span><span class="bid-est-honors-list">${chips}</span></div>`;
  } else if (estimation.noHonorsLeft) {
    const honorsTitle = estimation.honorsTooltip ? ` title="${escapeHTML(estimation.honorsTooltip)}"` : "";
    honorsHtml = `<div class="bid-est-honors is-empty"${honorsTitle}><span class="bid-est-honors-label">Honors</span><span class="bid-est-honors-none">None left</span></div>`;
  }

  let footText = "";
  if (estimation.note) {
    if (!usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed") {
      footText = `${estimation.bidTrail} · ${estimation.note}`;
    } else {
      footText = estimation.note;
    }
  } else if (!usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed") {
    footText = `Bid ${estimation.bidTrail}`;
  } else if (!estimation.hasBounds && !estimation.hasLikelyHonors && count > 0) {
    footText = `${count} hidden`;
  }

  const footHtml = footText
    ? `<div class="bid-est-foot"${titleAttr}>${escapeHTML(footText)}</div>`
    : "";

  return `<div class="hidden-hand has-estimate"${titleAttr}><div class="bid-est-head"><div class="mini-hand is-compact" aria-hidden="true">${backs}</div><div class="bid-est-summary"><span class="bid-est-hcp">${escapeHTML(primaryText)}</span>${secondaryText ? `<span class="bid-est-sep" aria-hidden="true">·</span><span class="bid-est-shape">${escapeHTML(secondaryText)}</span>` : ""}</div></div>${suitsHtml}${honorsHtml}${footHtml}</div>`;
}

function isSeatVisible(seat) {
  if (rtcRoom.isJoiner) {
    return !rtcHiddenSeats.has(seat);
  }
  if (seat === SOUTH) return true;
  if (showAllHands) return true;
  if (game.phase === "complete" || game.phase === "passed") return true;
  if (game.phase === "playing" && game.userIsDeclarer && seat === NORTH) {
    return true;
  }
  if (game.phase === "playing" && seat === game.dummy) {
    return game.trickHistory.length > 0 || game.trick.length > 0 || game.userIsDeclarer;
  }
  return false;
}

function suitHandHTML(
  seat,
  { interactive = false, isTurn = false, legalSet = new Set(), suggestedCard = null, suggestedTitle = "" } = {},
) {
  const initialCards = game.initialHands?.[seat] || game.hands[seat] || [];
  const remainingSet = new Set(game.hands[seat] || []);
  const inTrickSet = new Set((game.trick || []).filter((play) => play.seat === seat).map((play) => play.card));
  const handKey = SEATS[seat].toLowerCase();
  const bySuit = [[], [], [], []];
  for (const cardId of initialCards) {
    bySuit[cardSuit(cardId)].push(cardId);
  }

  return [3, 2, 1, 0].map((suit) => {
    const cards = bySuit[suit].sort((a, b) => cardRank(b) - cardRank(a));
    const suitClass = RED_SUITS.has(suit) ? "is-red" : "is-black";
    const ranksHtml = cards.length
      ? cards.map((cardId) => {
          const rank = rankLabel(cardRank(cardId));
          const played = !remainingSet.has(cardId);
          const inTrick = inTrickSet.has(cardId);
          if (played) {
            const cls = `suit-card is-played${inTrick ? " is-in-trick" : ""}`;
            return `<span class="${cls}" aria-label="Played ${cardLabel(cardId)}">${rank}</span>`;
          }
          if (interactive) {
            const playable = isTurn && legalSet.has(cardId);
            const illegal = isTurn && !playable;
            const suggested = playable && suggestedCard === cardId;
            const cls = [
              "suit-card",
              "is-interactive",
              playable ? "is-playable" : "",
              suggested ? "is-suggested" : "",
              illegal ? "is-illegal" : "",
            ].filter(Boolean).join(" ");
            const label = suggested
              ? `Play ${cardLabel(cardId)} (Bot suggested)`
              : playable
                ? `Play ${cardLabel(cardId)}`
                : cardLabel(cardId);
            const titleAttr = suggested && suggestedTitle ? ` title="${escapeHTML(suggestedTitle)}"` : "";
            return `<button type="button" class="${cls}" data-card="${cardId}" data-hand="${handKey}" aria-label="${escapeHTML(label)}"${titleAttr} ${playable ? "" : "disabled"}>${rank}</button>`;
          }
          return `<span class="suit-card" aria-label="${cardLabel(cardId)}">${rank}</span>`;
        }).join("")
      : '<span class="suit-void" aria-label="Void">—</span>';
    return `<div class="suit-row ${suitClass}" data-suit="${suit}"><span class="suit-glyph" aria-hidden="true">${SUIT_SYMBOLS[suit]}</span><div class="suit-ranks">${ranksHtml}</div></div>`;
  }).join("");
}

function renderSeat(seat, id) {
  const element = $(`#${id}`);
  if (!element) return;
  const role = element.querySelector(".seat-role");
  const isActive = game.currentPlayer === seat || thinkingSeat === seat;
  element.classList.toggle("is-active", isActive);
  element.setAttribute("aria-current", isActive ? "true" : "false");

  const isOpponent = seat === EAST || seat === WEST;
  const remoteTag = !rtcRoom.isActive && isOpponent && remoteBot.mode === "remote" ? ` · ${remoteBot.capabilities?.engine || "Remote"}` : "";
  const isNorthDeclaring = (game.phase === "playing" || game.phase === "complete") && game.declarer === NORTH;
  const avatarEl = element.querySelector(".seat-avatar");
  if (avatarEl) {
    const me = localSeat();
    const isYouAvatar = rtcRoom.isActive
      ? (me !== null && seat === me)
      : (seat === NORTH || seat === SOUTH) && (isNorthDeclaring ? seat === NORTH : seat === SOUTH);
    avatarEl.classList.toggle("is-you", isYouAvatar);
  }
  const rtcHolder = rtcRoom.isActive ? rtcRoom.getSeatHolder(seat) : null;
  let roleText = "";
  if (rtcRoom.isActive) {
    const me = localSeat();
    const baseName = rtcHolder
      ? (rtcHolder.isSelf ? "You" : rtcHolder.name)
      : "Bot";
    if (game.phase === "playing" || game.phase === "complete") {
      if (seat === game.declarer) {
        roleText = `Declarer · ${baseName}`;
      } else if (seat === game.dummy) {
        const controlledByYou = me !== null && game.declarer === me;
        roleText = controlledByYou ? `Dummy · your control` : `Dummy · ${baseName}`;
      } else {
        roleText = baseName;
      }
    } else {
      roleText = baseName;
    }
  } else {
    roleText = seat === SOUTH
      ? (southAutoPlay ? "You · Auto" : "You")
      : seat === NORTH
        ? "Partner"
        : `Opponent${remoteTag}`;
    if (game.phase === "playing" || game.phase === "complete") {
      if (seat === game.declarer) {
        roleText = (seat === SOUTH || (seat === NORTH && game.userIsDeclarer))
          ? (southAutoPlay ? "Declarer · Auto" : "Declarer · You")
          : `Declarer${remoteTag}`;
      } else if (seat === game.dummy) {
        roleText = (seat === NORTH || seat === SOUTH) && game.userIsDeclarer
          ? (southAutoPlay ? "Dummy · Auto" : "Dummy · your control")
          : `Dummy${remoteTag}`;
      }
    }
  }
  role.textContent = roleText;

  const visible = isSeatVisible(seat);
  const seatKey = SEATS[seat].toLowerCase();
  const metaEl = $(`#${seatKey}-meta`);
  const handEl = $(`#${seatKey}-hand`);
  const initialCards = game.initialHands?.[seat] || game.hands[seat] || [];
  const remainingCount = rtcRoom.isJoiner && rtcHiddenSeats.has(seat)
    ? (rtcHandCounts[seat] ?? 0)
    : game.hands[seat].length;

  let estimation = null;
  if (!visible) {
    const visibleHcpBySeat = [null, null, null, null];
    const visibleInitialHands = [null, null, null, null];
    for (let s = 0; s < 4; s += 1) {
      if (isSeatVisible(s)) {
        const cards = game.initialHands?.[s] || game.hands[s] || [];
        if (cards.length) {
          visibleHcpBySeat[s] = bot.metrics(cards).hcp;
          visibleInitialHands[s] = cards;
        }
      }
    }
    const playedTricks = (game.trickHistory || []).map((entry) => entry.cards || []);
    if (!game.trickClosed && game.trick?.length) {
      playedTricks.push(game.trick);
    }
    estimation = estimateSeatFromAuction(seat, game.auctionLog, {
      visibleHcpBySeat,
      visibleInitialHands,
      playedTricks,
      phase: game.phase,
      contract: game.contract,
    });
  }

  if (metaEl) {
    if (visible && initialCards.length) {
      const hcp = bot.metrics(initialCards).hcp;
      metaEl.textContent = remainingCount < initialCards.length
        ? `${hcp} HCP · ${remainingCount} left`
        : `${hcp} HCP`;
      metaEl.title = "";
    } else if (estimation?.hcpLabel) {
      metaEl.textContent = remainingCount < initialCards.length
        ? `~${estimation.hcpLabel} · ${remainingCount} left`
        : `~${estimation.hcpLabel}`;
      metaEl.title = estimation.isPlayView ? "Estimated from bidding & play" : "Estimated from bidding";
    } else {
      metaEl.textContent = `${remainingCount} cards`;
      metaEl.title = "";
    }
  }

  const interactive = game.phase === "playing"
    ? localControlsSeat(seat)
    : seat === localSeat();
  const isTurn =
    interactive &&
    canLocalPlaySeat(seat) &&
    game.currentPlayer === seat;
  const legalSet = isTurn ? new Set(game.legalCards(seat)) : new Set();
  const activePlaySuggestion =
    isTurn &&
    showBotHints &&
    humanSuggestion.status === "ready" &&
    humanSuggestion.phase === "play" &&
    humanSuggestion.seat === seat &&
    humanSuggestion.card != null
      ? humanSuggestion
      : null;
  const suggestedCard = activePlaySuggestion ? activePlaySuggestion.card : null;
  const suggestedTitle = activePlaySuggestion?.formatted?.reason
    ? `Bot suggests ${activePlaySuggestion.formatted.label}: ${activePlaySuggestion.formatted.reason}`
    : "";

  const inTrickSet = new Set((game.trick || []).filter((play) => play.seat === seat).map((play) => play.card));
  element.classList.toggle("is-interactive-turn", isTurn);
  handEl.classList.toggle("is-hidden-hand", !visible);
  handEl.innerHTML = visible
    ? suitHandHTML(seat, { interactive, isTurn, legalSet, suggestedCard, suggestedTitle })
    : miniHandHTML(remainingCount, estimation, { inTrickSet });
  const estAria = estimation?.hasEstimate
    ? `, estimated ${[
        estimation.hcpLabel,
        estimation.shapeLabel,
        ...estimation.suits.filter((s) => s.constrained).map((s) => `${s.symbol}${s.text}`),
        estimation.honorsTooltip || "",
      ].filter(Boolean).join(" ") || estimation.bidTrail}`
    : "";
  handEl.setAttribute(
    "aria-label",
    visible
      ? `${SEATS[seat]}'s hand, ${remainingCount} cards remaining`
      : `${SEATS[seat]} has ${remainingCount} hidden cards${estAria}`,
  );
}

function currentTrickWinner() {
  if (game.trick.length === 0) return null;
  const leadSuit = cardSuit(game.trick[0].card);
  const power = (cardId) => {
    const suit = cardSuit(cardId);
    if (game.trump !== null && suit === game.trump) return 2;
    if (suit === leadSuit) return 1;
    return 0;
  };
  let winner = game.trick[0];
  for (let index = 1; index < game.trick.length; index += 1) {
    const candidate = game.trick[index];
    if (
      power(candidate.card) > power(winner.card) ||
      (power(candidate.card) === power(winner.card) && cardRank(candidate.card) > cardRank(winner.card))
    ) {
      winner = candidate;
    }
  }
  return winner.seat;
}

function renderCenter() {
  const plaqueEyebrow = $("#plaque-eyebrow");
  const plaqueMain = $("#plaque-main");
  const plaqueSub = $("#plaque-sub");
  const banner = $("#turn-banner");

  if (game.phase === "bidding") {
    plaqueEyebrow.textContent = "Auction in progress";
    plaqueMain.textContent = game.highestBid ? formatContract(game.highestBid, game.doubled) : "Opening bid";
    plaqueSub.textContent = game.currentPlayer === localSeat()
      ? isLocalAutoPlay() ? `${SEATS[game.currentPlayer]} bids automatically` : "Your bid"
      : `${SEATS[game.currentPlayer]} to bid`;
  } else if (game.phase === "playing") {
    plaqueEyebrow.textContent = `${DENOMINATIONS[game.contract.denomination]} contract`;
    plaqueMain.textContent = formatContract(game.contract, game.doubled);
    plaqueSub.textContent = game.trickClosed
      ? `${SEATS[game.lastTrick.winner]} wins the trick`
      : isLocalAutoPlay() && localControlsSeat(game.currentPlayer)
        ? `${SEATS[game.currentPlayer]} plays automatically`
        : game.trick.length === 0
          ? `${SEATS[game.currentPlayer]} leads`
          : `${SEATS[game.currentPlayer]} to play`;
  } else if (game.phase === "complete") {
    plaqueEyebrow.textContent = "Deal complete";
    plaqueMain.textContent = formatContract(game.contract, game.doubled);
    plaqueSub.textContent = game.result.title;
  } else {
    plaqueEyebrow.textContent = "Auction complete";
    plaqueMain.textContent = "Passed out";
    plaqueSub.textContent = "No contract this deal";
  }

  const slots = [NORTH, EAST, SOUTH, WEST].map((seat) => {
    const direction = ["North", "East", "South", "West"][seat];
    return `<div class="trick-slot" aria-label="${direction} position"><span>${SEATS[seat][0]}</span></div>`;
  }).join("");
  const cards = game.trick.map((play) => {
    return `<div class="trick-card" data-seat="${play.seat}" aria-label="${SEATS[play.seat]} played ${cardLabel(play.card)}">${cardHTML(play.card)}</div>`;
  }).join("");
  $("#trick-area").innerHTML = slots + cards;

  banner.classList.remove("is-thinking", "is-error");
  if (!booted) {
    banner.textContent = "Loading bridge engine…";
  } else if (remotePausedError) {
    banner.classList.add("is-error");
    banner.textContent = `${SEATS[remotePausedError.seat]} remote API error — paused (see log)`;
  } else if (thinkingSeat !== null) {
    banner.classList.add("is-thinking");
    banner.textContent = `${SEATS[thinkingSeat]} is evaluating…`;
  } else if (game.phase === "bidding") {
    banner.textContent = game.currentPlayer === localSeat()
      ? isLocalAutoPlay() ? `${SEATS[game.currentPlayer]} bids automatically` : "Your bid"
      : `${SEATS[game.currentPlayer]} to bid`;
  } else if (game.phase === "playing" && game.trickClosed) {
    banner.textContent = `${SEATS[game.lastTrick.winner]} wins trick ${game.tricks[0] + game.tricks[1]}`;
  } else if (game.phase === "playing") {
    if (localControlsSeat(game.currentPlayer)) {
      const activeSeat = game.currentPlayer;
      const isDummyTurn = activeSeat === game.dummy;
      const seatName = SEATS[activeSeat];
      if (isLocalAutoPlay()) {
        banner.textContent = isDummyTurn
          ? `${seatName} dummy · auto-play`
          : `${seatName} plays automatically`;
      } else if (isDummyTurn) {
        banner.textContent = `${seatName} dummy · your move`;
      } else if (activeSeat !== localSeat()) {
        banner.textContent = game.trick.length === 0
          ? `${seatName} (you) leads`
          : `${seatName} (you) to play · ${DENOMINATIONS[cardSuit(game.trick[0].card)]} led`;
      } else {
        banner.textContent = game.trick.length === 0
          ? "Your lead"
          : `Your turn · ${DENOMINATIONS[cardSuit(game.trick[0].card)]} led`;
      }
    } else {
      banner.textContent = `${SEATS[game.currentPlayer]} to play`;
    }
  } else if (game.phase === "complete") {
    banner.textContent = "Deal complete · review the result";
  } else {
    banner.textContent = "All four players passed";
  }
}

function renderHands() {
  const focusSeat = localSeat() ?? SOUTH;
  const focusVisible = isSeatVisible(focusSeat);
  const focusFull = focusVisible ? (game.initialHands?.[focusSeat] || game.hands[focusSeat] || []) : [];
  if (focusFull.length) {
    const metrics = bot.metrics(focusFull);
    $("#hcp-value").textContent = metrics.hcp;
    $("#shape-value").textContent = handDescription(focusFull);
  } else {
    $("#hcp-value").textContent = "—";
    $("#shape-value").textContent = rtcRoom.isJoiner && rtcRoom.mySeat === null ? "Spectating" : "Hidden";
  }

  renderSeat(SOUTH, "seat-south");

  const hint = $("#hand-hint");
  if (!booted) {
    hint.textContent = "Your cards will appear when the deal is ready.";
  } else if (remotePausedError) {
    hint.textContent = `Paused on ${SEATS[remotePausedError.seat]}: remote Seat API failed. Check the Bot thinking log, then click Retry remote move or switch to Our bot (Local).`;
  } else if (rtcRoom.isJoiner && rtcRoom.mySeat === null) {
    hint.textContent = `Watching room ${rtcRoom.code} as spectator. Open Multiplayer to claim a seat.`;
  } else if (game.phase === "bidding") {
    hint.textContent = game.currentPlayer === localSeat()
      ? isLocalAutoPlay() ? `${SEATS[game.currentPlayer]} is bidding automatically. Turn off auto-play to take over.` : "Choose your bid in the contract panel."
      : `Waiting for ${SEATS[game.currentPlayer]} to bid.`;
  } else if (game.phase === "playing" && game.trickClosed) {
    hint.textContent = `${SEATS[game.lastTrick.winner]} won the trick.`;
  } else if (game.phase === "playing" && localControlsSeat(game.currentPlayer)) {
    const activeSeat = game.currentPlayer;
    const seatName = SEATS[activeSeat];
    const isDummyTurn = activeSeat === game.dummy;
    if (isLocalAutoPlay()) {
      hint.textContent = `${seatName}${isDummyTurn ? " dummy" : ""} is playing automatically. Turn off auto-play to take over.`;
      return;
    }
    const legal = new Set(game.legalCards(activeSeat));
    const leadSuit = game.trick.length ? cardSuit(game.trick[0].card) : null;
    if (leadSuit !== null && legal.size < game.hands[activeSeat].length) {
      hint.textContent = isDummyTurn
        ? `Follow ${DENOMINATIONS[leadSuit].toLowerCase()} — select a highlighted card in ${seatName}'s dummy hand.`
        : `Follow ${DENOMINATIONS[leadSuit].toLowerCase()} — select a highlighted card in ${seatName}'s hand.`;
    } else if (isDummyTurn) {
      hint.textContent = `You are playing ${seatName}'s dummy hand. Select a highlighted card in ${seatName}'s hand.`;
    } else {
      hint.textContent = `Select any highlighted card in ${seatName}'s hand to play.`;
    }
  } else if (game.phase === "playing") {
    hint.textContent = `${SEATS[game.currentPlayer]} is choosing a card.`;
  } else if (game.phase === "complete") {
    hint.textContent = "All 13 tricks are complete.";
  } else {
    hint.textContent = "The auction passed out. Start a new deal to play again.";
  }
}

function renderAutoPlay() {
  const button = $("#auto-play-south");
  button.classList.toggle("is-active", southAutoPlay);
  button.setAttribute("aria-pressed", String(southAutoPlay));
  button.disabled = rtcRoom.isJoiner;
  button.textContent = rtcRoom.isJoiner
    ? "Host controls bots"
    : southAutoPlay ? "Stop auto-play" : "Auto play South";
  button.title = rtcRoom.isJoiner
    ? "Only the room host controls automated seats"
    : southAutoPlay
      ? "Return your side (including declarer and dummy when N/S declares) to manual control"
      : "Let your local bot bid and play your side (both North and South when N/S declares) automatically";

  const hintBtn = $("#toggle-bot-hints");
  if (hintBtn) {
    hintBtn.classList.toggle("is-active", showBotHints);
    hintBtn.setAttribute("aria-pressed", String(showBotHints));
    hintBtn.textContent = showBotHints ? "Bot hints on" : "Bot hints";
    hintBtn.title = showBotHints
      ? "Hide bot bid and card suggestions during your turn"
      : "Highlight the bot's suggested bid or card with an explanation on your turn";
  }

  const showBtn = $("#toggle-all-hands");
  if (showBtn) {
    showBtn.classList.toggle("is-active", showAllHands);
    showBtn.setAttribute("aria-pressed", String(showAllHands));
    showBtn.textContent = showAllHands ? "All hands shown" : "Show all hands";
    showBtn.title = showAllHands
      ? "Hide East, West, and unrevealed North cards (double-dummy view off)"
      : "Reveal all four hands on the table";
  }
}

function renderBiddingControls() {
  const bidding = game.phase === "bidding";
  $("#bidding-controls").hidden = !bidding;
  $("#play-summary").hidden = !(game.phase === "playing" || game.phase === "complete");
  $("#auction-title").textContent = bidding ? "The auction" : "The contract";

  const contractForDisplay = game.highestBid || game.contract;
  $("#current-bid").textContent = contractForDisplay ? formatContract(contractForDisplay, game.doubled) : "—";
  $("#current-declarer").textContent = contractForDisplay ? SEATS[contractForDisplay.seat] : "—";

  const preview = `${selectedLevel}${DENOMINATION_SHORT[selectedDenomination]}`;
  $("#bid-preview").textContent = preview;
  $("#place-bid-label").textContent = preview;

  const me = localSeat();
  const isHumanBidTurn = isLocalBidTurn();
  const activeBidSuggestion =
    isHumanBidTurn &&
    showBotHints &&
    humanSuggestion.status === "ready" &&
    humanSuggestion.phase === "bid" &&
    humanSuggestion.action
      ? humanSuggestion
      : null;
  const sugAction = activeBidSuggestion?.action || null;
  const sugBidTip = activeBidSuggestion?.formatted
    ? `Bot suggests ${activeBidSuggestion.formatted.label}: ${activeBidSuggestion.formatted.reason}`
    : "";

  $$(".level-picker button").forEach((button) => {
    const levelVal = Number(button.dataset.level);
    const selected = levelVal === selectedLevel;
    const suggested = sugAction?.type === "bid" && sugAction.level === levelVal;
    button.classList.toggle("is-selected", selected);
    button.classList.toggle("is-suggested", suggested);
    button.setAttribute("aria-pressed", String(selected));
    button.title = suggested ? sugBidTip : "";
    button.disabled = !isHumanBidTurn;
  });
  $$(".suit-picker button").forEach((button) => {
    const denomVal = Number(button.dataset.denomination);
    const selected = denomVal === selectedDenomination;
    const suggested = sugAction?.type === "bid" && sugAction.denomination === denomVal;
    button.classList.toggle("is-selected", selected);
    button.classList.toggle("is-suggested", suggested);
    button.setAttribute("aria-pressed", String(selected));
    button.title = suggested ? sugBidTip : "";
    button.disabled = !isHumanBidTurn;
  });

  const placeBtn = $("#place-bid");
  const passBtn = $("#pass-bid");
  const doubleBtn = $("#double-bid");
  const redoubleBtn = $("#redouble-bid");

  placeBtn.disabled = !isHumanBidTurn || !game.canBidForSeat(selectedLevel, selectedDenomination, me);
  passBtn.disabled = !isHumanBidTurn;
  doubleBtn.disabled = !isHumanBidTurn || !game.canDoubleForSeat(me);
  redoubleBtn.disabled = !isHumanBidTurn || !game.canRedoubleForSeat(me);

  const placeSuggested =
    sugAction?.type === "bid" &&
    selectedLevel === sugAction.level &&
    selectedDenomination === sugAction.denomination &&
    !placeBtn.disabled;
  const passSuggested = sugAction?.type === "pass" && !passBtn.disabled;
  const doubleSuggested = sugAction?.type === "double" && !doubleBtn.disabled;
  const redoubleSuggested = sugAction?.type === "redouble" && !redoubleBtn.disabled;

  placeBtn.classList.toggle("is-suggested", placeSuggested);
  passBtn.classList.toggle("is-suggested", passSuggested);
  doubleBtn.classList.toggle("is-suggested", doubleSuggested);
  redoubleBtn.classList.toggle("is-suggested", redoubleSuggested);
  placeBtn.title = placeSuggested ? sugBidTip : "";
  passBtn.title = passSuggested ? sugBidTip : "";
  doubleBtn.title = doubleSuggested ? sugBidTip : "";
  redoubleBtn.title = redoubleSuggested ? sugBidTip : "";

  const inlineHint = $("#bid-suggestion-inline");
  if (inlineHint) {
    if (isHumanBidTurn && showBotHints && humanSuggestion.status === "loading" && humanSuggestion.phase === "bid") {
      inlineHint.hidden = false;
      inlineHint.classList.add("is-loading");
      inlineHint.innerHTML = `<span class="bsi-kicker">Bot suggestion</span><span class="bsi-text">Evaluating your hand…</span>`;
    } else if (activeBidSuggestion?.formatted) {
      const f = activeBidSuggestion.formatted;
      inlineHint.hidden = false;
      inlineHint.classList.remove("is-loading");
      inlineHint.innerHTML = `<div class="bsi-row"><div class="bsi-row-main"><span class="bsi-kicker">Suggested</span><strong class="bsi-call${f.isRed ? " is-red" : ""}">${escapeHTML(f.label)}</strong>${f.alert ? '<span class="bsi-meta">· Alert</span>' : ""}</div><button type="button" class="text-button bsi-apply">${escapeHTML(f.actionLabel)}</button></div><p class="bsi-text">${escapeHTML(f.reason)}</p>`;
    } else {
      inlineHint.hidden = true;
      inlineHint.classList.remove("is-loading");
      inlineHint.innerHTML = "";
    }
  }

  const note = $("#control-note");
  if (remotePausedError && game.phase === "bidding") {
    note.textContent = `Paused on ${SEATS[remotePausedError.seat]} because the remote Seat API failed. Inspect the Bot thinking log and click Retry remote move.`;
  } else if (rtcRoom.isJoiner && me === null) {
    note.textContent = "Watching this board. Open Multiplayer to claim West, North, or East.";
  } else if (game.currentPlayer === me && me !== null) {
    note.textContent = isLocalAutoPlay()
      ? `${SEATS[me]} is bidding automatically. Turn off auto-play to take over.`
      : "Your turn. Choose a higher bid, pass, or use a legal double.";
  } else if (game.currentPlayer !== null) {
    const holder = rtcRoom.isActive ? rtcRoom.getSeatHolder(game.currentPlayer) : null;
    note.textContent = holder
      ? `Waiting for ${holder.name} (${SEATS[game.currentPlayer]}) to bid.`
      : `${SEATS[game.currentPlayer]} is deciding. Bots bid automatically.`;
  } else {
    note.textContent = "The auction has closed.";
  }

  if (game.contract) {
    $("#final-contract").textContent = formatContract(game.contract, game.doubled);
    const declarerTricks = game.tricks[game.declarer % 2];
    const required = 6 + game.contract.level;
    $("#trick-progress-label").textContent = `${declarerTricks} / ${required}`;
    $("#trick-progress-bar").style.width = `${Math.min(100, (declarerTricks / required) * 100)}%`;
    $("#trump-value").textContent = game.trump === null ? "No Trump" : `${SUIT_SYMBOLS[game.trump]} ${DENOMINATIONS[game.trump]}`;
    $("#leader-value").textContent = SEATS[game.leader];
    if (rtcRoom.isActive) {
      if (me === null) {
        $("#play-control-note").textContent = `Watching ${SEATS[game.declarer]} declare ${formatContract(game.contract, game.doubled)}.`;
      } else if (game.declarer === me) {
        $("#play-control-note").textContent = `You declared (${SEATS[me]}). Play your hand and dummy (${SEATS[game.dummy]}).`;
      } else if (game.dummy === me) {
        $("#play-control-note").textContent = `You are dummy (${SEATS[me]}). ${SEATS[game.declarer]} plays your cards.`;
      } else {
        $("#play-control-note").textContent = `Defending as ${SEATS[me]}. Play your card on turn.`;
      }
    } else {
      $("#play-control-note").textContent = southAutoPlay
        ? game.userIsDeclarer
          ? game.declarer === NORTH
            ? "Auto-play is active for North (declarer) and South (dummy)."
            : "Auto-play is active for South (declarer) and North (dummy)."
          : "Auto-play is active for all four seats."
        : game.userIsDeclarer
          ? game.declarer === NORTH
            ? "North declared. You play North and control South as dummy."
            : "Your side declared. You control South and the North dummy."
          : "The opponents declared. Play South; North and both opponents are automated.";
    }
  }
}

function knownAuditSeats() {
  if (game.phase === "complete" || game.phase === "passed") {
    return [NORTH, EAST, SOUTH, WEST];
  }
  const seats = [SOUTH];
  if (game.phase === "playing" && game.userIsDeclarer && !seats.includes(NORTH)) {
    seats.push(NORTH);
  }
  if (game.phase === "playing" && game.dummy !== null) {
    const dummyRevealed = game.trickHistory.length > 0 || game.trick.length > 0 || game.userIsDeclarer;
    if (dummyRevealed && !seats.includes(game.dummy)) {
      seats.push(game.dummy);
    }
  }
  return seats;
}

function renderLog() {
  const audit = auditAuctionExplanations(game.auctionLog, game.initialHands, knownAuditSeats());
  const auctionEntries = game.auctionLog.map((event, index) => ({ ...event, _auctionIndex: index }));
  const events = [...auctionEntries, ...playEvents].slice(-18);
  $("#event-log").innerHTML = events.length
    ? events.map((event) => {
        const seat = event.seat === null ? "—" : SEATS[event.seat][0];
        const alertNote = event.alert || event.explanation
          ? `<span class="log-alert">${event.alert ? "*" : ""}${event.explanation ? ` ${escapeHTML(event.explanation)}` : ""}</span>`
          : "";
        const check = event._auctionIndex != null ? audit.byAuctionIndex.get(event._auctionIndex) : null;
        let checkBadge = "";
        if (check?.status === "consistent") {
          checkBadge = `<span class="log-check is-ok" title="${escapeHTML(`Consistent with ${check.actualSummary}`)}">✓</span>`;
        } else if (check?.status === "inconsistent") {
          const reason = check.violations.join("; ");
          checkBadge = `<span class="log-check is-mismatch" title="${escapeHTML(`Inconsistent (${check.actualSummary}): ${reason}`)}">✗ ${escapeHTML(reason)}</span>`;
        }
        const techniqueNote = event.type === "play" && event.explanation
          ? `<span class="log-technique">${escapeHTML(event.explanation)}</span>`
          : "";
        return `<li data-type="${escapeHTML(event.type)}"><span class="log-seat">${escapeHTML(seat)}</span><span class="log-text">${escapeHTML(event.text)}${alertNote}${checkBadge}${techniqueNote}</span></li>`;
      }).join("")
    : '<li data-type="end"><span class="log-seat">—</span><span class="log-text">The table is ready.</span></li>';
  const log = $("#event-log");
  log.scrollTop = log.scrollHeight;
}

function botBidLabel(action) {
  if (action?.type === "bid") return `${action.level}${DENOMINATION_SHORT[action.denomination]}`;
  if (!action?.type) return "—";
  return action.type.charAt(0).toUpperCase() + action.type.slice(1);
}

function botCandidateKey(decision, candidate) {
  if (decision.phase === "bid") {
    if (candidate.id != null) return candidate.id;
    if (candidate.action) return bidIdForAction(candidate.action);
    return candidate.label;
  }
  return candidate.card;
}

function botCandidateLabel(decision, candidate) {
  if (decision.phase === "bid") {
    if (candidate.id != null) return botBidLabel(actionForBidId(candidate.id));
    if (candidate.action) return botBidLabel(candidate.action);
    return candidate.label || "—";
  }
  return cardLabel(candidate.card);
}

function botSelectedLabel(decision) {
  if (decision.failed || decision.selected == null) {
    return decision.selectedLabel || "ERROR";
  }
  return decision.phase === "bid" ? botBidLabel(decision.selected) : cardLabel(decision.selected);
}

function formatDebugBlock(debug) {
  if (!debug || typeof debug !== "object") return "";
  const lines = [];
  const statusText = debug.httpStatus != null ? `HTTP ${debug.httpStatus}` : "Network / CORS / Validation";
  const transportText = debug.transport || "unknown";
  const durationText = debug.durationMs != null ? ` | ${debug.durationMs} ms` : "";
  lines.push(`Transport: ${transportText} | Status: ${statusText}${durationText}`);
  if (debug.requestUrl) {
    lines.push(`Request: ${debug.method || "GET"} ${debug.requestUrl}`);
  }
  if (debug.proxyPath) {
    lines.push(`Proxy: GET ${debug.proxyPath}`);
  }
  if (debug.contentType) {
    lines.push(`Content-Type: ${debug.contentType}`);
  }
  if (debug.responseBody) {
    lines.push(`Response: ${debug.responseBody}`);
  }
  return lines.join("\n");
}

function botScoreLabel(score) {
  if (!Number.isFinite(score)) return "—";
  if (score >= 0 && score <= 1) {
    if (score > 0 && score < 0.01) return `${(score * 100).toFixed(2)}%`;
    return `${Math.round(score * 100)}%`;
  }
  return score.toFixed(3);
}

function recordBotDecision(decision) {
  const entry = { ...decision, deal: game.dealNumber };
  botDecisions.push(entry);
  if (botDecisions.length > 80) botDecisions.shift();
  if (entry.phase === "play" && !entry.failed && entry.explanation) {
    latestTechniqueNote = {
      seat: entry.seat,
      card: entry.selected,
      text: entry.explanation,
    };
    renderDealCoaching();
  }
  renderBotLog();
}

function renderBotLog() {
  const log = $("#bot-decision-log");
  if (!log) return;
  $("#bot-log-count").textContent = String(botDecisions.length);
  if (!botDecisions.length) {
    log.innerHTML = '<li class="bot-log-empty">Bot decisions will appear here after the hybrid engine loads.</li>';
    return;
  }

  log.innerHTML = botDecisions.map((decision) => {
    const seat = decision.seat != null && SEATS[decision.seat] ? SEATS[decision.seat][0] : "—";
    const stage = decision.stage === "connect"
      ? "Connect (GET /)"
      : decision.stage === "opening-lead"
        ? "Opening lead"
        : decision.phase === "bid" ? "Auction" : "Card play";
    const model = decision.auxiliaryModel
      ? `${decision.model} + ${decision.auxiliaryModel}`
      : decision.model;
    const candidates = decision.candidates?.length
      ? `<div class="bot-candidates"><span class="bot-candidates-label">Top</span>${decision.candidates.map((candidate) => {
          const key = botCandidateKey(decision, candidate);
          const selected = !decision.failed && key === (decision.phase === "bid"
            ? bidIdForAction(decision.selected)
            : decision.selected);
          const scoreText = candidate.score != null
            ? decision.engine === "TDSL" ? ` p${candidate.score}` : ` ${botScoreLabel(candidate.score)}`
            : "";
          return `<span class="${selected ? "is-selected" : ""}">${escapeHTML(botCandidateLabel(decision, candidate))}${escapeHTML(scoreText)}</span>`;
        }).join("")}</div>`
      : "";
    const explanation = decision.explanation || decision.alert
      ? `<div class="bot-decision-note${decision.phase === "play" ? " is-technique" : ""}">${decision.alert ? "Alert: " : ""}${escapeHTML(decision.explanation || "Conventional call")}</div>`
      : "";
    const error = decision.error
      ? `<div class="bot-decision-error">${decision.failed ? "Error" : "Fallback"}: ${escapeHTML(decision.error)}</div>`
      : "";
    const debugText = decision.failed && decision.debug ? formatDebugBlock(decision.debug) : "";
    const debugBlock = debugText
      ? `<pre class="bot-debug-block">${escapeHTML(debugText)}</pre>`
      : "";
    const metaParts = [
      `Deal ${String(decision.deal).padStart(2, "0")}`,
      stage,
    ];
    if (decision.stage !== "connect" && decision.legalCount != null) {
      metaParts.push(`${decision.legalCount} legal`);
    }
    if (decision.debug && !decision.failed) {
      metaParts.push(`${decision.debug.transport}${decision.debug.httpStatus ? ` ${decision.debug.httpStatus}` : ""}`);
    }
    metaParts.push(`${decision.durationMs} ms`);
    const stats = decision.stats
      ? `<div class="bot-search-stats">${escapeHTML(decision.stats.worlds)} worlds${decision.stats.exactWorlds ? " · exact" : ""} · DDS ${escapeHTML(decision.stats.ddsSolves)} · PIMC ${escapeHTML(decision.stats.pimcPlayouts)}${decision.stats.rollouts ? ` · auctions ${escapeHTML(decision.stats.rollouts)}` : ""}${decision.stats.cacheHits ? ` · cache ${escapeHTML(decision.stats.cacheHits)}` : ""}${decision.stats.errors ? ` · solver errors ${escapeHTML(decision.stats.errors)}` : ""}</div>`
      : "";
    return `<li data-engine="${escapeHTML(String(decision.engine || "").toLowerCase())}" data-failed="${decision.failed ? "true" : "false"}">
      <div class="bot-decision-head">
        <span class="log-seat">${escapeHTML(seat)}</span>
        <strong>${escapeHTML(botSelectedLabel(decision))}</strong>
        <span class="bot-engine">${escapeHTML(decision.engine)} · ${escapeHTML(model)}</span>
      </div>
      <div class="bot-decision-meta">${escapeHTML(metaParts.join(" · "))}</div>
      ${explanation}
      ${candidates}
      ${stats}
      ${error}
      ${debugBlock}
    </li>`;
  }).join("");
  log.scrollTop = log.scrollHeight;
}

function formatVulnerabilityLabel(vul) {
  const norm = String(vul || "None").trim().toUpperCase();
  if (norm === "NS" || norm === "N-S") return "N–S";
  if (norm === "EW" || norm === "E-W") return "E–W";
  if (norm === "BOTH" || norm === "ALL") return "Both";
  return "None";
}

function renderSession() {
  $("#deal-value").textContent = game.preset ? game.preset.title : String(game.dealNumber).padStart(2, "0");
  $("#dealer-value").textContent = SEATS[game.dealer];
  const vulEl = $("#vulnerability-value");
  if (vulEl) vulEl.textContent = formatVulnerabilityLabel(game.vulnerability);
  $("#score-ns").textContent = signedScore(sessionScore.NS);
  $("#score-ew").textContent = signedScore(sessionScore.EW);
}

function renderTableCorners() {
  const seatLetters = ["N", "E", "S", "W"];
  const vul = game.vulnerability || "None";
  const vulLabel = formatVulnerabilityLabel(vul);
  const nsVul = isSideVulnerable(vul, NORTH);
  const ewVul = isSideVulnerable(vul, EAST);

  // 1. Top-Left (NW): Board, Dealer & Vulnerability Compass
  const boardNumEl = $("#corner-board-num");
  const boardBodyEl = $("#corner-board-body");
  if (boardNumEl) {
    boardNumEl.textContent = game.preset
      ? game.preset.title
      : `#${String(game.dealNumber).padStart(2, "0")}`;
  }
  if (boardBodyEl) {
    const boardShort = String(game.dealNumber).padStart(2, "0");
    const cellCls = (seat, isVul) => [
      "vul-cell",
      `vul-cell-${seatLetters[seat].toLowerCase()}`,
      isVul ? "is-vul" : "is-nv",
      game.dealer === seat ? "is-dealer" : "",
    ].filter(Boolean).join(" ");
    const scoringLabel = remoteBot.mode === "remote"
      ? String(remoteBot.matchtype || "imp").toUpperCase()
      : "Duplicate";

    boardBodyEl.innerHTML = `
      <div class="vul-compass" role="img" aria-label="Board ${game.dealNumber}, Dealer ${SEATS[game.dealer]}, Vulnerability ${vulLabel}">
        <span class="${cellCls(NORTH, nsVul)}" title="North${game.dealer === NORTH ? " (Dealer)" : ""}${nsVul ? " · Vulnerable" : ""}">N</span>
        <span class="${cellCls(WEST, ewVul)}" title="West${game.dealer === WEST ? " (Dealer)" : ""}${ewVul ? " · Vulnerable" : ""}">W</span>
        <span class="vul-center">${escapeHTML(boardShort)}</span>
        <span class="${cellCls(EAST, ewVul)}" title="East${game.dealer === EAST ? " (Dealer)" : ""}${ewVul ? " · Vulnerable" : ""}">E</span>
        <span class="${cellCls(SOUTH, nsVul)}" title="South${game.dealer === SOUTH ? " (Dealer)" : ""}${nsVul ? " · Vulnerable" : ""}">S</span>
      </div>
      <dl class="vul-details">
        <div><dt>Vul</dt><dd class="${nsVul || ewVul ? "is-vul-text" : ""}">${escapeHTML(vulLabel)}</dd></div>
        <div><dt>Dealer</dt><dd>${escapeHTML(SEATS[game.dealer])}</dd></div>
        <div><dt>Scoring</dt><dd>${escapeHTML(scoringLabel)}</dd></div>
      </dl>
    `;
  }

  // 2. Top-Right (NE): Live 4-Column Bid History
  const auctionMetaEl = $("#corner-auction-meta");
  const auctionEl = $("#corner-auction");
  if (auctionMetaEl) {
    if (game.contract) {
      auctionMetaEl.textContent = `${formatContract(game.contract, game.doubled)} · ${seatLetters[game.declarer]}`;
    } else if (game.phase === "passed") {
      auctionMetaEl.textContent = "Passed";
    } else if (game.highestBid) {
      auctionMetaEl.textContent = formatContract(game.highestBid, game.doubled);
    } else {
      auctionMetaEl.textContent = "Open";
    }
  }
  if (auctionEl) {
    const headerHtml = seatLetters.map((letter, idx) => {
      const cls = `ca-head${game.dealer === idx ? " is-dealer" : ""}`;
      return `<span class="${cls}">${letter}</span>`;
    }).join("");

    const cells = [];
    for (let i = 0; i < game.dealer; i += 1) {
      cells.push('<span class="ca-cell is-empty" aria-hidden="true">·</span>');
    }

    const calls = game.auctionLog.filter((e) => e && ["bid", "pass", "double", "redouble"].includes(e.type));
    for (const entry of calls) {
      let text = entry.text || "";
      let cls = "ca-cell";
      if (entry.type === "pass") {
        text = "Pass";
        cls += " is-pass";
      } else if (entry.type === "double") {
        text = "X";
        cls += " is-dbl";
      } else if (entry.type === "redouble") {
        text = "XX";
        cls += " is-rdbl";
      } else if (entry.type === "bid") {
        if (entry.denomination === 1 || entry.denomination === 2) cls += " is-red";
        else cls += " is-bid";
        if (entry.alert) text += "*";
      }
      const tip = `${SEATS[entry.seat]}: ${entry.text}${entry.explanation ? ` — ${entry.explanation}` : ""}`;
      cells.push(`<span class="${cls}" title="${escapeHTML(tip)}">${escapeHTML(text)}</span>`);
    }

    if (game.phase === "bidding" && game.currentPlayer !== null) {
      cells.push(`<span class="ca-cell is-next" title="${escapeHTML(SEATS[game.currentPlayer])} to bid">…</span>`);
    }

    auctionEl.innerHTML = `
      <div class="ca-header" aria-hidden="true">${headerHtml}</div>
      <div class="ca-scroll"><div class="ca-grid">${cells.join("")}</div></div>
    `;
    const scrollEl = auctionEl.querySelector(".ca-scroll");
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  // 3. Bottom-Left (SW): Contract & Tricks (or Table Status during bidding)
  const swLabelEl = $("#corner-sw-label");
  const contractValEl = $("#corner-contract-val");
  const tricksBodyEl = $("#corner-tricks-body");
  if (swLabelEl && contractValEl && tricksBodyEl) {
    if (game.contract && (game.phase === "playing" || game.phase === "complete")) {
      const declarerSide = game.declarer % 2;
      const declarerTricks = game.tricks[declarerSide];
      const defTricks = game.tricks[1 - declarerSide];
      const required = 6 + game.contract.level;
      const playedTricks = game.tricks[0] + game.tricks[1];
      const remainingTricks = Math.max(0, 13 - playedTricks);
      const needed = required - declarerTricks;

      let statusText = "";
      let statusCls = "";
      if (game.phase === "complete" && game.result) {
        const sideLabel = game.result.awardedSide === 0 ? "N/S" : "E/W";
        statusText = `${game.result.title} · ${sideLabel} +${game.result.awardedScore}`;
        statusCls = game.result.made ? "is-good" : "is-warn";
      } else if (needed <= 0) {
        const over = declarerTricks - required;
        statusText = over > 0 ? `Made (+${over} so far)` : "Contract made";
        statusCls = "is-good";
      } else if (needed > remainingTricks) {
        statusText = `Down ${needed - remainingTricks} · ${defTricks} def`;
        statusCls = "is-warn";
      } else {
        statusText = `Need ${needed} more · Target ${required}`;
      }

      swLabelEl.textContent = "Contract & tricks";
      contractValEl.textContent = `${formatContract(game.contract, game.doubled)} · ${seatLetters[game.declarer]}`;
      tricksBodyEl.innerHTML = `
        <div class="ct-scores">
          <div class="ct-side${declarerSide === 0 ? " is-declarer" : ""}">
            <span>N/S${declarerSide === 0 ? " · Decl" : ""}</span>
            <strong>${game.tricks[0]}</strong>
          </div>
          <div class="ct-side${declarerSide === 1 ? " is-declarer" : ""}">
            <span>E/W${declarerSide === 1 ? " · Decl" : ""}</span>
            <strong>${game.tricks[1]}</strong>
          </div>
        </div>
        <div class="ct-status ${statusCls}">${escapeHTML(statusText)}</div>
      `;
    } else {
      const systemName = bot.tdsl?.isCustom ? "Brill minus*" : "Brill minus + DDS";
      const oppName = remoteBot.mode === "remote"
        ? (remoteBot.capabilities?.engine || "Remote API")
        : "Local bot";
      swLabelEl.textContent = "Table info";
      contractValEl.textContent = game.highestBid
        ? formatContract(game.highestBid, game.doubled)
        : game.phase === "passed"
          ? "Passed out"
          : "Opening";
      const turnText = game.phase === "passed"
        ? "All passed"
        : game.currentPlayer !== null
          ? `${SEATS[game.currentPlayer]} to bid`
          : "—";
      tricksBodyEl.innerHTML = `
        <dl class="ct-kv">
          <div><dt>Turn</dt><dd>${escapeHTML(turnText)}</dd></div>
          <div><dt>System</dt><dd>${escapeHTML(systemName)}</dd></div>
          <div><dt>E/W</dt><dd>${escapeHTML(oppName)}</dd></div>
        </dl>
      `;
    }
  }

  // 4. Bottom-Right (SE): Last Trick & Session Score
  const trickNumEl = $("#corner-trick-num");
  const lastTrickEl = $("#corner-last-trick");
  const sessionEl = $("#corner-session");
  if (trickNumEl) {
    if (game.trickHistory.length > 0) {
      trickNumEl.textContent = `Trick ${game.trickHistory.length} / 13`;
    } else if (game.phase === "playing") {
      trickNumEl.textContent = "Trick 1 / 13";
    } else {
      trickNumEl.textContent = "Session";
    }
  }
  if (lastTrickEl) {
    if (game.lastTrick?.cards?.length) {
      const cardsHtml = game.lastTrick.cards.map((play) => {
        const suit = cardSuit(play.card);
        const rank = rankLabel(cardRank(play.card));
        const isRed = RED_SUITS.has(suit);
        const isWinner = play.seat === game.lastTrick.winner;
        const cls = [
          "lt-play",
          isRed ? "is-red" : "is-black",
          isWinner ? "is-winner" : "",
        ].filter(Boolean).join(" ");
        return `<span class="${cls}" title="${escapeHTML(`${SEATS[play.seat]} played ${cardLabel(play.card)}${isWinner ? " (won trick)" : ""}`)}"><span class="lt-seat">${seatLetters[play.seat]}</span><span class="lt-card">${SUIT_SYMBOLS[suit]}${escapeHTML(rank)}</span></span>`;
      }).join("");
      lastTrickEl.innerHTML = `
        <div class="lt-cards">${cardsHtml}</div>
        <div class="lt-winner">Won by <strong>${escapeHTML(SEATS[game.lastTrick.winner])}</strong></div>
      `;
    } else if (game.phase === "playing") {
      const leadSeat = game.leader !== null ? SEATS[game.leader] : "—";
      lastTrickEl.innerHTML = `<div class="lt-empty">Opening lead: <strong>${escapeHTML(leadSeat)}</strong></div>`;
    } else {
      lastTrickEl.innerHTML = '<div class="lt-empty">No tricks played yet</div>';
    }
  }
  if (sessionEl) {
    sessionEl.innerHTML = `
      <span class="cs-label">Session</span>
      <span class="cs-pair">N/S <strong>${escapeHTML(signedScore(sessionScore.NS))}</strong></span>
      <span class="cs-sep" aria-hidden="true">·</span>
      <span class="cs-pair">E/W <strong>${escapeHTML(signedScore(sessionScore.EW))}</strong></span>
    `;
  }
}

function renderDealCoaching() {
  const panel = $("#deal-coaching");
  if (!panel) return;
  const preset = game.preset;
  if (!preset) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  $("#technique-meta").textContent = `${preset.contractLabel} · ${preset.technique} · Target ${preset.targetTricks} tricks (DD ${preset.ddTricks})`;
  $("#technique-title").textContent = preset.title;
  $("#technique-summary").textContent = preset.summary;
  const watchBtn = $("#technique-watch-bot");
  if (watchBtn) {
    watchBtn.textContent = southAutoPlay ? "Take control" : "Watch bot";
  }
  const liveText = $("#technique-live-text");
  if (liveText) {
    if (latestTechniqueNote) {
      const seatName = latestTechniqueNote.seat != null ? SEATS[latestTechniqueNote.seat] : "Bot";
      const cardText = latestTechniqueNote.card != null ? ` played ${cardLabel(latestTechniqueNote.card)}` : "";
      liveText.textContent = `${seatName}${cardText} — ${latestTechniqueNote.text}`;
    } else if (southAutoPlay) {
      liveText.textContent = `Auto-play active (${preset.engineFeature}). Technique commentary will appear here as the bot plays.`;
    } else {
      liveText.textContent = `Hint: ${preset.keyMoveHint} Click "Watch bot" to let the bot demonstrate with live explanations.`;
    }
  }
}

function renderSpecializedDealsDialog() {
  const list = $("#specialized-deals-list");
  if (!list) return;
  const activeId = game.preset?.id || null;
  list.innerHTML = SPECIALIZED_DEALS.map((deal) => {
    const isActive = deal.id === activeId;
    return `<div class="deal-option${isActive ? " is-active" : ""}">
      <div class="deal-option-copy">
        <div class="deal-option-meta">${escapeHTML(deal.contractLabel)} · ${escapeHTML(deal.technique)} · DD ${deal.ddTricks} tricks${isActive ? " · Active" : ""}</div>
        <h3>${escapeHTML(deal.title)}</h3>
        <p>${escapeHTML(deal.summary)}</p>
      </div>
      <div class="deal-option-actions">
        <button class="button button-primary" type="button" data-deal-id="${escapeHTML(deal.id)}" data-watch="false">Play hand</button>
        <button class="button button-secondary" type="button" data-deal-id="${escapeHTML(deal.id)}" data-watch="true">Watch bot</button>
      </div>
    </div>`;
  }).join("");
}

function renderPhases() {
  const order = ["bidding", "playing", "complete"];
  const activeIndex = game.phase === "passed" ? 2 : Math.max(0, order.indexOf(game.phase));
  $$("[data-phase-step]").forEach((step) => {
    const index = order.indexOf(step.dataset.phaseStep);
    step.classList.toggle("is-active", index === activeIndex);
    step.classList.toggle("is-complete", index < activeIndex);
  });
}

function renderEngine() {
  const pill = $("#engine-status");
  const label = $("#engine-label");
  pill.classList.remove("is-ready", "is-fallback");
  if (bot.status === "hybrid") {
    pill.classList.add("is-ready");
    label.textContent = "Hybrid research bot online";
    pill.title = "BEN neural candidates combined with local DDS, PIMC, and bounded search";
  } else if (bot.status === "neural") {
    pill.classList.add("is-ready");
    label.textContent = "BEN neural bot online";
    pill.title = "BEN int8 ONNX models run locally through ONNX Runtime WebAssembly";
  } else if (bot.status === "ready") {
    pill.classList.add("is-ready");
    label.textContent = "WASM bot · BEN warming";
    pill.title = "The heuristic bot is active while the BEN neural models load";
  } else if (bot.status === "fallback") {
    pill.classList.add("is-fallback");
    label.textContent = "JS safety fallback";
    pill.title = "The WebAssembly and BEN modules could not load; a JavaScript fallback is active";
  } else {
    label.textContent = "Loading bot";
  }
}

function formatHybridSummary(options = bot.hybridOptions) {
  if (!options.enabled) {
    return "Hybrid off · BEN neural policy only";
  }
  const modules = [];
  if (options.dds) modules.push("DDS");
  if (options.suitc) modules.push("SuitC");
  if (options.pimc) modules.push("PIMC");
  if (options.search) modules.push("Search");
  const modText = modules.length ? modules.join(" · ") : "No solvers active";
  return `${modText} · ${options.samples} samples · ${options.timeBudgetMs} ms`;
}

function renderHybridStatus(detail = bot.hybridDetail) {
  const badge = $("#hybrid-status");
  const modalBadge = $("#algo-modal-status");
  const statusText = $("#hybrid-detail");
  const summaryText = $("#hybrid-summary");
  if (!badge && !statusText) return;
  const labels = {
    idle: "Off",
    loading: "Loading",
    ready: "Online",
    pimc: "PIMC only",
    error: "Fallback",
  };
  const labelText = !bot.hybridOptions.enabled ? "Off" : (labels[bot.hybridStatus] || "Loading");
  if (badge) badge.textContent = labelText;
  if (modalBadge) modalBadge.textContent = labelText;
  if (summaryText) summaryText.textContent = formatHybridSummary(bot.hybridOptions);
  if (!statusText) return;
  if (!bot.hybridOptions.enabled) {
    statusText.textContent = "Hybrid disabled. BEN neural policy remains active when available.";
  } else if (bot.hybridStatus === "loading") {
    statusText.textContent = "Loading the single-threaded DDS and SuitC WebAssembly workers…";
  } else if (bot.hybridStatus === "error") {
    statusText.textContent = `Hybrid worker unavailable: ${detail.error?.message || bot.hybrid.error?.message || "unknown error"}. Neural and heuristic fallbacks remain active.`;
  } else if (bot.hybridStatus === "pimc") {
    const suitcNote = detail.suitc && bot.hybridOptions.suitc ? " SuitC WASM ready." : "";
    statusText.textContent = `DDS unavailable; PIMC rollouts remain active.${suitcNote} ${detail.error?.message || ""}`.trim();
  } else {
    const suitcNote = !bot.hybridOptions.suitc
      ? "SuitC off (JS fallback)"
      : detail.suitc
        ? "SuitC WASM ready"
        : "SuitC JS fallback";
    statusText.textContent = `DDS ready · ${suitcNote}. Hidden hands are sampled from visible information only; no full deal is sent to search.`;
  }
}

function updateHybridOutputs() {
  const values = {
    samples: Number($("#hybrid-samples").value),
    candidates: Number($("#hybrid-candidates").value),
    budget: Number($("#hybrid-budget").value),
    weight: Number($("#hybrid-weight").value),
    pimcWeight: Number($("#hybrid-pimc-weight").value),
    playouts: Number($("#hybrid-playouts").value),
  };
  $("#hybrid-samples-value").textContent = String(values.samples);
  $("#hybrid-candidates-value").textContent = String(values.candidates);
  $("#hybrid-budget-value").textContent = `${values.budget} ms`;
  $("#hybrid-weight-value").textContent = `${values.weight}%`;
  $("#hybrid-pimc-weight-value").textContent = `${values.pimcWeight}%`;
  $("#hybrid-playouts-value").textContent = String(values.playouts);
}

function syncHybridControls() {
  const options = bot.hybridOptions;
  $("#hybrid-enabled").checked = options.enabled;
  $("#hybrid-dds").checked = options.dds;
  if ($("#hybrid-suitc")) $("#hybrid-suitc").checked = options.suitc;
  $("#hybrid-pimc").checked = options.pimc;
  $("#hybrid-search").checked = options.search;
  $("#hybrid-samples").value = String(options.samples);
  $("#hybrid-candidates").value = String(options.candidateCount);
  $("#hybrid-budget").value = String(options.timeBudgetMs);
  $("#hybrid-weight").value = String(Math.round(options.searchWeight * 100));
  $("#hybrid-pimc-weight").value = String(Math.round(options.pimcWeight * 100));
  $("#hybrid-playouts").value = String(options.playouts);

  $$('[data-hybrid-sub="true"]').forEach((item) => {
    const pimcOnly = item.dataset.hybridPimcParam === "true";
    const disabled = !options.enabled || (pimcOnly && !options.pimc);
    item.classList.toggle("is-disabled", disabled);
    item.querySelectorAll("input").forEach((input) => {
      input.disabled = disabled;
    });
  });

  updateHybridOutputs();
  renderHybridStatus();
}

function applyHybridControls() {
  bot.setHybridOptions({
    enabled: $("#hybrid-enabled").checked,
    dds: $("#hybrid-dds").checked,
    suitc: $("#hybrid-suitc") ? $("#hybrid-suitc").checked : true,
    pimc: $("#hybrid-pimc").checked,
    search: $("#hybrid-search").checked,
    samples: Number($("#hybrid-samples").value),
    candidateCount: Number($("#hybrid-candidates").value),
    timeBudgetMs: Number($("#hybrid-budget").value),
    searchWeight: Number($("#hybrid-weight").value) / 100,
    pimcWeight: Number($("#hybrid-pimc-weight").value) / 100,
    playouts: Number($("#hybrid-playouts").value),
  });
  syncHybridControls();
  renderEngine();
  if (booted) refreshHumanSuggestion({ force: true });
}

function resetHybridDefaults() {
  bot.setHybridOptions({ ...DEFAULT_HYBRID_OPTIONS });
  syncHybridControls();
  renderEngine();
  if (booted) refreshHumanSuggestion({ force: true });
}

function renderBiddingSystemControls() {
  const badge = $("#bidding-system-badge");
  const detail = $("#bidding-system-detail");
  const select = $("#bidding-system-select");
  const meta = getTdslSystemMeta(bot.biddingSystem);
  if (select && select.value !== meta.id) {
    select.value = meta.id;
  }
  if (!badge || !detail) return;

  badge.classList.remove("is-tdsl-ok", "is-remote-err");
  if (bot.tdslStatus === "ready") {
    const rules = bot.tdslDetail?.ruleCount ?? bot.tdsl.tree?.ruleCount ?? 0;
    const nodes = bot.tdslDetail?.nodeCount ?? bot.tdsl.tree?.nodeCount ?? 0;
    const isCustom = Boolean(bot.tdslDetail?.isCustom ?? bot.tdsl?.isCustom);
    badge.textContent = isCustom ? "Local edit" : `${meta.label} + DDS`;
    badge.classList.add("is-tdsl-ok");
    const editTag = isCustom ? " · local override saved" : "";
    detail.innerHTML = `<strong>${escapeHTML(meta.label)} + Hybrid DDS</strong> (<code>${escapeHTML(meta.fileName)}</code>, ${rules.toLocaleString()} rules · ${nodes.toLocaleString()} nodes${editTag}). TDSL handles system grammar; Hybrid DDS arbitrates high-level competitive &amp; close judgment spots and uncovered sequences.`;
  } else if (bot.tdslStatus === "error") {
    badge.textContent = "TDSL error";
    badge.classList.add("is-remote-err");
    detail.textContent = `Could not load ${meta.fileName} (${bot.tdslDetail?.error?.message || "unknown error"}). Falling through to BEN / Hybrid.`;
  } else {
    badge.textContent = "Loading";
    detail.innerHTML = `Loading <strong>${escapeHTML(meta.label)} + Hybrid DDS</strong> (<code>${escapeHTML(meta.fileName)}</code>)…`;
  }
}

function syncRemoteNsSystem() {
  // Let the remote Seat API use its own loaded default opponent-reading system
  // (e.g., Brill-21GF on Brill, GIB-BBO on GIB-BBO). Forcing secondary systems
  // like BEN-21GF triggers `system-unavailable` on RAM-constrained hosts, and
  // forcing Brill-21GF breaks GIB-BBO. Actual bid meanings/alerts are sent via
  // the `meanings` parameter on every call.
  remoteBot.theirSystem = "";
  remoteBot.theirCarding = "";
}

function setBiddingSystem(system) {
  bot.setBiddingSystem(system);
  saveBiddingSystem(bot.biddingSystem);
  syncRemoteNsSystem();
  renderBiddingSystemControls();
  renderEngine();
  if (booted) refreshHumanSuggestion({ force: true });
}

function populateSystemSelect(selectEl, wrapEl, optionsList, currentValue) {
  if (!selectEl || !wrapEl) return false;
  if (!Array.isArray(optionsList) || optionsList.length === 0) {
    wrapEl.hidden = true;
    selectEl.innerHTML = "";
    return false;
  }
  wrapEl.hidden = false;
  selectEl.innerHTML = "";
  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = "Server default";
  selectEl.appendChild(defaultOpt);
  for (const name of optionsList) {
    const opt = document.createElement("option");
    opt.value = String(name);
    opt.textContent = String(name);
    selectEl.appendChild(opt);
  }
  selectEl.value = optionsList.includes(currentValue) ? currentValue : "";
  return true;
}

function renderOpponentControls() {
  const isRemote = remoteBot.mode === "remote";
  const localBtn = $("#opponent-mode-local");
  const remoteBtn = $("#opponent-mode-remote");
  const configWrap = $("#remote-bot-config");
  const badge = $("#opponent-status-badge");
  const detail = $("#remote-bot-detail");
  const testBtn = $("#remote-api-test");
  const urlInput = $("#remote-api-url");
  const matchSelect = $("#remote-matchtype");

  if (!localBtn || !remoteBtn) return;

  localBtn.classList.toggle("is-selected", !isRemote);
  localBtn.setAttribute("aria-pressed", String(!isRemote));
  remoteBtn.classList.toggle("is-selected", isRemote);
  remoteBtn.setAttribute("aria-pressed", String(isRemote));
  configWrap.hidden = !isRemote;

  if (document.activeElement !== urlInput && urlInput.value !== remoteBot.baseUrl) {
    urlInput.value = remoteBot.baseUrl;
  }
  matchSelect.value = remoteBot.matchtype;
  testBtn.disabled = remoteBot.status === "checking";
  testBtn.textContent = remoteBot.status === "checking" ? "Testing…" : "Connect";

  badge.classList.remove("is-remote-ok", "is-remote-err");
  if (!isRemote) {
    badge.textContent = "Local";
  } else if (remoteBot.status === "checking") {
    badge.textContent = "Checking";
  } else if (remoteBot.status === "ready") {
    badge.textContent = "Remote";
    badge.classList.add("is-remote-ok");
  } else if (remoteBot.status === "error") {
    badge.textContent = "Error";
    badge.classList.add("is-remote-err");
  } else {
    badge.textContent = remoteBot.baseUrl ? "Ready to test" : "Unset";
  }

  const cap = remoteBot.capabilities || {};
  syncRemoteNsSystem();
  const systemsGrid = $("#remote-systems-grid");
  const hasOurSys = populateSystemSelect($("#remote-our-system"), $("#remote-our-system-wrap"), cap.playsSystems, remoteBot.ourSystem);
  const hasOurCard = populateSystemSelect($("#remote-our-carding"), $("#remote-our-carding-wrap"), cap.cardings, remoteBot.ourCarding);
  if (systemsGrid) {
    systemsGrid.hidden = !(hasOurSys || hasOurCard);
  }

  const retryRow = $("#remote-retry-row");
  if (retryRow) {
    retryRow.hidden = !(isRemote && remotePausedError);
  }

  if (!isRemote) {
    detail.textContent = "East and West use your local Hybrid / BEN engine.";
  } else if (remoteBot.status === "checking") {
    detail.textContent = `Probing ${remoteBot.baseUrl} (GET /)…`;
  } else if (remoteBot.status === "ready") {
    const parts = [remoteBot.engineLabel];
    if (cap.build) parts.push(`build ${cap.build}`);
    const via = remoteBot.lastTransport === "server-proxy" ? "via server proxy" : "direct browser";
    detail.textContent = `Connected to ${parts.join(" · ")} (${via}). East & West require this Seat API (no auto-fallback on error).`;
  } else if (remoteBot.status === "error") {
    detail.textContent = `${remoteBot.error?.message || "Connection failed."} Play pauses on error without falling back — see Bot thinking log for full request/response details.`;
  } else if (remoteBot.baseUrl) {
    detail.textContent = "Click Connect to verify GET / capabilities, or play immediately. Errors pause the turn and are logged in full.";
  } else {
    detail.textContent = "Enter a Brill-compatible Seat Robot API URL (GET /, /bid, /lead, /play) and click Connect.";
  }
}

async function connectRemoteBot() {
  const url = $("#remote-api-url").value.trim();
  remoteBot.configure({
    mode: "remote",
    baseUrl: url,
    matchtype: $("#remote-matchtype").value,
  });
  saveOpponentConfig();
  renderOpponentControls();
  try {
    await remoteBot.probe();
    if (remotePausedError && booted) {
      remotePausedError = null;
      driveToken += 1;
      render();
      drive(driveToken);
      return;
    }
  } catch (error) {
    recordBotDecision({
      phase: "probe",
      stage: "connect",
      seat: null,
      engine: "Remote API",
      model: remoteBot.engineLabel,
      selected: null,
      selectedLabel: "CONNECT ERR",
      failed: true,
      legalCount: 0,
      durationMs: error?.debug?.durationMs ?? 1,
      error: error?.message || "Connection failed.",
      debug: error?.debug || null,
    });
  }
  renderOpponentControls();
  renderSeat(EAST, "seat-east");
  renderSeat(WEST, "seat-west");
}

function retryRemoteTurn() {
  if (!booted) return;
  remotePausedError = null;
  driveToken += 1;
  render();
  drive(driveToken);
}

function setOpponentMode(mode) {
  if (remoteBot.mode === mode) {
    renderOpponentControls();
    return;
  }
  const wasPaused = Boolean(remotePausedError);
  const restartOpponentTurn = wasPaused || thinkingSeat === EAST || thinkingSeat === WEST;
  remotePausedError = null;
  remoteBot.cancel();
  if (restartOpponentTurn) {
    bot.cancel();
    driveToken += 1;
    thinkingSeat = null;
  }
  remoteBot.configure({ mode });
  saveOpponentConfig();
  render();
  if (mode === "remote" && !remoteBot.baseUrl) {
    $("#remote-api-url")?.focus();
  }
  if (restartOpponentTurn && booted) {
    drive(driveToken);
  }
}

function updateResultDialog() {
  if (game.phase !== "complete" || !game.result) return;
  const result = game.result;
  const declarerSide = result.declarer % 2;
  const awardedSide = result.made ? declarerSide : 1 - declarerSide;
  const awardedScore = result.made ? result.score : -result.score;

  if (scoredDeal !== game.dealNumber) {
    sessionScore[awardedSide === 0 ? "NS" : "EW"] += awardedScore;
    scoredDeal = game.dealNumber;
    renderSession();
  }

  $("#result-contract").textContent = formatContract(result.contract, result.doubled);
  $("#result-score").textContent = signedScore(awardedScore);
  $("#result-title").textContent = result.title;
  $("#result-detail").textContent = result.detail;
  $("#result-declarer").textContent = SEATS[result.declarer];
  $("#result-tricks").textContent = `${result.declarerTricks} / ${result.required}`;
  $("#result-side").textContent = awardedSide === 0 ? "North–South" : "East–West";

  const auditEl = $("#result-audit");
  if (auditEl) {
    const audit = auditAuctionExplanations(game.auctionLog, game.initialHands, [NORTH, EAST, SOUTH, WEST]);
    if (audit.checkedCount === 0) {
      auditEl.hidden = true;
      auditEl.innerHTML = "";
    } else {
      const mismatches = audit.items.filter((item) => item.status === "inconsistent");
      const statusClass = mismatches.length ? "is-mismatch" : "is-ok";
      const summaryText = mismatches.length
        ? `${audit.consistentCount}/${audit.checkedCount} consistent · ${mismatches.length} mismatch${mismatches.length === 1 ? "" : "es"}`
        : `All ${audit.checkedCount} explained bid${audit.checkedCount === 1 ? "" : "s"} matched actual hands`;
      const detailList = mismatches.length
        ? `<ul class="result-audit-list">${mismatches.map((item) => {
            const seatName = SEATS[item.seat] || "?";
            const bidText = item.callText || item.text || "";
            const expText = item.explanation || item.requires || "";
            return `<li>
              <div class="result-audit-row">
                <strong>${escapeHTML(seatName)} ${escapeHTML(bidText)}</strong>
                <span>${escapeHTML(item.actualSummary)}</span>
              </div>
              <div class="result-audit-reason">${escapeHTML(item.violations.join("; "))}</div>
              ${expText ? `<div class="result-audit-exp">${escapeHTML(expText)}</div>` : ""}
            </li>`;
          }).join("")}</ul>`
        : "";
      auditEl.hidden = false;
      auditEl.innerHTML = `
        <div class="result-audit-head ${statusClass}">
          <span>Explanation check</span>
          <strong>${escapeHTML(summaryText)}</strong>
        </div>
        ${detailList}
      `;
    }
  }

  renderPostmortemPanel();

  if (resultShownDeal !== game.dealNumber && !$("#result-dialog").open) {
    resultShownDeal = game.dealNumber;
    $("#result-dialog").showModal();
  }
}

function renderPostmortemPanel() {
  const reviewBtn = $("#open-result-review");
  if (reviewBtn) {
    reviewBtn.hidden = game.phase !== "complete";
  }
  const runBtn = $("#run-postmortem");
  const container = $("#result-postmortem");
  if (!container) return;

  const isCurrent = postmortemState.dealNumber === game.dealNumber;
  const status = isCurrent ? postmortemState.status : "idle";

  if (runBtn) {
    runBtn.disabled = status === "loading" || game.phase !== "complete";
    runBtn.textContent = status === "loading"
      ? "Analyzing…"
      : status === "ready"
        ? "Re-run postmortem"
        : "52-ply postmortem";
  }

  if (status === "idle") {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  if (status === "loading") {
    container.hidden = false;
    container.innerHTML = `
      <div class="result-postmortem-head">
        <span>52-ply Postmortem</span>
      </div>
      <p class="result-postmortem-status">Estimating 1-hand + bids odds, solving Par, and checking every played card…</p>
    `;
    return;
  }

  if (status === "error") {
    container.hidden = false;
    container.innerHTML = `
      <div class="result-postmortem-head">
        <span>52-ply Postmortem</span>
      </div>
      <p class="result-postmortem-status is-error">${escapeHTML(postmortemState.error || "Postmortem failed.")}</p>
    `;
    return;
  }

  const report = postmortemState.report;
  if (!report) {
    container.hidden = true;
    container.innerHTML = "";
    return;
  }

  const tagClass = (tag) => {
    if (
      tag === "PAR_CONTRACT"
      || tag === "GOOD_STOP"
      || tag === "GOOD_SACRIFICE"
      || tag === "SOLID_CONTRACT"
      || tag === "PAR_PASSED_OUT"
    ) {
      return "pm-tag";
    }
    if (tag === "MISSED_SLAM" || tag === "MISSED_GAME" || tag === "OVERBID" || tag === "PASSED_OUT_GAME") {
      return "pm-tag is-bad";
    }
    return "pm-tag is-warn";
  };
  const tagLabel = (tag) => tag.replace(/_/g, " ");
  const fmtImp = (v) => (v > 0 ? `+${v}` : `${v}`);
  const fmtPct = (p) => `${Math.round((p ?? 0) * 100)}%`;
  const fmtSigned = (v) => {
    const r = Math.round(v ?? 0);
    return r > 0 ? `+${r}` : `${r}`;
  };

  const tagsHtml = (report.bidding?.tags || [])
    .map((t) => `<span class="${tagClass(t)}">${escapeHTML(tagLabel(t))}</span>`)
    .join("");

  const prob = report.probEstimate || null;
  const probActual = prob?.actualContract || null;
  const probBest = prob?.bestContract || null;
  const probDdRef = prob?.ddBestOur || prob?.parContract || null;
  const bidImpDisplay = report.bidding?.probBasis && report.bidding?.biddingImpProb != null
    ? report.bidding.biddingImpProb
    : (report.bidding?.biddingImpVsParDeclarer ?? 0);

  const bestMetricLabel = prob ? "1-Hand Best" : "Par";
  const bestMetricValue = prob
    ? (probBest
        ? `${probBest.label} · ${fmtPct(probBest.makeProb)} (${fmtSigned(probBest.expectedScore)})`
        : "Pass (0 EV)")
    : (report.par?.label || "—");

  const ddActualLabel = prob && probActual ? "1-Hand / DD" : "DD vs Actual";
  const ddActualValue = prob && probActual
    ? `${fmtPct(probActual.makeProb)} · ${report.play?.ddTricks ?? "—"} DD / ${report.play?.actualTricks ?? "—"} made`
    : `${report.play?.ddTricks ?? "—"} DD / ${report.play?.actualTricks ?? "—"} made`;

  const impLabel = report.bidding?.probBasis ? "Bid (1H) / Play IMP" : "Bid / Play IMP";

  let probDetailHtml = "";
  if (prob) {
    const summaryParts = [];
    if (probActual) {
      summaryParts.push(
        `<strong>${escapeHTML(probActual.label)}</strong> ${fmtPct(probActual.makeProb)} make (${probActual.meanTricks.toFixed(1)}T, ${fmtSigned(probActual.expectedScore)} EV)`,
      );
    }
    const showDdRef = probDdRef && (
      !probActual
      || probDdRef.level !== probActual.level
      || probDdRef.denomination !== probActual.denomination
    );
    if (showDdRef) {
      summaryParts.push(
        `DD ${escapeHTML(probDdRef.label)}: <strong>${fmtPct(probDdRef.makeProb)}</strong> (${fmtSigned(probDdRef.expectedScore)} EV)`,
      );
    } else if (report.par?.label) {
      summaryParts.push(`DD Par ${escapeHTML(report.par.label)}`);
    }

    const seatParts = (prob.bySeat || []).map((seatEntry) => {
      const bits = [];
      if (seatEntry.actual) {
        bits.push(`${escapeHTML(seatEntry.actual.label)} ${fmtPct(seatEntry.actual.makeProb)}`);
      }
      if (showDdRef && seatEntry.ddBestOur) {
        bits.push(`DD ${escapeHTML(seatEntry.ddBestOur.label)} ${fmtPct(seatEntry.ddBestOur.makeProb)}`);
      } else if (!seatEntry.actual && seatEntry.bestContract) {
        bits.push(`best ${escapeHTML(seatEntry.bestContract.label)} ${fmtPct(seatEntry.bestContract.makeProb)}`);
      }
      return `<span><strong>${escapeHTML(seatEntry.seatName)}-only:</strong> ${bits.join(" · ") || "—"}</span>`;
    });

    probDetailHtml = `
      <div class="result-postmortem-prob">
        <div class="pm-prob-row">
          <span class="pm-prob-kicker">1-hand + bids (${prob.sampleCount} deals)</span>
          <span class="pm-prob-main">${summaryParts.join(" · ")}</span>
        </div>
        ${seatParts.length ? `<div class="pm-prob-seats">${seatParts.join("")}</div>` : ""}
      </div>
    `;
  }

  const mistakes = report.play?.mistakes || [];
  const roleLabel = {
    OPENING_LEAD: "Lead",
    DECL: "Decl",
    DUMMY: "Dummy",
    DEF: "Def",
  };
  const mistakesHtml = mistakes.length
    ? `<ul class="result-postmortem-list">${mistakes.map((m) => {
        const bestText = m.bestLabels.slice(0, 3).join("/");
        return `<li class="result-postmortem-item">
          <div>
            <strong>T${m.trick} · ${escapeHTML(roleLabel[m.role] || m.role)} (${escapeHTML(m.seatShort)})</strong>
            played ${escapeHTML(m.playedLabel)} → best ${escapeHTML(bestText)}
          </div>
          <span class="pm-cost">-${m.costTricks}T${m.costImps ? ` / -${m.costImps} IMP` : ""}</span>
        </li>`;
      }).join("")}</ul>`
    : `<p class="result-postmortem-empty">Zero trick-losing plays across all ${report.play?.solves || 0} DDS solves.</p>`;

  container.hidden = false;
  container.innerHTML = `
    <div class="result-postmortem-head">
      <span>52-ply Postmortem · ${report.durationMs} ms</span>
      <div class="result-postmortem-tags">${tagsHtml}</div>
    </div>
    <div class="result-postmortem-metrics">
      <div><span>${escapeHTML(bestMetricLabel)}</span><strong>${escapeHTML(bestMetricValue)}</strong></div>
      <div><span>${escapeHTML(ddActualLabel)}</span><strong>${escapeHTML(ddActualValue)}</strong></div>
      <div><span>${escapeHTML(impLabel)}</span><strong>${escapeHTML(fmtImp(bidImpDisplay))} / ${escapeHTML(fmtImp(report.play?.playImpDiffDeclarer ?? 0))}</strong></div>
    </div>
    ${probDetailHtml}
    ${mistakesHtml}
    <div class="result-postmortem-export">
      <span class="pm-export-hint">Export analysis for improvement review</span>
      <div class="pm-export-buttons">
        <button class="button button-ghost pm-export-btn" id="copy-postmortem-text" type="button">Copy text</button>
        <button class="button button-secondary pm-export-btn" id="download-postmortem-text" type="button">Export .txt</button>
      </div>
    </div>
  `;
}

function buildCurrentPostmortemText() {
  if (postmortemState.status !== "ready" || !postmortemState.report || postmortemState.dealNumber !== game.dealNumber) {
    return "";
  }
  const audit = auditAuctionExplanations(game.auctionLog, game.initialHands, [NORTH, EAST, SOUTH, WEST]);
  const sysMeta = getTdslSystemMeta(bot.biddingSystem);
  const biddingSystemLabel = bot.tdsl?.isCustom
    ? `${sysMeta.label} + Hybrid DDS (Local edit)`
    : `${sysMeta.label} + Hybrid DDS`;
  const opponentModeLabel = remoteBot.mode === "remote"
    ? `Remote (${remoteBot.capabilities?.engine || remoteBot.baseUrl || "Seat API"})`
    : "Local Bot";
  return formatPostmortemText({
    report: postmortemState.report,
    game,
    audit,
    biddingSystemLabel,
    opponentModeLabel,
  });
}

function flashExportButton(buttonEl, doneLabel, originalLabel) {
  if (!buttonEl) return;
  buttonEl.textContent = doneLabel;
  buttonEl.classList.add("is-done");
  window.setTimeout(() => {
    if (!buttonEl.isConnected) return;
    buttonEl.textContent = originalLabel;
    buttonEl.classList.remove("is-done");
  }, 2000);
}

async function copyPostmortemText(buttonEl) {
  const text = buildCurrentPostmortemText();
  if (!text) return;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.className = "sr-only-clipboard";
    document.body.appendChild(area);
    area.select();
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
  }
  flashExportButton(buttonEl, copied ? "Copied!" : "Copy failed", "Copy text");
}

function downloadPostmortemText(buttonEl) {
  const text = buildCurrentPostmortemText();
  if (!text) return;
  const dealStr = String(game.dealNumber ?? 1).padStart(2, "0");
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `bridge-deal-${dealStr}-postmortem.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  flashExportButton(buttonEl, "Exported!", "Export .txt");
}

async function runDealPostmortem() {
  if (game.phase !== "complete") return;
  const dealNum = game.dealNumber;
  postmortemState = { dealNumber: dealNum, status: "loading", report: null, error: null };
  renderPostmortemPanel();

  try {
    const tdslTree = bot.tdsl?.tree || await bot.tdsl?.init?.().catch(() => null);
    const rawAuction = (game.auctionLog || [])
      .filter((entry) => entry && ["bid", "pass", "double", "redouble"].includes(entry.type))
      .map((entry) => ({
        seat: entry.seat,
        type: entry.type,
        level: entry.level,
        denomination: entry.denomination,
        text: entry.text,
        explanation: entry.explanation,
        requires: entry.requires,
        means: entry.means,
        alert: entry.alert,
      }));
    const annotatedAuction = tdslTree ? annotateAuctionWithTdsl(tdslTree, rawAuction) : rawAuction;
    const board = {
      hands: game.initialHands.map((hand) => [...hand]),
      dealer: game.dealer,
      vulnerability: game.vulnerability || "None",
      auctionLog: annotatedAuction,
      contract: game.contract
        ? {
            level: game.contract.level,
            denomination: game.contract.denomination,
            declarer: game.declarer,
            doubled: game.doubled,
          }
        : null,
      doubled: game.doubled,
      trickHistory: game.trickHistory.map((trick) => ({
        leader: trick.leader,
        winner: trick.winner,
        cards: trick.cards.map((play) => ({ seat: play.seat, card: play.card })),
      })),
      actualDeclarerTricks: game.result?.declarerTricks ?? null,
    };
    const report = await bot.analyzePostmortem(board);
    if (game.dealNumber !== dealNum) return;
    postmortemState = { dealNumber: dealNum, status: "ready", report, error: null };
    renderPostmortemPanel();
  } catch (error) {
    if (game.dealNumber !== dealNum) return;
    postmortemState = {
      dealNumber: dealNum,
      status: "error",
      report: null,
      error: error?.message || "Postmortem analysis failed.",
    };
    renderPostmortemPanel();
  }
}

function humanTurnInfo() {
  if (!booted || isLocalAutoPlay() || remotePausedError) return null;
  if (isLocalBidTurn()) {
    return { phase: "bid", seat: localSeat() };
  }
  if (game.phase === "playing" && !game.trickClosed && canLocalPlaySeat(game.currentPlayer)) {
    return { phase: "play", seat: game.currentPlayer };
  }
  return null;
}

function humanTurnStateKey(info = humanTurnInfo()) {
  if (!info) return null;
  return [
    `d:${game.dealNumber}`,
    `p:${info.phase}`,
    `s:${info.seat}`,
    `a:${game.auctionLog.length}`,
    `th:${game.trickHistory.length}`,
    `t:${game.trick.length}`,
    `sys:${bot.biddingSystem}`,
    `tdsl:${bot.tdslStatus}`,
    `st:${bot.status}`,
    `hyb:${bot.hybridOptions.enabled ? 1 : 0}`,
  ].join("|");
}

function clearHumanSuggestion() {
  suggestionToken += 1;
  humanSuggestion = {
    key: null,
    status: "idle",
    phase: null,
    seat: null,
    action: null,
    card: null,
    decision: null,
    formatted: null,
    error: null,
  };
}

function buildHumanBidContext(seat) {
  const highest = game.highestBid;
  return {
    cards: [...game.hands[seat]],
    seat,
    dealer: game.dealer,
    vulnerability: game.vulnerability,
    dealNumber: game.dealNumber,
    auctionLog: game.auctionLog,
    legalBidIds: legalBidIds(),
    currentLevel: highest?.level || 0,
    currentDenomination: highest?.denomination ?? -1,
    doubled: game.doubled,
    currentBidder: highest?.seat ?? -1,
    partnerBid: highest ? seat % 2 === highest.seat % 2 : false,
    initialHands: game.initialHands.map((hand) => [...hand]),
  };
}

function buildHumanPlayContext(seat) {
  const legal = game.legalCards(seat);
  return {
    cards: [...game.hands[seat]],
    legalCards: legal,
    seat,
    dealer: game.dealer,
    vulnerability: game.vulnerability,
    dealNumber: game.dealNumber,
    auctionLog: game.auctionLog,
    contract: { ...game.contract },
    doubled: game.doubled,
    declarer: game.declarer,
    dummy: game.dummy,
    trick: game.trick.map((play) => ({ ...play })),
    trickHistory: game.trickHistory.map((completed) => ({
      ...completed,
      cards: completed.cards.map((play) => ({ ...play })),
    })),
    initialHands: game.initialHands.map((hand) => [...hand]),
    denomination: game.contract.denomination,
    winner: currentTrickWinner(),
    activeDeal: game.preset || null,
  };
}

async function refreshHumanSuggestion({ force = false } = {}) {
  const info = humanTurnInfo();
  if (!showBotHints || !info) {
    if (humanSuggestion.status !== "idle") {
      clearHumanSuggestion();
      renderSuggestionBar();
      renderSeat(NORTH, "seat-north");
      renderSeat(SOUTH, "seat-south");
      renderBiddingControls();
    }
    return;
  }

  const key = humanTurnStateKey(info);
  if (!force && humanSuggestion.key === key && (humanSuggestion.status === "loading" || humanSuggestion.status === "ready")) {
    return;
  }

  const token = ++suggestionToken;
  const keepPreviousWhileUpgrading =
    humanSuggestion.status === "ready" &&
    humanSuggestion.phase === info.phase &&
    humanSuggestion.seat === info.seat &&
    humanSuggestion.key?.startsWith(`d:${game.dealNumber}|p:${info.phase}|s:${info.seat}|a:${game.auctionLog.length}|th:${game.trickHistory.length}|t:${game.trick.length}|`);

  if (!keepPreviousWhileUpgrading) {
    humanSuggestion = {
      key,
      status: "loading",
      phase: info.phase,
      seat: info.seat,
      action: null,
      card: null,
      decision: null,
      formatted: null,
      error: null,
    };
    renderSuggestionBar();
    renderBiddingControls();
  } else {
    humanSuggestion = { ...humanSuggestion, key };
  }

  try {
    if (info.phase === "bid") {
      const bidContext = buildHumanBidContext(info.seat);
      const result = await bot.suggestBid(bidContext);
      if (token !== suggestionToken) return;
      if (!isLegalBidAction(result?.action, info.seat)) {
        result.action = { type: "pass" };
      }
      const formatted = formatBidSuggestion(result, bidContext);
      humanSuggestion = {
        key,
        status: "ready",
        phase: "bid",
        seat: info.seat,
        action: result.action,
        card: null,
        decision: result.decision,
        formatted,
        error: null,
      };
      renderSuggestionBar();
      renderBiddingControls();
    } else {
      const playContext = buildHumanPlayContext(info.seat);
      const result = await bot.suggestPlay(playContext);
      if (token !== suggestionToken) return;
      const legal = game.legalCards(info.seat);
      if (!legal.includes(result?.card)) {
        result.card = legal[0];
      }
      const formatted = formatPlaySuggestion(result, playContext);
      humanSuggestion = {
        key,
        status: "ready",
        phase: "play",
        seat: info.seat,
        action: null,
        card: result.card,
        decision: result.decision,
        formatted,
        error: null,
      };
      renderSuggestionBar();
      renderSeat(info.seat, info.seat === NORTH ? "seat-north" : "seat-south");
    }
  } catch (error) {
    if (token !== suggestionToken) return;
    humanSuggestion = {
      key,
      status: "error",
      phase: info.phase,
      seat: info.seat,
      action: null,
      card: null,
      decision: null,
      formatted: null,
      error: error?.message || "Could not evaluate suggestion.",
    };
    renderSuggestionBar();
    renderBiddingControls();
  }
}

function applyHumanSuggestion() {
  if (!showBotHints || humanSuggestion.status !== "ready") return;
  if (humanSuggestion.phase === "bid" && humanSuggestion.action) {
    const action = humanSuggestion.action;
    if (action.type === "bid") {
      selectedLevel = action.level;
      selectedDenomination = action.denomination;
    }
    userBid(action);
  } else if (humanSuggestion.phase === "play" && humanSuggestion.card != null && humanSuggestion.seat != null) {
    userPlay(humanSuggestion.card, humanSuggestion.seat);
  }
}

function renderSuggestionBar() {
  const bar = $("#suggestion-bar");
  if (!bar) return;

  const info = humanTurnInfo();
  if (!showBotHints || !info || humanSuggestion.status === "idle") {
    bar.hidden = true;
    bar.classList.remove("is-loading", "is-ready", "is-error");
    return;
  }

  const kickerEl = $("#suggestion-kicker");
  const callEl = $("#suggestion-call");
  const metaEl = $("#suggestion-meta");
  const reasonEl = $("#suggestion-reason");
  const altsEl = $("#suggestion-alts");
  const applyBtn = $("#suggestion-apply");

  bar.hidden = false;
  bar.classList.toggle("is-loading", humanSuggestion.status === "loading");
  bar.classList.toggle("is-ready", humanSuggestion.status === "ready");
  bar.classList.toggle("is-error", humanSuggestion.status === "error");

  if (humanSuggestion.status === "loading") {
    let kickerText = "Bot suggestion";
    if (info.phase === "play" && game.userIsDeclarer) {
      if (info.seat === game.dummy) {
        kickerText = `Bot suggestion · ${SEATS[info.seat]} dummy`;
      } else if (info.seat === NORTH) {
        kickerText = "Bot suggestion · North (declarer)";
      }
    }
    kickerEl.textContent = kickerText;
    callEl.textContent = "Evaluating…";
    callEl.classList.remove("is-red");
    metaEl.textContent = info.phase === "bid" ? "Checking auction" : "Analyzing play";
    reasonEl.textContent = info.phase === "bid"
      ? "Checking bidding system rules and hand strength for your call."
      : "Evaluating legal plays with the local bridge engine.";
    altsEl.hidden = true;
    altsEl.innerHTML = "";
    applyBtn.hidden = true;
    return;
  }

  if (humanSuggestion.status === "error" || !humanSuggestion.formatted) {
    kickerEl.textContent = "Bot suggestion";
    callEl.textContent = "Unavailable";
    callEl.classList.remove("is-red");
    metaEl.textContent = "";
    reasonEl.textContent = humanSuggestion.error || "Could not compute a recommendation for this turn.";
    altsEl.hidden = true;
    altsEl.innerHTML = "";
    applyBtn.hidden = true;
    return;
  }

  const f = humanSuggestion.formatted;
  kickerEl.textContent = f.phase === "play" && f.seatLabel && f.seatLabel !== "South"
    ? `Bot suggests · ${f.seatLabel}`
    : "Bot suggests";
  callEl.textContent = f.label;
  callEl.classList.toggle("is-red", Boolean(f.isRed));

  const metaParts = [f.engineTag];
  if (f.alert) metaParts.push("Alert");
  metaEl.textContent = metaParts.filter(Boolean).join(" · ");

  reasonEl.textContent = f.reason;

  if (f.alternatives?.length) {
    const altHtml = f.alternatives
      .map((alt) => `<span class="suggestion-alt${alt.isRed ? " is-red" : ""}"><strong>${escapeHTML(alt.label)}</strong>${alt.metric ? ` (${escapeHTML(alt.metric)})` : ""}</span>`)
      .join('<span class="suggestion-alt-sep" aria-hidden="true">·</span>');
    altsEl.innerHTML = `<span class="suggestion-alts-label">Also considered:</span> ${altHtml}`;
    altsEl.hidden = false;
  } else {
    altsEl.hidden = true;
    altsEl.innerHTML = "";
  }

  applyBtn.hidden = false;
  applyBtn.textContent = f.actionLabel;
  applyBtn.title = `Immediately ${f.actionLabel.toLowerCase()}`;
}

function render() {
  renderSeat(NORTH, "seat-north");
  renderSeat(EAST, "seat-east");
  renderSeat(WEST, "seat-west");
  renderCenter();
  renderTableCorners();
  renderSuggestionBar();
  renderDealCoaching();
  renderHands();
  renderAutoPlay();
  renderBiddingControls();
  renderLog();
  renderBotLog();
  renderSession();
  renderPhases();
  renderEngine();
  renderBiddingSystemControls();
  renderOpponentControls();
  renderPostmortemPanel();
  updateResultDialog();
}

function legalBidIds() {
  const ids = [bidIdForAction({ type: "pass" })];
  for (let level = 1; level <= 7; level += 1) {
    for (let denomination = 0; denomination < 5; denomination += 1) {
      if (game.canBidForSeat(level, denomination, game.currentPlayer)) {
        ids.push(bidIdForAction({ type: "bid", level, denomination }));
      }
    }
  }
  if (game.canDoubleForSeat(game.currentPlayer)) ids.push(bidIdForAction({ type: "double" }));
  if (game.canRedoubleForSeat(game.currentPlayer)) ids.push(bidIdForAction({ type: "redouble" }));
  return ids;
}

function addPlayEvent(seat, cardId, explanation = null) {
  const entry = { seat, type: "play", text: `played ${cardLabel(cardId)}` };
  if (explanation) entry.explanation = explanation;
  playEvents.push(entry);
}

function addTrickEvent() {
  if (!game.trickClosed) return;
  playEvents.push({
    seat: null,
    type: "end",
    text: `${SEATS[game.lastTrick.winner]} wins trick ${game.tricks[0] + game.tricks[1]}`,
  });
}

function isLegalBidAction(action, seat) {
  if (!action) return false;
  if (action.type === "pass") return true;
  if (action.type === "double") return game.canDoubleForSeat(seat);
  if (action.type === "redouble") return game.canRedoubleForSeat(seat);
  if (action.type === "bid") return game.canBidForSeat(action.level, action.denomination, seat);
  return false;
}

function maybeNotifyRemoteBoardOver() {
  if (!remoteUsedOnDeal || !remoteBot.isActive) return;
  if (game.phase !== "complete" && game.phase !== "passed") return;
  if (boardOverNotifiedDeal === game.dealNumber) return;
  boardOverNotifiedDeal = game.dealNumber;
  const seat = game.declarer != null && game.declarer % 2 === 1 ? game.declarer : EAST;
  remoteBot.notifyBoardOver({
    seat,
    dealer: game.dealer,
    vulnerability: game.vulnerability,
    auctionLog: game.auctionLog,
    initialHands: game.initialHands,
    dummy: game.dummy,
    trickHistory: game.trickHistory,
    trick: game.trick,
    dealNumber: game.dealNumber,
    passedOut: game.phase === "passed",
  });
}

async function drive(token) {
  if (rtcRoom.isJoiner) return;
  while (token === driveToken) {
    if (game.phase === "bidding") {
      if (rtcRoom.isHost && rtcRoom.isRemoteHumanSeat(game.currentPlayer)) {
        thinkingSeat = null;
        broadcastRtcIfHost();
        render();
        return;
      }
      if (game.currentPlayer === SOUTH && !southAutoPlay) {
        thinkingSeat = null;
        broadcastRtcIfHost();
        render();
        refreshHumanSuggestion();
        return;
      }
      thinkingSeat = game.currentPlayer;
      broadcastRtcIfHost();
      render();
      await delay(620 + Math.random() * 260);
      if (token !== driveToken) return;

      const seat = game.currentPlayer;
      const highest = game.highestBid;
      const useRemote = (seat === EAST || seat === WEST) && remoteBot.mode === "remote";
      const bidContext = {
        cards: [...game.hands[seat]],
        seat,
        dealer: game.dealer,
        vulnerability: game.vulnerability,
        dealNumber: game.dealNumber,
        auctionLog: game.auctionLog,
        legalBidIds: legalBidIds(),
        currentLevel: highest?.level || 0,
        currentDenomination: highest?.denomination ?? -1,
        doubled: game.doubled,
        currentBidder: highest?.seat ?? -1,
        partnerBid: highest ? seat % 2 === highest.seat % 2 : false,
        initialHands: game.initialHands.map((hand) => [...hand]),
      };

      let action = null;
      if (useRemote) {
        remoteUsedOnDeal = true;
        const started = performance.now();
        try {
          const remoteResult = await remoteBot.bid(bidContext);
          if (token !== driveToken || game.phase !== "bidding" || game.currentPlayer !== seat) return;
          if (!isLegalBidAction(remoteResult.action, seat)) {
            const illegalErr = new Error(
              `Remote Seat API returned illegal bid "${botBidLabel(remoteResult.action)}" for ${SEATS[seat]}.`,
            );
            illegalErr.debug = {
              ...(remoteResult.decision?.debug || {}),
              responseBody: JSON.stringify({ bid: botBidLabel(remoteResult.action) }),
            };
            throw illegalErr;
          }
          action = remoteResult.action;
          remotePausedError = null;
          recordBotDecision(remoteResult.decision);
        } catch (error) {
          if (token !== driveToken || game.phase !== "bidding" || game.currentPlayer !== seat) return;
          console.error("Remote Seat API bid failed (no auto-fallback).", error);
          remoteBot.setStatus("error", error);
          remotePausedError = {
            seat,
            phase: "bidding",
            message: error?.message || "Remote Seat API bid failed.",
          };
          recordBotDecision({
            phase: "bid",
            stage: "auction",
            seat,
            engine: "Remote API",
            model: remoteBot.engineLabel,
            selected: null,
            selectedLabel: "BID ERR",
            failed: true,
            legalCount: bidContext.legalBidIds.length,
            durationMs: error?.debug?.durationMs ?? Math.max(1, Math.round(performance.now() - started)),
            error: error?.message || "Remote Seat API bid failed.",
            debug: error?.debug || null,
          });
          thinkingSeat = null;
          render();
          return;
        }
      } else {
        action = await bot.bid(bidContext);
      }

      if (token !== driveToken || game.phase !== "bidding" || game.currentPlayer !== seat) return;
      if (!game.bid(action)) game.bid({ type: "pass" });
      thinkingSeat = null;
      if (game.phase === "passed") maybeNotifyRemoteBoardOver();
      broadcastRtcIfHost();
      render();
      continue;
    }

    if (game.phase === "playing") {
      if (game.trickClosed) {
        thinkingSeat = null;
        broadcastRtcIfHost();
        render();
        await delay(980);
        if (token !== driveToken) return;
        game.clearTrick();
        broadcastRtcIfHost();
        render();
        continue;
      }

      if (rtcRoom.isHost && hostRemoteHumanControls(game.currentPlayer)) {
        thinkingSeat = null;
        broadcastRtcIfHost();
        render();
        return;
      }

      if (localControlsSeat(game.currentPlayer) && !southAutoPlay) {
        thinkingSeat = null;
        broadcastRtcIfHost();
        render();
        refreshHumanSuggestion();
        return;
      }

      thinkingSeat = game.currentPlayer;
      broadcastRtcIfHost();
      render();
      await delay(700 + Math.random() * 330);
      if (token !== driveToken) return;

      const seat = game.currentPlayer;
      const legal = game.legalCards(seat);
      const useRemote = (seat === EAST || seat === WEST) && remoteBot.mode === "remote";
      const playContext = {
        cards: [...game.hands[seat]],
        legalCards: legal,
        seat,
        dealer: game.dealer,
        vulnerability: game.vulnerability,
        dealNumber: game.dealNumber,
        auctionLog: game.auctionLog,
        contract: { ...game.contract },
        doubled: game.doubled,
        declarer: game.declarer,
        dummy: game.dummy,
        trick: game.trick.map((play) => ({ ...play })),
        trickHistory: game.trickHistory.map((completed) => ({
          ...completed,
          cards: completed.cards.map((play) => ({ ...play })),
        })),
        initialHands: game.initialHands.map((hand) => [...hand]),
        denomination: game.contract.denomination,
        winner: currentTrickWinner(),
        activeDeal: game.preset || null,
      };

      let cardId = null;
      if (useRemote) {
        remoteUsedOnDeal = true;
        const started = performance.now();
        const isOpeningLead = game.trickHistory.length === 0 && game.trick.length === 0;
        try {
          const remoteResult = await remoteBot.play(playContext);
          if (token !== driveToken || game.phase !== "playing" || game.trickClosed || game.currentPlayer !== seat) return;
          if (!legal.includes(remoteResult.card)) {
            const illegalErr = new Error(
              `Remote Seat API returned illegal card "${cardLabel(remoteResult.card)}" for ${SEATS[seat]}.`,
            );
            illegalErr.debug = {
              ...(remoteResult.decision?.debug || {}),
              responseBody: JSON.stringify({ card: cardLabel(remoteResult.card) }),
            };
            throw illegalErr;
          }
          cardId = remoteResult.card;
          remotePausedError = null;
          recordBotDecision(remoteResult.decision);
        } catch (error) {
          if (token !== driveToken || game.phase !== "playing" || game.trickClosed || game.currentPlayer !== seat) return;
          console.error("Remote Seat API play failed (no auto-fallback).", error);
          remoteBot.setStatus("error", error);
          remotePausedError = {
            seat,
            phase: "playing",
            message: error?.message || "Remote Seat API play failed.",
          };
          recordBotDecision({
            phase: "play",
            stage: isOpeningLead ? "opening-lead" : "card-play",
            seat,
            engine: "Remote API",
            model: remoteBot.engineLabel,
            selected: null,
            selectedLabel: isOpeningLead ? "LEAD ERR" : "PLAY ERR",
            failed: true,
            legalCount: legal.length,
            durationMs: error?.debug?.durationMs ?? Math.max(1, Math.round(performance.now() - started)),
            error: error?.message || "Remote Seat API play failed.",
            debug: error?.debug || null,
          });
          thinkingSeat = null;
          render();
          return;
        }
      } else {
        cardId = await bot.play(playContext);
      }

      if (token !== driveToken || game.phase !== "playing" || game.trickClosed || game.currentPlayer !== seat) return;
      if (!legal.includes(cardId)) cardId = legal[0];
      const lastDecision = botDecisions[botDecisions.length - 1];
      const moveExplanation = lastDecision && lastDecision.phase === "play" && lastDecision.seat === seat && lastDecision.selected === cardId
        ? lastDecision.explanation || null
        : null;
      game.play(cardId, seat);
      addPlayEvent(seat, cardId, moveExplanation);
      addTrickEvent();
      thinkingSeat = null;
      if (game.phase === "complete") maybeNotifyRemoteBoardOver();
      broadcastRtcIfHost();
      render();
      continue;
    }

    thinkingSeat = null;
    maybeNotifyRemoteBoardOver();
    broadcastRtcIfHost();
    render();
    return;
  }
}

function resetDealUiState() {
  selectedLevel = 1;
  selectedDenomination = 0;
  thinkingSeat = null;
  clearHumanSuggestion();
  playEvents = [];
  latestTechniqueNote = null;
  scoredDeal = null;
  resultShownDeal = null;
  postmortemState = { dealNumber: null, status: "idle", report: null, error: null };
  remoteUsedOnDeal = false;
  boardOverNotifiedDeal = null;
  remotePausedError = null;
  booted = true;
  if ($("#result-dialog").open) $("#result-dialog").close();
  if ($("#deals-dialog")?.open) $("#deals-dialog").close();
}

let activeDealsTab = "new";
let parsedCustomDeal = null;

function setDealsDialogTab(tabName = "new") {
  const valid = ["new", "choose", "input"].includes(tabName) ? tabName : "new";
  activeDealsTab = valid;
  $$("[data-deal-tab]").forEach((btn) => {
    const isActive = btn.dataset.dealTab === valid;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  ["new", "choose", "input"].forEach((name) => {
    const panel = $(`#deals-panel-${name}`);
    if (panel) panel.hidden = name !== valid;
  });
  if (valid === "input") {
    updateCustomDealPreview();
  }
}

function renderPreviewSeatHtml(seat, cards) {
  const hcp = handHcp(cards);
  const rows = [3, 2, 1, 0]
    .map((suit) => {
      const ranks = cards
        .filter((c) => cardSuit(c) === suit)
        .sort((a, b) => cardRank(b) - cardRank(a))
        .map((c) => rankLabel(cardRank(c)))
        .join("");
      const isRed = RED_SUITS.has(suit);
      return `<div class="deal-preview-suit-row">
        <span class="deal-preview-suit-sym${isRed ? " is-red" : ""}" aria-hidden="true">${SUIT_SYMBOLS[suit]}</span>
        <span class="deal-preview-suit-cards${ranks ? "" : " is-void"}">${ranks || "—"}</span>
      </div>`;
    })
    .join("");
  return `<div class="deal-preview-seat">
    <div class="deal-preview-seat-head">
      <strong>${SEATS[seat]}</strong>
      <span>${hcp} HCP</span>
    </div>
    <div class="deal-preview-suits">${rows}</div>
  </div>`;
}

function updateCustomDealPreview({ applyMeta = false } = {}) {
  const inputEl = $("#custom-deal-input");
  const statusEl = $("#custom-deal-status");
  const previewEl = $("#custom-deal-preview");
  const playBtn = $("#custom-deal-play");
  const watchBtn = $("#custom-deal-watch");
  if (!inputEl || !statusEl || !previewEl || !playBtn || !watchBtn) return;

  const raw = inputEl.value.trim();
  if (applyMeta && raw) {
    const meta = extractPbnMetadata(raw);
    if (meta.dealer !== null && $("#custom-deal-dealer")) {
      $("#custom-deal-dealer").value = String(meta.dealer);
    }
    if (meta.vulnerability && $("#custom-deal-vul")) {
      $("#custom-deal-vul").value = meta.vulnerability;
    }
  }

  if (!raw) {
    parsedCustomDeal = null;
    statusEl.textContent = "";
    statusEl.classList.remove("is-error", "is-ok");
    previewEl.hidden = true;
    previewEl.innerHTML = "";
    playBtn.disabled = true;
    watchBtn.disabled = true;
    return;
  }

  const parsed = parseDealInput(raw, SOUTH);
  if (!parsed.ok) {
    parsedCustomDeal = null;
    statusEl.textContent = parsed.error || "Invalid deal format.";
    statusEl.classList.add("is-error");
    statusEl.classList.remove("is-ok");
    previewEl.hidden = true;
    previewEl.innerHTML = "";
    playBtn.disabled = true;
    watchBtn.disabled = true;
    return;
  }

  parsedCustomDeal = parsed;
  statusEl.classList.remove("is-error");
  statusEl.classList.add("is-ok");
  playBtn.disabled = false;
  watchBtn.disabled = false;
  previewEl.hidden = false;

  if (parsed.mode === "deal" && parsed.actualHands) {
    statusEl.textContent = "Valid 4-hand deal · 52 unique cards ready.";
    previewEl.classList.remove("is-single");
    previewEl.innerHTML = [NORTH, EAST, SOUTH, WEST]
      .map((seat) => renderPreviewSeatHtml(seat, parsed.actualHands[seat]))
      .join("");
  } else {
    statusEl.textContent = "Valid 13-card South hand · North, East, and West will be dealt randomly.";
    previewEl.classList.add("is-single");
    previewEl.innerHTML = renderPreviewSeatHtml(SOUTH, parsed.ownCards);
  }
}

function buildHandsFromCustomDeal(parsed) {
  if (parsed.mode === "deal" && parsed.actualHands) {
    return parsed.actualHands.map((hand) => sortHand([...hand]));
  }
  const southCards = sortHand([...parsed.ownCards]);
  const used = new Set(southCards);
  const remaining = shuffleDeck().filter((c) => !used.has(c));
  return [
    sortHand(remaining.slice(0, 13)),
    sortHand(remaining.slice(13, 26)),
    southCards,
    sortHand(remaining.slice(26, 39)),
  ];
}

function startCustomDealFromDialog({ watchBot = false } = {}) {
  updateCustomDealPreview();
  if (!parsedCustomDeal?.ok) return;
  const dealerVal = Number($("#custom-deal-dealer")?.value ?? NORTH);
  const dealer = Number.isInteger(dealerVal) && dealerVal >= 0 && dealerVal <= 3 ? dealerVal : NORTH;
  const vulnerability = $("#custom-deal-vul")?.value || "None";
  const hands = buildHandsFromCustomDeal(parsedCustomDeal);

  driveToken += 1;
  bot.cancel();
  remoteBot.cancel();
  southAutoPlay = Boolean(watchBot);
  game.startCustomDeal({ hands, dealer, vulnerability });
  resetDealUiState();
  broadcastRtcIfHost();
  render();
  drive(driveToken);
}

function loadCurrentTableIntoCustomDeal() {
  const inputEl = $("#custom-deal-input");
  if (!inputEl || !game.initialHands) return;
  inputEl.value = formatDealPbn(game.initialHands, NORTH);
  if ($("#custom-deal-dealer")) {
    $("#custom-deal-dealer").value = String(game.dealer ?? NORTH);
  }
  if ($("#custom-deal-vul")) {
    $("#custom-deal-vul").value = game.vulnerability || "None";
  }
  updateCustomDealPreview();
}

function newDeal({ watchBot = null, useDialogOptions = false } = {}) {
  if (rtcRoom.isJoiner) return;
  let dealer = null;
  let vulnerability = null;
  if (useDialogOptions) {
    const dealerRaw = $("#new-deal-dealer")?.value;
    const vulRaw = $("#new-deal-vul")?.value;
    if (dealerRaw && dealerRaw !== "auto") {
      const parsedDealer = Number(dealerRaw);
      if (Number.isInteger(parsedDealer) && parsedDealer >= 0 && parsedDealer <= 3) {
        dealer = parsedDealer;
      }
    }
    if (vulRaw && vulRaw !== "auto") {
      vulnerability = vulRaw;
    }
  }
  if (watchBot !== null) {
    southAutoPlay = Boolean(watchBot);
  }
  driveToken += 1;
  bot.cancel();
  remoteBot.cancel();
  game.startDeal(game.dealNumber + 1, { dealer, vulnerability });
  resetDealUiState();
  broadcastRtcIfHost();
  render();
  drive(driveToken);
}

function startSpecializedDeal(dealId, { watchBot = false } = {}) {
  if (rtcRoom.isJoiner) return;
  const spec = getSpecializedDeal(dealId);
  if (!spec) {
    newDeal();
    return;
  }
  driveToken += 1;
  bot.cancel();
  remoteBot.cancel();
  southAutoPlay = Boolean(watchBot);
  game.startPresetDeal(materializeSpecializedDeal(spec));
  resetDealUiState();
  broadcastRtcIfHost();
  render();
  drive(driveToken);
}

function openDealsDialog(initialTab = null) {
  renderSpecializedDealsDialog();
  if (typeof initialTab === "string") {
    setDealsDialogTab(initialTab);
  } else {
    setDealsDialogTab(activeDealsTab);
  }
  if ($("#result-dialog").open) $("#result-dialog").close();
  $("#deals-dialog").showModal();
}

function setSouthAutoPlay(enabled) {
  if (southAutoPlay === enabled) return;
  southAutoPlay = enabled;

  const waitingOnUserSeat =
    booted &&
    thinkingSeat === null &&
    ((game.phase === "bidding" && game.currentPlayer === SOUTH) ||
      (game.phase === "playing" && !game.trickClosed && game.userControls(game.currentPlayer)));

  const thinkingUserSeat =
    thinkingSeat !== null &&
    ((game.phase === "bidding" && thinkingSeat === SOUTH) ||
      (game.phase === "playing" && game.userControls(thinkingSeat)));

  if (enabled && waitingOnUserSeat) {
    clearHumanSuggestion();
    driveToken += 1;
    render();
    drive(driveToken);
    return;
  }

  if (!enabled && thinkingUserSeat) {
    bot.cancel();
    driveToken += 1;
    thinkingSeat = null;
    render();
    refreshHumanSuggestion();
    return;
  }

  if (enabled) clearHumanSuggestion();
  render();
  if (!enabled) refreshHumanSuggestion();
}

function userBid(action) {
  if (rtcRoom.isJoiner) {
    if (!isLocalBidTurn()) return;
    if (!rtcRoom.sendBid(action)) {
      rtcStatusKind = "error";
      rtcStatusMessage = "Not connected to host yet.";
      renderRtcUi();
      return;
    }
    clearHumanSuggestion();
    return;
  }
  if (southAutoPlay || !game.bid(action)) return;
  clearHumanSuggestion();
  thinkingSeat = null;
  broadcastRtcIfHost();
  render();
  drive(driveToken);
}

function userPlay(cardId, seat) {
  if (rtcRoom.isJoiner) {
    if (!canLocalPlaySeat(seat)) return;
    if (!rtcRoom.sendPlay(cardId, seat)) {
      rtcStatusKind = "error";
      rtcStatusMessage = "Not connected to host yet.";
      renderRtcUi();
      return;
    }
    clearHumanSuggestion();
    return;
  }
  if (southAutoPlay || !localControlsSeat(seat) || !game.play(cardId, seat)) return;
  clearHumanSuggestion();
  addPlayEvent(seat, cardId);
  addTrickEvent();
  thinkingSeat = null;
  broadcastRtcIfHost();
  render();
  drive(driveToken);
}

function bindEvents() {
  const topbarMenu = $("#topbar-menu");
  const topbarMenuToggle = $("#topbar-menu-toggle");
  const topbarMenuDropdown = $("#topbar-menu-dropdown");
  const setTopbarMenuOpen = (open, { restoreFocus = false } = {}) => {
    if (!topbarMenuToggle || !topbarMenuDropdown) return;
    topbarMenuDropdown.hidden = !open;
    topbarMenuToggle.setAttribute("aria-expanded", String(open));
    if (!open && restoreFocus) topbarMenuToggle.focus();
  };
  topbarMenuToggle?.addEventListener("click", (event) => {
    event.stopPropagation();
    const isOpen = !topbarMenuDropdown?.hidden;
    setTopbarMenuOpen(!isOpen);
  });
  topbarMenuDropdown?.addEventListener("click", (event) => {
    if (event.target.closest(".topbar-menu-item")) {
      setTopbarMenuOpen(false);
    }
  });
  document.addEventListener("click", (event) => {
    if (!topbarMenuDropdown || topbarMenuDropdown.hidden) return;
    if (topbarMenu && !topbarMenu.contains(event.target)) {
      setTopbarMenuOpen(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && topbarMenuDropdown && !topbarMenuDropdown.hidden) {
      setTopbarMenuOpen(false, { restoreFocus: true });
    }
  });

  $("#select-deal").addEventListener("click", () => openDealsDialog("new"));
  $("#technique-switch-deal").addEventListener("click", () => openDealsDialog("choose"));
  $("#technique-watch-bot").addEventListener("click", () => setSouthAutoPlay(!southAutoPlay));
  $("#result-select-deal").addEventListener("click", () => openDealsDialog());
  $$("[data-deal-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setDealsDialogTab(btn.dataset.dealTab));
  });
  $("#run-postmortem")?.addEventListener("click", runDealPostmortem);
  $("#result-postmortem")?.addEventListener("click", (event) => {
    const copyBtn = event.target.closest("#copy-postmortem-text");
    if (copyBtn) {
      copyPostmortemText(copyBtn);
      return;
    }
    const downloadBtn = event.target.closest("#download-postmortem-text");
    if (downloadBtn) {
      downloadPostmortemText(downloadBtn);
    }
  });
  $("#open-result-review")?.addEventListener("click", () => {
    if (game.phase === "complete") {
      updateResultDialog();
      if (!$("#result-dialog").open) $("#result-dialog").showModal();
    }
  });
  $("#deal-random-play")?.addEventListener("click", () => newDeal({ watchBot: false, useDialogOptions: true }));
  $("#deal-random-watch")?.addEventListener("click", () => newDeal({ watchBot: true, useDialogOptions: true }));
  $("#custom-deal-input")?.addEventListener("input", () => updateCustomDealPreview({ applyMeta: true }));
  $("#custom-deal-load-table")?.addEventListener("click", loadCurrentTableIntoCustomDeal);
  $("#custom-deal-clear")?.addEventListener("click", () => {
    const inputEl = $("#custom-deal-input");
    if (inputEl) {
      inputEl.value = "";
      inputEl.focus();
    }
    updateCustomDealPreview();
  });
  $("#custom-deal-play")?.addEventListener("click", () => startCustomDealFromDialog({ watchBot: false }));
  $("#custom-deal-watch")?.addEventListener("click", () => startCustomDealFromDialog({ watchBot: true }));
  $("#specialized-deals-list").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-deal-id]");
    if (!btn) return;
    startSpecializedDeal(btn.dataset.dealId, { watchBot: btn.dataset.watch === "true" });
  });
  $("#next-deal").addEventListener("click", () => {
    if (game.preset) {
      startSpecializedDeal(game.preset.id, { watchBot: southAutoPlay });
    } else {
      newDeal();
    }
  });
  $("#auto-play-south").addEventListener("click", () => setSouthAutoPlay(!southAutoPlay));
  $("#toggle-bot-hints")?.addEventListener("click", () => {
    showBotHints = !showBotHints;
    saveBotHints(showBotHints);
    if (!showBotHints) {
      clearHumanSuggestion();
      render();
    } else {
      render();
      refreshHumanSuggestion({ force: true });
    }
  });
  $("#suggestion-apply")?.addEventListener("click", applyHumanSuggestion);
  $("#bid-suggestion-inline")?.addEventListener("click", (event) => {
    if (event.target.closest(".bsi-apply")) applyHumanSuggestion();
  });
  $("#toggle-all-hands").addEventListener("click", () => {
    showAllHands = !showAllHands;
    saveShowAllHands(showAllHands);
    render();
  });
  $("#rules-button").addEventListener("click", () => $("#rules-dialog").showModal());
  $("#clear-bot-log").addEventListener("click", () => {
    botDecisions = [];
    renderBotLog();
  });
  $("#open-algo-config")?.addEventListener("click", () => {
    syncHybridControls();
    $("#algorithm-config-dialog")?.showModal();
  });
  $("#algo-reset-defaults")?.addEventListener("click", resetHybridDefaults);
  $$(".algo-toggle-list input").forEach((input) => input.addEventListener("change", applyHybridControls));
  $$(".algo-slider-grid input").forEach((input) => {
    input.addEventListener("input", updateHybridOutputs);
    input.addEventListener("change", applyHybridControls);
  });
  syncHybridControls();

  $("#opponent-mode-local").addEventListener("click", () => setOpponentMode("local"));
  $("#opponent-mode-remote").addEventListener("click", () => setOpponentMode("remote"));
  $("#remote-api-test").addEventListener("click", connectRemoteBot);
  $("#remote-api-retry").addEventListener("click", retryRemoteTurn);
  $("#remote-api-url").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      connectRemoteBot();
    }
  });
  $("#remote-api-url").addEventListener("input", () => {
    remoteBot.configure({ baseUrl: $("#remote-api-url").value.trim() });
    saveOpponentConfig();
    renderOpponentControls();
  });
  $("#remote-api-url").addEventListener("change", () => {
    remoteBot.configure({ baseUrl: $("#remote-api-url").value.trim() });
    saveOpponentConfig();
    renderOpponentControls();
  });
  $("#remote-matchtype").addEventListener("change", () => {
    remoteBot.configure({ matchtype: $("#remote-matchtype").value });
    saveOpponentConfig();
  });
  $("#remote-our-system").addEventListener("change", () => {
    remoteBot.configure({ ourSystem: $("#remote-our-system").value });
  });
  $("#remote-our-carding").addEventListener("change", () => {
    remoteBot.configure({ ourCarding: $("#remote-our-carding").value });
  });

  $$("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", () => $(`#${button.dataset.closeDialog}`).close());
  });
  $$("dialog").forEach((dialog) => {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        const bounds = dialog.getBoundingClientRect();
        const outside = event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom;
        if (outside) dialog.close();
      }
    });
  });

  $$(".level-picker button").forEach((button) => {
    button.addEventListener("click", () => {
      selectedLevel = Number(button.dataset.level);
      renderBiddingControls();
    });
  });
  $$(".suit-picker button").forEach((button) => {
    button.addEventListener("click", () => {
      selectedDenomination = Number(button.dataset.denomination);
      renderBiddingControls();
    });
  });

  $("#place-bid").addEventListener("click", () => userBid({ type: "bid", level: selectedLevel, denomination: selectedDenomination }));
  $("#pass-bid").addEventListener("click", () => userBid({ type: "pass" }));
  $("#double-bid").addEventListener("click", () => userBid({ type: "double" }));
  $("#redouble-bid").addEventListener("click", () => userBid({ type: "redouble" }));

  const HAND_KEY_TO_SEAT = { north: NORTH, east: EAST, south: SOUTH, west: WEST };
  function cardClick(event) {
    const button = event.target.closest("button[data-card]");
    if (!button || button.disabled) return;
    const seat = HAND_KEY_TO_SEAT[button.dataset.hand];
    if (seat === undefined) return;
    userPlay(Number(button.dataset.card), seat);
  }
  $("#south-hand").addEventListener("click", cardClick);
  $("#north-hand").addEventListener("click", cardClick);
  $("#east-hand").addEventListener("click", cardClick);
  $("#west-hand").addEventListener("click", cardClick);

  // WebRTC Multiplayer lobby bindings
  $("#open-rtc-room")?.addEventListener("click", () => {
    renderRtcUi();
    setRtcTab(rtcRoom.isJoiner ? "join" : rtcRoom.isHost ? "host" : rtcActiveTab);
    $("#rtc-dialog")?.showModal();
  });
  $$("[data-rtc-tab]").forEach((btn) => {
    btn.addEventListener("click", () => setRtcTab(btn.dataset.rtcTab));
  });
  $("#rtc-host-start")?.addEventListener("click", async () => {
    const name = $("#rtc-host-name")?.value || "Host";
    const openWatchers = Boolean($("#rtc-open-watchers")?.checked);
    try {
      await rtcRoom.hostRoom({ name, openTableForWatchers: openWatchers });
      renderRtcUi();
      render();
    } catch {
      renderRtcUi();
    }
  });
  $("#rtc-open-watchers")?.addEventListener("change", (event) => {
    rtcRoom.setOpenTableForWatchers(Boolean(event.target.checked));
  });
  $("#rtc-copy-code")?.addEventListener("click", async () => {
    if (!rtcRoom.code) return;
    try {
      await navigator.clipboard.writeText(rtcRoom.code);
      const btn = $("#rtc-copy-code");
      if (btn) {
        btn.textContent = "Copied";
        setTimeout(() => {
          btn.textContent = "Copy code";
        }, 1600);
      }
    } catch {
      rtcStatusMessage = `Share code: ${rtcRoom.code}`;
      renderRtcUi();
    }
  });
  $("#rtc-host-close")?.addEventListener("click", async () => {
    await rtcRoom.leave();
    renderRtcUi();
    render();
    if (booted && (game.phase === "bidding" || game.phase === "playing")) {
      driveToken += 1;
      drive(driveToken);
    }
  });
  $$("[data-rtc-role]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const role = normalizeRole(btn.dataset.rtcRole);
      rtcSelectedJoinRole = role;
      if (rtcRoom.isJoiner) {
        rtcRoom.requestRole(role);
      }
      renderRtcUi();
    });
  });
  $("#rtc-join-code")?.addEventListener("input", (event) => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z2-9]/g, "").slice(0, 6);
  });
  $("#rtc-join-start")?.addEventListener("click", async () => {
    const name = $("#rtc-join-name")?.value || "Guest";
    const code = $("#rtc-join-code")?.value || "";
    try {
      driveToken += 1;
      bot.cancel();
      remoteBot.cancel();
      await rtcRoom.joinRoom({ code, name, preferredRole: rtcSelectedJoinRole });
      renderRtcUi();
    } catch {
      renderRtcUi();
      // Resume solo play if join failed before connecting
      if (!rtcRoom.isActive && booted && (game.phase === "bidding" || game.phase === "playing")) {
        drive(driveToken);
      }
    }
  });
  $("#rtc-join-leave")?.addEventListener("click", async () => {
    await rtcRoom.leave();
    rtcHiddenSeats.clear();
    renderRtcUi();
    game.dealNumber = 0;
    newDeal();
  });

  initOddsCalculator({
    bot,
    getCurrentTableSnapshot: () => ({
      ownSeat: SOUTH,
      dealer: game.dealer,
      vulnerability: game.vulnerability,
      ownCards: game.initialHands?.[SOUTH] || game.hands?.[SOUTH] || [],
      actualHands: game.initialHands || null,
      auctionLog: game.auctionLog || [],
      contract: game.contract,
      declarer: game.declarer,
    }),
  });

  initSuitCTool({
    getHybrid: () => bot.hybrid,
    getTableState: () => ({
      phase: game.phase,
      hands: game.hands || game.initialHands || null,
      trick: game.trick || [],
      trickClosed: Boolean(game.trickClosed),
      trickHistory: game.trickHistory || [],
      contract: game.contract || null,
      highestBid: game.highestBid || null,
      currentPlayer: game.currentPlayer,
    }),
  });

  const tdslEditor = initTdslEditor({
    bot,
    getLiveAuctionLog: () => game.auctionLog || [],
    onApplied: () => {
      renderBiddingSystemControls();
      renderEngine();
      if (booted) refreshHumanSuggestion({ force: true });
    },
    openModal: (el) => el.showModal(),
    closeModal: (el) => el.close(),
  });
  $("#open-tdsl-editor")?.addEventListener("click", () => {
    tdslEditor.open();
  });
  $("#bidding-system-select")?.addEventListener("change", (event) => {
    setBiddingSystem(event.target.value);
  });
}

async function boot() {
  game.random = secureRandom;
  bot.setBiddingSystem(loadSavedBiddingSystem());
  const saved = loadSavedOpponentConfig();
  const savedUrl = typeof saved.baseUrl === "string" ? saved.baseUrl.trim() : "";
  const isDocsUrl = /^https?:\/\/brill\.aalborgdata\.dk(\/seat-api\.html?)?\/?$/i.test(savedUrl);
  remoteBot.configure({
    mode: saved.mode === "remote" ? "remote" : "local",
    baseUrl: savedUrl && !isDocsUrl ? savedUrl : DEFAULT_SEAT_API_URL,
    matchtype: saved.matchtype === "MP" ? "MP" : "IMP",
  });

  // Bind UI controls immediately before any async network/WASM calls
  bindEvents();
  render();

  remoteBot
    .loadServerConfig()
    .then(() => {
      if (!remoteBot.baseUrl && remoteBot.serverConfig.defaultUrl) {
        remoteBot.configure({ baseUrl: remoteBot.serverConfig.defaultUrl });
      }
      renderOpponentControls();
      if (remoteBot.isActive) {
        remoteBot.probe().catch(() => {});
      }
    })
    .catch(() => {});

  try {
    await bot.init();
  } catch (error) {
    console.warn("Bot initialization error; continuing with fallback.", error);
  }
  renderEngine();
  game.dealNumber = 0;
  newDeal();
}

window.__bridgeRoom = { game, bot, remoteBot, sessionScore, getSuggestion: () => humanSuggestion };
boot();
