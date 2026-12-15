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
} from "./game.js";
import { BridgeBot } from "./bot.js";
import { DEFAULT_SEAT_API_URL, RemoteSeatBot, validateSeatApiBaseUrl } from "./seat-api.js";
import { actionForBidId, bidIdForAction } from "./ben_features.js";
import { auditAuctionExplanations } from "./explanation-audit.js";
import { estimateSeatFromAuction } from "./bid-estimation.js";
import {
  SPECIALIZED_DEALS,
  getSpecializedDeal,
  materializeSpecializedDeal,
} from "./specialized-deals.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const OPPONENT_STORAGE_KEY = "bridgeRoom.opponentConfig.v1";
const BIDDING_SYSTEM_STORAGE_KEY = "bridgeRoom.biddingSystem.v1";
const SHOW_ALL_HANDS_STORAGE_KEY = "bridgeRoom.showAllHands.v1";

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
    if (raw === "ben_hybrid" || raw === "brill_jps_diff") return raw;
  } catch {
    // Ignore storage errors
  }
  return "brill_jps_diff";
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

function miniHandHTML(count, estimation = null) {
  if (!estimation || !estimation.hasEstimate) {
    const backs = Array.from({ length: Math.min(count, 6) }, () => '<span class="mini-card" aria-hidden="true"></span>').join("");
    return `<div class="hidden-hand"><div class="mini-hand">${backs}</div><span class="hidden-hand-count">${count} hidden</span></div>`;
  }

  const backs = Array.from({ length: Math.min(count, 4) }, () => '<span class="mini-card" aria-hidden="true"></span>').join("");
  const primaryText = estimation.hcpLabel || estimation.bidTrail || `${count} hidden`;
  const usedTrailAsPrimary = !estimation.hcpLabel && Boolean(estimation.bidTrail);
  const secondaryText = estimation.shapeLabel
    || (!usedTrailAsPrimary && estimation.bidTrail === "Passed" ? "Passed" : "");

  const suitsHtml = estimation.hasSuitBounds
    ? `<div class="bid-est-suits" aria-label="Estimated suit lengths">${estimation.suits.map((s) => {
        const cls = `bid-est-suit ${s.isRed ? "is-red" : "is-black"}${s.constrained ? " is-known" : ""}`;
        return `<span class="${cls}"><span class="bid-est-glyph" aria-hidden="true">${s.symbol}</span><span class="bid-est-len">${escapeHTML(s.text)}</span></span>`;
      }).join("")}</div>`
    : "";

  let footText = "";
  if (estimation.note) {
    if (!usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed") {
      footText = `${estimation.bidTrail} · ${estimation.note}`;
    } else {
      footText = estimation.note;
    }
  } else if (!usedTrailAsPrimary && estimation.bidTrail && estimation.bidTrail !== "Passed") {
    footText = `Bid ${estimation.bidTrail}`;
  } else if (!estimation.hasBounds && count > 0) {
    footText = `${count} hidden`;
  }

  const titleAttr = estimation.tooltip ? ` title="${escapeHTML(estimation.tooltip)}"` : "";
  const footHtml = footText
    ? `<div class="bid-est-foot"${titleAttr}>${escapeHTML(footText)}</div>`
    : "";

  return `<div class="hidden-hand has-estimate"${titleAttr}><div class="bid-est-head"><div class="mini-hand is-compact" aria-hidden="true">${backs}</div><div class="bid-est-summary"><span class="bid-est-hcp">${escapeHTML(primaryText)}</span>${secondaryText ? `<span class="bid-est-sep" aria-hidden="true">·</span><span class="bid-est-shape">${escapeHTML(secondaryText)}</span>` : ""}</div></div>${suitsHtml}${footHtml}</div>`;
}

function isSeatVisible(seat) {
  if (seat === SOUTH) return true;
  if (showAllHands) return true;
  if (game.phase === "complete" || game.phase === "passed") return true;
  if (game.phase === "playing" && seat === game.dummy) {
    return game.trickHistory.length > 0 || game.trick.length > 0 || game.userIsDeclarer;
  }
  return false;
}

function suitHandHTML(seat, { interactive = false, isTurn = false, legalSet = new Set() } = {}) {
  const initialCards = game.initialHands?.[seat] || game.hands[seat] || [];
  const remainingSet = new Set(game.hands[seat] || []);
  const inTrickSet = new Set((game.trick || []).filter((play) => play.seat === seat).map((play) => play.card));
  const handKey = seat === NORTH ? "north" : "south";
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
            const cls = [
              "suit-card",
              "is-interactive",
              playable ? "is-playable" : "",
              illegal ? "is-illegal" : "",
            ].filter(Boolean).join(" ");
            const label = playable ? `Play ${cardLabel(cardId)}` : cardLabel(cardId);
            return `<button type="button" class="${cls}" data-card="${cardId}" data-hand="${handKey}" aria-label="${label}" ${playable ? "" : "disabled"}>${rank}</button>`;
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
  const remoteTag = isOpponent && remoteBot.mode === "remote" ? ` · ${remoteBot.capabilities?.engine || "Remote"}` : "";
  let roleText = seat === SOUTH
    ? (southAutoPlay ? "You · Auto" : "You")
    : seat === NORTH
      ? "Partner"
      : `Opponent${remoteTag}`;
  if (game.phase === "playing" || game.phase === "complete") {
    if (seat === game.declarer) {
      roleText = seat === SOUTH ? (southAutoPlay ? "Declarer · Auto" : "Declarer · You") : `Declarer${remoteTag}`;
    } else if (seat === game.dummy) {
      roleText = seat === NORTH && game.userIsDeclarer
        ? (southAutoPlay ? "Dummy · Auto" : "Dummy · your control")
        : seat === SOUTH
          ? "Dummy · You"
          : `Dummy${remoteTag}`;
    }
  }
  role.textContent = roleText;

  const visible = isSeatVisible(seat);
  const seatKey = SEATS[seat].toLowerCase();
  const metaEl = $(`#${seatKey}-meta`);
  const handEl = $(`#${seatKey}-hand`);
  const initialCards = game.initialHands?.[seat] || game.hands[seat] || [];
  const remainingCount = game.hands[seat].length;

  let estimation = null;
  if (!visible) {
    const visibleHcpBySeat = [null, null, null, null];
    for (let s = 0; s < 4; s += 1) {
      if (isSeatVisible(s)) {
        const cards = game.initialHands?.[s] || game.hands[s] || [];
        if (cards.length) visibleHcpBySeat[s] = bot.metrics(cards).hcp;
      }
    }
    estimation = estimateSeatFromAuction(seat, game.auctionLog, { visibleHcpBySeat });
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
      metaEl.title = "Estimated from bidding";
    } else {
      metaEl.textContent = `${remainingCount} cards`;
      metaEl.title = "";
    }
  }

  const interactive =
    seat === SOUTH ||
    (seat === NORTH && game.phase === "playing" && game.userIsDeclarer && game.dummy === NORTH);
  const isTurn =
    interactive &&
    game.phase === "playing" &&
    !game.trickClosed &&
    game.currentPlayer === seat &&
    !southAutoPlay;
  const legalSet = isTurn ? new Set(game.legalCards(seat)) : new Set();

  element.classList.toggle("is-interactive-turn", isTurn);
  handEl.classList.toggle("is-hidden-hand", !visible);
  handEl.innerHTML = visible
    ? suitHandHTML(seat, { interactive, isTurn, legalSet })
    : miniHandHTML(remainingCount, estimation);
  const estAria = estimation?.hasEstimate
    ? `, estimated ${[
        estimation.hcpLabel,
        estimation.shapeLabel,
        ...estimation.suits.filter((s) => s.constrained).map((s) => `${s.symbol}${s.text}`),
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
    plaqueMain.textContent = game.highestBid ? formatContract(game.highestBid, game.doubled) : "Opening lead";
    plaqueSub.textContent = game.currentPlayer === SOUTH
      ? southAutoPlay ? "South bids automatically" : "Your bid"
      : `${SEATS[game.currentPlayer]} to bid`;
  } else if (game.phase === "playing") {
    plaqueEyebrow.textContent = `${DENOMINATIONS[game.contract.denomination]} contract`;
    plaqueMain.textContent = formatContract(game.contract, game.doubled);
    plaqueSub.textContent = game.trickClosed
      ? `${SEATS[game.lastTrick.winner]} wins the trick`
      : southAutoPlay && game.userControls(game.currentPlayer)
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
    banner.textContent = game.currentPlayer === SOUTH
      ? southAutoPlay ? "South bids automatically" : "Your bid"
      : `${SEATS[game.currentPlayer]} to bid`;
  } else if (game.phase === "playing" && game.trickClosed) {
    banner.textContent = `${SEATS[game.lastTrick.winner]} wins trick ${game.tricks[0] + game.tricks[1]}`;
  } else if (game.phase === "playing") {
    if (game.currentPlayer === SOUTH) {
      banner.textContent = southAutoPlay
        ? "South plays automatically"
        : game.trick.length === 0 ? "Your lead" : `Your turn${game.trick.length ? ` · ${DENOMINATIONS[cardSuit(game.trick[0].card)]} led` : ""}`;
    } else if (game.userControls(game.currentPlayer)) {
      banner.textContent = southAutoPlay ? "North dummy · auto-play" : "North dummy · your move";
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
  const southFull = game.initialHands?.[SOUTH] || game.hands[SOUTH] || [];
  const metrics = bot.metrics(southFull);
  $("#hcp-value").textContent = metrics.hcp;
  $("#shape-value").textContent = handDescription(southFull);

  renderSeat(SOUTH, "seat-south");

  const legal = new Set(game.legalCards(SOUTH));
  const hint = $("#hand-hint");
  if (!booted) {
    hint.textContent = "Your cards will appear when the deal is ready.";
  } else if (remotePausedError) {
    hint.textContent = `Paused on ${SEATS[remotePausedError.seat]}: remote Seat API failed. Check the Bot thinking log, then click Retry remote move or switch to Our bot (Local).`;
  } else if (game.phase === "bidding") {
    hint.textContent = game.currentPlayer === SOUTH
      ? southAutoPlay ? "South is bidding automatically. Turn off auto-play to take over." : "Choose your bid in the contract panel."
      : "Evaluate the hands while the bots complete the auction.";
  } else if (game.phase === "playing" && game.trickClosed) {
    hint.textContent = `${SEATS[game.lastTrick.winner]} won the trick.`;
  } else if (game.phase === "playing" && game.currentPlayer === SOUTH) {
    if (southAutoPlay) {
      hint.textContent = "South is playing automatically. Turn off auto-play to take over.";
      return;
    }
    const leadSuit = game.trick.length ? cardSuit(game.trick[0].card) : null;
    hint.textContent = leadSuit !== null && legal.size < game.hands[SOUTH].length
      ? `Follow ${DENOMINATIONS[leadSuit].toLowerCase()} — select a highlighted card in South's hand.`
      : "Select any highlighted card in South's hand to play.";
  } else if (game.phase === "playing" && game.userControls(game.currentPlayer)) {
    hint.textContent = southAutoPlay
      ? "North dummy is playing automatically. Turn off auto-play to take over."
      : "You are playing North's dummy hand. Select a highlighted card in North's hand.";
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
  button.disabled = false;
  button.textContent = southAutoPlay ? "Stop auto-play" : "Auto play South";
  button.title = southAutoPlay
    ? "Return South (and North dummy when declaring) to manual control"
    : "Let your local bot bid and play South (and North dummy when declaring) automatically";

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

  $$(".level-picker button").forEach((button) => {
    const selected = Number(button.dataset.level) === selectedLevel;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.disabled = !bidding || game.currentPlayer !== SOUTH || southAutoPlay;
  });
  $$(".suit-picker button").forEach((button) => {
    const selected = Number(button.dataset.denomination) === selectedDenomination;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
    button.disabled = !bidding || game.currentPlayer !== SOUTH || southAutoPlay;
  });

  $("#place-bid").disabled = southAutoPlay || !game.canBid(selectedLevel, selectedDenomination);
  $("#pass-bid").disabled = !(bidding && game.currentPlayer === SOUTH && !southAutoPlay);
  $("#double-bid").disabled = southAutoPlay || !game.canDouble();
  $("#redouble-bid").disabled = southAutoPlay || !game.canRedouble();

  const note = $("#control-note");
  if (remotePausedError && game.phase === "bidding") {
    note.textContent = `Paused on ${SEATS[remotePausedError.seat]} because the remote Seat API failed. Inspect the Bot thinking log and click Retry remote move.`;
  } else if (game.currentPlayer === SOUTH) {
    note.textContent = southAutoPlay
      ? "South is bidding automatically. Turn off auto-play to take over."
      : "Your turn. Choose a higher bid, pass, or use a legal double.";
  } else if (game.currentPlayer !== null) {
    note.textContent = `${SEATS[game.currentPlayer]} is deciding. Bots bid automatically.`;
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
    $("#play-control-note").textContent = southAutoPlay
      ? game.userIsDeclarer
        ? "Auto-play is active for South and the North dummy."
        : "Auto-play is active for all four seats."
      : game.userIsDeclarer
        ? "Your side declared. You control South and the North dummy."
        : "The opponents declared. Play South; North and both opponents are automated.";
  }
}

function knownAuditSeats() {
  if (game.phase === "complete" || game.phase === "passed") {
    return [NORTH, EAST, SOUTH, WEST];
  }
  const seats = [SOUTH];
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
      const systemName = bot.biddingSystem === "ben_hybrid" ? "BEN Hybrid" : "Brill JPS Diff";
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

function renderHybridStatus(detail = bot.hybridDetail) {
  const badge = $("#hybrid-status");
  const statusText = $("#hybrid-detail");
  if (!badge || !statusText) return;
  const labels = {
    idle: "Off",
    loading: "Loading",
    ready: "Online",
    pimc: "PIMC only",
    error: "Fallback",
  };
  badge.textContent = labels[bot.hybridStatus] || "Loading";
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
  $$(".research-grid input").forEach((input) => { input.disabled = !options.enabled; });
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
}

function renderBiddingSystemControls() {
  const tdslBtn = $("#bidding-system-tdsl");
  const benBtn = $("#bidding-system-ben");
  const badge = $("#bidding-system-badge");
  const detail = $("#bidding-system-detail");
  if (!tdslBtn || !benBtn || !badge || !detail) return;

  const isTdsl = bot.biddingSystem === "brill_jps_diff";
  tdslBtn.classList.toggle("is-selected", isTdsl);
  tdslBtn.setAttribute("aria-pressed", String(isTdsl));
  benBtn.classList.toggle("is-selected", !isTdsl);
  benBtn.setAttribute("aria-pressed", String(!isTdsl));

  badge.classList.remove("is-tdsl-ok", "is-remote-err");
  if (!isTdsl) {
    badge.textContent = "BEN / Hybrid";
    detail.textContent = "Local bot bids with BEN neural candidates + Hybrid search.";
    return;
  }

  if (bot.tdslStatus === "ready") {
    const rules = bot.tdslDetail?.ruleCount ?? bot.tdsl.tree?.ruleCount ?? 0;
    const nodes = bot.tdslDetail?.nodeCount ?? bot.tdsl.tree?.nodeCount ?? 0;
    badge.textContent = "TDSL ready";
    badge.classList.add("is-tdsl-ok");
    detail.innerHTML = `Active: <strong>brill_jps_diff.tdsl</strong> (${rules} rules · ${nodes} nodes from <a href="https://github.com/ed2k/bid/blob/main/system/brill_jps_diff.tdsl" target="_blank" rel="noopener noreferrer">ed2k/bid</a>). Uncovered sequences fall through to BEN / Hybrid.`;
  } else if (bot.tdslStatus === "error") {
    badge.textContent = "TDSL error";
    badge.classList.add("is-remote-err");
    detail.textContent = `Could not load brill_jps_diff.tdsl (${bot.tdslDetail?.error?.message || "unknown error"}). Falling through to BEN / Hybrid.`;
  } else {
    badge.textContent = "Loading";
    detail.innerHTML = `Loading <strong>brill_jps_diff.tdsl</strong> from <a href="https://github.com/ed2k/bid/blob/main/system/brill_jps_diff.tdsl" target="_blank" rel="noopener noreferrer">ed2k/bid</a>…`;
  }
}

function setBiddingSystem(system) {
  bot.setBiddingSystem(system);
  saveBiddingSystem(bot.biddingSystem);
  renderBiddingSystemControls();
  renderEngine();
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
  const systemsGrid = $("#remote-systems-grid");
  const hasOurSys = populateSystemSelect($("#remote-our-system"), $("#remote-our-system-wrap"), cap.playsSystems, remoteBot.ourSystem);
  const hasTheirSys = populateSystemSelect($("#remote-their-system"), $("#remote-their-system-wrap"), cap.readsSystems, remoteBot.theirSystem);
  const hasOurCard = populateSystemSelect($("#remote-our-carding"), $("#remote-our-carding-wrap"), cap.cardings, remoteBot.ourCarding);
  const hasTheirCard = populateSystemSelect($("#remote-their-carding"), $("#remote-their-carding-wrap"), cap.cardings, remoteBot.theirCarding);
  if (systemsGrid) {
    systemsGrid.hidden = !(hasOurSys || hasTheirSys || hasOurCard || hasTheirCard);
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
    const check = validateSeatApiBaseUrl(remoteBot.baseUrl);
    const via = check.ok && remoteBot.shouldUseProxy(check.parsed) ? "via server proxy" : "direct CORS";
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
        <span>52-ply DDS Postmortem</span>
      </div>
      <p class="result-postmortem-status">Solving double-dummy Par and checking every played card…</p>
    `;
    return;
  }

  if (status === "error") {
    container.hidden = false;
    container.innerHTML = `
      <div class="result-postmortem-head">
        <span>52-ply DDS Postmortem</span>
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
    if (tag === "PAR_CONTRACT" || tag === "GOOD_SACRIFICE" || tag === "SOLID_CONTRACT" || tag === "PAR_PASSED_OUT") {
      return "pm-tag";
    }
    if (tag === "MISSED_SLAM" || tag === "MISSED_GAME" || tag === "OVERBID" || tag === "PASSED_OUT_GAME") {
      return "pm-tag is-bad";
    }
    return "pm-tag is-warn";
  };
  const tagLabel = (tag) => tag.replace(/_/g, " ");
  const fmtImp = (v) => (v > 0 ? `+${v}` : `${v}`);

  const tagsHtml = (report.bidding?.tags || [])
    .map((t) => `<span class="${tagClass(t)}">${escapeHTML(tagLabel(t))}</span>`)
    .join("");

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
      <div><span>Par</span><strong>${escapeHTML(report.par?.label || "—")}</strong></div>
      <div><span>DD vs Actual</span><strong>${report.play?.ddTricks ?? "—"} DD / ${report.play?.actualTricks ?? "—"} made</strong></div>
      <div><span>Bid / Play IMP</span><strong>${escapeHTML(fmtImp(report.bidding?.biddingImpVsParDeclarer ?? 0))} / ${escapeHTML(fmtImp(report.play?.playImpDiffDeclarer ?? 0))}</strong></div>
    </div>
    ${mistakesHtml}
  `;
}

async function runDealPostmortem() {
  if (game.phase !== "complete") return;
  const dealNum = game.dealNumber;
  postmortemState = { dealNumber: dealNum, status: "loading", report: null, error: null };
  renderPostmortemPanel();

  try {
    const board = {
      hands: game.initialHands.map((hand) => [...hand]),
      vulnerability: game.vulnerability || "None",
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

function render() {
  renderSeat(NORTH, "seat-north");
  renderSeat(EAST, "seat-east");
  renderSeat(WEST, "seat-west");
  renderCenter();
  renderTableCorners();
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
  while (token === driveToken) {
    if (game.phase === "bidding") {
      if (game.currentPlayer === SOUTH && !southAutoPlay) {
        thinkingSeat = null;
        render();
        return;
      }
      thinkingSeat = game.currentPlayer;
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
      render();
      continue;
    }

    if (game.phase === "playing") {
      if (game.trickClosed) {
        thinkingSeat = null;
        render();
        await delay(980);
        if (token !== driveToken) return;
        game.clearTrick();
        render();
        continue;
      }

      if (game.userControls(game.currentPlayer) && !southAutoPlay) {
        thinkingSeat = null;
        render();
        return;
      }

      thinkingSeat = game.currentPlayer;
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
      render();
      continue;
    }

    thinkingSeat = null;
    maybeNotifyRemoteBoardOver();
    render();
    return;
  }
}

function resetDealUiState() {
  selectedLevel = 1;
  selectedDenomination = 0;
  thinkingSeat = null;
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

function newDeal() {
  driveToken += 1;
  bot.cancel();
  remoteBot.cancel();
  game.startDeal();
  resetDealUiState();
  render();
  drive(driveToken);
}

function startSpecializedDeal(dealId, { watchBot = false } = {}) {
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
  render();
  drive(driveToken);
}

function openDealsDialog() {
  renderSpecializedDealsDialog();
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
    return;
  }

  render();
}

function userBid(action) {
  if (southAutoPlay || !game.bid(action)) return;
  thinkingSeat = null;
  render();
  drive(driveToken);
}

function userPlay(cardId, seat) {
  if (southAutoPlay || !game.play(cardId, seat)) return;
  addPlayEvent(seat, cardId);
  addTrickEvent();
  thinkingSeat = null;
  render();
  drive(driveToken);
}

function bindEvents() {
  $("#new-deal").addEventListener("click", newDeal);
  $("#select-deal").addEventListener("click", openDealsDialog);
  $("#technique-switch-deal").addEventListener("click", openDealsDialog);
  $("#technique-watch-bot").addEventListener("click", () => setSouthAutoPlay(!southAutoPlay));
  $("#result-select-deal").addEventListener("click", openDealsDialog);
  $("#run-postmortem")?.addEventListener("click", runDealPostmortem);
  $("#open-result-review")?.addEventListener("click", () => {
    if (game.phase === "complete") {
      updateResultDialog();
      if (!$("#result-dialog").open) $("#result-dialog").showModal();
    }
  });
  $("#deal-random-play").addEventListener("click", newDeal);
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
  $$(".research-toggles input").forEach((input) => input.addEventListener("change", applyHybridControls));
  $$(".research-grid input").forEach((input) => {
    input.addEventListener("input", updateHybridOutputs);
    input.addEventListener("change", applyHybridControls);
  });
  syncHybridControls();

  $("#opponent-mode-local").addEventListener("click", () => setOpponentMode("local"));
  $("#opponent-mode-remote").addEventListener("click", () => setOpponentMode("remote"));
  $("#bidding-system-tdsl").addEventListener("click", () => setBiddingSystem("brill_jps_diff"));
  $("#bidding-system-ben").addEventListener("click", () => setBiddingSystem("ben_hybrid"));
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
  $("#remote-their-system").addEventListener("change", () => {
    remoteBot.configure({ theirSystem: $("#remote-their-system").value });
  });
  $("#remote-our-carding").addEventListener("change", () => {
    remoteBot.configure({ ourCarding: $("#remote-our-carding").value });
  });
  $("#remote-their-carding").addEventListener("change", () => {
    remoteBot.configure({ theirCarding: $("#remote-their-carding").value });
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

  function cardClick(event) {
    const button = event.target.closest("button[data-card]");
    if (!button || button.disabled) return;
    const seat = button.dataset.hand === "north" ? NORTH : SOUTH;
    userPlay(Number(button.dataset.card), seat);
  }
  $("#south-hand").addEventListener("click", cardClick);
  $("#north-hand").addEventListener("click", cardClick);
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

window.__bridgeRoom = { game, bot, remoteBot, sessionScore };
boot();
