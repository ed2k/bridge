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
  RANK_CHARS,
  cardSuit,
  cardRank,
  makeCard,
  sortHandDesc,
  formatContract,
  parseCardToken,
} from "./bridge-core.js";
import { parseBridgeText, exportPbn } from "./parsers.js";
import { DDSEngine } from "./dds-engine.js";
import {
  defaultTpAdjustments,
  cloneTpAdjustments,
  computeLcHandStats,
} from "./lc-eval.js";
import {
  SUIT_PAIRS,
  REL_OPS,
  createDefaultPattern,
  clonePattern,
  createDefaultSeatConfig,
  cloneSeatConfig,
  formatHandSummary,
  validateHandsConfig,
  getBuiltinPatternPresets,
  loadUserPatternLibrary,
  saveUserPatternPreset,
  deleteUserPatternPreset,
} from "./lc-dealer.js";
import {
  runOpeningLeadSim,
  runBiddingSim,
  computeTrickDistribution,
  computeCompareBids,
  computeInviteAnalysis,
  computeSlamAnalysis,
  computeAllImpsMatrix,
  exportSimDealsCsv,
} from "./lc-sim.js";

const LC_STORAGE_KEY = "lc_noserver_state_v1";
const DDS_STORAGE_KEY = "dds_noserver_state_v1";

const dds = new DDSEngine();

function parseCardsList(tokens) {
  return sortHandDesc(tokens.map(parseCardToken).filter((c) => c != null));
}

function createInitialSeatConfigs() {
  const n = createDefaultSeatConfig(NORTH);
  const e = createDefaultSeatConfig(EAST);
  const s = createDefaultSeatConfig(SOUTH);
  const w = createDefaultSeatConfig(WEST);

  // Default Opening Lead example: South fixed 13-card hand vs East 3NT (15-17 Bal), West 10-12 Bal
  s.usePatterns = false;
  s.fixedCards = parseCardsList([
    "SQ", "SJ", "S8", "S4",
    "HK", "H9", "H5",
    "DT", "D7", "D3",
    "CQ", "C8", "C4",
  ]);
  e.patternName = "1NT Opener (15-17 Bal)";
  e.patterns[0].hcp = "15-17";
  e.patterns[0].balanced = true;
  e.patterns[0].bal5Major = true;

  w.patternName = "3NT Raise (10-12 Bal)";
  w.patterns[0].hcp = "10-12";
  w.patterns[0].balanced = true;

  return [n, e, s, w];
}

const state = {
  mode: "lead", // lead | bidding
  seatConfigs: createInitialSeatConfigs(),
  leadContract: { level: 3, denomination: NT, doubled: 0 },
  contractA: { level: 2, denomination: SPADES, doubled: 0 },
  decA: SOUTH,
  contractB: { level: 4, denomination: SPADES, doubled: 0 },
  decB: SOUTH,
  vulnerability: "None",
  dealer: NORTH,
  dealCount: 50,
  bruteForce: false,
  adjustments: defaultTpAdjustments(),

  // Simulation runtime & results
  running: false,
  abortCtrl: null,
  deals: [],
  importedDeals: null,
  leadRows: [],
  leadSortCol: "avgDefTricks",
  leadSortAsc: false,
  lastStats: null,

  // Bidding Decisions UI substate
  bidTab: "compare", // exact | atleast | compare | invite | accept | slam | allimps
  distDeclarer: SOUTH,
  gameTry: "tp", // tp | lsgt | ssgt | cc | ltc
  trySuit: CLUBS,
  acceptThreshold: null,
  xIfDown2: true,
  acceptMetric: "imps", // imps | score | made | count
  rkcKeysNeeded: 4,
  rkcNeedQueen: false,

  // Preview modal substate
  previewSeat: "all", // all | 0 | 1 | 2 | 3
  previewSortBy: "length", // length | rank
  previewSortCol: "board",
  previewSortAsc: true,
};

// Active modal working copies
let hmSeat = NORTH;
let hmDraft = null;
let hmPatIndex = 0;
let tpDraft = null;

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escAttr(s) {
  return esc(s).replace(/"/g, "&quot;");
}

function setStatus(text, isError = false) {
  const el = document.getElementById("lcStatusBar");
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("is-error", isError);
}

function persistState() {
  try {
    localStorage.setItem(LC_STORAGE_KEY, JSON.stringify({
      mode: state.mode,
      seatConfigs: state.seatConfigs,
      leadContract: state.leadContract,
      contractA: state.contractA,
      decA: state.decA,
      contractB: state.contractB,
      decB: state.decB,
      vulnerability: state.vulnerability,
      dealer: state.dealer,
      dealCount: state.dealCount,
      bruteForce: state.bruteForce,
      adjustments: state.adjustments,
      bidTab: state.bidTab,
      gameTry: state.gameTry,
      trySuit: state.trySuit,
      xIfDown2: state.xIfDown2,
      acceptMetric: state.acceptMetric,
      rkcKeysNeeded: state.rkcKeysNeeded,
      rkcNeedQueen: state.rkcNeedQueen,
    }));
  } catch {
    // Ignore quota errors
  }
}

function loadSavedState() {
  try {
    const raw = localStorage.getItem(LC_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.mode === "lead" || saved.mode === "bidding") state.mode = saved.mode;
    if (Array.isArray(saved.seatConfigs) && saved.seatConfigs.length === 4) {
      state.seatConfigs = saved.seatConfigs.map(cloneSeatConfig);
    }
    if (saved.leadContract) state.leadContract = saved.leadContract;
    if (saved.contractA) state.contractA = saved.contractA;
    if (saved.decA != null) state.decA = saved.decA;
    if (saved.contractB) state.contractB = saved.contractB;
    if (saved.decB != null) state.decB = saved.decB;
    if (saved.vulnerability) state.vulnerability = saved.vulnerability;
    if (saved.dealer != null) state.dealer = saved.dealer;
    if (saved.dealCount) state.dealCount = saved.dealCount;
    if (saved.bruteForce != null) state.bruteForce = Boolean(saved.bruteForce);
    if (saved.adjustments) state.adjustments = cloneTpAdjustments(saved.adjustments);
    if (saved.bidTab) state.bidTab = saved.bidTab;
    if (saved.gameTry) state.gameTry = saved.gameTry;
    if (saved.trySuit != null) state.trySuit = saved.trySuit;
    if (saved.xIfDown2 != null) state.xIfDown2 = Boolean(saved.xIfDown2);
    if (saved.acceptMetric) state.acceptMetric = saved.acceptMetric;
    if (saved.rkcKeysNeeded != null) state.rkcKeysNeeded = saved.rkcKeysNeeded;
    if (saved.rkcNeedQueen != null) state.rkcNeedQueen = Boolean(saved.rkcNeedQueen);
  } catch {
    // Use defaults
  }
}

function applySharedThemeFromDds() {
  try {
    const raw = localStorage.getItem(DDS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const s = parsed?.settings;
    if (!s) return;
    if (s.colorScheme) document.body.dataset.theme = s.colorScheme;
    document.body.classList.toggle("suits-4color", Boolean(s.suits4Color));
  } catch {
    // ignore
  }
}

function downloadTextFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ===========================
   MAIN RENDERING
   =========================== */

function renderCompass() {
  const root = document.getElementById("lcCompass");
  const hint = document.getElementById("lcSetupHint");
  if (hint) {
    hint.textContent = state.mode === "lead"
      ? "South is the fixed opening leader; East is declarer."
      : (state.importedDeals
          ? `Using ${state.importedDeals.length} imported PBN/LIN deals (click Clear All to switch back to generated deals).`
          : "Define fixed hands or pattern constraints for any seat, then run Bidding Decisions.");
  }

  const posMap = { [NORTH]: "pos-n", [WEST]: "pos-w", [EAST]: "pos-e", [SOUTH]: "pos-s" };
  const seatCards = [NORTH, WEST, EAST, SOUTH].map((seat) => {
    const cfg = state.seatConfigs[seat];
    const modeLabel = cfg.usePatterns
      ? (cfg.patterns.length > 1 ? `${cfg.patterns.length} Patterns` : "Pattern")
      : `Fixed (${cfg.fixedCards.length}/13)`;
    const roleNote = state.mode === "lead"
      ? (seat === SOUTH ? " · Leader" : seat === EAST ? " · Declarer" : "")
      : "";
    return `
      <div class="lc-seat-card ${posMap[seat]}">
        <div class="lc-seat-top">
          <strong>${SEAT_NAMES[seat]}${roleNote}</strong>
          <span class="lc-seat-tag">${esc(modeLabel)}</span>
        </div>
        <div class="lc-seat-summary">${esc(formatHandSummary(cfg))}</div>
        <button class="btn btn-sm" data-define-seat="${seat}">Define ${SEAT_NAMES[seat]}</button>
      </div>
    `;
  }).join("");

  const centerText = state.mode === "lead"
    ? `<strong>${esc(formatContract(state.leadContract, EAST))}</strong><span class="muted" style="font-size:12px">Vul: ${state.vulnerability}</span><span class="muted" style="font-size:11px">South leads</span>`
    : `<strong>${esc(formatContract(state.contractA, state.decA))} vs ${esc(formatContract(state.contractB, state.decB))}</strong><span class="muted" style="font-size:12px">Vul: ${state.vulnerability}</span>`;

  root.innerHTML = `
    ${seatCards}
    <div class="lc-compass-center">${centerText}</div>
  `;

  root.querySelectorAll("[data-define-seat]").forEach((btn) => {
    btn.addEventListener("click", () => openHandModal(Number(btn.dataset.defineSeat)));
  });
}

function renderContractRow(prefix, label, contract, declarer, lockDeclarer = false) {
  const levels = [1, 2, 3, 4, 5, 6, 7]
    .map((l) => `<option value="${l}" ${contract.level === l ? "selected" : ""}>${l}</option>`)
    .join("");
  const denoms = [
    [NT, "NT"], [SPADES, "♠ S"], [HEARTS, "♥ H"], [DIAMONDS, "♦ D"], [CLUBS, "♣ C"],
  ].map(([val, txt]) => `<option value="${val}" ${contract.denomination === val ? "selected" : ""}>${txt}</option>`).join("");
  const decls = SEAT_NAMES
    .map((n, i) => `<option value="${i}" ${declarer === i ? "selected" : ""}>${n}</option>`)
    .join("");
  const dbls = [[0, "Undbl"], [1, "X"], [2, "XX"]]
    .map(([val, txt]) => `<option value="${val}" ${(contract.doubled || 0) === val ? "selected" : ""}>${txt}</option>`)
    .join("");

  return `
    <div class="lc-contract-row">
      <label>${esc(label)}</label>
      <select id="${prefix}Level" title="Level">${levels}</select>
      <select id="${prefix}Denom" title="Strain">${denoms}</select>
      <select id="${prefix}Decl" title="Declarer" ${lockDeclarer ? "disabled" : ""}>${decls}</select>
      <select id="${prefix}Dbl" title="Doubled">${dbls}</select>
    </div>
  `;
}

function renderControls() {
  document.querySelectorAll("[data-lc-mode]").forEach((btn) => {
    const active = btn.dataset.lcMode === state.mode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });

  document.getElementById("lcControlsTitle").textContent =
    state.mode === "lead" ? "Opening Lead Simulation" : "Bidding Decisions Simulation";

  const area = document.getElementById("lcContractsArea");
  if (state.mode === "lead") {
    area.innerHTML = renderContractRow("lcLead", "Contract", state.leadContract, EAST, true);
    const bindLead = () => {
      state.leadContract = {
        level: Number(document.getElementById("lcLeadLevel").value),
        denomination: Number(document.getElementById("lcLeadDenom").value),
        doubled: Number(document.getElementById("lcLeadDbl").value),
      };
      persistState();
      renderCompass();
    };
    ["lcLeadLevel", "lcLeadDenom", "lcLeadDbl"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", bindLead);
    });
  } else {
    area.innerHTML =
      renderContractRow("lcA", "Contract A", state.contractA, state.decA, false)
      + renderContractRow("lcB", "Contract B", state.contractB, state.decB, false);
    const bindAB = () => {
      state.contractA = {
        level: Number(document.getElementById("lcALevel").value),
        denomination: Number(document.getElementById("lcADenom").value),
        doubled: Number(document.getElementById("lcADbl").value),
      };
      state.decA = Number(document.getElementById("lcADecl").value);
      state.contractB = {
        level: Number(document.getElementById("lcBLevel").value),
        denomination: Number(document.getElementById("lcBDenom").value),
        doubled: Number(document.getElementById("lcBDbl").value),
      };
      state.decB = Number(document.getElementById("lcBDecl").value);
      state.acceptThreshold = null;
      persistState();
      renderCompass();
      renderResults();
    };
    ["lcALevel", "lcADenom", "lcADecl", "lcADbl", "lcBLevel", "lcBDenom", "lcBDecl", "lcBDbl"].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", bindAB);
    });
  }

  document.getElementById("lcDealCount").value = String(state.dealCount);
  document.getElementById("lcVul").value = state.vulnerability;
  document.getElementById("lcDealer").value = String(state.dealer);
  document.getElementById("lcBruteForce").checked = state.bruteForce;
  document.getElementById("btnLcRun").disabled = state.running;
  document.getElementById("btnLcStop").disabled = !state.running;

  const badge = document.getElementById("lcDdsBadge");
  if (badge) {
    badge.textContent = dds.status === "ready" ? "DDS WASM Ready" : `DDS: ${dds.status}`;
  }

  const statsEl = document.getElementById("lcStatsStrip");
  if (statsEl) {
    if (!state.lastStats) {
      statsEl.innerHTML = "";
    } else {
      const st = state.lastStats;
      const secs = Math.max(0.01, st.elapsedMs / 1000);
      const freq = st.attempts > 0 ? `${((100 * st.deals) / st.attempts).toFixed(3)}%` : "Imported";
      const rate = Math.round(st.deals / (secs / 60));
      statsEl.innerHTML = `
        <span><strong>Deals:</strong> ${st.deals}</span>
        ${st.attempts > 0 ? `<span><strong>Tried:</strong> ${st.attempts.toLocaleString()} (${freq})</span>` : ""}
        <span><strong>Time:</strong> ${secs.toFixed(2)}s</span>
        <span><strong>Rate:</strong> ${rate.toLocaleString()}/min</span>
      `;
    }
  }
}

/* ===========================
   RESULTS RENDERING
   =========================== */

function renderResults() {
  const panel = document.getElementById("lcResultsPanel");
  if (state.mode === "lead") {
    renderOpeningLeadResults(panel);
  } else {
    renderBiddingResults(panel);
  }
}

function renderOpeningLeadResults(panel) {
  if (!state.leadRows.length) {
    panel.innerHTML = `
      <div class="panel-header"><h3>Opening Lead Results</h3></div>
      <p class="muted">Configure South's fixed 13-card hand, optional N/E/W patterns, and contract above, then click <strong>Create Deals &amp; Run</strong>.</p>
    `;
    return;
  }

  const col = state.leadSortCol;
  const asc = state.leadSortAsc;
  const rows = [...state.leadRows].sort((a, b) => {
    let cmp = 0;
    if (col === "card") cmp = a.card - b.card;
    else cmp = (a[col] ?? 0) - (b[col] ?? 0);
    return asc ? cmp : -cmp;
  });

  const bestAvg = Math.max(...rows.map((r) => r.avgDefTricks));
  const sortArrow = (k) => (col === k ? (asc ? " ▲" : " ▼") : "");

  const bodyHtml = rows.map((r) => {
    const suit = cardSuit(r.card);
    const isRed = suit === DIAMONDS || suit === HEARTS;
    const isBest = Math.abs(r.avgDefTricks - bestAvg) < 1e-6;
    return `
      <tr class="${isBest ? "is-highlight" : ""}">
        <td class="${isRed ? "suit-red" : "suit-black"} suit-${["c", "d", "h", "s"][suit]}"><strong>${r.label}</strong></td>
        <td>${r.setPct.toFixed(2)}%</td>
        <td><strong>${r.avgDefTricks.toFixed(3)}</strong></td>
        <td>${r.avgDeclTricks.toFixed(3)}</td>
        <td class="${r.avgNsScore >= 0 ? "lc-pos" : "lc-neg"}">${r.avgNsScore >= 0 ? "+" : ""}${Math.round(r.avgNsScore)}</td>
        <td>${r.deals}</td>
      </tr>
    `;
  }).join("");

  panel.innerHTML = `
    <div class="panel-header">
      <h3>Opening Lead Rankings — ${esc(formatContract(state.leadContract, EAST))} (${state.deals.length} deals)</h3>
      <div class="btn-group">
        <button class="btn btn-sm" id="btnLeadPreview">Preview Deals</button>
        <button class="btn btn-sm" id="btnLeadToDds">Open in DD Solver ↗</button>
      </div>
    </div>
    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr>
            <th class="is-sortable" data-lead-sort="card">Lead${sortArrow("card")}</th>
            <th class="is-sortable" data-lead-sort="setPct">Set % (IMP)${sortArrow("setPct")}</th>
            <th class="is-sortable" data-lead-sort="avgDefTricks">Avg Def Tricks (MP)${sortArrow("avgDefTricks")}</th>
            <th class="is-sortable" data-lead-sort="avgDeclTricks">Avg Decl Tricks${sortArrow("avgDeclTricks")}</th>
            <th class="is-sortable" data-lead-sort="avgNsScore">Avg NS Score${sortArrow("avgNsScore")}</th>
            <th>Deals</th>
          </tr>
        </thead>
        <tbody>${bodyHtml}</tbody>
      </table>
    </div>
  `;

  panel.querySelectorAll("[data-lead-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.dataset.leadSort;
      if (state.leadSortCol === k) state.leadSortAsc = !state.leadSortAsc;
      else {
        state.leadSortCol = k;
        state.leadSortAsc = k === "card";
      }
      renderOpeningLeadResults(panel);
    });
  });
  panel.querySelector("#btnLeadPreview")?.addEventListener("click", openPreviewModal);
  panel.querySelector("#btnLeadToDds")?.addEventListener("click", () => sendDealsToDds(state.deals));
}

function renderBiddingResults(panel) {
  const tabs = [
    ["exact", "Made Exactly"],
    ["atleast", "At Least"],
    ["compare", "Compare Bids"],
    ["invite", "Invite / Game Try"],
    ["accept", "Accept Optimizer"],
    ["slam", "Slam / RKC"],
    ["allimps", "All-IMPs Matrix"],
  ];

  const tabBar = `
    <div class="panel-header">
      <h3>Bidding Decisions Analysis ${state.deals.length ? `(${state.deals.length} solved deals)` : ""}</h3>
      ${state.deals.length ? `
      <div class="btn-group">
        <button class="btn btn-sm" id="btnBidPreview">Preview Deals</button>
        <button class="btn btn-sm" id="btnBidToDds">Open in DD Solver ↗</button>
      </div>` : ""}
    </div>
    <div class="lc-subtabs">
      ${tabs.map(([id, label]) => `<button class="lc-subtab ${state.bidTab === id ? "is-active" : ""}" data-bid-tab="${id}">${label}</button>`).join("")}
    </div>
  `;

  if (!state.deals.length) {
    panel.innerHTML = `
      ${tabBar}
      <p class="muted">Define hands/patterns and Contracts A &amp; B above, or import a PBN file from the <strong>File</strong> menu, then click <strong>Create Deals &amp; Run</strong>.</p>
    `;
    bindBidTabButtons(panel);
    return;
  }

  let contentHtml = "";
  if (state.bidTab === "exact" || state.bidTab === "atleast") {
    contentHtml = buildTrickDistHtml(state.bidTab === "atleast");
  } else if (state.bidTab === "compare") {
    contentHtml = buildCompareBidsHtml();
  } else if (state.bidTab === "invite") {
    contentHtml = buildInviteHtml();
  } else if (state.bidTab === "accept") {
    contentHtml = buildAcceptMatrixHtml();
  } else if (state.bidTab === "slam") {
    contentHtml = buildSlamHtml();
  } else if (state.bidTab === "allimps") {
    contentHtml = buildAllImpsHtml();
  }

  panel.innerHTML = `${tabBar}<div id="lcBidTabContent">${contentHtml}</div>`;
  bindBidTabButtons(panel);
  bindBidTabInnerEvents(panel);
}

function bindBidTabButtons(panel) {
  panel.querySelectorAll("[data-bid-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.bidTab = btn.dataset.bidTab;
      persistState();
      renderBiddingResults(panel);
    });
  });
  panel.querySelector("#btnBidPreview")?.addEventListener("click", openPreviewModal);
  panel.querySelector("#btnBidToDds")?.addEventListener("click", () => sendDealsToDds(state.deals));
}

function buildTrickDistHtml(isAtLeast) {
  const { total, exact, atLeast } = computeTrickDistribution(state.deals, state.distDeclarer);
  const mat = isAtLeast ? atLeast : exact;
  const rows = [];
  for (let t = 13; t >= 0; t -= 1) {
    const lvl = t - 6;
    const cells = [CLUBS, DIAMONDS, HEARTS, SPADES, NT].map((d) => {
      const cnt = mat[t][d];
      const isA = state.decA === state.distDeclarer && state.contractA.denomination === d && state.contractA.level === lvl;
      const isB = state.decB === state.distDeclarer && state.contractB.denomination === d && state.contractB.level === lvl;
      const pct = cnt ? `${((100 * cnt) / total).toFixed(2)}%` : "—";
      return `<td class="${isA || isB ? "is-cell-hi" : ""}">${pct}</td>`;
    }).join("");
    rows.push(`<tr><td><strong>${t}</strong>${lvl >= 1 ? ` <span class="muted">(${lvl}-lvl)</span>` : ""}</td>${cells}</tr>`);
  }

  return `
    <div class="lc-toolbar-row">
      <strong>Declarer:</strong>
      ${SEAT_NAMES.map((n, i) => `
        <label class="checkbox-inline"><input type="radio" name="distDecl" value="${i}" ${state.distDeclarer === i ? "checked" : ""} /> ${n}</label>
      `).join("")}
      <span class="muted" style="margin-left:auto">Highlighted cells match Contract A or B</span>
    </div>
    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr><th>Tricks (${isAtLeast ? "At Least" : "Exactly"})</th><th>♣</th><th class="suit-red">♦</th><th class="suit-red">♥</th><th>♠</th><th>NT</th></tr>
        </thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>
  `;
}

function buildCompareBidsHtml() {
  const rows = computeCompareBids(
    state.deals,
    state.contractA,
    state.decA,
    state.contractB,
    state.decB,
    state.vulnerability,
  );
  const aLabel = formatContract(state.contractA, state.decA);
  return `
    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr><th>Contract</th><th>% Made</th><th>Avg NS Score</th><th>Avg IMPs vs ${esc(aLabel)}</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, idx) => `
            <tr class="${idx === 2 ? "is-highlight" : ""}">
              <td>${esc(r.label)}</td>
              <td>${r.pctMade.toFixed(2)}%</td>
              <td class="${r.avgScore >= 0 ? "lc-pos" : "lc-neg"}">${r.avgScore >= 0 ? "+" : ""}${Math.round(r.avgScore)}</td>
              <td class="${r.avgImps >= 0 ? "lc-pos" : "lc-neg"}">${r.avgImps >= 0 ? "+" : ""}${r.avgImps.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildInviteHtml() {
  const res = computeInviteAnalysis({
    deals: state.deals,
    seatConfigs: state.seatConfigs,
    contractA: state.contractA,
    decA: state.decA,
    contractB: state.contractB,
    decB: state.decB,
    vulnerability: state.vulnerability,
    gameTry: state.gameTry,
    trySuit: state.trySuit,
    acceptThreshold: state.acceptThreshold,
    xIfDown2: state.xIfDown2,
    adjustments: state.adjustments,
    acceptMetric: state.acceptMetric,
  });

  const aLabel = formatContract(state.contractA, state.decA);
  const needsSuit = state.gameTry === "lsgt" || state.gameTry === "ssgt";
  const metricName = {
    tp: "Total Points",
    lsgt: `Long Suit GT (${SUIT_SYMBOLS[state.trySuit]})`,
    ssgt: `Short Suit GT (${SUIT_SYMBOLS[state.trySuit]})`,
    cc: "Cover Cards",
    ltc: "LTC (accept ≤)",
  }[state.gameTry];

  return `
    <div class="lc-toolbar-row">
      <label>Game Try:
        <select id="lcGameTrySel">
          <option value="tp" ${state.gameTry === "tp" ? "selected" : ""}>Strength (Total Points)</option>
          <option value="lsgt" ${state.gameTry === "lsgt" ? "selected" : ""}>Long Suit Game Try</option>
          <option value="ssgt" ${state.gameTry === "ssgt" ? "selected" : ""}>Short Suit Game Try</option>
          <option value="cc" ${state.gameTry === "cc" ? "selected" : ""}>Cover Cards</option>
          <option value="ltc" ${state.gameTry === "ltc" ? "selected" : ""}>Losing Trick Count (LTC)</option>
        </select>
      </label>
      ${needsSuit ? `
        <label>Try Suit:
          <select id="lcTrySuitSel">
            <option value="0" ${state.trySuit === 0 ? "selected" : ""}>♣ Clubs</option>
            <option value="1" ${state.trySuit === 1 ? "selected" : ""}>♦ Diamonds</option>
            <option value="2" ${state.trySuit === 2 ? "selected" : ""}>♥ Hearts</option>
            <option value="3" ${state.trySuit === 3 ? "selected" : ""}>♠ Spades</option>
          </select>
        </label>` : ""}
      ${!res.techMode ? `
        <label>North Accepts (${state.gameTry === "ltc" ? "≤" : "≥"}):
          <input type="number" step="0.5" id="lcAcceptThrInput" value="${res.usedThreshold}" style="width:76px" />
        </label>
        <button class="btn btn-sm" id="btnLcUseOptThr">Use Optimum (${res.optimumThreshold})</button>
      ` : `<span class="badge">Tech Mode (Per-Pattern North Contracts)</span>`}
      <label class="checkbox-inline" style="margin-left:auto">
        <input type="checkbox" id="lcXifDown2Chk" ${state.xIfDown2 ? "checked" : ""} /> Double B if Down 2+
      </label>
    </div>

    <div class="muted" style="margin-bottom:8px;font-size:12.5px">
      North's <strong>${metricName}</strong> range: <strong>${res.range.min.toFixed(1)}</strong> to <strong>${res.range.max.toFixed(1)}</strong>
      · <span class="lc-opt-badge">Optimum Accept Value: ${res.optimumThreshold}</span>
    </div>

    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr><th>Strategy / Contract</th><th>Deals</th><th>% Made</th><th>Avg Tricks</th><th>Avg NS Score</th><th>Avg IMPs vs ${esc(aLabel)}</th></tr>
        </thead>
        <tbody>
          ${res.rows.map((r) => `
            <tr class="${r.highlight ? "is-highlight" : ""}">
              <td>${esc(r.label)}</td>
              <td>${r.count}</td>
              <td>${r.pctMade.toFixed(2)}%</td>
              <td>${r.avgTricks.toFixed(2)}</td>
              <td class="${r.avgScore >= 0 ? "lc-pos" : "lc-neg"}">${r.avgScore >= 0 ? "+" : ""}${Math.round(r.avgScore)}</td>
              <td class="${r.avgImps >= 0 ? "lc-pos" : "lc-neg"}">${r.avgImps >= 0 ? "+" : ""}${r.avgImps.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildAcceptMatrixHtml() {
  const res = computeInviteAnalysis({
    deals: state.deals,
    seatConfigs: state.seatConfigs,
    contractA: state.contractA,
    decA: state.decA,
    contractB: state.contractB,
    decB: state.decB,
    vulnerability: state.vulnerability,
    gameTry: state.gameTry,
    trySuit: state.trySuit,
    acceptThreshold: state.acceptThreshold,
    xIfDown2: state.xIfDown2,
    adjustments: state.adjustments,
    acceptMetric: state.acceptMetric,
  });

  const m = res.acceptMatrix;
  if (!m) return `<p class="muted">No data.</p>`;

  return `
    <div class="lc-toolbar-row">
      <strong>Cell Metric:</strong>
      ${[
        ["imps", "Avg IMPs vs A"],
        ["score", "Avg NS Score"],
        ["made", "% Made"],
        ["count", "Deal Count"],
      ].map(([k, lbl]) => `
        <label class="checkbox-inline"><input type="radio" name="acceptMetric" value="${k}" ${state.acceptMetric === k ? "checked" : ""} /> ${lbl}</label>
      `).join("")}
      <span class="lc-opt-badge" style="margin-left:auto">North Optimum Accept: ${res.optimumThreshold}</span>
    </div>

    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr>
            <th>Accept ${esc(formatContract(state.contractB, state.decB))} ↓ \\ South TP →</th>
            <th># Acc</th>
            ${m.southTps.map((tp) => `<th>${tp}</th>`).join("")}
            <th>Totals</th>
          </tr>
        </thead>
        <tbody>
          ${m.rows.map((r) => `
            <tr class="${r.isOpt ? "is-highlight" : ""}">
              <td><strong>${esc(r.label)}</strong>${r.isOpt ? " ★" : ""}</td>
              <td>${r.acceptCount}</td>
              ${r.cells.map((c) => `<td>${esc(c)}</td>`).join("")}
              <td><strong>${esc(r.totalCell)}</strong></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildSlamHtml() {
  const rows = computeSlamAnalysis({
    deals: state.deals,
    contractA: state.contractA,
    decA: state.decA,
    contractB: state.contractB,
    decB: state.decB,
    vulnerability: state.vulnerability,
    keysNeeded: state.rkcKeysNeeded,
    needQueen: state.rkcNeedQueen,
    adjustments: state.adjustments,
  });
  const aLabel = formatContract(state.contractA, state.decA);

  return `
    <div class="lc-toolbar-row">
      <label>Combined NS Key Cards Needed:
        <select id="lcRkcKeysSel">
          ${[0, 1, 2, 3, 4, 5].map((k) => `<option value="${k}" ${state.rkcKeysNeeded === k ? "selected" : ""}>${k} Key Cards</option>`).join("")}
        </select>
      </label>
      <label class="checkbox-inline">
        <input type="checkbox" id="lcRkcQueenChk" ${state.rkcNeedQueen ? "checked" : ""} /> Require Trump Queen (if suit contract)
      </label>
    </div>

    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr><th>Strategy / Contract</th><th>Deals</th><th>% Made</th><th>Avg NS Score</th><th>IMPs vs ${esc(aLabel)}</th><th>IMPs vs Par</th></tr>
        </thead>
        <tbody>
          ${rows.map((r) => `
            <tr class="${r.highlight ? "is-highlight" : ""}">
              <td>${esc(r.label)}</td>
              <td>${r.count}</td>
              <td>${r.pctMade.toFixed(1)}%</td>
              <td class="${r.avgScore >= 0 ? "lc-pos" : "lc-neg"}">${r.avgScore >= 0 ? "+" : ""}${Math.round(r.avgScore)}</td>
              <td class="${r.avgImpA >= 0 ? "lc-pos" : "lc-neg"}">${r.avgImpA >= 0 ? "+" : ""}${r.avgImpA.toFixed(2)}</td>
              <td class="${r.avgImpPar >= 0 ? "lc-pos" : "lc-neg"}">${r.avgImpPar >= 0 ? "+" : ""}${r.avgImpPar.toFixed(2)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildAllImpsHtml() {
  const grid = computeAllImpsMatrix(
    state.deals,
    state.contractA,
    state.decA,
    state.contractB,
    state.decB,
    state.vulnerability,
  );
  const aLbl = formatContract(state.contractA, state.decA);
  const bLbl = formatContract(state.contractB, state.decB);

  return `
    <p class="muted" style="margin-top:0;font-size:12.5px">
      Expected IMPs won by <strong>${esc(aLbl)}</strong> (columns: tricks in A) vs <strong>${esc(bLbl)}</strong> (rows: tricks in B). Highlighted cells occurred in the simulated deals.
    </p>
    <div class="lc-table-wrap">
      <table class="lc-table">
        <thead>
          <tr>
            <th>B ↓ \\ A →</th>
            ${Array.from({ length: 14 }, (_, i) => `<th>${i}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${grid.map((row, tB) => `
            <tr>
              <th>${tB}</th>
              ${row.map((cell) => {
                const txt = cell.hitCount > 0
                  ? `${cell.expectedImp >= 0 ? "+" : ""}${cell.expectedImp.toFixed(2)}`
                  : `<span class="muted">${cell.imp === 0 ? "0" : (cell.imp > 0 ? `+${cell.imp}` : cell.imp)}</span>`;
                return `<td class="${cell.hitCount > 0 ? "is-cell-hi" : ""}" title="A=${aLbl}, B=${bLbl}: Raw IMP=${cell.imp}, Deals=${cell.hitCount}, Exp IMP=${cell.expectedImp.toFixed(3)}">${txt}</td>`;
              }).join("")}
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function bindBidTabInnerEvents(panel) {
  panel.querySelectorAll('input[name="distDecl"]').forEach((r) => {
    r.addEventListener("change", () => {
      state.distDeclarer = Number(r.value);
      renderBiddingResults(panel);
    });
  });
  panel.querySelector("#lcGameTrySel")?.addEventListener("change", (e) => {
    state.gameTry = e.target.value;
    state.acceptThreshold = null;
    persistState();
    renderBiddingResults(panel);
  });
  panel.querySelector("#lcTrySuitSel")?.addEventListener("change", (e) => {
    state.trySuit = Number(e.target.value);
    state.acceptThreshold = null;
    persistState();
    renderBiddingResults(panel);
  });
  panel.querySelector("#lcAcceptThrInput")?.addEventListener("change", (e) => {
    const v = Number(e.target.value);
    state.acceptThreshold = Number.isFinite(v) ? v : null;
    renderBiddingResults(panel);
  });
  panel.querySelector("#btnLcUseOptThr")?.addEventListener("click", () => {
    state.acceptThreshold = null;
    renderBiddingResults(panel);
  });
  panel.querySelector("#lcXifDown2Chk")?.addEventListener("change", (e) => {
    state.xIfDown2 = e.target.checked;
    persistState();
    renderBiddingResults(panel);
  });
  panel.querySelectorAll('input[name="acceptMetric"]').forEach((r) => {
    r.addEventListener("change", () => {
      state.acceptMetric = r.value;
      persistState();
      renderBiddingResults(panel);
    });
  });
  panel.querySelector("#lcRkcKeysSel")?.addEventListener("change", (e) => {
    state.rkcKeysNeeded = Number(e.target.value);
    persistState();
    renderBiddingResults(panel);
  });
  panel.querySelector("#lcRkcQueenChk")?.addEventListener("change", (e) => {
    state.rkcNeedQueen = e.target.checked;
    persistState();
    renderBiddingResults(panel);
  });
}

/* ===========================
   SIMULATION EXECUTION
   =========================== */

async function startSimulation() {
  if (state.running) return;
  if (dds.status !== "ready") {
    setStatus("Waiting for DDS WebAssembly engine to initialize...");
    try {
      await dds.init();
    } catch (err) {
      setStatus(`DDS init failed: ${err.message}`, true);
      return;
    }
  }

  if (state.mode === "lead" || !state.importedDeals) {
    const check = validateHandsConfig(state.seatConfigs, { mode: state.mode });
    if (!check.ok) {
      setStatus(check.error, true);
      alert(check.error);
      return;
    }
  }

  state.running = true;
  state.abortCtrl = new AbortController();
  state.deals = [];
  state.leadRows = [];
  state.acceptThreshold = null;
  renderControls();

  const progWrap = document.getElementById("lcProgressWrap");
  const progFill = document.getElementById("lcProgressFill");
  const progText = document.getElementById("lcProgressText");
  progWrap.hidden = false;
  progFill.style.width = "0%";
  progText.textContent = "Starting simulation...";
  setStatus("Running simulation...");

  try {
    if (state.mode === "lead") {
      const res = await runOpeningLeadSim({
        dds,
        seatConfigs: state.seatConfigs,
        contract: state.leadContract,
        vulnerability: state.vulnerability,
        dealer: state.dealer,
        count: state.dealCount,
        adjustments: state.adjustments,
        bruteForce: state.bruteForce,
        signal: state.abortCtrl.signal,
        onProgress: (p) => {
          const pct = Math.min(100, Math.round((100 * p.done) / Math.max(1, p.total)));
          progFill.style.width = `${pct}%`;
          progText.textContent = p.phase === "dealing"
            ? `Dealing matching hands: ${p.done}/${p.total} (${p.attempts.toLocaleString()} tried)`
            : `Solving opening leads: ${p.done}/${p.total}`;
          if (p.leadRows) {
            state.leadRows = p.leadRows;
            renderResults();
          }
        },
      });
      state.deals = res.deals;
      state.leadRows = res.leadRows;
      state.lastStats = { deals: res.deals.length, attempts: res.attempts, elapsedMs: res.elapsedMs };
      setStatus(
        res.aborted
          ? `Simulation stopped after ${res.deals.length} deals.`
          : (res.maxedOut
              ? `Reached attempt limit — matched ${res.deals.length}/${state.dealCount} deals. Try relaxing hand patterns.`
              : `Completed Opening Lead simulation (${res.deals.length} deals in ${(res.elapsedMs / 1000).toFixed(2)}s).`),
        res.maxedOut,
      );
    } else {
      const res = await runBiddingSim({
        dds,
        seatConfigs: state.seatConfigs,
        importedDeals: state.importedDeals,
        vulnerability: state.vulnerability,
        dealer: state.dealer,
        count: state.importedDeals ? state.importedDeals.length : state.dealCount,
        adjustments: state.adjustments,
        keyTrump: state.contractB.denomination,
        bruteForce: state.bruteForce,
        signal: state.abortCtrl.signal,
        onProgress: (p) => {
          const pct = Math.min(100, Math.round((100 * p.done) / Math.max(1, p.total)));
          progFill.style.width = `${pct}%`;
          progText.textContent = p.phase === "dealing"
            ? `Dealing matching hands: ${p.done}/${p.total} (${p.attempts.toLocaleString()} tried)`
            : `Solving 5×4 DD tables: ${p.done}/${p.total}`;
        },
      });
      state.deals = res.deals;
      state.lastStats = { deals: res.deals.length, attempts: res.attempts, elapsedMs: res.elapsedMs };
      setStatus(
        res.aborted
          ? `Simulation stopped after ${res.deals.length} deals.`
          : (res.maxedOut
              ? `Reached attempt limit — matched ${res.deals.length}/${state.dealCount} deals. Try relaxing hand patterns.`
              : `Completed Bidding Decisions simulation (${res.deals.length} deals in ${(res.elapsedMs / 1000).toFixed(2)}s).`),
        res.maxedOut,
      );
    }
  } catch (err) {
    setStatus(`Simulation error: ${err?.message || err}`, true);
  } finally {
    state.running = false;
    state.abortCtrl = null;
    progWrap.hidden = true;
    renderControls();
    renderResults();
  }
}

/* ===========================
   DEFINE HAND / PATTERN MODAL
   =========================== */

function openHandModal(seat) {
  hmSeat = seat;
  hmDraft = cloneSeatConfig(state.seatConfigs[seat]);
  if (state.mode === "lead" && seat === SOUTH) {
    hmDraft.usePatterns = false;
  }
  hmPatIndex = 0;
  renderHandModal();
  document.getElementById("handModal").showModal();
}

function renderHandModal() {
  const title = document.getElementById("handModalTitle");
  title.textContent = `Define ${SEAT_NAMES[hmSeat]} Hand`;

  const btnPat = document.getElementById("btnHmUsePatterns");
  const btnFix = document.getElementById("btnHmUseFixed");
  const lockFixed = state.mode === "lead" && hmSeat === SOUTH;
  btnPat.disabled = lockFixed;
  btnPat.classList.toggle("btn-primary", hmDraft.usePatterns);
  btnFix.classList.toggle("btn-primary", !hmDraft.usePatterns);

  const body = document.getElementById("handModalBody");
  if (!hmDraft.usePatterns) {
    renderFixedHandEditor(body);
  } else {
    renderPatternEditor(body);
  }
}

function renderFixedHandEditor(body) {
  const otherFixed = new Map();
  for (let s = 0; s < 4; s += 1) {
    if (s === hmSeat) continue;
    if (!state.seatConfigs[s].usePatterns) {
      for (const c of state.seatConfigs[s].fixedCards) otherFixed.set(c, s);
    }
  }
  const mine = new Set(hmDraft.fixedCards);
  const stats = computeLcHandStats(hmDraft.fixedCards, { adjustments: state.adjustments });

  const deckHtml = SUIT_ORDER_DESC.map((suit) => {
    const isRed = suit === DIAMONDS || suit === HEARTS;
    const suitCls = ["suit-c", "suit-d", "suit-h", "suit-s"][suit];
    const cards = [];
    for (let rank = 14; rank >= 2; rank -= 1) {
      const cid = makeCard(suit, rank);
      const isMine = mine.has(cid);
      const otherOwner = otherFixed.get(cid);
      const cls = isMine
        ? "cd-card is-used"
        : (otherOwner != null ? "cd-card is-other-seat" : "cd-card");
      cards.push(`
        <button class="${cls} ${isRed ? "suit-red" : "suit-black"} ${suitCls}" data-hm-card="${cid}" ${otherOwner != null ? "disabled" : ""}>
          ${RANK_CHARS[rank - 2]}${isMine ? `<span class="cd-owner">${SEAT_LETTERS[hmSeat]}</span>` : (otherOwner != null ? `<span class="cd-owner">${SEAT_LETTERS[otherOwner]}</span>` : "")}
        </button>
      `);
    }
    return `<div class="cd-suit-row"><span class="cd-suit-sym ${isRed ? "suit-red" : "suit-black"} ${suitCls}">${SUIT_SYMBOLS[suit]}</span><div class="cd-suit-cards">${cards.join("")}</div></div>`;
  }).join("");

  body.innerHTML = `
    <div class="lc-pat-nav">
      <div><strong>${hmDraft.fixedCards.length}/13 cards selected</strong> · HCP: <strong>${stats.hcp}</strong> · TP: <strong>${stats.tp}</strong> · LTC: <strong>${stats.ltc}</strong> · Shape: <strong>${stats.shapeStr}</strong></div>
      <div class="btn-group">
        <button class="btn btn-sm" id="btnHmRandom13">Fill Remaining Randomly</button>
        <button class="btn btn-sm" id="btnHmClear13">Clear Hand</button>
      </div>
    </div>
    <div class="lc-fixed-deck">${deckHtml}</div>
  `;

  body.querySelectorAll("[data-hm-card]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cid = Number(btn.dataset.hmCard);
      if (mine.has(cid)) {
        hmDraft.fixedCards = hmDraft.fixedCards.filter((c) => c !== cid);
      } else if (hmDraft.fixedCards.length < 13) {
        hmDraft.fixedCards = sortHandDesc([...hmDraft.fixedCards, cid]);
      }
      renderFixedHandEditor(body);
    });
  });

  body.querySelector("#btnHmClear13")?.addEventListener("click", () => {
    hmDraft.fixedCards = [];
    renderFixedHandEditor(body);
  });

  body.querySelector("#btnHmRandom13")?.addEventListener("click", () => {
    const pool = [];
    for (let c = 0; c < 52; c += 1) {
      if (!mine.has(c) && !otherFixed.has(c)) pool.push(c);
    }
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const need = 13 - hmDraft.fixedCards.length;
    hmDraft.fixedCards = sortHandDesc([...hmDraft.fixedCards, ...pool.slice(0, Math.max(0, need))]);
    renderFixedHandEditor(body);
  });
}

function readPatternFormIntoDraft() {
  const body = document.getElementById("handModalBody");
  const p = hmDraft.patterns[hmPatIndex];
  if (!p || !body.querySelector("#patHcp")) return;

  p.excluded = body.querySelector("#patExcluded").value === "1";
  p.ruleOf = body.querySelector("#patRuleOf").value;
  p.hcp = body.querySelector("#patHcp").value.trim() || "0-37";
  p.tp = body.querySelector("#patTp").value.trim() || "0-40";
  p.kr = body.querySelector("#patKr").value.trim() || "0-40";
  p.ltc = body.querySelector("#patLtc").value.trim() || "0-12";
  p.zar = body.querySelector("#patZar").value.trim() || "0-80";
  p.keys = body.querySelector("#patKeys").value.trim() || "0-5";
  p.aces = body.querySelector("#patAces").value.trim() || "0-4";
  p.kings = body.querySelector("#patKings").value.trim() || "0-4";
  p.controls = body.querySelector("#patCtrls").value.trim() || "0-12";
  p.trump = Number(body.querySelector("#patTrump").value);
  p.dummyPt = body.querySelector("#patDummyPt").value === "1";
  p.balanced = body.querySelector("#patBal").checked;
  p.bal5422 = body.querySelector("#patBal5422").checked;
  p.balSingHonor = body.querySelector("#patBalSing").checked;
  p.bal6Minor = body.querySelector("#patBal6m").checked;
  p.bal5Major = body.querySelector("#patBal5M").checked;
  p.techContract = body.querySelector("#patTechContract")?.value.trim() || "";

  for (let s = 0; s < 4; s += 1) {
    p.suits[s] = {
      len: body.querySelector(`#patLen${s}`).value.trim() || "0-13",
      honors: body.querySelector(`#patHon${s}`).value.trim(),
      always: body.querySelector(`#patAlw${s}`).value.trim().toUpperCase(),
      never: body.querySelector(`#patNev${s}`).value.trim().toUpperCase(),
      bidSuit: body.querySelector(`#patBid${s}`).checked,
    };
  }
  for (const pair of SUIT_PAIRS) {
    p.relLen[pair.key] = body.querySelector(`#patRel_${pair.key}`).value;
    p.twoSuitHcp[pair.key] = body.querySelector(`#pat2Hcp_${pair.key}`).value.trim();
  }
}

function renderPatternEditor(body) {
  const p = hmDraft.patterns[hmPatIndex];
  const presets = [...getBuiltinPatternPresets(), ...loadUserPatternLibrary()];

  const suitRows = SUIT_ORDER_DESC.map((s) => {
    const ps = p.suits[s];
    const isRed = s === DIAMONDS || s === HEARTS;
    return `
      <tr>
        <td class="${isRed ? "suit-red" : "suit-black"}"><strong>${SUIT_SYMBOLS[s]}</strong></td>
        <td><input type="text" id="patLen${s}" value="${escAttr(ps.len)}" placeholder="0-13" /></td>
        <td><input type="text" id="patHon${s}" value="${escAttr(ps.honors)}" placeholder="e.g. 23 or 3-6" title="2-digit NM = N of top M honors (e.g. 23 = 2 of top 3), or suit HCP range like 3-6" /></td>
        <td><input type="text" id="patAlw${s}" value="${escAttr(ps.always)}" placeholder="e.g. AK" /></td>
        <td><input type="text" id="patNev${s}" value="${escAttr(ps.never)}" placeholder="e.g. QJ" /></td>
        <td style="text-align:center"><input type="checkbox" id="patBid${s}" ${ps.bidSuit ? "checked" : ""} /></td>
      </tr>
    `;
  }).join("");

  const relRows = SUIT_PAIRS.map((pair) => `
    <div class="lc-pair-row">
      <span>${pair.label}</span>
      <select id="patRel_${pair.key}">
        ${REL_OPS.map((op) => `<option value="${op.value}" ${p.relLen[pair.key] === op.value ? "selected" : ""}>${op.label}</option>`).join("")}
      </select>
    </div>
  `).join("");

  const twoHcpRows = SUIT_PAIRS.map((pair) => `
    <div class="lc-pair-row">
      <span>${pair.label}</span>
      <input type="text" id="pat2Hcp_${pair.key}" value="${escAttr(p.twoSuitHcp[pair.key])}" placeholder="e.g. 8+" />
    </div>
  `).join("");

  body.innerHTML = `
    <div class="lc-pat-nav">
      <div class="btn-group">
        <button class="btn btn-sm" id="btnPatPrev" ${hmPatIndex <= 0 ? "disabled" : ""}>◀ Prior</button>
        <span class="badge">Pattern ${hmPatIndex + 1} of ${hmDraft.patterns.length}</span>
        <button class="btn btn-sm" id="btnPatNext" ${hmPatIndex >= hmDraft.patterns.length - 1 ? "disabled" : ""}>Next ▶</button>
        <button class="btn btn-sm" id="btnPatAdd">+ Add Pattern</button>
        <button class="btn btn-sm" id="btnPatDel" ${hmDraft.patterns.length <= 1 ? "disabled" : ""}>Delete</button>
        <button class="btn btn-sm" id="btnPatClear">Reset Pattern</button>
      </div>
      <div class="btn-group">
        <select id="patPresetSel" style="max-width:210px">
          <option value="">Load from Pattern Library...</option>
          ${presets.map((pr, i) => `<option value="${i}">${pr.builtin ? "" : "★ "}${esc(pr.name)}</option>`).join("")}
        </select>
        <button class="btn btn-sm" id="btnPatSaveLib">Save to Library</button>
        <button class="btn btn-sm" id="btnPatDelLib" title="Delete selected custom preset">Del Preset</button>
      </div>
    </div>

    <fieldset class="lc-pat-section">
      <legend>Strength &amp; Point Ranges</legend>
      <div class="lc-pat-grid">
        <label class="field-col">Mode
          <select id="patExcluded">
            <option value="0" ${!p.excluded ? "selected" : ""}>Include</option>
            <option value="1" ${p.excluded ? "selected" : ""}>Exclude</option>
          </select>
        </label>
        <label class="field-col">Rule Filter
          <select id="patRuleOf">
            <option value="none" ${p.ruleOf === "none" ? "selected" : ""}>None</option>
            <option value="rule20" ${p.ruleOf === "rule20" ? "selected" : ""}>Rule of 20</option>
            <option value="rule22" ${p.ruleOf === "rule22" ? "selected" : ""}>Rule of 22</option>
          </select>
        </label>
        <label class="field-col">HCP <input type="text" id="patHcp" value="${escAttr(p.hcp)}" /></label>
        <label class="field-col">Total Pts (TP) <input type="text" id="patTp" value="${escAttr(p.tp)}" /></label>
        <label class="field-col">K-R <input type="text" id="patKr" value="${escAttr(p.kr)}" /></label>
        <label class="field-col">LTC <input type="text" id="patLtc" value="${escAttr(p.ltc)}" /></label>
        <label class="field-col">Zar <input type="text" id="patZar" value="${escAttr(p.zar)}" /></label>
        <label class="field-col">Key Cards <input type="text" id="patKeys" value="${escAttr(p.keys)}" /></label>
        <label class="field-col">Aces <input type="text" id="patAces" value="${escAttr(p.aces)}" /></label>
        <label class="field-col">Kings <input type="text" id="patKings" value="${escAttr(p.kings)}" /></label>
        <label class="field-col">Controls <input type="text" id="patCtrls" value="${escAttr(p.controls)}" /></label>
        <label class="field-col">TP Trump
          <select id="patTrump">
            <option value="4" ${p.trump === NT ? "selected" : ""}>NT</option>
            <option value="3" ${p.trump === SPADES ? "selected" : ""}>♠ Spades</option>
            <option value="2" ${p.trump === HEARTS ? "selected" : ""}>♥ Hearts</option>
            <option value="1" ${p.trump === DIAMONDS ? "selected" : ""}>♦ Diamonds</option>
            <option value="0" ${p.trump === CLUBS ? "selected" : ""}>♣ Clubs</option>
          </select>
        </label>
        <label class="field-col">TP Type
          <select id="patDummyPt">
            <option value="0" ${!p.dummyPt ? "selected" : ""}>Declarer Pts</option>
            <option value="1" ${p.dummyPt ? "selected" : ""}>Dummy Pts</option>
          </select>
        </label>
        ${hmSeat === NORTH ? `
        <label class="field-col">Tech Contract
          <input type="text" id="patTechContract" value="${escAttr(p.techContract)}" placeholder="e.g. 4S S" title="Optional: Per-pattern contract for Tech Mode in Invite tab" />
        </label>` : ""}
      </div>
    </fieldset>

    <fieldset class="lc-pat-section">
      <legend>Suit Lengths, Honors &amp; Specific Cards</legend>
      <table class="lc-suit-table">
        <thead>
          <tr><th>Suit</th><th>Length (0-13)</th><th>Honors (NM / HCP)</th><th>Always Have</th><th>Never Have</th><th>Bid Suit</th></tr>
        </thead>
        <tbody>${suitRows}</tbody>
      </table>
    </fieldset>

    <fieldset class="lc-pat-section">
      <legend>Balanced Distribution</legend>
      <div style="display:flex;flex-wrap:wrap;gap:14px">
        <label class="checkbox-inline"><input type="checkbox" id="patBal" ${p.balanced ? "checked" : ""} /> <strong>Balanced Hand</strong></label>
        <label class="checkbox-inline"><input type="checkbox" id="patBal5422" ${p.bal5422 ? "checked" : ""} /> 5422 OK</label>
        <label class="checkbox-inline"><input type="checkbox" id="patBalSing" ${p.balSingHonor ? "checked" : ""} /> Singleton A/K/Q OK</label>
        <label class="checkbox-inline"><input type="checkbox" id="patBal6m" ${p.bal6Minor ? "checked" : ""} /> 6-card minor OK</label>
        <label class="checkbox-inline"><input type="checkbox" id="patBal5M" ${p.bal5Major ? "checked" : ""} /> 5-card Major OK</label>
      </div>
    </fieldset>

    <fieldset class="lc-pat-section">
      <legend>2-Suit Relative Lengths &amp; Combined HCP</legend>
      <div class="muted" style="font-size:11.5px;margin-bottom:4px">Relative Lengths:</div>
      <div class="lc-pairs-grid" style="margin-bottom:8px">${relRows}</div>
      <div class="muted" style="font-size:11.5px;margin-bottom:4px">Combined 2-Suit HCP (e.g. 8-12 or 10+):</div>
      <div class="lc-pairs-grid">${twoHcpRows}</div>
    </fieldset>
  `;

  body.querySelector("#btnPatPrev")?.addEventListener("click", () => {
    readPatternFormIntoDraft();
    hmPatIndex = Math.max(0, hmPatIndex - 1);
    renderPatternEditor(body);
  });
  body.querySelector("#btnPatNext")?.addEventListener("click", () => {
    readPatternFormIntoDraft();
    hmPatIndex = Math.min(hmDraft.patterns.length - 1, hmPatIndex + 1);
    renderPatternEditor(body);
  });
  body.querySelector("#btnPatAdd")?.addEventListener("click", () => {
    readPatternFormIntoDraft();
    hmDraft.patterns.push(createDefaultPattern());
    hmPatIndex = hmDraft.patterns.length - 1;
    hmDraft.patternName = "";
    renderPatternEditor(body);
  });
  body.querySelector("#btnPatDel")?.addEventListener("click", () => {
    if (hmDraft.patterns.length <= 1) return;
    hmDraft.patterns.splice(hmPatIndex, 1);
    hmPatIndex = Math.min(hmPatIndex, hmDraft.patterns.length - 1);
    hmDraft.patternName = "";
    renderPatternEditor(body);
  });
  body.querySelector("#btnPatClear")?.addEventListener("click", () => {
    hmDraft.patterns[hmPatIndex] = createDefaultPattern();
    hmDraft.patternName = "";
    renderPatternEditor(body);
  });
  body.querySelector("#patPresetSel")?.addEventListener("change", (e) => {
    const idx = Number(e.target.value);
    if (!Number.isInteger(idx) || !presets[idx]) return;
    hmDraft.patterns = presets[idx].patterns.map(clonePattern);
    hmDraft.patternName = presets[idx].name === "Totally Random" ? "" : presets[idx].name;
    hmPatIndex = 0;
    renderPatternEditor(body);
  });
  body.querySelector("#btnPatSaveLib")?.addEventListener("click", () => {
    readPatternFormIntoDraft();
    const name = prompt("Save current pattern(s) to Library under name:", hmDraft.patternName || "");
    if (!name) return;
    saveUserPatternPreset(name, hmDraft.patterns);
    hmDraft.patternName = name.trim();
    renderPatternEditor(body);
    setStatus(`Saved "${hmDraft.patternName}" to Pattern Library.`);
  });
  body.querySelector("#btnPatDelLib")?.addEventListener("click", () => {
    const sel = body.querySelector("#patPresetSel");
    const idx = Number(sel.value);
    const item = presets[idx];
    if (!item || item.builtin) {
      alert("Select a custom (★) preset from the dropdown to delete.");
      return;
    }
    deleteUserPatternPreset(item.name);
    renderPatternEditor(body);
    setStatus(`Deleted "${item.name}" from Pattern Library.`);
  });
}

/* ===========================
   TP ADJUSTMENTS MODAL
   =========================== */

function openTpModal() {
  tpDraft = cloneTpAdjustments(state.adjustments);
  const body = document.getElementById("tpModalBody");
  const a = tpDraft;

  body.innerHTML = `
    <div class="lc-tp-grid">
      <fieldset class="lc-pat-section">
        <legend>TP Components</legend>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseHcp" ${a.useHcp ? "checked" : ""} /> High Card Points (HCP)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseLongNt" ${a.useLongNt ? "checked" : ""} /> Long Points — NT</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseLongSuit" ${a.useLongSuit ? "checked" : ""} /> Long Points — Suit</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseShortSuit" ${a.useShortSuit ? "checked" : ""} /> Short Suit Points</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseHonorNt" ${a.useHonorNt ? "checked" : ""} /> Honor Adjustments — NT</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseHonorSuit" ${a.useHonorSuit ? "checked" : ""} /> Honor Adjustments — Suit</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpUseOther" ${a.useOther ? "checked" : ""} /> Other Adjustments</label>
      </fieldset>

      <fieldset class="lc-pat-section">
        <legend>Short Suit Points (Void / Sing / Dbl)</legend>
        <div class="muted" style="font-size:11.5px;margin-bottom:4px">Dummy (3 trumps):</div>
        <div class="lc-tp-num-grid" style="margin-bottom:6px">
          <label>Void <input type="number" id="tpD3_0" value="${a.dummy3[0]}" /></label>
          <label>Sing <input type="number" id="tpD3_1" value="${a.dummy3[1]}" /></label>
          <label>Dbl <input type="number" id="tpD3_2" value="${a.dummy3[2]}" /></label>
        </div>
        <div class="muted" style="font-size:11.5px;margin-bottom:4px">Dummy (4+ trumps):</div>
        <div class="lc-tp-num-grid" style="margin-bottom:6px">
          <label>Void <input type="number" id="tpD4_0" value="${a.dummy4[0]}" /></label>
          <label>Sing <input type="number" id="tpD4_1" value="${a.dummy4[1]}" /></label>
          <label>Dbl <input type="number" id="tpD4_2" value="${a.dummy4[2]}" /></label>
        </div>
        <div class="muted" style="font-size:11.5px;margin-bottom:4px">Declarer Short Suits:</div>
        <div class="lc-tp-num-grid">
          <label>Void <input type="number" id="tpDecl_0" value="${a.declShort[0]}" /></label>
          <label>Sing <input type="number" id="tpDecl_1" value="${a.declShort[1]}" /></label>
          <label>Dbl <input type="number" id="tpDecl_2" value="${a.declShort[2]}" /></label>
        </div>
      </fieldset>

      <fieldset class="lc-pat-section">
        <legend>Short Honor Adjustments</legend>
        <div class="muted" style="font-size:11.5px;margin-bottom:4px">Singleton Honors:</div>
        <div class="lc-tp-num-grid" style="grid-template-columns:repeat(4,1fr);margin-bottom:8px">
          ${["A", "K", "Q", "J"].map((h) => `<label>${h} <input type="number" id="tpStiff_${h}" value="${a.stiffHonor[h]}" /></label>`).join("")}
        </div>
        <div class="muted" style="font-size:11.5px;margin-bottom:4px">Doubleton Honors:</div>
        <div class="lc-tp-num-grid" style="grid-template-columns:repeat(5,1fr)">
          ${["AK", "AQ", "AJ", "KQ", "KJ", "QJ", "Ax", "Kx", "Qx", "Jx"].map((h) => `<label>${h} <input type="number" id="tpDbl_${h}" value="${a.dblHonor[h]}" /></label>`).join("")}
        </div>
      </fieldset>

      <fieldset class="lc-pat-section">
        <legend>Other Adjustments</legend>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_noAces" ${a.other.noAces ? "checked" : ""} /> 0 Aces (−1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_fourAces" ${a.other.fourAces ? "checked" : ""} /> 4 Aces (+1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_fourTens" ${a.other.fourTens ? "checked" : ""} /> 4 Tens (+1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_at4" ${a.other.acesPlusTens4 ? "checked" : ""} /> Aces + Tens ≥ 4 (+1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_4333" ${a.other.shape4333 ? "checked" : ""} /> 4-3-3-3 Shape (−1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_top5" ${a.other.top5In4 ? "checked" : ""} /> 3+ of AKQJT in 4+ suit (+1)</label>
        <label class="checkbox-inline"><input type="checkbox" id="tpO_bergen" ${a.other.bergenAdjust3 ? "checked" : ""} /> Bergen Adjust-3 (A+T vs Q+J)</label>
      </fieldset>
    </div>
  `;

  document.getElementById("tpModal").showModal();
}

function saveTpModal() {
  const g = (id) => document.getElementById(id);
  const num = (id) => Number(g(id)?.value) || 0;
  const chk = (id) => Boolean(g(id)?.checked);

  state.adjustments = {
    useHcp: chk("tpUseHcp"),
    useLongNt: chk("tpUseLongNt"),
    useLongSuit: chk("tpUseLongSuit"),
    useShortSuit: chk("tpUseShortSuit"),
    useHonorNt: chk("tpUseHonorNt"),
    useHonorSuit: chk("tpUseHonorSuit"),
    useOther: chk("tpUseOther"),
    dummy3: [num("tpD3_0"), num("tpD3_1"), num("tpD3_2")],
    dummy4: [num("tpD4_0"), num("tpD4_1"), num("tpD4_2")],
    declShort: [num("tpDecl_0"), num("tpDecl_1"), num("tpDecl_2")],
    stiffHonor: {
      A: num("tpStiff_A"), K: num("tpStiff_K"), Q: num("tpStiff_Q"), J: num("tpStiff_J"),
    },
    dblHonor: {
      AK: num("tpDbl_AK"), AQ: num("tpDbl_AQ"), AJ: num("tpDbl_AJ"), KQ: num("tpDbl_KQ"), KJ: num("tpDbl_KJ"),
      QJ: num("tpDbl_QJ"), Ax: num("tpDbl_Ax"), Kx: num("tpDbl_Kx"), Qx: num("tpDbl_Qx"), Jx: num("tpDbl_Jx"),
    },
    other: {
      noAces: chk("tpO_noAces"),
      fourAces: chk("tpO_fourAces"),
      fourTens: chk("tpO_fourTens"),
      acesPlusTens4: chk("tpO_at4"),
      shape4333: chk("tpO_4333"),
      top5In4: chk("tpO_top5"),
      bergenAdjust3: chk("tpO_bergen"),
    },
  };
  persistState();
  renderResults();
  document.getElementById("tpModal").close();
  setStatus("Saved Total Points (TP) adjustments.");
}

/* ===========================
   PREVIEW DEALS MODAL
   =========================== */

function formatSuitRanks(cards, suit) {
  return cards
    .filter((c) => cardSuit(c) === suit)
    .sort((a, b) => cardRank(b) - cardRank(a))
    .map((c) => RANK_CHARS[c % 13])
    .join("") || "—";
}

function openPreviewModal() {
  if (!state.deals.length) {
    alert("No simulated deals yet. Click 'Create Deals & Run' first.");
    return;
  }
  renderPreviewModal();
  document.getElementById("previewModal").showModal();
}

function renderPreviewModal() {
  const body = document.getElementById("previewModalBody");
  const isAll = state.previewSeat === "all";
  const seatIdx = isAll ? NORTH : Number(state.previewSeat);
  const trump = state.mode === "lead" ? state.leadContract.denomination : state.contractB.denomination;

  const toolbar = `
    <div class="lc-toolbar-row">
      <strong>Show:</strong>
      ${[["all", "All 4 Hands"], ["0", "North"], ["1", "East"], ["2", "South"], ["3", "West"]].map(([v, lbl]) => `
        <label class="checkbox-inline"><input type="radio" name="prevSeat" value="${v}" ${String(state.previewSeat) === v ? "checked" : ""} /> ${lbl}</label>
      `).join("")}
      <span style="margin-left:auto">
        <strong>Suit Sort:</strong>
        <label class="checkbox-inline"><input type="radio" name="prevSortBy" value="length" ${state.previewSortBy === "length" ? "checked" : ""} /> Length</label>
        <label class="checkbox-inline"><input type="radio" name="prevSortBy" value="rank" ${state.previewSortBy === "rank" ? "checked" : ""} /> Rank</label>
      </span>
    </div>
  `;

  const rows = state.deals.map((d, idx) => {
    const st = computeLcHandStats(d.hands[seatIdx], { trump, adjustments: state.adjustments });
    return { deal: d, idx: idx + 1, st };
  });

  // Sort rows
  const col = state.previewSortCol;
  const asc = state.previewSortAsc ? 1 : -1;
  rows.sort((a, b) => {
    if (col === "board") return (a.idx - b.idx) * asc;
    if (col === "hcp" || col === "tp" || col === "kr" || col === "ltc" || col === "shapeNum") {
      return (a.st[col] - b.st[col]) * asc;
    }
    if (col.startsWith("suit:")) {
      const [, sSeat, sSuit] = col.split(":").map(Number);
      const ca = a.deal.hands[sSeat].filter((c) => cardSuit(c) === sSuit);
      const cb = b.deal.hands[sSeat].filter((c) => cardSuit(c) === sSuit);
      if (state.previewSortBy === "length") {
        if (ca.length !== cb.length) return (ca.length - cb.length) * asc;
      }
      const sa = ca.sort((x, y) => cardRank(y) - cardRank(x)).map((c) => cardRank(c));
      const sb = cb.sort((x, y) => cardRank(y) - cardRank(x)).map((c) => cardRank(c));
      for (let i = 0; i < Math.max(sa.length, sb.length); i += 1) {
        const diff = (sa[i] || 0) - (sb[i] || 0);
        if (diff !== 0) return diff * asc;
      }
      return 0;
    }
    return 0;
  });

  let tableHtml = "";
  if (isAll) {
    const headers = [NORTH, EAST, SOUTH, WEST].flatMap((s) =>
      SUIT_ORDER_DESC.map((suit) => `<th class="is-sortable" data-prev-sort="suit:${s}:${suit}">${SEAT_LETTERS[s]}${SUIT_SYMBOLS[suit]}</th>`),
    ).join("");
    tableHtml = `
      <table class="lc-table">
        <thead><tr><th class="is-sortable" data-prev-sort="board">#</th>${headers}<th></th></tr></thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td><strong>${r.idx}</strong></td>
              ${[NORTH, EAST, SOUTH, WEST].flatMap((s) =>
                SUIT_ORDER_DESC.map((suit) => `<td>${formatSuitRanks(r.deal.hands[s], suit)}</td>`),
              ).join("")}
              <td><button class="btn btn-sm" data-open-one-dds="${r.idx - 1}">Solve ↗</button></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  } else {
    tableHtml = `
      <table class="lc-table">
        <thead>
          <tr>
            <th class="is-sortable" data-prev-sort="board">#</th>
            ${SUIT_ORDER_DESC.map((suit) => `<th class="is-sortable" data-prev-sort="suit:${seatIdx}:${suit}">${SEAT_LETTERS[seatIdx]} ${SUIT_SYMBOLS[suit]}</th>`).join("")}
            <th class="is-sortable" data-prev-sort="hcp">HCP</th>
            <th class="is-sortable" data-prev-sort="tp">TP</th>
            <th class="is-sortable" data-prev-sort="kr">K-R</th>
            <th class="is-sortable" data-prev-sort="ltc">LTC</th>
            <th class="is-sortable" data-prev-sort="shapeNum">Shape</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => `
            <tr>
              <td><strong>${r.idx}</strong></td>
              ${SUIT_ORDER_DESC.map((suit) => `<td>${formatSuitRanks(r.deal.hands[seatIdx], suit)}</td>`).join("")}
              <td>${r.st.hcp}</td>
              <td>${r.st.tp.toFixed(1)}</td>
              <td>${r.st.kr.toFixed(2)}</td>
              <td>${r.st.ltc.toFixed(1)}</td>
              <td>${r.st.shapeStr}</td>
              <td><button class="btn btn-sm" data-open-one-dds="${r.idx - 1}">Solve ↗</button></td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  }

  body.innerHTML = `${toolbar}<div class="lc-table-wrap">${tableHtml}</div>`;

  body.querySelectorAll('input[name="prevSeat"]').forEach((r) => {
    r.addEventListener("change", () => {
      state.previewSeat = r.value;
      state.previewSortCol = "board";
      renderPreviewModal();
    });
  });
  body.querySelectorAll('input[name="prevSortBy"]').forEach((r) => {
    r.addEventListener("change", () => {
      state.previewSortBy = r.value;
      renderPreviewModal();
    });
  });
  body.querySelectorAll("[data-prev-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.dataset.prevSort;
      if (state.previewSortCol === k) state.previewSortAsc = !state.previewSortAsc;
      else {
        state.previewSortCol = k;
        state.previewSortAsc = k === "board";
      }
      renderPreviewModal();
    });
  });
  body.querySelectorAll("[data-open-one-dds]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const d = state.deals[Number(btn.dataset.openOneDds)];
      if (d) sendDealsToDds([d]);
    });
  });
}

function sendDealsToDds(deals) {
  if (!deals?.length) {
    alert("No simulated deals to send.");
    return;
  }
  try {
    const existingRaw = localStorage.getItem(DDS_STORAGE_KEY);
    const existing = existingRaw ? JSON.parse(existingRaw) : {};
    const payload = {
      ...existing,
      deals: deals.map((d) => ({
        ...d,
        contract: d.contract || (state.mode === "lead" ? { ...state.leadContract } : { ...state.contractB }),
        declarer: d.declarer != null ? d.declarer : (state.mode === "lead" ? EAST : state.decB),
      })),
      currentDealId: deals[0].id,
    };
    localStorage.setItem(DDS_STORAGE_KEY, JSON.stringify(payload));
    window.open("./index.html", "_blank", "noopener");
  } catch (err) {
    setStatus(`Could not transfer deals to DD Solver: ${err.message}`, true);
  }
}

/* ===========================
   GLOBAL EVENTS & INIT
   =========================== */

function bindGlobalEvents() {
  // Dropdown menu toggle
  const closeMenus = () => {
    document.querySelectorAll("[data-menu-panel]").forEach((p) => { p.hidden = true; });
    document.querySelectorAll("[data-menu-trigger]").forEach((t) => t.setAttribute("aria-expanded", "false"));
  };
  document.querySelectorAll("[data-menu-trigger]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = btn.dataset.menuTrigger;
      const panel = document.querySelector(`[data-menu-panel="${key}"]`);
      const open = !panel.hidden;
      closeMenus();
      if (!open) {
        panel.hidden = false;
        btn.setAttribute("aria-expanded", "true");
      }
    });
  });
  document.addEventListener("click", closeMenus);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const anyOpen = [...document.querySelectorAll("[data-menu-panel]")].some((p) => !p.hidden);
      if (anyOpen) {
        closeMenus();
        e.preventDefault();
      }
    }
  });

  // Mode toggle
  document.querySelectorAll("[data-lc-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.running) return;
      state.mode = btn.dataset.lcMode;
      state.deals = [];
      state.leadRows = [];
      state.lastStats = null;
      if (state.mode === "lead") {
        state.seatConfigs[SOUTH].usePatterns = false;
      }
      persistState();
      renderCompass();
      renderControls();
      renderResults();
    });
  });

  // Quick deal count buttons & inputs
  document.querySelectorAll("[data-quick-deals]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.dealCount = Number(btn.dataset.quickDeals);
      document.getElementById("lcDealCount").value = String(state.dealCount);
      persistState();
    });
  });
  document.getElementById("lcDealCount").addEventListener("change", (e) => {
    state.dealCount = Math.max(1, Math.min(5000, Number(e.target.value) || 50));
    e.target.value = String(state.dealCount);
    persistState();
  });
  document.getElementById("lcVul").addEventListener("change", (e) => {
    state.vulnerability = e.target.value;
    persistState();
    renderCompass();
    renderResults();
  });
  document.getElementById("lcDealer").addEventListener("change", (e) => {
    state.dealer = Number(e.target.value);
    persistState();
  });
  document.getElementById("lcBruteForce").addEventListener("change", (e) => {
    state.bruteForce = e.target.checked;
    persistState();
  });

  // Run / Stop
  document.getElementById("btnLcRun").addEventListener("click", startSimulation);
  document.getElementById("btnLcStop").addEventListener("click", () => {
    state.abortCtrl?.abort();
  });

  // Header action buttons
  document.getElementById("btnLcPreview").addEventListener("click", openPreviewModal);
  document.getElementById("btnLcTpAdj").addEventListener("click", openTpModal);
  document.getElementById("btnLcResetAll").addEventListener("click", () => {
    if (state.running) return;
    state.seatConfigs = [NORTH, EAST, SOUTH, WEST].map(createDefaultSeatConfig);
    if (state.mode === "lead") state.seatConfigs[SOUTH].usePatterns = false;
    state.importedDeals = null;
    state.deals = [];
    state.leadRows = [];
    state.lastStats = null;
    persistState();
    renderCompass();
    renderControls();
    renderResults();
    setStatus("Cleared all hand definitions and results.");
  });

  // File menu items
  document.getElementById("btnLcSaveSetup").addEventListener("click", () => {
    const payload = {
      app: "LeadCaptainWeb",
      version: 1,
      mode: state.mode,
      seatConfigs: state.seatConfigs,
      leadContract: state.leadContract,
      contractA: state.contractA,
      decA: state.decA,
      contractB: state.contractB,
      decB: state.decB,
      vulnerability: state.vulnerability,
      dealer: state.dealer,
      dealCount: state.dealCount,
      adjustments: state.adjustments,
    };
    downloadTextFile("leadcaptain-setup.json", JSON.stringify(payload, null, 2), "application/json");
    setStatus("Saved 4-hand simulation setup to JSON.");
  });

  document.getElementById("btnLcLoadSetup").addEventListener("click", () => {
    document.getElementById("lcSetupFileInput").click();
  });
  document.getElementById("lcSetupFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (Array.isArray(data.seatConfigs) && data.seatConfigs.length === 4) {
        state.seatConfigs = data.seatConfigs.map(cloneSeatConfig);
      }
      if (data.mode) state.mode = data.mode;
      if (data.leadContract) state.leadContract = data.leadContract;
      if (data.contractA) state.contractA = data.contractA;
      if (data.decA != null) state.decA = data.decA;
      if (data.contractB) state.contractB = data.contractB;
      if (data.decB != null) state.decB = data.decB;
      if (data.vulnerability) state.vulnerability = data.vulnerability;
      if (data.dealer != null) state.dealer = data.dealer;
      if (data.dealCount) state.dealCount = data.dealCount;
      if (data.adjustments) state.adjustments = cloneTpAdjustments(data.adjustments);
      state.importedDeals = null;
      state.deals = [];
      state.leadRows = [];
      persistState();
      renderCompass();
      renderControls();
      renderResults();
      setStatus(`Loaded setup from ${file.name}.`);
    } catch (err) {
      setStatus(`Invalid setup file: ${err.message}`, true);
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("btnLcImportPbn").addEventListener("click", () => {
    document.getElementById("lcPbnFileInput").click();
  });
  document.getElementById("lcPbnFileInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = parseBridgeText(await file.text());
      if (!parsed.length) throw new Error("No valid deals found in file.");
      state.mode = "bidding";
      state.importedDeals = parsed;
      state.dealCount = parsed.length;
      state.deals = [];
      persistState();
      renderCompass();
      renderControls();
      renderResults();
      setStatus(`Imported ${parsed.length} deals from ${file.name}. Click 'Create Deals & Run' to analyze.`);
    } catch (err) {
      setStatus(`Import error: ${err.message}`, true);
    } finally {
      e.target.value = "";
    }
  });

  document.getElementById("btnLcExportPbn").addEventListener("click", () => {
    if (!state.deals.length) { alert("No simulated deals to export."); return; }
    downloadTextFile("leadcaptain-deals.pbn", exportPbn(state.deals));
    setStatus(`Exported ${state.deals.length} deals to PBN.`);
  });

  document.getElementById("btnLcExportDealsCsv").addEventListener("click", () => {
    if (!state.deals.length) { alert("No simulated deals to export."); return; }
    const csv = exportSimDealsCsv({
      mode: state.mode,
      deals: state.deals,
      contractA: state.contractA,
      decA: state.decA,
      contractB: state.contractB,
      decB: state.decB,
      vulnerability: state.vulnerability,
      adjustments: state.adjustments,
    });
    downloadTextFile("leadcaptain-deals.csv", csv, "text/csv;charset=utf-8");
    setStatus(`Exported ${state.deals.length} deals to CSV.`);
  });

  document.getElementById("btnLcExportSummaryCsv").addEventListener("click", () => {
    const table = document.querySelector("#lcResultsPanel table");
    if (!table) { alert("No results table to export."); return; }
    const rows = [...table.querySelectorAll("tr")].map((tr) =>
      [...tr.querySelectorAll("th,td")].map((td) => `"${td.textContent.trim().replace(/"/g, '""')}"`).join(","),
    );
    downloadTextFile("leadcaptain-results.csv", rows.join("\r\n"), "text/csv;charset=utf-8");
    setStatus("Exported current results table to CSV.");
  });

  document.getElementById("btnLcSendToDds").addEventListener("click", () => sendDealsToDds(state.deals));
  document.getElementById("btnLcPrint").addEventListener("click", () => window.print());

  // Hand modal buttons
  document.getElementById("btnHmUsePatterns").addEventListener("click", () => {
    if (state.mode === "lead" && hmSeat === SOUTH) return;
    hmDraft.usePatterns = true;
    renderHandModal();
  });
  document.getElementById("btnHmUseFixed").addEventListener("click", () => {
    if (hmDraft.usePatterns) readPatternFormIntoDraft();
    hmDraft.usePatterns = false;
    renderHandModal();
  });
  document.getElementById("btnHmCancel").addEventListener("click", () => document.getElementById("handModal").close());
  document.getElementById("btnHmCloseTop").addEventListener("click", () => document.getElementById("handModal").close());
  document.getElementById("btnHmSave").addEventListener("click", () => {
    if (hmDraft.usePatterns) readPatternFormIntoDraft();
    state.seatConfigs[hmSeat] = cloneSeatConfig(hmDraft);
    state.importedDeals = null;
    persistState();
    renderCompass();
    document.getElementById("handModal").close();
    setStatus(`Updated ${SEAT_NAMES[hmSeat]} hand definition.`);
  });

  // TP modal buttons
  document.getElementById("btnTpReset").addEventListener("click", () => {
    state.adjustments = defaultTpAdjustments();
    openTpModal();
  });
  document.getElementById("btnTpCancel").addEventListener("click", () => document.getElementById("tpModal").close());
  document.getElementById("btnTpCloseTop").addEventListener("click", () => document.getElementById("tpModal").close());
  document.getElementById("btnTpSave").addEventListener("click", saveTpModal);

  // Preview modal buttons
  document.getElementById("btnPrevClose").addEventListener("click", () => document.getElementById("previewModal").close());
  document.getElementById("btnPrevCloseTop").addEventListener("click", () => document.getElementById("previewModal").close());
  document.getElementById("btnPrevOpenAllDds").addEventListener("click", () => sendDealsToDds(state.deals));
}

async function init() {
  applySharedThemeFromDds();
  loadSavedState();
  bindGlobalEvents();
  renderCompass();
  renderControls();
  renderResults();

  try {
    await dds.init();
    renderControls();
    setStatus("Lead Captain ready — DDS WebAssembly engine loaded.");
  } catch (err) {
    renderControls();
    setStatus(`DDS WASM load error: ${err?.message || err}`, true);
  }
}

init();
