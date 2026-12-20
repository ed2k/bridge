import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  SEAT_LETTERS,
  SEAT_NAMES,
  SUIT_ORDER_DESC,
  SUIT_SYMBOLS,
  DENOM_SYMBOLS,
  DENOM_TO_DDS,
  RANK_CHARS,
  cardSuit,
  cardRank,
  formatCardSymbol,
  formatContract,
  formatBidToken,
  isSideVulnerable,
  scoreContract,
  scoreDiffToImps,
  trickWinner,
  legalCards,
  computeHandMetrics,
  SAMPLE_PBN,
} from "./bridge-core.js";
import {
  parseBridgeText,
  exportPbn,
  exportLin,
  exportBboUrl,
  exportCsv,
} from "./parsers.js";
import { DDSEngine } from "./dds-engine.js";
import {
  defaultFilterCriteria,
  dealSummaryMetrics,
  filterDeals,
  buildFilterReport,
} from "./filter-engine.js";
import { CustomDealerController } from "./custom-dealer.js";
import { LANGUAGES, getLangMeta, t as i18nT } from "./i18n.js";

const STORAGE_KEY = "dds_noserver_state_v1";

const DEFAULT_SETTINGS = {
  language: "EN",
  suits4Color: false,
  showAll4Hands: true,
  showComments: true,
  displayHcp: true,
  showEvent: true,
  redNonDd: false,
  slideCards: true,
  autoPlayOpponents: false,
  removeDuplicates: true,
  colorScheme: "slate",
  cardStyle: "compact",
  printDd: true,
  printBidding: true,
  printPlay: true,
  printBoardData: true,
  printHcp: true,
  printNames: true,
  print4Color: false,
};

const dds = new DDSEngine();

const appState = {
  deals: [],
  filteredIds: null, // null = no active filter, Set<id> otherwise
  currentDealId: null,
  activeTab: "solver", // solver | scoreboard | filter | custom
  bottomSeat: SOUTH,
  showDdOverlays: true,
  ddDisplayMode: "tricks", // tricks | diff
  pointMetric: "hcp", // hcp | kr | ltc | zar | tp
  settings: { ...DEFAULT_SETTINGS },
  filterCriteria: defaultFilterCriteria(),
  reportGroupBy: "opening",
  scoreSortCol: "board",
  scoreSortAsc: true,
  // Live play state for current deal
  play: {
    contract: null,
    declarer: null,
    hands: [[], [], [], []],
    trick: [],
    trickHistory: [],
    currentSeat: null,
    nsTricks: 0,
    ewTricks: 0,
    ddCardScores: null, // { [cardId]: sideTricks }
    solvingPlays: false,
  },
};

let customDealer = null;

function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

function getVisibleDeals() {
  if (!appState.filteredIds) return appState.deals;
  return appState.deals.filter((d) => appState.filteredIds.has(d.id));
}

function getCurrentDeal() {
  const list = getVisibleDeals();
  if (!list.length) return null;
  const found = list.find((d) => d.id === appState.currentDealId);
  if (found) return found;
  appState.currentDealId = list[0].id;
  return list[0];
}

function tr(key) {
  return i18nT(key, appState.settings.language || "EN");
}

function applySettingsToDom() {
  const s = appState.settings;
  const langMeta = getLangMeta(s.language || "EN");
  document.documentElement.lang = langMeta.code.toLowerCase();
  document.documentElement.dir = langMeta.rtl ? "rtl" : "ltr";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n;
    if (key) el.textContent = tr(key);
  });
  document.body.dataset.theme = s.colorScheme || "slate";
  document.body.classList.toggle("suits-4color", Boolean(s.suits4Color));
  document.body.classList.toggle("slide-cards", Boolean(s.slideCards));
  document.body.classList.remove("card-style-compact", "card-style-classic", "card-style-symbols");
  document.body.classList.add(`card-style-${s.cardStyle || "compact"}`);
  document.body.classList.toggle("print-4color", Boolean(s.print4Color));
  document.body.classList.toggle("print-no-dd", !s.printDd);
  document.body.classList.toggle("print-no-bidding", !s.printBidding);
  document.body.classList.toggle("print-no-play", !s.printPlay);
  document.body.classList.toggle("print-no-board", !s.printBoardData);
  document.body.classList.toggle("print-no-hcp", !s.printHcp);
  document.body.classList.toggle("print-no-names", !s.printNames);
}

function suitClass(suit) {
  return ["suit-c", "suit-d", "suit-h", "suit-s"][suit] || "";
}

function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      deals: appState.deals,
      currentDealId: appState.currentDealId,
      bottomSeat: appState.bottomSeat,
      showDdOverlays: appState.showDdOverlays,
      ddDisplayMode: appState.ddDisplayMode,
      pointMetric: appState.pointMetric,
      settings: appState.settings,
    }));
  } catch {
    // Ignore storage quota issues
  }
}

function loadInitialDeals() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.settings) {
        appState.settings = { ...DEFAULT_SETTINGS, ...parsed.settings };
      }
      if (Array.isArray(parsed.deals) && parsed.deals.length) {
        appState.deals = parsed.deals;
        appState.currentDealId = parsed.currentDealId || parsed.deals[0].id;
        appState.bottomSeat = parsed.bottomSeat ?? SOUTH;
        appState.showDdOverlays = parsed.showDdOverlays ?? true;
        appState.ddDisplayMode = parsed.ddDisplayMode || "tricks";
        appState.pointMetric = parsed.pointMetric || "hcp";
        return;
      }
    }
  } catch {
    // Fall back to sample PBN
  }
  appState.deals = parseBridgeText(SAMPLE_PBN);
  appState.currentDealId = appState.deals[0]?.id || null;
}

function resetPlayForDeal(deal, overrideContract = null, overrideDeclarer = null) {
  if (!deal) return;
  const contract = overrideContract !== null ? overrideContract : deal.contract;
  const declarer = overrideDeclarer !== null ? overrideDeclarer : deal.declarer;
  appState.play = {
    contract: contract ? { ...contract } : null,
    declarer: declarer ?? null,
    hands: deal.hands.map((h) => [...h]),
    trick: [],
    trickHistory: [],
    currentSeat: contract && declarer != null ? (declarer + 1) % 4 : null,
    nsTricks: 0,
    ewTricks: 0,
    ddCardScores: null,
    solvingPlays: false,
  };
}

function playCardInState(cardId) {
  const p = appState.play;
  if (!p.contract || p.currentSeat == null) return false;
  const seat = p.currentSeat;
  const legal = legalCards(p.hands[seat], p.trick);
  if (!legal.includes(cardId)) return false;

  p.hands[seat] = p.hands[seat].filter((c) => c !== cardId);
  p.trick.push({ seat, card: cardId });
  p.ddCardScores = null;

  if (p.trick.length === 4) {
    const winner = trickWinner(p.trick, p.contract.denomination);
    if (winner % 2 === 0) p.nsTricks += 1; else p.ewTricks += 1;
    p.trickHistory.push({ cards: [...p.trick], winner });
    p.trick = [];
    p.currentSeat = p.trickHistory.length >= 13 ? null : winner;
  } else {
    p.currentSeat = (seat + 1) % 4;
  }
  return true;
}

function undoLastCard() {
  const p = appState.play;
  const played = [
    ...p.trickHistory.flatMap((t) => t.cards.map((x) => x.card)),
    ...p.trick.map((x) => x.card),
  ];
  if (!played.length) return;
  const deal = getCurrentDeal();
  const c = p.contract;
  const dec = p.declarer;
  resetPlayForDeal(deal, c, dec);
  for (let i = 0; i < played.length - 1; i += 1) {
    playCardInState(played[i]);
  }
}

async function ensureDealDdTable(deal) {
  if (!deal || deal.ddTable) return;
  try {
    const { table, par } = await dds.calcTable(deal.hands, deal.vulnerability);
    deal.ddTable = table;
    deal.par = par;
    persistState();
  } catch (err) {
    setStatus(`DDS error: ${err?.message || err}`, true);
  }
}

async function solveCurrentPosition() {
  const p = appState.play;
  if (!appState.showDdOverlays || !p.contract || p.currentSeat == null) {
    p.ddCardScores = null;
    return;
  }
  const token = `${p.trickHistory.length}:${p.trick.length}:${p.currentSeat}:${p.contract.denomination}`;
  p._solveToken = token;
  p.solvingPlays = true;
  renderTableStatus();
  try {
    const first = p.trick.length ? p.trick[0].seat : p.currentSeat;
    const scores = await dds.solvePlays({
      hands: p.hands,
      denomination: p.contract.denomination,
      first,
      trick: p.trick,
    });
    if (appState.play._solveToken !== token) return;
    p.ddCardScores = scores;
  } catch (err) {
    setStatus(`DDS play solve error: ${err?.message || err}`, true);
  } finally {
    if (appState.play._solveToken === token) {
      p.solvingPlays = false;
      renderSolver();
    }
  }
}

async function selectDeal(dealId) {
  appState.currentDealId = dealId;
  const deal = getCurrentDeal();
  resetPlayForDeal(deal);
  persistState();
  renderAll();
  if (deal) {
    await ensureDealDdTable(deal);
    renderAll();
    await solveCurrentPosition();
  }
}

async function stepDdPlay() {
  const p = appState.play;
  if (!p.contract || p.currentSeat == null) return;
  const legal = legalCards(p.hands[p.currentSeat], p.trick);
  if (!legal.length) return;
  if (legal.length === 1) {
    playCardInState(legal[0]);
    renderSolver();
    await solveCurrentPosition();
    return;
  }
  const first = p.trick.length ? p.trick[0].seat : p.currentSeat;
  const scores = p.ddCardScores || await dds.solvePlays({
    hands: p.hands,
    denomination: p.contract.denomination,
    first,
    trick: p.trick,
  });
  let bestCard = legal[0];
  let bestScore = -1;
  for (const c of legal) {
    const sc = scores[c] ?? -1;
    if (sc > bestScore || (sc === bestScore && cardRank(c) < cardRank(bestCard))) {
      bestScore = sc;
      bestCard = c;
    }
  }
  playCardInState(bestCard);
  renderSolver();
  await solveCurrentPosition();
}

async function stepDdTrick() {
  const startTricks = appState.play.trickHistory.length;
  while (appState.play.currentSeat != null && appState.play.trickHistory.length === startTricks) {
    await stepDdPlay();
  }
}

async function stepActualPlay() {
  const deal = getCurrentDeal();
  const p = appState.play;
  if (!deal || !deal.play?.length || p.currentSeat == null) return;
  const playedSoFar = p.trickHistory.length * 4 + p.trick.length;
  if (playedSoFar >= deal.play.length) return;
  const nextCard = deal.play[playedSoFar];
  if (!playCardInState(nextCard)) {
    setStatus("Recorded play diverges from current contract/line — click Reset Hand to replay recorded line.", true);
    return;
  }
  renderSolver();
  await solveCurrentPosition();
}

async function stepActualTrick() {
  const deal = getCurrentDeal();
  if (!deal?.play?.length) return;
  const startTricks = appState.play.trickHistory.length;
  for (let i = 0; i < 4; i += 1) {
    const playedSoFar = appState.play.trickHistory.length * 4 + appState.play.trick.length;
    if (playedSoFar >= deal.play.length || appState.play.currentSeat == null) break;
    if (appState.play.trickHistory.length !== startTricks) break;
    const ok = playCardInState(deal.play[playedSoFar]);
    if (!ok) break;
  }
  renderSolver();
  await solveCurrentPosition();
}

async function maybeAutoPlayOpponents() {
  if (!appState.settings.autoPlayOpponents) return;
  const p = appState.play;
  if (!p.contract || p.declarer == null) return;
  while (
    appState.settings.autoPlayOpponents
    && appState.play.currentSeat != null
    && (appState.play.currentSeat % 2 !== appState.play.declarer % 2)
  ) {
    await new Promise((r) => setTimeout(r, 180));
    await stepDdPlay();
  }
}

function setStatus(text, isError = false) {
  const el = document.getElementById("statusBar");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("is-error", isError);
}

function renderTableStatus() {
  const el = document.getElementById("solverStatusBadge");
  if (!el) return;
  el.textContent = appState.play.solvingPlays ? "Solving DD..." : (dds.status === "ready" ? "DDS WASM Ready" : `DDS: ${dds.status}`);
}

function renderSolver() {
  const container = document.getElementById("tab-solver");
  const deal = getCurrentDeal();
  if (!deal) {
    container.innerHTML = `<div class="card-panel"><p class="muted">No deals match the current filter. Clear filters or import a PBN / LIN file.</p></div>`;
    return;
  }

  const list = getVisibleDeals();
  const dealIdx = list.findIndex((d) => d.id === deal.id);
  const p = appState.play;
  const summary = dealSummaryMetrics(deal);
  const declTricksSoFar = p.declarer != null ? (p.declarer % 2 === 0 ? p.nsTricks : p.ewTricks) : 0;

  // Map compass positions relative to bottomSeat
  const posBottom = appState.bottomSeat;
  const posLeft = (posBottom + 1) % 4;
  const posTop = (posBottom + 2) % 4;
  const posRight = (posBottom + 3) % 4;

  const legalSet = (p.contract && p.currentSeat != null)
    ? new Set(legalCards(p.hands[p.currentSeat], p.trick))
    : new Set();

  let maxDdScore = -1;
  if (p.ddCardScores) {
    for (const c of legalSet) {
      if ((p.ddCardScores[c] ?? -1) > maxDdScore) maxDdScore = p.ddCardScores[c];
    }
  }

  const renderHandSeat = (seat, posClass) => {
    const isTurn = p.currentSeat === seat;
    const isDecl = p.declarer === seat;
    const isDummy = p.declarer != null && ((p.declarer + 2) % 4) === seat;
    const isVul = isSideVulnerable(deal.vulnerability, seat);
    const fullMetrics = summary.handMetrics[seat];
    const metricVal = fullMetrics[appState.pointMetric];
    const metricLabel = appState.pointMetric.toUpperCase();

    const sCfg = appState.settings;
    const isDefender = p.declarer != null && (seat % 2 !== p.declarer % 2);
    const hideHand = !sCfg.showAll4Hands && isDefender;

    const suitRows = hideHand
      ? `<div class="hidden-hand-mask">Hand hidden (press <code>F6</code> to reveal)</div>`
      : SUIT_ORDER_DESC.map((suit) => {
      const isRed = suit === 1 || suit === 2;
      const sCls = suitClass(suit);
      const remCards = p.hands[seat].filter((c) => cardSuit(c) === suit).sort((a, b) => cardRank(b) - cardRank(a));
      const buttons = remCards.length
        ? remCards.map((c) => {
            const isPlayable = isTurn && legalSet.has(c);
            let badgeHtml = "";
            if (isPlayable && appState.showDdOverlays && p.ddCardScores && p.ddCardScores[c] != null) {
              const sideFuture = p.ddCardScores[c];
              const actorIsDecl = p.declarer != null && (seat % 2 === p.declarer % 2);
              const totalDeclTricks = actorIsDecl
                ? declTricksSoFar + sideFuture
                : declTricksSoFar + ((13 - p.trickHistory.length) - sideFuture);
              const gap = maxDdScore - sideFuture;
              const tone = gap === 0 ? "dd-best" : (sCfg.redNonDd || gap >= 2 ? "dd-bad" : "dd-warn");
              let label;
              if (appState.ddDisplayMode === "diff") {
                const diff = totalDeclTricks - (p.contract.level + 6);
                label = diff === 0 ? "=" : (diff > 0 ? `+${diff}` : `${diff}`);
              } else {
                label = `${totalDeclTricks}`;
              }
              badgeHtml = `<span class="dd-badge ${tone}">${label}</span>`;
            }
            const rankText = sCfg.cardStyle === "symbols"
              ? `${SUIT_SYMBOLS[suit]}${RANK_CHARS[c % 13]}`
              : RANK_CHARS[c % 13];
            return `
              <button class="play-card ${isRed ? "suit-red" : "suit-black"} ${sCls} ${isPlayable ? "is-playable" : ""}" data-play-card="${c}" ${isPlayable ? "" : "disabled"}>
                <span class="rank-txt">${rankText}</span>${badgeHtml}
              </button>
            `;
          }).join("")
        : `<span class="muted">—</span>`;
      return `<div class="seat-suit-row"><span class="suit-sym ${isRed ? "suit-red" : "suit-black"} ${sCls}">${SUIT_SYMBOLS[suit]}</span><div class="seat-cards">${buttons}</div></div>`;
    }).join("");

    const roleTag = isDecl ? `<span class="role-tag role-decl">Decl</span>`
      : isDummy ? `<span class="role-tag role-dummy">Dummy</span>`
      : deal.dealer === seat ? `<span class="role-tag">Dealer</span>` : "";

    return `
      <div class="seat-box ${posClass} ${isTurn ? "is-turn" : ""} ${isVul ? "is-vul" : ""}">
        <div class="seat-hdr">
          <div>
            <span class="seat-letter">${SEAT_LETTERS[seat]}</span>
            <span class="seat-name">${escapeHtml(deal.names[seat])}</span>
            ${roleTag}
          </div>
          ${sCfg.displayHcp && !hideHand ? `<span class="seat-metric" title="HCP ${fullMetrics.hcp} · TP ${fullMetrics.tp} · KR ${fullMetrics.kr} · LTC ${fullMetrics.ltc} · Zar ${fullMetrics.zar}">${metricLabel} ${metricVal}</span>` : ""}
        </div>
        <div class="seat-body">${suitRows}</div>
      </div>
    `;
  };

  // Current trick display in center felt
  const trickByPos = { [posTop]: null, [posRight]: null, [posBottom]: null, [posLeft]: null };
  const activeDisplayTrick = p.trick.length ? p.trick : (p.trickHistory.length ? p.trickHistory[p.trickHistory.length - 1].cards : []);
  for (const play of activeDisplayTrick) {
    trickByPos[play.seat] = play.card;
  }
  const renderFeltCard = (seat, cls) => {
    const c = trickByPos[seat];
    if (c == null) return `<div class="felt-slot ${cls}"></div>`;
    const suit = cardSuit(c);
    const isRed = suit === 1 || suit === 2;
    return `<div class="felt-slot ${cls}"><div class="felt-card ${isRed ? "suit-red" : "suit-black"} ${suitClass(suit)} ${p.trick.length === 0 ? "is-last" : ""}">${formatCardSymbol(c)}</div></div>`;
  };

  // Bidding table
  const aucCells = [];
  for (let i = 0; i < deal.dealer; i += 1) aucCells.push(`<div class="auc-cell muted">·</div>`);
  for (const call of deal.auction || []) {
    const isRed = call.type === "bid" && (call.denomination === 1 || call.denomination === 2);
    const tip = call.explanation ? ` title="${escapeAttr(call.explanation)}"` : "";
    const alertBadge = call.alert ? `<span class="alert-dot"${tip}>!</span>` : "";
    aucCells.push(`<div class="auc-cell ${isRed ? "suit-red" : ""}"${tip}>${formatBidToken(call)}${alertBadge}</div>`);
  }

  // 5x4 DD Makeable Table
  let ddTableHtml = `<div class="muted">Computing double-dummy table...</div>`;
  if (deal.ddTable) {
    const strains = [4, 3, 2, 1, 0]; // NT, S, H, D, C
    const rows = [NORTH, SOUTH, EAST, WEST].map((seat) => {
      const cells = strains.map((denom) => {
        const tricks = deal.ddTable[DENOM_TO_DDS[denom] * 4 + seat];
        const makeLvl = tricks >= 7 ? tricks - 6 : "–";
        const isCur = p.contract && p.contract.denomination === denom && p.declarer === seat;
        return `<td class="dd-cell ${tricks >= 10 ? "dd-game" : tricks >= 7 ? "dd-part" : ""} ${isCur ? "is-cur" : ""}" data-dd-pick="${denom}:${seat}" title="Click to play ${tricks >= 7 ? `${tricks - 6}${DENOM_SYMBOLS[denom]}` : `1${DENOM_SYMBOLS[denom]}`} by ${SEAT_NAMES[seat]}">${makeLvl}<small>(${tricks})</small></td>`;
      }).join("");
      return `<tr><th>${SEAT_LETTERS[seat]}</th>${cells}</tr>`;
    }).join("");
    ddTableHtml = `
      <table class="dd-matrix">
        <thead><tr><th></th><th>NT</th><th class="suit-black">♠</th><th class="suit-red">♥</th><th class="suit-red">♦</th><th class="suit-black">♣</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="par-line"><strong>Par:</strong> ${escapeHtml(deal.par?.label || "—")}</div>
    `;
  }

  // Trick history grid
  const trkRows = p.trickHistory.map((t, idx) => {
    const cardsHtml = t.cards.map((pl) => {
      const isRed = cardSuit(pl.card) === 1 || cardSuit(pl.card) === 2;
      const isWin = pl.seat === t.winner;
      return `<span class="${isRed ? "suit-red" : ""} ${isWin ? "trk-win" : ""}">${SEAT_LETTERS[pl.seat]}:${formatCardSymbol(pl.card)}</span>`;
    }).join(" ");
    return `<tr><td>${idx + 1}</td><td>${cardsHtml}</td><td><strong>${SEAT_LETTERS[t.winner]}</strong></td></tr>`;
  }).join("");

  const curContractLabel = p.contract ? formatContract(p.contract, p.declarer) : "Passed out";
  const actualContractLabel = deal.contract ? formatContract(deal.contract, deal.declarer) : "Passed out";
  const playedCount = p.trickHistory.length * 4 + p.trick.length;
  const recordedCount = deal.play?.length || 0;

  container.innerHTML = `
    <div class="solver-toolbar">
      <div class="btn-group">
        <button class="btn" id="btnPrevDeal" ${dealIdx <= 0 ? "disabled" : ""}>◀ ${escapeHtml(tr("prior"))}</button>
        <span class="deal-counter">${escapeHtml(tr("board"))} #${escapeHtml(deal.board)} (<strong>${dealIdx + 1}/${list.length}</strong>)</span>
        <button class="btn" id="btnNextDeal" ${dealIdx >= list.length - 1 ? "disabled" : ""}>${escapeHtml(tr("next"))} ▶</button>
        <button class="btn" id="btnJumpDeal">${escapeHtml(tr("jump"))}</button>
      </div>
      <div class="btn-group">
        <button class="btn btn-primary" id="btnDdPlay" ${p.currentSeat == null ? "disabled" : ""}>${escapeHtml(tr("ddPlay"))}</button>
        <button class="btn" id="btnDdTrick" ${p.currentSeat == null ? "disabled" : ""}>${escapeHtml(tr("ddTrick"))}</button>
        <button class="btn" id="btnActPlay" ${recordedCount && playedCount < recordedCount && p.currentSeat != null ? "" : "disabled"}>${escapeHtml(tr("actualPlay"))}</button>
        <button class="btn" id="btnActTrick" ${recordedCount && playedCount < recordedCount && p.currentSeat != null ? "" : "disabled"}>${escapeHtml(tr("actualTrick"))}</button>
        <button class="btn" id="btnUndo" ${playedCount ? "" : "disabled"}>${escapeHtml(tr("undo"))}</button>
        <button class="btn" id="btnResetHand" ${playedCount ? "" : "disabled"}>${escapeHtml(tr("reset"))}</button>
        <button class="btn" id="btnChangeContract">${escapeHtml(tr("contract"))}</button>
        <button class="btn" id="btnSavePlay" ${playedCount ? "" : "disabled"}>${escapeHtml(tr("save"))}</button>
      </div>
      <span class="badge" id="solverStatusBadge">${p.solvingPlays ? "Solving DD..." : (dds.status === "ready" ? "DDS WASM Ready" : `DDS: ${dds.status}`)}</span>
    </div>

    <div class="solver-grid">
      <div class="table-stage">
        <div class="compass-grid">
          <div class="corner-info">
            <div class="board-badge">Board ${escapeHtml(deal.board)}</div>
            <div class="vul-badge vul-${deal.vulnerability.toLowerCase()}">Vul: ${deal.vulnerability}</div>
            <div class="muted">Dealer: ${SEAT_NAMES[deal.dealer]}</div>
            ${appState.settings.showEvent ? `<div class="muted">${escapeHtml(deal.event || "")}</div>` : ""}
          </div>
          ${renderHandSeat(posTop, "pos-top")}
          <div class="corner-tricks">
            <div class="trk-counter"><span>NS</span><strong>${p.nsTricks}</strong></div>
            <div class="trk-counter"><span>EW</span><strong>${p.ewTricks}</strong></div>
            <div class="muted" style="font-size:11px">Trick ${Math.min(13, p.trickHistory.length + 1)}/13</div>
          </div>

          ${renderHandSeat(posLeft, "pos-left")}
          <div class="table-felt">
            ${renderFeltCard(posTop, "felt-top")}
            ${renderFeltCard(posLeft, "felt-left")}
            <div class="felt-center">
              <div class="felt-contract">${curContractLabel}</div>
              <div class="felt-turn">${p.currentSeat != null ? `${SEAT_NAMES[p.currentSeat]} to play` : (p.trickHistory.length === 13 ? `Finished (${declTricksSoFar} tricks)` : "Passed out")}</div>
            </div>
            ${renderFeltCard(posRight, "felt-right")}
            ${renderFeltCard(posBottom, "felt-bottom")}
          </div>
          ${renderHandSeat(posRight, "pos-right")}

          <div class="corner-controls">
            <label class="checkbox-inline"><input type="checkbox" id="chkShowDd" ${appState.showDdOverlays ? "checked" : ""} /> DD Overlays</label>
            <select id="selDdMode" title="DD Overlay Display">
              <option value="tricks" ${appState.ddDisplayMode === "tricks" ? "selected" : ""}>Show Tricks</option>
              <option value="diff" ${appState.ddDisplayMode === "diff" ? "selected" : ""}>Show +/-</option>
            </select>
            <select id="selBottomSeat" title="Bottom Player">
              ${SEAT_NAMES.map((n, i) => `<option value="${i}" ${appState.bottomSeat === i ? "selected" : ""}>Bottom: ${n}</option>`).join("")}
            </select>
            <select id="selPointMetric" title="Hand Point Metric">
              <option value="hcp" ${appState.pointMetric === "hcp" ? "selected" : ""}>Points: HCP</option>
              <option value="tp" ${appState.pointMetric === "tp" ? "selected" : ""}>Points: Total</option>
              <option value="kr" ${appState.pointMetric === "kr" ? "selected" : ""}>Points: KR</option>
              <option value="ltc" ${appState.pointMetric === "ltc" ? "selected" : ""}>Points: LTC</option>
              <option value="zar" ${appState.pointMetric === "zar" ? "selected" : ""}>Points: Zar</option>
            </select>
          </div>
          ${renderHandSeat(posBottom, "pos-bottom")}
          <div class="corner-actions">
            <button class="btn btn-sm" id="btnEditCurrentDeal">Edit in Custom Dealer</button>
            <button class="btn btn-sm" id="btnCopyDealPbn">Copy PBN</button>
            <button class="btn btn-sm" id="btnCopyBboUrl">Copy BBO URL</button>
          </div>
        </div>
      </div>

      <aside class="side-panels">
        <div class="card-panel panel-contract">
          <div class="panel-header">
            <h3>Contract & Result</h3>
            <button class="btn btn-sm" id="btnToggleHiLite">${deal.highlighted ? "★ Highlighted" : "☆ Highlight"}</button>
          </div>
          <div class="kv-grid">
            <div><span class="muted">Actual</span><strong>${actualContractLabel}${deal.result != null ? ` (${deal.result}t)` : ""}</strong></div>
            <div><span class="muted">DD Tricks</span><strong>${summary.ddTricks ?? "—"}</strong></div>
            <div><span class="muted">Actual NS</span><strong>${summary.actualNs != null ? (summary.actualNs >= 0 ? `+${summary.actualNs}` : summary.actualNs) : "—"}</strong></div>
            <div><span class="muted">IMPs vs Par</span><strong>${summary.impsVsPar != null ? (summary.impsVsPar >= 0 ? `+${summary.impsVsPar}` : summary.impsVsPar) : "—"}</strong></div>
          </div>
        </div>

        <div class="card-panel panel-dd">
          <div class="panel-header"><h3>Double Dummy Makeable Table</h3><span class="muted" style="font-size:11px">Click cell to play</span></div>
          ${ddTableHtml}
        </div>

        <div class="card-panel panel-auction">
          <div class="panel-header"><h3>Auction</h3><span class="muted">Dealer: ${SEAT_LETTERS[deal.dealer]}</span></div>
          <div class="auc-grid">
            <div class="auc-hdr">N</div><div class="auc-hdr">E</div><div class="auc-hdr">S</div><div class="auc-hdr">W</div>
            ${aucCells.length ? aucCells.join("") : `<div class="auc-cell muted" style="grid-column:1/-1">No auction recorded</div>`}
          </div>
        </div>

        <div class="card-panel panel-tricks">
          <div class="panel-header"><h3>Tricks Played (${p.trickHistory.length}/13)</h3></div>
          <div class="trk-scroll">
            <table class="trk-table">
              <thead><tr><th>#</th><th>Cards</th><th>Win</th></tr></thead>
              <tbody>${trkRows || `<tr><td colspan="3" class="muted">No completed tricks yet</td></tr>`}</tbody>
            </table>
          </div>
        </div>

        ${appState.settings.showComments ? `
        <div class="card-panel panel-comments">
          <div class="panel-header"><h3>Deal Notes</h3><span class="muted" style="font-size:11px">F1 to toggle</span></div>
          <textarea id="dealCommentsInput" rows="3" placeholder="Add notes for this board...">${escapeHtml(deal.comments || "")}</textarea>
        </div>` : ""}
      </aside>
    </div>
  `;

  // Bind solver events
  container.querySelector("#btnPrevDeal")?.addEventListener("click", () => {
    if (dealIdx > 0) selectDeal(list[dealIdx - 1].id);
  });
  container.querySelector("#btnNextDeal")?.addEventListener("click", () => {
    if (dealIdx < list.length - 1) selectDeal(list[dealIdx + 1].id);
  });
  container.querySelector("#btnJumpDeal")?.addEventListener("click", () => {
    const val = prompt(`Jump to board number or deal index (1–${list.length}):`, deal.board);
    if (!val) return;
    const byBoard = list.find((d) => String(d.board) === val.trim());
    if (byBoard) { selectDeal(byBoard.id); return; }
    const idx = Number(val) - 1;
    if (Number.isInteger(idx) && idx >= 0 && idx < list.length) selectDeal(list[idx].id);
  });
  container.querySelector("#btnDdPlay")?.addEventListener("click", () => stepDdPlay());
  container.querySelector("#btnDdTrick")?.addEventListener("click", () => stepDdTrick());
  container.querySelector("#btnActPlay")?.addEventListener("click", () => stepActualPlay());
  container.querySelector("#btnActTrick")?.addEventListener("click", () => stepActualTrick());
  container.querySelector("#btnUndo")?.addEventListener("click", async () => {
    undoLastCard();
    renderSolver();
    await solveCurrentPosition();
  });
  container.querySelector("#btnResetHand")?.addEventListener("click", async () => {
    resetPlayForDeal(deal, p.contract, p.declarer);
    renderSolver();
    await solveCurrentPosition();
  });
  container.querySelector("#btnChangeContract")?.addEventListener("click", () => openContractModal(deal));
  container.querySelector("#btnSavePlay")?.addEventListener("click", () => {
    const seq = [
      ...p.trickHistory.flatMap((t) => t.cards.map((x) => x.card)),
      ...p.trick.map((x) => x.card),
    ];
    deal.contract = p.contract ? { ...p.contract } : null;
    deal.declarer = p.declarer;
    deal.play = seq;
    if (p.trickHistory.length === 13 && p.declarer != null) {
      deal.result = p.declarer % 2 === 0 ? p.nsTricks : p.ewTricks;
    }
    persistState();
    renderAll();
    setStatus(`Saved ${seq.length} played cards to Board #${deal.board}.`);
  });

  container.querySelectorAll("[data-play-card]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (playCardInState(Number(btn.dataset.playCard))) {
        renderSolver();
        await solveCurrentPosition();
        await maybeAutoPlayOpponents();
      }
    });
  });

  container.querySelectorAll("[data-dd-pick]").forEach((cell) => {
    cell.addEventListener("click", async () => {
      const [denom, seat] = cell.dataset.ddPick.split(":").map(Number);
      const tricks = deal.ddTable[DENOM_TO_DDS[denom] * 4 + seat];
      const level = Math.max(1, tricks - 6);
      resetPlayForDeal(deal, { level, denomination: denom, doubled: 0 }, seat);
      renderSolver();
      await solveCurrentPosition();
    });
  });

  container.querySelector("#chkShowDd")?.addEventListener("change", async (e) => {
    appState.showDdOverlays = e.target.checked;
    persistState();
    renderSolver();
    if (appState.showDdOverlays) await solveCurrentPosition();
  });
  container.querySelector("#selDdMode")?.addEventListener("change", (e) => {
    appState.ddDisplayMode = e.target.value;
    persistState();
    renderSolver();
  });
  container.querySelector("#selBottomSeat")?.addEventListener("change", (e) => {
    appState.bottomSeat = Number(e.target.value);
    persistState();
    renderSolver();
  });
  container.querySelector("#selPointMetric")?.addEventListener("change", (e) => {
    appState.pointMetric = e.target.value;
    persistState();
    renderSolver();
  });
  container.querySelector("#btnToggleHiLite")?.addEventListener("click", () => {
    deal.highlighted = !deal.highlighted;
    persistState();
    renderAll();
  });
  container.querySelector("#dealCommentsInput")?.addEventListener("input", (e) => {
    deal.comments = e.target.value;
    persistState();
  });
  container.querySelector("#btnEditCurrentDeal")?.addEventListener("click", () => {
    customDealer.loadDeal(deal, { asEdit: true });
    switchTab("custom");
  });
  container.querySelector("#btnCopyDealPbn")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(exportPbn([deal]));
    setStatus(`Copied Board #${deal.board} PBN to clipboard.`);
  });
  container.querySelector("#btnCopyBboUrl")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(exportBboUrl(deal));
    setStatus(`Copied Board #${deal.board} BBO Handviewer URL to clipboard.`);
  });
}

function renderScoreboard() {
  const container = document.getElementById("tab-scoreboard");
  const deals = [...getVisibleDeals()];
  const col = appState.scoreSortCol;
  const dir = appState.scoreSortAsc ? 1 : -1;

  const rowsData = deals.map((d) => ({ deal: d, sum: dealSummaryMetrics(d) }));
  rowsData.sort((a, b) => {
    let va;
    let vb;
    if (col === "board") { va = Number(a.deal.board) || 0; vb = Number(b.deal.board) || 0; }
    else if (col === "actualNs") { va = a.sum.actualNs ?? -99999; vb = b.sum.actualNs ?? -99999; }
    else if (col === "imps") { va = a.sum.impsVsPar ?? -999; vb = b.sum.impsVsPar ?? -999; }
    else if (col === "diff") { va = a.sum.diff ?? -99; vb = b.sum.diff ?? -99; }
    else { va = String(a.deal.board); vb = String(b.deal.board); }
    return (va < vb ? -1 : va > vb ? 1 : 0) * dir;
  });

  let totalImps = 0;
  let impCount = 0;
  for (const r of rowsData) {
    if (r.sum.impsVsPar != null) { totalImps += r.sum.impsVsPar; impCount += 1; }
  }

  const rowsHtml = rowsData.map(({ deal, sum }) => {
    const isCur = deal.id === appState.currentDealId;
    return `
      <tr class="${isCur ? "is-selected" : ""} ${deal.highlighted ? "is-hilite" : ""}" data-open-deal="${deal.id}">
        <td><button class="btn-icon" data-star="${deal.id}" title="Toggle highlight">${deal.highlighted ? "★" : "☆"}</button></td>
        <td><strong>#${escapeHtml(deal.board)}</strong></td>
        <td>${deal.vulnerability}</td>
        <td>${escapeHtml(deal.names[NORTH])} / ${escapeHtml(deal.names[SOUTH])}</td>
        <td>${escapeHtml(deal.names[EAST])} / ${escapeHtml(deal.names[WEST])}</td>
        <td><strong>${deal.contract ? formatContract(deal.contract, deal.declarer) : "Pass"}</strong></td>
        <td>${deal.result ?? "—"}</td>
        <td>${sum.ddTricks ?? "—"}</td>
        <td class="${sum.diff > 0 ? "txt-good" : sum.diff < 0 ? "txt-bad" : ""}">${sum.diff != null ? (sum.diff > 0 ? `+${sum.diff}` : sum.diff) : "—"}</td>
        <td>${sum.actualNs != null ? (sum.actualNs >= 0 ? `+${sum.actualNs}` : sum.actualNs) : "—"}</td>
        <td>${escapeHtml(deal.par?.label || "—")}</td>
        <td class="${sum.impsVsPar > 0 ? "txt-good" : sum.impsVsPar < 0 ? "txt-bad" : ""}">${sum.impsVsPar != null ? (sum.impsVsPar > 0 ? `+${sum.impsVsPar}` : sum.impsVsPar) : "—"}</td>
        <td><button class="btn btn-sm btn-danger" data-del-deal="${deal.id}">✕</button></td>
      </tr>
    `;
  }).join("");

  container.innerHTML = `
    <div class="card-panel">
      <div class="panel-header">
        <div>
          <h3>Scoreboard (${deals.length} deals${appState.filteredIds ? ` filtered of ${appState.deals.length}` : ""})</h3>
          <span class="muted">Total IMPs vs Par: <strong>${impCount ? (totalImps >= 0 ? `+${totalImps}` : totalImps) : "—"}</strong></span>
        </div>
        <div class="btn-group">
          <button class="btn btn-primary" id="btnSolveAllDd">Solve All DD Tables</button>
          ${appState.filteredIds ? `<button class="btn" id="btnSbClearFilter">Remove Filter</button>` : ""}
          <button class="btn" id="btnSbExportCsv">Export CSV</button>
          <button class="btn" id="btnSbExportPbn">Export PBN</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>★</th>
              <th class="sortable" data-sort="board">Board</th>
              <th>Vul</th>
              <th>N / S</th>
              <th>E / W</th>
              <th>Contract</th>
              <th>Made</th>
              <th>DD</th>
              <th class="sortable" data-sort="diff">Diff</th>
              <th class="sortable" data-sort="actualNs">NS Score</th>
              <th>Par</th>
              <th class="sortable" data-sort="imps">IMPs vs Par</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${rowsHtml || `<tr><td colspan="13" class="muted">No deals loaded.</td></tr>`}</tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-open-deal]").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      switchTab("solver");
      selectDeal(tr.dataset.openDeal);
    });
  });
  container.querySelectorAll("[data-star]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const d = appState.deals.find((x) => x.id === btn.dataset.star);
      if (d) { d.highlighted = !d.highlighted; persistState(); renderAll(); }
    });
  });
  container.querySelectorAll("[data-del-deal]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (appState.deals.length <= 1) return;
      appState.deals = appState.deals.filter((x) => x.id !== btn.dataset.delDeal);
      if (appState.filteredIds) appState.filteredIds.delete(btn.dataset.delDeal);
      persistState();
      renderAll();
    });
  });
  container.querySelectorAll("[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const c = th.dataset.sort;
      if (appState.scoreSortCol === c) appState.scoreSortAsc = !appState.scoreSortAsc;
      else { appState.scoreSortCol = c; appState.scoreSortAsc = true; }
      renderScoreboard();
    });
  });
  container.querySelector("#btnSolveAllDd")?.addEventListener("click", async () => {
    const target = getVisibleDeals();
    for (let i = 0; i < target.length; i += 1) {
      setStatus(`Solving DD table ${i + 1}/${target.length} (Board #${target[i].board})...`);
      await ensureDealDdTable(target[i]);
    }
    setStatus(`Solved DD tables for all ${target.length} deals.`);
    renderAll();
  });
  container.querySelector("#btnSbClearFilter")?.addEventListener("click", () => {
    appState.filteredIds = null;
    appState.filterCriteria = defaultFilterCriteria();
    renderAll();
  });
  container.querySelector("#btnSbExportCsv")?.addEventListener("click", () => downloadFile("scoreboard.csv", exportCsv(deals), "text/csv"));
  container.querySelector("#btnSbExportPbn")?.addEventListener("click", () => downloadFile("deals.pbn", exportPbn(deals), "text/plain"));
}

function renderFilterReport() {
  const container = document.getElementById("tab-filter");
  const c = appState.filterCriteria;
  const matched = filterDeals(appState.deals, c);
  const reportRows = buildFilterReport(matched, appState.reportGroupBy);

  const reportHtml = reportRows.map((r) => `
    <tr>
      <td><strong>${escapeHtml(r.group)}</strong></td>
      <td>${r.count}</td>
      <td>${r.madePct != null ? `${r.madePct}%` : "—"}</td>
      <td>${r.avgDiff != null ? (r.avgDiff > 0 ? `+${r.avgDiff}` : r.avgDiff) : "—"}</td>
      <td>${r.totalImps != null ? (r.totalImps > 0 ? `+${r.totalImps}` : r.totalImps) : "—"}</td>
      <td>${r.avgImps != null ? (r.avgImps > 0 ? `+${r.avgImps}` : r.avgImps) : "—"}</td>
      <td>${r.avgHcp}</td>
      <td>${r.avgKr}</td>
      <td>${r.avgLtc}</td>
      <td>${r.avgZar}</td>
    </tr>
  `).join("");

  container.innerHTML = `
    <div class="filter-layout">
      <div class="card-panel">
        <div class="panel-header">
          <h3>Deal & Auction Filters</h3>
          <span class="badge">${matched.length} / ${appState.deals.length} deals match</span>
        </div>
        <div class="filter-form-grid">
          <label>Player Name <input id="fltPlayer" type="text" value="${escapeAttr(c.playerQuery)}" placeholder="Any seat..." /></label>
          <label>Opening Bid <input id="fltOpening" type="text" value="${escapeAttr(c.openingBid)}" placeholder="e.g. 1NT, 1S, 1C" /></label>
          <label>Auction Substring <input id="fltAuction" type="text" value="${escapeAttr(c.auctionPattern)}" placeholder="e.g. 1NT Pass 2C" /></label>
          <label>Strain
            <select id="fltStrain">
              <option value="any" ${c.strain === "any" ? "selected" : ""}>Any</option>
              <option value="4" ${c.strain === "4" ? "selected" : ""}>NT</option>
              <option value="3" ${c.strain === "3" ? "selected" : ""}>♠ Spades</option>
              <option value="2" ${c.strain === "2" ? "selected" : ""}>♥ Hearts</option>
              <option value="1" ${c.strain === "1" ? "selected" : ""}>♦ Diamonds</option>
              <option value="0" ${c.strain === "0" ? "selected" : ""}>♣ Clubs</option>
              <option value="passed" ${c.strain === "passed" ? "selected" : ""}>Passed Out</option>
            </select>
          </label>
          <label>Declarer
            <select id="fltDeclarer">
              <option value="any" ${c.declarerSeat === "any" ? "selected" : ""}>Any</option>
              ${SEAT_NAMES.map((n, i) => `<option value="${i}" ${c.declarerSeat === String(i) ? "selected" : ""}>${n}</option>`).join("")}
            </select>
          </label>
          <label>Vulnerability
            <select id="fltVul">
              ${["any", "None", "NS", "EW", "Both"].map((v) => `<option value="${v}" ${c.vulnerability === v ? "selected" : ""}>${v === "any" ? "Any" : v}</option>`).join("")}
            </select>
          </label>
          <label>Min Level <input id="fltMinLvl" type="number" min="1" max="7" value="${escapeAttr(c.minLevel)}" /></label>
          <label>Max Level <input id="fltMaxLvl" type="number" min="1" max="7" value="${escapeAttr(c.maxLevel)}" /></label>
          <label>Metric Seat
            <select id="fltMSeat">
              ${SEAT_NAMES.map((n, i) => `<option value="${i}" ${c.metricSeat === String(i) ? "selected" : ""}>${n}</option>`).join("")}
            </select>
          </label>
          <label>Metric Type
            <select id="fltMType">
              <option value="hcp" ${c.metricType === "hcp" ? "selected" : ""}>HCP</option>
              <option value="tp" ${c.metricType === "tp" ? "selected" : ""}>Total Points</option>
              <option value="kr" ${c.metricType === "kr" ? "selected" : ""}>Kaplan-Rubens</option>
              <option value="ltc" ${c.metricType === "ltc" ? "selected" : ""}>LTC</option>
              <option value="zar" ${c.metricType === "zar" ? "selected" : ""}>Zar Points</option>
            </select>
          </label>
          <label>Metric Min <input id="fltMMin" type="number" step="0.5" value="${escapeAttr(c.metricMin)}" /></label>
          <label>Metric Max <input id="fltMMax" type="number" step="0.5" value="${escapeAttr(c.metricMax)}" /></label>
        </div>
        <div class="filter-actions">
          <label class="checkbox-inline"><input type="checkbox" id="fltHiLite" ${c.highlightedOnly ? "checked" : ""} /> Highlighted deals only</label>
          <div class="btn-group">
            <button class="btn btn-primary" id="btnApplyFilter">Apply Filter (${matched.length})</button>
            <button class="btn" id="btnClearFilter">Clear All</button>
          </div>
        </div>
      </div>

      <div class="card-panel">
        <div class="panel-header">
          <h3>Filter Report Summary</h3>
          <div class="btn-group">
            <select id="selReportGroup">
              <option value="opening" ${appState.reportGroupBy === "opening" ? "selected" : ""}>Group by: Opening Bid</option>
              <option value="contract" ${appState.reportGroupBy === "contract" ? "selected" : ""}>Group by: Final Contract</option>
              <option value="strain" ${appState.reportGroupBy === "strain" ? "selected" : ""}>Group by: Strain</option>
              <option value="declarer" ${appState.reportGroupBy === "declarer" ? "selected" : ""}>Group by: Declarer</option>
              <option value="vul" ${appState.reportGroupBy === "vul" ? "selected" : ""}>Group by: Vulnerability</option>
              <option value="hcp" ${appState.reportGroupBy === "hcp" ? "selected" : ""}>Group by: Declarer HCP</option>
            </select>
            <button class="btn" id="btnExportReportCsv">Export Report CSV</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Group</th><th>Deals</th><th>% Made</th><th>Avg DD Diff</th>
                <th>Total IMPs</th><th>Avg IMPs</th><th>Avg HCP</th><th>Avg KR</th><th>Avg LTC</th><th>Avg Zar</th>
              </tr>
            </thead>
            <tbody>${reportHtml || `<tr><td colspan="10" class="muted">No matching deals.</td></tr>`}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const sync = () => {
    appState.filterCriteria = {
      playerQuery: container.querySelector("#fltPlayer").value,
      openingBid: container.querySelector("#fltOpening").value,
      auctionPattern: container.querySelector("#fltAuction").value,
      strain: container.querySelector("#fltStrain").value,
      declarerSeat: container.querySelector("#fltDeclarer").value,
      vulnerability: container.querySelector("#fltVul").value,
      minLevel: container.querySelector("#fltMinLvl").value,
      maxLevel: container.querySelector("#fltMaxLvl").value,
      metricSeat: container.querySelector("#fltMSeat").value,
      metricType: container.querySelector("#fltMType").value,
      metricMin: container.querySelector("#fltMMin").value,
      metricMax: container.querySelector("#fltMMax").value,
      highlightedOnly: container.querySelector("#fltHiLite").checked,
      doubled: "any",
    };
    renderFilterReport();
  };

  container.querySelectorAll("input, select").forEach((el) => {
    if (el.id === "selReportGroup") return;
    el.addEventListener("change", sync);
  });
  container.querySelector("#selReportGroup")?.addEventListener("change", (e) => {
    appState.reportGroupBy = e.target.value;
    renderFilterReport();
  });
  container.querySelector("#btnApplyFilter")?.addEventListener("click", () => {
    const filtered = filterDeals(appState.deals, appState.filterCriteria);
    appState.filteredIds = new Set(filtered.map((d) => d.id));
    if (filtered.length) {
      switchTab("solver");
      selectDeal(filtered[0].id);
    } else {
      renderAll();
    }
    setStatus(`Filter active: showing ${filtered.length} of ${appState.deals.length} deals.`);
  });
  container.querySelector("#btnClearFilter")?.addEventListener("click", () => {
    appState.filteredIds = null;
    appState.filterCriteria = defaultFilterCriteria();
    renderAll();
    setStatus("Filters cleared.");
  });
  container.querySelector("#btnExportReportCsv")?.addEventListener("click", () => {
    const header = "Group,Deals,% Made,Avg DD Diff,Total IMPs,Avg IMPs,Avg HCP,Avg KR,Avg LTC,Avg Zar";
    const lines = [header, ...reportRows.map((r) => [
      `"${r.group}"`, r.count, r.madePct ?? "", r.avgDiff ?? "", r.totalImps ?? "", r.avgImps ?? "",
      r.avgHcp, r.avgKr, r.avgLtc, r.avgZar,
    ].join(","))];
    downloadFile("filter-report.csv", lines.join("\n") + "\n", "text/csv");
  });
}

function openContractModal(deal) {
  const modal = document.getElementById("contractModal");
  const cur = appState.play.contract || deal.contract || { level: 3, denomination: 4, doubled: 0 };
  const dec = appState.play.declarer ?? deal.declarer ?? SOUTH;
  modal.querySelector("#mcLevel").value = String(cur.level);
  modal.querySelector("#mcDenom").value = String(cur.denomination);
  modal.querySelector("#mcDeclarer").value = String(dec);
  modal.querySelector("#mcDoubled").value = String(cur.doubled || 0);
  modal.showModal();
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function switchTab(tab) {
  appState.activeTab = tab;
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.tab === tab);
  });
  document.querySelectorAll(".tab-pane").forEach((pane) => {
    pane.classList.toggle("is-active", pane.id === `tab-${tab}`);
  });
  if (tab === "scoreboard") renderScoreboard();
  else if (tab === "filter") renderFilterReport();
  else if (tab === "custom") customDealer.render();
  else renderSolver();
}

function renderAll() {
  renderSolver();
  if (appState.activeTab === "scoreboard") renderScoreboard();
  if (appState.activeTab === "filter") renderFilterReport();
}

async function importBridgeText(text, sourceLabel = "import") {
  let imported = parseBridgeText(text);
  if (!imported.length) {
    setStatus(`No valid bridge deals found in ${sourceLabel}.`, true);
    return;
  }
  let skipped = 0;
  if (appState.settings.removeDuplicates) {
    const seen = new Set(appState.deals.map((d) => `${d.board}|${d.hands.map((h) => h.join(",")).join("|")}`));
    const unique = [];
    for (const d of imported) {
      const key = `${d.board}|${d.hands.map((h) => h.join(",")).join("|")}`;
      if (seen.has(key)) { skipped += 1; continue; }
      seen.add(key);
      unique.push(d);
    }
    imported = unique;
  }
  if (!imported.length) {
    setStatus(`All deals from ${sourceLabel} were duplicates (${skipped} skipped).`);
    return;
  }
  appState.deals = [...imported, ...appState.deals];
  appState.filteredIds = null;
  persistState();
  setStatus(`Imported ${imported.length} deal(s) from ${sourceLabel}${skipped ? ` (${skipped} duplicate(s) skipped)` : ""}.`);
  switchTab("solver");
  await selectDeal(imported[0].id);
}

function populateSettingsModal(modal) {
  const s = appState.settings;
  const langSel = modal.querySelector("#optLanguage");
  if (langSel && !langSel.options.length) {
    langSel.innerHTML = LANGUAGES.map((l) => `<option value="${l.code}">${escapeHtml(l.name)}</option>`).join("");
  }
  if (langSel) langSel.value = s.language || "EN";
  modal.querySelector("#optSuits4Color").checked = Boolean(s.suits4Color);
  modal.querySelector("#optShow4Hands").checked = Boolean(s.showAll4Hands);
  modal.querySelector("#optShowComments").checked = Boolean(s.showComments);
  modal.querySelector("#optDisplayHcp").checked = Boolean(s.displayHcp);
  modal.querySelector("#optShowEvent").checked = Boolean(s.showEvent);
  modal.querySelector("#optShowDd").checked = Boolean(appState.showDdOverlays);
  modal.querySelector("#optRedNonDd").checked = Boolean(s.redNonDd);
  modal.querySelector("#optSlideCards").checked = Boolean(s.slideCards);
  modal.querySelector("#optAutoPlay").checked = Boolean(s.autoPlayOpponents);
  modal.querySelector("#optRemoveDupes").checked = Boolean(s.removeDuplicates);
  modal.querySelector("#optColorScheme").value = s.colorScheme || "slate";
  modal.querySelector("#optCardStyle").value = s.cardStyle || "compact";
  modal.querySelector("#optPrintDd").checked = Boolean(s.printDd);
  modal.querySelector("#optPrintBidding").checked = Boolean(s.printBidding);
  modal.querySelector("#optPrintPlay").checked = Boolean(s.printPlay);
  modal.querySelector("#optPrintBoardData").checked = Boolean(s.printBoardData);
  modal.querySelector("#optPrintHcp").checked = Boolean(s.printHcp);
  modal.querySelector("#optPrintNames").checked = Boolean(s.printNames);
  modal.querySelector("#optPrint4Color").checked = Boolean(s.print4Color);
}

async function bootstrap() {
  loadInitialDeals();
  applySettingsToDom();

  customDealer = new CustomDealerController(document.getElementById("tab-custom"), {
    onSaveDeal: async (deal, { replaceExisting }) => {
      if (replaceExisting) {
        const idx = appState.deals.findIndex((d) => d.id === deal.id);
        if (idx >= 0) appState.deals[idx] = deal;
        else appState.deals.unshift(deal);
      } else {
        appState.deals.unshift(deal);
      }
      appState.filteredIds = null;
      persistState();
      switchTab("solver");
      await selectDeal(deal.id);
      setStatus(`Saved custom Board #${deal.board}.`);
    },
  });

  // Unified top-level dropdown menus (File, Settings, Help)
  const closeAllMenus = () => {
    document.querySelectorAll("[data-menu-panel]").forEach((p) => { p.hidden = true; });
    document.querySelectorAll("[data-menu-trigger]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  };
  document.querySelectorAll("[data-menu-trigger]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const name = btn.dataset.menuTrigger;
      const panel = document.querySelector(`[data-menu-panel="${name}"]`);
      const willOpen = panel ? panel.hidden : false;
      closeAllMenus();
      if (panel && willOpen) {
        panel.hidden = false;
        btn.setAttribute("aria-expanded", "true");
      }
    });
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-menu-wrap]")) closeAllMenus();
  });
  document.querySelectorAll("[data-menu-panel] .dropdown-item").forEach((item) => {
    item.addEventListener("click", () => closeAllMenus());
  });

  // Brand click returns to Solver table
  const brandHome = document.getElementById("brandHome");
  brandHome?.addEventListener("click", () => switchTab("solver"));
  brandHome?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); switchTab("solver"); }
  });

  // Top nav tabs (clicking active Scoreboard/Filter toggles back to Solver, like original DDS)
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      if (btn.classList.contains("nav-tab") && appState.activeTab === target && target !== "solver") {
        switchTab("solver");
      } else {
        switchTab(target);
      }
    });
  });

  // Top-level Change Contract menu item
  document.getElementById("btnMenuChangeContract")?.addEventListener("click", () => {
    const deal = getCurrentDeal();
    if (deal) {
      switchTab("solver");
      openContractModal(deal);
    }
  });

  // Settings menu quick Bottom Player selector
  document.querySelectorAll("[data-bottom-seat]").forEach((btn) => {
    btn.addEventListener("click", () => {
      appState.bottomSeat = Number(btn.dataset.bottomSeat);
      persistState();
      switchTab("solver");
      setStatus(`Bottom player set to ${SEAT_NAMES[appState.bottomSeat]}.`);
    });
  });

  // File open
  const fileInput = document.getElementById("fileInput");
  document.getElementById("btnOpenFile").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    await importBridgeText(text, file.name);
    fileInput.value = "";
  });

  // Drag & drop PBN/LIN
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    await importBridgeText(await file.text(), file.name);
  });

  // Paste modal
  const pasteModal = document.getElementById("pasteModal");
  document.getElementById("btnPasteOpen").addEventListener("click", () => {
    pasteModal.querySelector("#pasteText").value = "";
    pasteModal.showModal();
  });
  pasteModal.querySelector("#btnPasteCancel").addEventListener("click", () => pasteModal.close());
  pasteModal.querySelector("#btnPasteConfirm").addEventListener("click", async () => {
    const text = pasteModal.querySelector("#pasteText").value;
    pasteModal.close();
    await importBridgeText(text, "clipboard");
  });

  // Contract modal
  const contractModal = document.getElementById("contractModal");
  contractModal.querySelector("#mcCancel").addEventListener("click", () => contractModal.close());
  contractModal.querySelector("#mcApply").addEventListener("click", async () => {
    const deal = getCurrentDeal();
    const level = Number(contractModal.querySelector("#mcLevel").value);
    const denomination = Number(contractModal.querySelector("#mcDenom").value);
    const declarer = Number(contractModal.querySelector("#mcDeclarer").value);
    const doubled = Number(contractModal.querySelector("#mcDoubled").value);
    contractModal.close();
    resetPlayForDeal(deal, { level, denomination, doubled }, declarer);
    renderSolver();
    await solveCurrentPosition();
  });

  // Export & utility buttons
  document.getElementById("btnExportPbn").addEventListener("click", () => {
    downloadFile("dds-deals.pbn", exportPbn(getVisibleDeals()), "text/plain");
  });
  document.getElementById("btnExportLin").addEventListener("click", () => {
    const d = getCurrentDeal();
    if (d) downloadFile(`board-${d.board}.lin`, exportLin(d), "text/plain");
  });
  document.getElementById("btnExportCsv").addEventListener("click", () => {
    downloadFile("dds-scoreboard.csv", exportCsv(getVisibleDeals()), "text/csv");
  });
  document.getElementById("btnPrint").addEventListener("click", () => window.print());
  document.getElementById("btnResetSamples").addEventListener("click", async () => {
    appState.deals = parseBridgeText(SAMPLE_PBN);
    appState.filteredIds = null;
    appState.filterCriteria = defaultFilterCriteria();
    persistState();
    switchTab("solver");
    await selectDeal(appState.deals[0].id);
    setStatus("Reset to built-in sample deals.");
  });

  // Settings modal
  const settingsModal = document.getElementById("settingsModal");
  const openSettings = ({ focusLanguage = false } = {}) => {
    populateSettingsModal(settingsModal);
    settingsModal.showModal();
    if (focusLanguage) {
      settingsModal.querySelector("#optLanguage")?.focus();
    }
  };
  document.getElementById("btnSettingsOpen").addEventListener("click", () => openSettings());
  document.getElementById("btnSettingsLang")?.addEventListener("click", () => openSettings({ focusLanguage: true }));
  settingsModal.querySelector("#btnSettingsCancel").addEventListener("click", () => settingsModal.close());
  settingsModal.querySelector("#btnSettingsReset").addEventListener("click", () => {
    appState.settings = { ...DEFAULT_SETTINGS };
    appState.showDdOverlays = true;
    populateSettingsModal(settingsModal);
  });
  settingsModal.querySelector("#btnSettingsSave").addEventListener("click", async () => {
    appState.settings = {
      language: settingsModal.querySelector("#optLanguage").value || "EN",
      suits4Color: settingsModal.querySelector("#optSuits4Color").checked,
      showAll4Hands: settingsModal.querySelector("#optShow4Hands").checked,
      showComments: settingsModal.querySelector("#optShowComments").checked,
      displayHcp: settingsModal.querySelector("#optDisplayHcp").checked,
      showEvent: settingsModal.querySelector("#optShowEvent").checked,
      redNonDd: settingsModal.querySelector("#optRedNonDd").checked,
      slideCards: settingsModal.querySelector("#optSlideCards").checked,
      autoPlayOpponents: settingsModal.querySelector("#optAutoPlay").checked,
      removeDuplicates: settingsModal.querySelector("#optRemoveDupes").checked,
      colorScheme: settingsModal.querySelector("#optColorScheme").value,
      cardStyle: settingsModal.querySelector("#optCardStyle").value,
      printDd: settingsModal.querySelector("#optPrintDd").checked,
      printBidding: settingsModal.querySelector("#optPrintBidding").checked,
      printPlay: settingsModal.querySelector("#optPrintPlay").checked,
      printBoardData: settingsModal.querySelector("#optPrintBoardData").checked,
      printHcp: settingsModal.querySelector("#optPrintHcp").checked,
      printNames: settingsModal.querySelector("#optPrintNames").checked,
      print4Color: settingsModal.querySelector("#optPrint4Color").checked,
    };
    appState.showDdOverlays = settingsModal.querySelector("#optShowDd").checked;
    settingsModal.close();
    applySettingsToDom();
    persistState();
    renderAll();
    if (appState.showDdOverlays) await solveCurrentPosition();
    setStatus("Settings saved.");
  });

  // Help modal
  const helpModal = document.getElementById("helpModal");
  const helpDropdown = document.getElementById("helpDropdown");
  const selectHelpTab = (target) => {
    helpModal.querySelectorAll("[data-help-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.helpTab === target));
    helpModal.querySelectorAll("[data-help-pane]").forEach((p) => p.classList.toggle("is-active", p.dataset.helpPane === target));
  };
  const openHelp = (tab = "guide") => {
    closeAllMenus();
    selectHelpTab(tab);
    helpModal.showModal();
  };
  helpDropdown.querySelectorAll("[data-help-open-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openHelp(btn.dataset.helpOpenTab));
  });
  helpModal.querySelector("#btnHelpClose").addEventListener("click", () => helpModal.close());
  helpModal.querySelector("#btnHelpCloseTop").addEventListener("click", () => helpModal.close());
  helpModal.querySelectorAll("[data-help-tab]").forEach((btn) => {
    btn.addEventListener("click", () => selectHelpTab(btn.dataset.helpTab));
  });

  // Download Results modal
  const downloadModal = document.getElementById("downloadModal");
  const BBO_USERS_KEY = "dds_noserver_bbo_users_v1";
  const setDlStatus = (msg, isError = false) => {
    const el = downloadModal.querySelector("#dlModalStatus");
    if (!el) return;
    el.textContent = msg;
    el.classList.toggle("is-error", isError);
  };
  const loadBboHistory = () => {
    try {
      const arr = JSON.parse(localStorage.getItem(BBO_USERS_KEY) || "[]");
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  };
  const saveBboUser = (user) => {
    const u = user.trim();
    if (!u) return;
    const list = [u, ...loadBboHistory().filter((x) => x.toLowerCase() !== u.toLowerCase())].slice(0, 12);
    try { localStorage.setItem(BBO_USERS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
    renderBboHistory();
  };
  const renderBboHistory = () => {
    const dl = downloadModal.querySelector("#dlBboHistory");
    if (!dl) return;
    dl.innerHTML = loadBboHistory().map((u) => `<option value="${escapeAttr(u)}"></option>`).join("");
  };
  const fetchRemoteBridgeUrl = async (rawUrl) => {
    const url = rawUrl.trim();
    if (!url) { setDlStatus("Please enter a URL first.", true); return; }
    // If it already embeds a BBO lin= payload, parse directly without network fetch!
    if (/[?&]lin=/i.test(url)) {
      downloadModal.close();
      await importBridgeText(url, "BBO Handviewer URL");
      return;
    }
    setDlStatus(`Fetching ${url}...`);
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const parsed = parseBridgeText(text);
      if (!parsed.length) {
        setDlStatus("URL loaded, but no PBN/LIN deals were found in the response.", true);
        return;
      }
      downloadModal.close();
      await importBridgeText(text, url);
    } catch (err) {
      setDlStatus(`Direct browser fetch blocked or failed (${err?.message || err}). Click "Open URL in New Tab", save the file, and drag & drop it here.`, true);
    }
  };

  document.getElementById("btnDownloadOpen").addEventListener("click", () => {
    renderBboHistory();
    const hist = loadBboHistory();
    const inp = downloadModal.querySelector("#dlBboUser");
    if (inp && !inp.value && hist.length) inp.value = hist[0];
    setDlStatus("");
    downloadModal.showModal();
  });
  downloadModal.querySelector("#btnDownloadClose").addEventListener("click", () => downloadModal.close());
  downloadModal.querySelector("#btnDownloadCloseTop").addEventListener("click", () => downloadModal.close());
  downloadModal.querySelectorAll("[data-dl-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.dlTab;
      downloadModal.querySelectorAll("[data-dl-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.dlTab === target));
      downloadModal.querySelectorAll("[data-dl-pane]").forEach((p) => p.classList.toggle("is-active", p.dataset.dlPane === target));
      setDlStatus("");
    });
  });

  downloadModal.querySelector("#btnDlOpenBbo").addEventListener("click", () => {
    const user = downloadModal.querySelector("#dlBboUser").value.trim();
    if (!user) { setDlStatus("BBO Username cannot be blank.", true); return; }
    saveBboUser(user);
    const days = Number(downloadModal.querySelector("#dlBboPeriod").value) || 7;
    const endSec = Math.floor(Date.now() / 1000);
    const startSec = endSec - days * 86400;
    const url = `https://www.bridgebase.com/myhands/hands.php?username=${encodeURIComponent(user)}&start_time=${startSec}&end_time=${endSec}`;
    window.open(url, "_blank", "noopener,noreferrer");
    setDlStatus(`Opened BBO MyHands for "${user}" (last ${days} day(s)). Save the page as HTML or copy a Handviewer link to import.`);
  });
  downloadModal.querySelector("#btnDlImportBboFile").addEventListener("click", () => {
    downloadModal.close();
    fileInput.click();
  });
  downloadModal.querySelector("#btnDlImportBboUrl").addEventListener("click", async () => {
    const val = downloadModal.querySelector("#dlBboLinUrl").value.trim();
    if (!val) { setDlStatus("Paste a BBO Handviewer URL or LIN string first.", true); return; }
    downloadModal.close();
    await importBridgeText(val, "BBO Handviewer URL");
  });
  downloadModal.querySelector("#btnDlFetchPbn").addEventListener("click", () => {
    fetchRemoteBridgeUrl(downloadModal.querySelector("#dlPbnUrl").value);
  });
  downloadModal.querySelector("#btnDlOpenPbnTab").addEventListener("click", () => {
    const url = downloadModal.querySelector("#dlPbnUrl").value.trim();
    if (!url) { setDlStatus("Please enter a URL first.", true); return; }
    window.open(url, "_blank", "noopener,noreferrer");
  });
  downloadModal.querySelector("#btnDlAcblImport").addEventListener("click", () => {
    fetchRemoteBridgeUrl(downloadModal.querySelector("#dlAcblUrl").value);
  });
  downloadModal.querySelector("#btnDlOpenCustom").addEventListener("click", () => {
    downloadModal.close();
    switchTab("custom");
  });

  // Global keyboard shortcuts (Esc menus, F1 comments, F6 4-hands, Arrows, Ctrl/Cmd+Z undo, ? help)
  document.addEventListener("keydown", async (e) => {
    if (e.key === "Escape") {
      const anyMenuOpen = [...document.querySelectorAll("[data-menu-panel]")].some((p) => !p.hidden);
      if (anyMenuOpen) {
        closeAllMenus();
        e.preventDefault();
        return;
      }
    }
    const tag = document.activeElement?.tagName;
    const inField = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    if (e.key === "F1") {
      e.preventDefault();
      appState.settings.showComments = !appState.settings.showComments;
      persistState();
      renderSolver();
      setStatus(`Deal notes ${appState.settings.showComments ? "shown" : "hidden"} (F1).`);
      return;
    }
    if (e.key === "F6") {
      e.preventDefault();
      appState.settings.showAll4Hands = !appState.settings.showAll4Hands;
      persistState();
      renderSolver();
      setStatus(`All 4 hands ${appState.settings.showAll4Hands ? "shown" : "hidden (declarer practice)"} (F6).`);
      return;
    }
    if (inField) return;
    if (e.key === "?") {
      e.preventDefault();
      openHelp();
    } else if (e.key === "ArrowLeft" && appState.activeTab === "solver") {
      const list = getVisibleDeals();
      const idx = list.findIndex((d) => d.id === appState.currentDealId);
      if (idx > 0) selectDeal(list[idx - 1].id);
    } else if (e.key === "ArrowRight" && appState.activeTab === "solver") {
      const list = getVisibleDeals();
      const idx = list.findIndex((d) => d.id === appState.currentDealId);
      if (idx >= 0 && idx < list.length - 1) selectDeal(list[idx + 1].id);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && appState.activeTab === "solver") {
      e.preventDefault();
      undoLastCard();
      renderSolver();
      await solveCurrentPosition();
    }
  });

  // Init DDS WASM and load initial deal
  const firstDeal = getCurrentDeal();
  resetPlayForDeal(firstDeal);
  renderAll();
  setStatus("Initializing client-side DDS WebAssembly...");
  try {
    await dds.init();
    setStatus("DDS WebAssembly ready (100% client-side, no server required).");
    if (firstDeal) {
      await ensureDealDdTable(firstDeal);
      renderAll();
      await solveCurrentPosition();
    }
  } catch (err) {
    setStatus(`DDS WASM unavailable: ${err?.message || err}`, true);
  }
}

bootstrap();
