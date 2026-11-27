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
  rankLabel,
} from "./game.js";
import { BridgeBot } from "./bot.js";
import { actionForBidId, bidIdForAction } from "./ben_features.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const game = new BridgeGame();
const bot = new BridgeBot({
  onStatus: (_status, detail) => {
    renderEngine();
    renderHybridStatus(detail);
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
let southAutoPlay = false;
let scoredDeal = null;
let resultShownDeal = null;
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

function miniHandHTML(count) {
  return Array.from({ length: Math.min(count, 6) }, () => '<span class="mini-card" aria-hidden="true"></span>').join("");
}

function renderSeat(seat, id) {
  const element = $(`#${id}`);
  const role = element.querySelector(".seat-role");
  const isActive = game.currentPlayer === seat || thinkingSeat === seat;
  element.classList.toggle("is-active", isActive);
  element.setAttribute("aria-current", isActive ? "true" : "false");

  let roleText = seat === NORTH ? "Partner" : "Opponent";
  if (game.phase === "playing" || game.phase === "complete") {
    if (seat === game.declarer) roleText = "Declarer";
    if (seat === game.dummy) roleText = seat === NORTH && game.userIsDeclarer ? "Dummy · your control" : "Dummy";
  }
  role.textContent = roleText;
  $(`#${SEATS[seat].toLowerCase()}-hand`).innerHTML = miniHandHTML(game.hands[seat].length);
  $(`#${SEATS[seat].toLowerCase()}-hand`).setAttribute("aria-label", `${SEATS[seat]} has ${game.hands[seat].length} cards`);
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
      : southAutoPlay && game.currentPlayer === SOUTH
        ? "South plays automatically"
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

  banner.classList.remove("is-thinking");
  if (!booted) {
    banner.textContent = "Loading bridge engine…";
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
      banner.textContent = "North dummy · your move";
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
  const metrics = bot.metrics(game.hands[SOUTH]);
  $("#hcp-value").textContent = metrics.hcp;
  $("#shape-value").textContent = handDescription(game.hands[SOUTH]);

  const legal = new Set(game.legalCards(SOUTH));
  const southActive = game.phase === "playing" && !game.trickClosed && game.currentPlayer === SOUTH && !southAutoPlay;
  $("#player-hand").innerHTML = game.hands[SOUTH].map((card) => {
    const playable = southActive && legal.has(card);
    const illegal = southActive && !playable;
    return cardHTML(card, { button: true, hand: "south", playable, illegal });
  }).join("");

  const showDummy = game.phase === "playing" && game.userIsDeclarer && game.dummy === NORTH;
  $("#dummy-zone").hidden = !showDummy;
  if (showDummy) {
    const northLegal = new Set(game.legalCards(NORTH));
    const northActive = !game.trickClosed && game.currentPlayer === NORTH;
    $("#dummy-hand").innerHTML = game.hands[NORTH].map((card) => {
      const playable = northActive && northLegal.has(card);
      const illegal = northActive && !playable;
      return cardHTML(card, { button: true, hand: "north", playable, illegal });
    }).join("");
  } else {
    $("#dummy-hand").innerHTML = "";
  }

  const hint = $("#hand-hint");
  if (!booted) {
    hint.textContent = "Your cards will appear when the deal is ready.";
  } else if (game.phase === "bidding") {
    hint.textContent = game.currentPlayer === SOUTH
      ? southAutoPlay ? "South is bidding automatically. Turn off auto-play to take over." : "Choose your bid in the contract panel."
      : "Evaluate your hand while the bots complete the auction.";
  } else if (game.phase === "playing" && game.trickClosed) {
    hint.textContent = `${SEATS[game.lastTrick.winner]} won the trick.`;
  } else if (game.phase === "playing" && game.currentPlayer === SOUTH) {
    if (southAutoPlay) {
      hint.textContent = "South is playing automatically. Turn off auto-play to take over.";
      return;
    }
    const leadSuit = game.trick.length ? cardSuit(game.trick[0].card) : null;
    hint.textContent = leadSuit !== null && legal.size < game.hands[SOUTH].length
      ? `Follow ${DENOMINATIONS[leadSuit].toLowerCase()} — select a highlighted card.`
      : "Select any highlighted card to play.";
  } else if (game.phase === "playing" && game.userControls(game.currentPlayer)) {
    hint.textContent = "You are playing North's dummy hand. Select a highlighted card above.";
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
  button.disabled = !booted;
  button.textContent = southAutoPlay ? "Stop South auto-play" : "Auto play South";
  button.title = southAutoPlay
    ? "Return South to manual control; the North dummy stays manual"
    : "Let BEN bid and play South automatically; the North dummy stays manual";
  $(".south-marker span").textContent = southAutoPlay ? "Auto" : "You";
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
  if (game.currentPlayer === SOUTH) {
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
        ? "South plays automatically. You still control the North dummy."
        : "South plays automatically; North and both opponents are automated."
      : game.userIsDeclarer
        ? "Your side declared. You control South and the North dummy."
        : "The opponents declared. Play South; North and both opponents are automated.";
  }
}

function renderLog() {
  const events = [...game.auctionLog, ...playEvents].slice(-18);
  $("#event-log").innerHTML = events.length
    ? events.map((event) => {
        const seat = event.seat === null ? "—" : SEATS[event.seat][0];
        return `<li data-type="${event.type}"><span class="log-seat">${seat}</span><span class="log-text">${event.text}</span></li>`;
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
  return decision.phase === "bid" ? candidate.id : candidate.card;
}

function botCandidateLabel(decision, candidate) {
  if (decision.phase === "bid") return botBidLabel(actionForBidId(candidate.id));
  return cardLabel(candidate.card);
}

function botSelectedLabel(decision) {
  return decision.phase === "bid" ? botBidLabel(decision.selected) : cardLabel(decision.selected);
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
  botDecisions.push({ ...decision, deal: game.dealNumber });
  if (botDecisions.length > 80) botDecisions.shift();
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
    const seat = SEATS[decision.seat]?.[0] ?? "—";
    const stage = decision.stage === "opening-lead"
      ? "Opening lead"
      : decision.phase === "bid" ? "Auction" : "Card play";
    const model = decision.auxiliaryModel
      ? `${decision.model} + ${decision.auxiliaryModel}`
      : decision.model;
    const candidates = decision.candidates?.length
      ? `<div class="bot-candidates"><span class="bot-candidates-label">Top</span>${decision.candidates.map((candidate) => {
          const key = botCandidateKey(decision, candidate);
          const selected = key === (decision.phase === "bid"
            ? bidIdForAction(decision.selected)
            : decision.selected);
          return `<span class="${selected ? "is-selected" : ""}">${botCandidateLabel(decision, candidate)} ${botScoreLabel(candidate.score)}</span>`;
        }).join("")}</div>`
      : "";
    const error = decision.error
      ? `<div class="bot-decision-error">Fallback: ${String(decision.error)}</div>`
      : "";
    const stats = decision.stats
      ? `<div class="bot-search-stats">${decision.stats.worlds} worlds${decision.stats.exactWorlds ? " · exact" : ""} · DDS ${decision.stats.ddsSolves} · PIMC ${decision.stats.pimcPlayouts}${decision.stats.rollouts ? ` · auctions ${decision.stats.rollouts}` : ""}${decision.stats.cacheHits ? ` · cache ${decision.stats.cacheHits}` : ""}${decision.stats.errors ? ` · solver errors ${decision.stats.errors}` : ""}</div>`
      : "";
    return `<li data-engine="${decision.engine.toLowerCase()}">
      <div class="bot-decision-head">
        <span class="log-seat">${seat}</span>
        <strong>${botSelectedLabel(decision)}</strong>
        <span class="bot-engine">${decision.engine} · ${model}</span>
      </div>
      <div class="bot-decision-meta">Deal ${String(decision.deal).padStart(2, "0")} · ${stage} · ${decision.legalCount} legal · ${decision.durationMs} ms</div>
      ${candidates}
      ${stats}
      ${error}
    </li>`;
  }).join("");
  log.scrollTop = log.scrollHeight;
}

function renderSession() {
  $("#deal-value").textContent = String(game.dealNumber).padStart(2, "0");
  $("#dealer-value").textContent = SEATS[game.dealer];
  $("#score-ns").textContent = signedScore(sessionScore.NS);
  $("#score-ew").textContent = signedScore(sessionScore.EW);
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
    statusText.textContent = "Loading the single-threaded DDS WebAssembly worker…";
  } else if (bot.hybridStatus === "error") {
    statusText.textContent = `Hybrid worker unavailable: ${detail.error?.message || bot.hybrid.error?.message || "unknown error"}. Neural and heuristic fallbacks remain active.`;
  } else if (bot.hybridStatus === "pimc") {
    statusText.textContent = `DDS unavailable; PIMC rollouts remain active. ${detail.error?.message || ""}`.trim();
  } else {
    statusText.textContent = "DDS worker ready. Hidden hands are sampled from visible information only; no full deal is sent to search.";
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

  if (resultShownDeal !== game.dealNumber && !$("#result-dialog").open) {
    resultShownDeal = game.dealNumber;
    $("#result-dialog").showModal();
  }
}

function render() {
  renderSeat(NORTH, "seat-north");
  renderSeat(EAST, "seat-east");
  renderSeat(WEST, "seat-west");
  renderCenter();
  renderHands();
  renderAutoPlay();
  renderBiddingControls();
  renderLog();
  renderBotLog();
  renderSession();
  renderPhases();
  renderEngine();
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

function addPlayEvent(seat, cardId) {
  playEvents.push({ seat, type: "play", text: `played ${cardLabel(cardId)}` });
}

function addTrickEvent() {
  if (!game.trickClosed) return;
  playEvents.push({
    seat: null,
    type: "end",
    text: `${SEATS[game.lastTrick.winner]} wins trick ${game.tricks[0] + game.tricks[1]}`,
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
      const action = await bot.bid({
        cards: [...game.hands[seat]],
        seat,
        dealer: game.dealer,
        auctionLog: game.auctionLog,
        legalBidIds: legalBidIds(),
        currentLevel: highest?.level || 0,
        currentDenomination: highest?.denomination ?? -1,
        doubled: game.doubled,
        currentBidder: highest?.seat ?? -1,
        partnerBid: highest ? seat % 2 === highest.seat % 2 : false,
        initialHands: game.initialHands.map((hand) => [...hand]),
      });
      if (token !== driveToken || game.phase !== "bidding" || game.currentPlayer !== seat) return;
      if (!game.bid(action)) game.bid({ type: "pass" });
      thinkingSeat = null;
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

      if (game.userControls(game.currentPlayer) && !(game.currentPlayer === SOUTH && southAutoPlay)) {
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
      let cardId = await bot.play({
        cards: [...game.hands[seat]],
        seat,
        dealer: game.dealer,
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
      });
      if (token !== driveToken || game.phase !== "playing" || game.trickClosed || game.currentPlayer !== seat) return;
      if (!legal.includes(cardId)) cardId = legal[0];
      game.play(cardId, seat);
      addPlayEvent(seat, cardId);
      addTrickEvent();
      thinkingSeat = null;
      render();
      continue;
    }

    thinkingSeat = null;
    render();
    return;
  }
}

function newDeal() {
  driveToken += 1;
  game.startDeal();
  selectedLevel = 1;
  selectedDenomination = 0;
  thinkingSeat = null;
  playEvents = [];
  scoredDeal = null;
  resultShownDeal = null;
  booted = true;
  if ($("#result-dialog").open) $("#result-dialog").close();
  render();
  drive(driveToken);
}

function setSouthAutoPlay(enabled) {
  if (southAutoPlay === enabled) return;
  southAutoPlay = enabled;
  driveToken += 1;
  thinkingSeat = null;
  render();
  drive(driveToken);
}

function userBid(action) {
  if (southAutoPlay || !game.bid(action)) return;
  thinkingSeat = null;
  render();
  drive(driveToken);
}

function userPlay(cardId, seat) {
  if ((seat === SOUTH && southAutoPlay) || !game.play(cardId, seat)) return;
  addPlayEvent(seat, cardId);
  addTrickEvent();
  thinkingSeat = null;
  render();
  drive(driveToken);
}

function bindEvents() {
  $("#new-deal").addEventListener("click", newDeal);
  $("#next-deal").addEventListener("click", newDeal);
  $("#auto-play-south").addEventListener("click", () => setSouthAutoPlay(!southAutoPlay));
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
  $("#player-hand").addEventListener("click", cardClick);
  $("#dummy-hand").addEventListener("click", cardClick);
}

async function boot() {
  game.random = secureRandom;
  bindEvents();
  render();
  await bot.init();
  renderEngine();
  game.dealNumber = 0;
  newDeal();
}

window.__bridgeRoom = { game, bot, sessionScore };
boot();
