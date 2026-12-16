import {
  EAST,
  NORTH,
  SOUTH,
  WEST,
  cardRank,
  cardSuit,
} from "./game.js";

const RANKS = ["A", "K", "Q", "J", "T", "9", "8", "7", "6", "5", "4", "3", "2"];
const RANK_NUM_TO_CHAR = {
  14: "A",
  13: "K",
  12: "Q",
  11: "J",
  10: "T",
  9: "9",
  8: "8",
  7: "7",
  6: "6",
  5: "5",
  4: "4",
  3: "3",
  2: "2",
};
const SUIT_META = [
  { idx: 3, key: "S", symbol: "♠", name: "Spades", red: false },
  { idx: 2, key: "H", symbol: "♥", name: "Hearts", red: true },
  { idx: 1, key: "D", symbol: "♦", name: "Diamonds", red: true },
  { idx: 0, key: "C", symbol: "♣", name: "Clubs", red: false },
];

export const SUITC_PRESETS = [
  {
    id: "aqj73_862",
    label: "AQJ73 / 862",
    note: "Finesse for 5 vs safety play for 4",
    north: "AQJ73",
    south: "862",
  },
  {
    id: "akjt2_754",
    label: "AKJT2 / 754",
    note: "8-card suit missing Q",
    north: "AKJT2",
    south: "754",
  },
  {
    id: "ajt9_6432",
    label: "AJT9 / 6432",
    note: "Double finesse missing KQ",
    north: "AJT9",
    south: "6432",
  },
  {
    id: "ak964_t53",
    label: "AK964 / T53",
    note: "Safety play missing QJ",
    north: "AK964",
    south: "T53",
  },
  {
    id: "aj86_k543",
    label: "AJ86 / K543",
    note: "8-card suit missing QT9",
    north: "AJ86",
    south: "K543",
  },
  {
    id: "kqj9_t854",
    label: "KQJ9 / T854",
    note: "Missing Ace",
    north: "KQJ9",
    south: "T854",
  },
];

function escapeHTML(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function sanitizeSuitInput(raw) {
  const cleaned = String(raw || "")
    .toUpperCase()
    .replaceAll("10", "T")
    .replace(/[^AKQJT98765432]/g, "");
  const out = [];
  for (const r of RANKS) {
    if (cleaned.includes(r)) out.push(r);
  }
  return out.join("");
}

function formatPct(prob) {
  if (!Number.isFinite(prob)) return "—";
  return `${(prob * 100).toFixed(2)}%`;
}

function formatPctCompact(prob) {
  if (!Number.isFinite(prob)) return "—";
  return `${(prob * 100).toFixed(1)}%`;
}

function seatFullName(letter) {
  if (letter === "N") return "North";
  if (letter === "S") return "South";
  if (letter === "E") return "East";
  if (letter === "W") return "West";
  return letter || "";
}

function createInitialOwners(northStr = "AQJ73", southStr = "862", outStr = "") {
  const owners = {};
  const n = sanitizeSuitInput(northStr);
  const s = sanitizeSuitInput(southStr);
  const o = sanitizeSuitInput(outStr);
  for (const r of RANKS) {
    if (n.includes(r)) owners[r] = "N";
    else if (s.includes(r)) owners[r] = "S";
    else if (o.includes(r)) owners[r] = "OUT";
    else owners[r] = "EW";
  }
  return owners;
}

function getBucketString(owners, bucket) {
  return RANKS.filter((r) => owners[r] === bucket).join("");
}

export function extractTableSuitSnapshot(tbl, suitIdx) {
  if (!tbl?.hands || !Number.isInteger(suitIdx) || suitIdx < 0 || suitIdx > 3) {
    return null;
  }

  const isMidTrick = tbl.phase === "playing" && !tbl.trickClosed && Array.isArray(tbl.trick) && tbl.trick.length > 0;
  const activeLedSuit = isMidTrick ? cardSuit(tbl.trick[0].card) : null;
  const includeCurrentTrickAsActive = isMidTrick && activeLedSuit === suitIdx;

  const northRanks = (tbl.hands[NORTH] || [])
    .filter((c) => cardSuit(c) === suitIdx)
    .map((c) => RANK_NUM_TO_CHAR[cardRank(c)]);
  const southRanks = (tbl.hands[SOUTH] || [])
    .filter((c) => cardSuit(c) === suitIdx)
    .map((c) => RANK_NUM_TO_CHAR[cardRank(c)]);

  const outRanks = [];
  let westVoid = false;
  let eastVoid = false;

  for (const trick of tbl.trickHistory || []) {
    const cards = trick?.cards || [];
    if (!cards.length) continue;
    const led = cardSuit(cards[0].card);
    for (const entry of cards) {
      if (cardSuit(entry.card) === suitIdx) {
        outRanks.push(RANK_NUM_TO_CHAR[cardRank(entry.card)]);
      } else if (led === suitIdx) {
        if (entry.seat === WEST) westVoid = true;
        if (entry.seat === EAST) eastVoid = true;
      }
    }
  }

  const westKnownRanks = [];
  const eastKnownRanks = [];
  let leadHand = "any";
  let leadCard = "";

  if (includeCurrentTrickAsActive) {
    const first = tbl.trick[0];
    if (first.seat === NORTH) {
      leadHand = "n";
      leadCard = RANK_NUM_TO_CHAR[cardRank(first.card)];
    } else if (first.seat === SOUTH) {
      leadHand = "s";
      leadCard = RANK_NUM_TO_CHAR[cardRank(first.card)];
    }
    for (const entry of tbl.trick) {
      if (cardSuit(entry.card) === suitIdx) {
        const ch = RANK_NUM_TO_CHAR[cardRank(entry.card)];
        if (entry.seat === NORTH) northRanks.push(ch);
        else if (entry.seat === SOUTH) southRanks.push(ch);
        else if (entry.seat === WEST) westKnownRanks.push(ch);
        else if (entry.seat === EAST) eastKnownRanks.push(ch);
      } else {
        if (entry.seat === WEST) westVoid = true;
        if (entry.seat === EAST) eastVoid = true;
      }
    }
  } else {
    const trickCards = tbl.trick || [];
    if (trickCards.length > 0) {
      const led = cardSuit(trickCards[0].card);
      for (const entry of trickCards) {
        if (cardSuit(entry.card) === suitIdx) {
          outRanks.push(RANK_NUM_TO_CHAR[cardRank(entry.card)]);
        } else if (led === suitIdx) {
          if (entry.seat === WEST) westVoid = true;
          if (entry.seat === EAST) eastVoid = true;
        }
      }
    }
    if (tbl.phase === "playing" && !isMidTrick) {
      if (tbl.currentPlayer === NORTH) leadHand = "n";
      else if (tbl.currentPlayer === SOUTH) leadHand = "s";
    }
  }

  const north = sanitizeSuitInput(northRanks.join(""));
  const south = sanitizeSuitInput(southRanks.join(""));
  const out = sanitizeSuitInput(outRanks.join(""));
  const owners = createInitialOwners(north, south, out);
  const ew = getBucketString(owners, "EW");

  const westKnown = sanitizeSuitInput(westKnownRanks.join(""))
    .split("")
    .filter((ch) => ew.includes(ch))
    .join("");
  const eastKnown = sanitizeSuitInput(eastKnownRanks.join(""))
    .split("")
    .filter((ch) => ew.includes(ch) && !westKnown.includes(ch))
    .join("");

  let westVacant = "13";
  let eastVacant = "13";
  if (westVoid && !eastVoid && !westKnown) westVacant = "0";
  else if (eastVoid && !westVoid && !eastKnown) eastVacant = "0";

  return {
    suitIdx,
    north,
    south,
    out,
    ew,
    owners,
    leadHand,
    leadCard:
      (leadHand === "n" && north.includes(leadCard)) || (leadHand === "s" && south.includes(leadCard))
        ? leadCard
        : "",
    westKnown,
    eastKnown,
    westVacant,
    eastVacant,
    solvable: (north.length + south.length) > 0 && ew.length > 0,
  };
}

export function pickInPlaySuit(tbl) {
  if (!tbl?.hands) return null;

  const candidates = [];
  const pushSuit = (s) => {
    if (Number.isInteger(s) && s >= 0 && s <= 3 && !candidates.includes(s)) {
      candidates.push(s);
    }
  };

  // 1. Suit of the active trick currently in play
  if (Array.isArray(tbl.trick) && tbl.trick.length > 0) {
    pushSuit(cardSuit(tbl.trick[0].card));
  }
  // 2. Suit of the most recently completed trick
  if (Array.isArray(tbl.trickHistory) && tbl.trickHistory.length > 0) {
    const last = tbl.trickHistory[tbl.trickHistory.length - 1];
    if (last?.cards?.length > 0) {
      pushSuit(cardSuit(last.cards[0].card));
    }
  }
  // 3. Trump suit of the contract
  if (tbl.contract && Number.isInteger(tbl.contract.denomination) && tbl.contract.denomination < 4) {
    pushSuit(tbl.contract.denomination);
  }
  // 4. Current highest suit bid during auction
  if (tbl.highestBid && Number.isInteger(tbl.highestBid.denomination) && tbl.highestBid.denomination < 4) {
    pushSuit(tbl.highestBid.denomination);
  }

  // Try prioritized in-play suits first if solvable
  for (const s of candidates) {
    const snap = extractTableSuitSnapshot(tbl, s);
    if (snap?.solvable) return snap;
  }

  // 5. Fallback: longest combined N+S suit with missing E/W cards (preferring higher-ranking suit on tie)
  let best = null;
  for (const s of [3, 2, 1, 0]) {
    const snap = extractTableSuitSnapshot(tbl, s);
    if (!snap?.solvable) continue;
    const combined = snap.north.length + snap.south.length;
    if (!best || combined > best.north.length + best.south.length) {
      best = snap;
    }
  }
  if (best) return best;

  // If even that isn't solvable (e.g. end of deal), still show the prioritized suit
  return candidates.length ? extractTableSuitSnapshot(tbl, candidates[0]) : null;
}

export function initSuitCTool({ getHybrid, getTableState }) {
  const dialog = document.querySelector("#suitc-dialog");
  const openBtn = document.querySelector("#open-suitc-calc");
  if (!dialog || !openBtn) return null;

  const $ = (sel) => dialog.querySelector(sel);

  const state = {
    suitIdx: 3, // Spades default
    owners: createInitialOwners("AQJ73", "862"),
    leadHand: "any", // "any" | "n" | "s"
    leadCard: "",
    entriesNorth: "",
    entriesSouth: "",
    maxTricks: "",
    westVacant: "13",
    eastVacant: "13",
    westMin: "0",
    eastMin: "0",
    westKnown: "",
    eastKnown: "",
    preferSuitEntries: false,
    running: false,
    requestSeq: 0,
    lastResult: null,
    lastError: null,
    selectedPlayId: null,
    selectedTargetTricks: null,
  };

  function currentSuitMeta() {
    return SUIT_META.find((s) => s.idx === state.suitIdx) || SUIT_META[0];
  }

  function validateInputs() {
    const north = getBucketString(state.owners, "N");
    const south = getBucketString(state.owners, "S");
    const ew = getBucketString(state.owners, "EW");

    if (!north && !south) {
      return { ok: false, error: "Assign at least one card to North or South." };
    }
    if (!ew) {
      return { ok: false, error: "At least one missing card must remain with East/West." };
    }

    const westKnown = sanitizeSuitInput(state.westKnown);
    const eastKnown = sanitizeSuitInput(state.eastKnown);
    for (const ch of westKnown) {
      if (!ew.includes(ch)) {
        return { ok: false, error: `Known West card ${ch} is not in the missing E/W cards (${ew}).` };
      }
      if (eastKnown.includes(ch)) {
        return { ok: false, error: `Card ${ch} cannot be assigned to both West and East.` };
      }
    }
    for (const ch of eastKnown) {
      if (!ew.includes(ch)) {
        return { ok: false, error: `Known East card ${ch} is not in the missing E/W cards (${ew}).` };
      }
    }

    const wv = Number(state.westVacant);
    const ev = Number(state.eastVacant);
    if (Number.isInteger(wv) && Number.isInteger(ev) && wv + ev < ew.length) {
      return {
        ok: false,
        error: `West + East vacant places (${wv + ev}) must be at least the ${ew.length} missing cards.`,
      };
    }

    const wm = Number(state.westMin);
    const em = Number(state.eastMin);
    if (Number.isInteger(wm) && Number.isInteger(em) && wm + em > ew.length) {
      return {
        ok: false,
        error: `West + East minimum cards (${wm + em}) cannot exceed the ${ew.length} missing cards.`,
      };
    }

    return {
      ok: true,
      payload: {
        north,
        south,
        ew,
        leadHand: state.leadHand,
        leadCard: state.leadCard,
        entriesNorth: state.entriesNorth,
        entriesSouth: state.entriesSouth,
        maxTricks: state.maxTricks,
        westVacant: wv,
        eastVacant: ev,
        westMin: wm,
        eastMin: em,
        westKnown,
        eastKnown,
        preferSuitEntries: state.preferSuitEntries,
      },
    };
  }

  function renderPresets() {
    const host = $("#suitc-presets");
    if (!host) return;
    host.innerHTML = SUITC_PRESETS.map(
      (preset) =>
        `<button class="suitc-preset-btn" type="button" data-suitc-preset="${escapeHTML(preset.id)}" title="${escapeHTML(preset.note)}">${escapeHTML(preset.label)}</button>`,
    ).join("");
  }

  function renderSuitButtons() {
    const host = $("#suitc-suit-picker");
    if (!host) return;
    host.innerHTML = SUIT_META.map((s) => {
      const active = s.idx === state.suitIdx;
      return `<button type="button" class="suitc-seg-btn${s.red ? " is-red" : ""}${active ? " is-active" : ""}" data-suitc-suit="${s.idx}" aria-pressed="${active}" title="${s.name}">${s.symbol}</button>`;
    }).join("");
  }

  function renderLeadCardOptions() {
    const wrap = $("#suitc-lead-card-wrap");
    const select = $("#suitc-lead-card");
    if (!wrap || !select) return;

    if (state.leadHand !== "n" && state.leadHand !== "s") {
      wrap.hidden = true;
      state.leadCard = "";
      return;
    }

    const bucket = state.leadHand === "n" ? "N" : "S";
    const cards = getBucketString(state.owners, bucket).split("");
    if (state.leadCard && !cards.includes(state.leadCard)) {
      state.leadCard = "";
    }
    wrap.hidden = false;
    select.innerHTML =
      `<option value="">Any (${bucket === "N" ? "North" : "South"})</option>` +
      cards
        .map(
          (ch) =>
            `<option value="${ch}"${state.leadCard === ch ? " selected" : ""}>${ch}</option>`,
        )
        .join("");
  }

  function renderCardMatrix() {
    const host = $("#suitc-card-matrix");
    if (!host) return;
    const suit = currentSuitMeta();
    const rows = [
      { key: "N", label: "North" },
      { key: "S", label: "South" },
      { key: "EW", label: "E/W" },
      { key: "OUT", label: "Out" },
    ];

    host.innerHTML = rows
      .map((row) => {
        const count = RANKS.filter((r) => state.owners[r] === row.key).length;
        const cells = RANKS.map((r) => {
          const isSelected = state.owners[r] === row.key;
          return `<button type="button" class="suitc-rank-btn${isSelected ? " is-selected" : ""}${isSelected && suit.red ? " is-red" : ""}" data-rank="${r}" data-owner="${row.key}" aria-pressed="${isSelected}" title="Assign ${suit.symbol}${r} to ${row.label}">${r}</button>`;
        }).join("");
        return `<div class="suitc-matrix-row">
          <div class="suitc-matrix-label">
            <span>${row.label}</span>
            <small>${count}</small>
          </div>
          <div class="suitc-matrix-ranks">${cells}</div>
        </div>`;
      })
      .join("");
  }

  function syncInputsFromState() {
    const northStr = getBucketString(state.owners, "N");
    const southStr = getBucketString(state.owners, "S");
    const ewStr = getBucketString(state.owners, "EW");
    const outStr = getBucketString(state.owners, "OUT");

    const northInput = $("#suitc-north-input");
    const southInput = $("#suitc-south-input");
    if (northInput && document.activeElement !== northInput) northInput.value = northStr;
    if (southInput && document.activeElement !== southInput) southInput.value = southStr;

    const ewSummary = $("#suitc-ew-summary");
    if (ewSummary) {
      const suit = currentSuitMeta();
      const outPart = outStr ? ` · Out: ${outStr}` : "";
      ewSummary.textContent = `Missing E/W (${ewStr.length}): ${suit.symbol}${ewStr || "—"}${outPart}`;
    }

    const leadEl = $("#suitc-lead-hand");
    if (leadEl) leadEl.value = state.leadHand;
    const enEl = $("#suitc-entries-n");
    if (enEl) enEl.value = state.entriesNorth;
    const esEl = $("#suitc-entries-s");
    if (esEl) esEl.value = state.entriesSouth;
    const maxEl = $("#suitc-max-tricks");
    if (maxEl) maxEl.value = state.maxTricks;
    const wvEl = $("#suitc-west-vacant");
    if (wvEl) wvEl.value = state.westVacant;
    const evEl = $("#suitc-east-vacant");
    if (evEl) evEl.value = state.eastVacant;
    const wmEl = $("#suitc-west-min");
    if (wmEl) wmEl.value = state.westMin;
    const emEl = $("#suitc-east-min");
    if (emEl) emEl.value = state.eastMin;
    const wkEl = $("#suitc-west-known");
    if (wkEl && document.activeElement !== wkEl) wkEl.value = state.westKnown;
    const ekEl = $("#suitc-east-known");
    if (ekEl && document.activeElement !== ekEl) ekEl.value = state.eastKnown;
    const uEl = $("#suitc-prefer-suit-entries");
    if (uEl) uEl.checked = state.preferSuitEntries;

    renderSuitButtons();
    renderCardMatrix();
    renderLeadCardOptions();

    const validation = validateInputs();
    const statusEl = $("#suitc-input-status");
    const runBtn = $("#suitc-run");
    if (statusEl) {
      if (!validation.ok) {
        statusEl.textContent = validation.error;
        statusEl.className = "suitc-input-status is-error";
      } else {
        const total = northStr.length + southStr.length + ewStr.length;
        statusEl.textContent = `N ${northStr.length} · S ${southStr.length} · E/W ${ewStr.length} (${total} active cards)`;
        statusEl.className = "suitc-input-status";
      }
    }
    if (runBtn) {
      runBtn.disabled = state.running || !validation.ok;
      runBtn.textContent = state.running ? "Solving…" : "Analyse";
    }
  }

  function applySideText(sideKey, rawText) {
    const cleaned = sanitizeSuitInput(rawText);
    const otherKey = sideKey === "N" ? "S" : "N";
    const desired = new Set(cleaned.split(""));

    // Cards previously owned by this side that are no longer in desired move back to EW
    for (const r of RANKS) {
      if (state.owners[r] === sideKey && !desired.has(r)) {
        state.owners[r] = "EW";
      }
    }
    // Cards in desired become owned by this side
    for (const r of desired) {
      if (state.owners[r] === otherKey || state.owners[r] === "EW" || state.owners[r] === "OUT") {
        state.owners[r] = sideKey;
      }
    }
    syncInputsFromState();
  }

  function findPlayForTarget(report, targetTricks) {
    if (!report?.plays?.length) return null;
    if (targetTricks === "MAX") {
      return report.plays.find((p) => p.goals.includes("MAX")) || report.plays[0];
    }
    const goalKey = `N${targetTricks}`;
    const direct = report.plays.find((p) => p.goals.includes(goalKey));
    if (direct) return direct;
    // If target === minTricks (100%), pick the MAX play
    return report.plays.find((p) => p.goals.includes("MAX")) || report.plays[0];
  }

  function renderResults() {
    const area = $("#suitc-results-area");
    if (!area) return;

    if (state.running && !state.lastResult) {
      area.innerHTML = `<div class="suitc-empty-state">
        <h3>Solving suit combination…</h3>
        <p>Running exact SuitC combinatorics in WebAssembly.</p>
      </div>`;
      return;
    }

    if (state.lastError) {
      area.innerHTML = `<div class="suitc-empty-state is-error">
        <h3>Could not solve combination</h3>
        <p>${escapeHTML(state.lastError)}</p>
      </div>`;
      return;
    }

    if (!state.lastResult?.report) {
      area.innerHTML = `<div class="suitc-empty-state">
        <h3>Exact single-suit probability</h3>
        <p>Assign North and South cards on the left and click <strong>Analyse</strong> to compute exact winning odds for every trick count and the optimal line of play.</p>
      </div>`;
      return;
    }

    const { report, rawOutput, elapsedMs, cached } = state.lastResult;
    const suit = currentSuitMeta();
    const suitCls = suit.red ? " is-red" : "";
    const selectedPlay =
      report.plays.find((p) => p.id === state.selectedPlayId) ||
      findPlayForTarget(report, state.selectedTargetTricks ?? "MAX") ||
      report.plays[0] ||
      null;

    // Build trick probability rows from maxTricks down to minTricks
    const trickRows = [];
    for (let t = report.maxTricks; t >= report.minTricks; t -= 1) {
      const prob = report.probsByTricks[t] ?? (t <= report.minTricks ? 1 : 0);
      const bestPlay = findPlayForTarget(report, t);
      const isActiveRow = selectedPlay && bestPlay && bestPlay.id === selectedPlay.id && state.selectedTargetTricks === t;
      const isDistinctSafety = bestPlay && !bestPlay.goals.includes("MAX");
      const widthPct = Math.max(0, Math.min(100, prob * 100)).toFixed(2);
      trickRows.push(`<button
        type="button"
        class="suitc-prob-row${isActiveRow ? " is-selected" : ""}"
        data-suitc-target="${t}"
        aria-pressed="${Boolean(isActiveRow)}"
      >
        <span class="suitc-prob-target">≥ ${t} trick${t === 1 ? "" : "s"}</span>
        <span class="suitc-prob-bar-track" aria-hidden="true">
          <span class="suitc-prob-bar-fill${isDistinctSafety ? " is-safety" : ""}" style="width: ${widthPct}%"></span>
        </span>
        <strong class="suitc-prob-pct">${formatPct(prob)}</strong>
      </button>`);
    }

    const constraintsHtml = report.constraints.length
      ? `<div class="suitc-constraints-line">${escapeHTML(report.constraints.join(" · "))}</div>`
      : "";

    let playSectionHtml = "";
    if (selectedPlay) {
      const strategyTabs = report.plays
        .map((play) => {
          const active = play.id === selectedPlay.id;
          return `<button type="button" class="suitc-strategy-tab${active ? " is-active" : ""}" data-suitc-play-id="${escapeHTML(play.id)}" aria-selected="${active}">${escapeHTML(play.label)}</button>`;
        })
        .join("");

      const exactItems = [];
      for (let t = report.maxTricks; t >= report.minTricks; t -= 1) {
        const p = selectedPlay.exactProbs[t];
        if (p === undefined) continue;
        exactItems.push(`<span>${t}t: <strong>${formatPctCompact(p)}</strong></span>`);
      }

      const leadSummary = selectedPlay.openingLead
        ? `Opening lead: <strong>${seatFullName(selectedPlay.openingLead.seat)} <span class="suitc-sym${suitCls}">${suit.symbol}</span>${escapeHTML(selectedPlay.openingLead.card)}</strong>`
        : "Optimal line of play";

      playSectionHtml = `<section class="suitc-play-card">
        <div class="suitc-play-head">
          <div>
            <h3>Optimal play line</h3>
            <p class="suitc-lead-callout">${leadSummary}</p>
          </div>
          <div class="suitc-play-avg">
            <span>Line avg</span>
            <strong>${selectedPlay.expTricks.toFixed(2)}</strong>
          </div>
        </div>

        ${report.plays.length > 1 ? `<div class="suitc-strategy-tabs" role="tablist" aria-label="Optimal play strategies">${strategyTabs}</div>` : ""}

        <div class="suitc-exact-breakdown">
          ${exactItems.join('<span aria-hidden="true">·</span>')}
        </div>

        <div class="suitc-tree-legend">
          Columns: <code>Lead  2nd  3rd  4th</code> · <code>-</code> shows out (void) · indented lines branch on defenders' plays
        </div>
        <pre class="suitc-tree-pre">${escapeHTML(selectedPlay.compactTree || "No tree lines available.")}</pre>

        <details class="suitc-raw-details">
          <summary>Full E-W split matrix &amp; SuitC report</summary>
          <div class="suitc-raw-actions">
            <button class="text-button" id="suitc-copy-report" type="button">Copy full report</button>
          </div>
          <pre class="suitc-raw-pre">${escapeHTML(rawOutput)}</pre>
        </details>
      </section>`;
    }

    const timingMeta = cached ? "Cached" : `${elapsedMs} ms`;
    const holdingLine = `N: <span class="suitc-sym${suitCls}">${suit.symbol}</span>${escapeHTML(report.north || "—")} · S: <span class="suitc-sym${suitCls}">${suit.symbol}</span>${escapeHTML(report.south || "—")} · E/W: <span class="suitc-sym${suitCls}">${suit.symbol}</span>${escapeHTML(report.west || report.east || "—")}`;

    area.innerHTML = `<div class="suitc-results-wrap${state.running ? " is-updating" : ""}">
      <div class="suitc-summary-header">
        <div class="suitc-holding-line">${holdingLine}</div>
        <div class="suitc-timing-line">${report.playsCount} candidate play${report.playsCount === 1 ? "" : "s"} · ${timingMeta}</div>
      </div>
      ${constraintsHtml}

      <div class="suitc-kpi-strip">
        <div class="suitc-kpi">
          <span>Expected tricks</span>
          <strong>${report.expTricks.toFixed(2)}</strong>
        </div>
        <div class="suitc-kpi">
          <span>Min – Max</span>
          <strong>${report.minTricks} – ${report.maxTricks}</strong>
        </div>
        <div class="suitc-kpi">
          <span>Top target (≥ ${report.maxTricks})</span>
          <strong>${formatPct(report.probsByTricks[report.maxTricks] ?? 0)}</strong>
        </div>
      </div>

      <section class="suitc-prob-section" aria-label="Winning probability by trick count">
        <div class="suitc-prob-head">
          <h3>Winning probability</h3>
          <span>Click a row to inspect its optimal line</span>
        </div>
        <div class="suitc-prob-table">${trickRows.join("")}</div>
      </section>

      ${playSectionHtml}
    </div>`;
  }

  async function runAnalysis() {
    const validation = validateInputs();
    if (!validation.ok) {
      state.lastError = validation.error;
      syncInputsFromState();
      renderResults();
      return;
    }

    const hybrid = getHybrid?.();
    if (!hybrid) {
      state.lastError = "SuitC WebAssembly solver is not ready yet.";
      renderResults();
      return;
    }

    const seq = ++state.requestSeq;
    state.running = true;
    state.lastError = null;
    syncInputsFromState();
    renderResults();

    try {
      const result = await hybrid.analyzeSuitCombination(validation.payload, { timeoutMs: 15000 });
      if (seq !== state.requestSeq) return;
      state.lastResult = result;
      state.lastError = null;
      const defaultPlay = findPlayForTarget(result.report, "MAX");
      state.selectedPlayId = defaultPlay?.id || null;
      state.selectedTargetTricks = null;
    } catch (error) {
      if (seq !== state.requestSeq) return;
      state.lastError = error?.message || String(error);
    } finally {
      if (seq === state.requestSeq) {
        state.running = false;
        syncInputsFromState();
        renderResults();
      }
    }
  }

  function applyTableSnapshot(snap) {
    if (!snap) return false;
    state.suitIdx = snap.suitIdx;
    state.owners = snap.owners;
    state.leadHand = snap.leadHand;
    state.leadCard = snap.leadCard;
    state.entriesNorth = "";
    state.entriesSouth = "";
    state.maxTricks = "";
    state.westVacant = snap.westVacant;
    state.eastVacant = snap.eastVacant;
    state.westMin = "0";
    state.eastMin = "0";
    state.westKnown = snap.westKnown;
    state.eastKnown = snap.eastKnown;
    state.preferSuitEntries = false;
    syncInputsFromState();
    return true;
  }

  function importSuitFromTable(suitIdx = state.suitIdx) {
    const tbl = getTableState?.();
    const snap = extractTableSuitSnapshot(tbl, suitIdx);
    if (!applyTableSnapshot(snap)) return;
    runAnalysis();
  }

  function loadInPlaySuitFromTable() {
    const tbl = getTableState?.();
    const snap = pickInPlaySuit(tbl);
    if (!applyTableSnapshot(snap)) return false;
    runAnalysis();
    return true;
  }

  function loadPreset(presetId) {
    const preset = SUITC_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    state.owners = createInitialOwners(preset.north, preset.south);
    state.leadHand = "any";
    state.leadCard = "";
    state.entriesNorth = "";
    state.entriesSouth = "";
    state.maxTricks = "";
    state.westVacant = "13";
    state.eastVacant = "13";
    state.westMin = "0";
    state.eastMin = "0";
    state.westKnown = "";
    state.eastKnown = "";
    state.preferSuitEntries = false;
    syncInputsFromState();
    runAnalysis();
  }

  function swapNorthSouth() {
    const next = {};
    for (const r of RANKS) {
      if (state.owners[r] === "N") next[r] = "S";
      else if (state.owners[r] === "S") next[r] = "N";
      else next[r] = state.owners[r];
    }
    state.owners = next;
    const tmpEntries = state.entriesNorth;
    state.entriesNorth = state.entriesSouth;
    state.entriesSouth = tmpEntries;
    if (state.leadHand === "n") state.leadHand = "s";
    else if (state.leadHand === "s") state.leadHand = "n";
    state.leadCard = "";
    syncInputsFromState();
  }

  function clearAll() {
    state.owners = createInitialOwners("", "");
    state.leadHand = "any";
    state.leadCard = "";
    state.entriesNorth = "";
    state.entriesSouth = "";
    state.maxTricks = "";
    state.westVacant = "13";
    state.eastVacant = "13";
    state.westMin = "0";
    state.eastMin = "0";
    state.westKnown = "";
    state.eastKnown = "";
    state.preferSuitEntries = false;
    state.lastResult = null;
    state.lastError = null;
    syncInputsFromState();
    renderResults();
  }

  // Event bindings
  openBtn.addEventListener("click", () => {
    renderPresets();
    if (!dialog.open) dialog.showModal();
    if (!loadInPlaySuitFromTable()) {
      syncInputsFromState();
      if (!state.lastResult && !state.running) {
        runAnalysis();
      } else {
        renderResults();
      }
    }
  });

  $("#suitc-presets")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-suitc-preset]");
    if (!btn) return;
    loadPreset(btn.dataset.suitcPreset);
  });

  $("#suitc-suit-picker")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-suitc-suit]");
    if (!btn) return;
    state.suitIdx = Number(btn.dataset.suitcSuit);
    syncInputsFromState();
    if (state.lastResult) renderResults();
  });

  $("#suitc-import-table")?.addEventListener("click", () => {
    importSuitFromTable(state.suitIdx);
  });

  $("#suitc-swap-ns")?.addEventListener("click", () => {
    swapNorthSouth();
  });

  $("#suitc-clear")?.addEventListener("click", clearAll);

  $("#suitc-north-input")?.addEventListener("input", (event) => {
    applySideText("N", event.target.value);
  });

  $("#suitc-south-input")?.addEventListener("input", (event) => {
    applySideText("S", event.target.value);
  });

  $("#suitc-card-matrix")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-rank][data-owner]");
    if (!btn) return;
    const rank = btn.dataset.rank;
    const owner = btn.dataset.owner;
    state.owners[rank] = owner;
    syncInputsFromState();
  });

  $("#suitc-lead-hand")?.addEventListener("change", (event) => {
    state.leadHand = event.target.value;
    state.leadCard = "";
    syncInputsFromState();
  });

  $("#suitc-lead-card")?.addEventListener("change", (event) => {
    state.leadCard = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-entries-n")?.addEventListener("change", (event) => {
    state.entriesNorth = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-entries-s")?.addEventListener("change", (event) => {
    state.entriesSouth = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-max-tricks")?.addEventListener("change", (event) => {
    state.maxTricks = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-west-vacant")?.addEventListener("change", (event) => {
    state.westVacant = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-east-vacant")?.addEventListener("change", (event) => {
    state.eastVacant = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-west-min")?.addEventListener("change", (event) => {
    state.westMin = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-east-min")?.addEventListener("change", (event) => {
    state.eastMin = event.target.value;
    syncInputsFromState();
  });

  $("#suitc-west-known")?.addEventListener("input", (event) => {
    state.westKnown = sanitizeSuitInput(event.target.value);
    syncInputsFromState();
  });

  $("#suitc-east-known")?.addEventListener("input", (event) => {
    state.eastKnown = sanitizeSuitInput(event.target.value);
    syncInputsFromState();
  });

  $("#suitc-prefer-suit-entries")?.addEventListener("change", (event) => {
    state.preferSuitEntries = Boolean(event.target.checked);
    syncInputsFromState();
  });

  $("#suitc-run")?.addEventListener("click", runAnalysis);

  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") {
      event.preventDefault();
      runAnalysis();
    }
  });

  $("#suitc-results-area")?.addEventListener("click", async (event) => {
    const targetBtn = event.target.closest("button[data-suitc-target]");
    if (targetBtn && state.lastResult?.report) {
      const t = Number(targetBtn.dataset.suitcTarget);
      const play = findPlayForTarget(state.lastResult.report, t);
      state.selectedTargetTricks = t;
      state.selectedPlayId = play?.id || state.selectedPlayId;
      renderResults();
      return;
    }

    const playBtn = event.target.closest("button[data-suitc-play-id]");
    if (playBtn && state.lastResult?.report) {
      state.selectedPlayId = playBtn.dataset.suitcPlayId;
      state.selectedTargetTricks = null;
      renderResults();
      return;
    }

    const copyBtn = event.target.closest("#suitc-copy-report");
    if (copyBtn && state.lastResult?.rawOutput) {
      try {
        await navigator.clipboard.writeText(state.lastResult.rawOutput);
        const orig = copyBtn.textContent;
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          copyBtn.textContent = orig;
        }, 1600);
      } catch {
        copyBtn.textContent = "Copy failed";
      }
    }
  });

  renderPresets();
  syncInputsFromState();

  return {
    open: () => openBtn.click(),
    runAnalysis,
  };
}
