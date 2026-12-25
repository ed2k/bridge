import { parseTreeDsl, evaluateTdslTree, extractTdslFeatures } from "./tdsl.js";
import "./mb-finesse-core.js";

const finesseCore = globalThis.MicroBridgeFinesseCore;

const SUIT_META = [
  { key: 3, sym: "♠", red: false },
  { key: 2, sym: "♥", red: true },
  { key: 1, sym: "♦", red: true },
  { key: 0, sym: "♣", red: false },
];
const DENOM_SHORT = ["♣", "♦", "♥", "♠", "NT"];
const RANK_CHAR = { 14: "A", 13: "K", 12: "Q", 11: "J", 10: "T" };

const cardId = (suit, rank) => suit * 13 + (rank - 2);
const cardSuit = (c) => Math.floor(c / 13);
const cardRank = (c) => (c % 13) + 2;
const fmtCard = (c) => {
  const r = cardRank(c);
  return `${RANK_CHAR[r] || r}${DENOM_SHORT[cardSuit(c)]}`;
};

function parseHand(str) {
  const map = { C: 0, D: 1, H: 2, S: 3 };
  return str
    .trim()
    .split(/\s+/)
    .flatMap((tok) => {
      const s = map[tok[0]];
      return tok
        .slice(1)
        .split("")
        .map((ch) => cardId(s, { A: 14, K: 13, Q: 12, J: 11, T: 10 }[ch] || Number(ch)));
    });
}

function formatHandRows(cards) {
  return SUIT_META.map(({ key, sym, red }) => {
    const ranks = cards
      .filter((c) => cardSuit(c) === key)
      .map(cardRank)
      .sort((a, b) => b - a)
      .map((r) => RANK_CHAR[r] || String(r))
      .join(" ");
    return `<div class="suit-line"><span class="suit-sym ${red ? "is-red" : ""}">${sym}</span><span>${ranks || "—"}</span></div>`;
  }).join("");
}

function fmtAction(action) {
  if (!action) return "—";
  if (action.type === "pass") return "Pass";
  if (action.type === "double") return "X";
  if (action.type === "redouble") return "XX";
  return `${action.level}${DENOM_SHORT[action.denomination]}`;
}

/* -------------------------------------------------------------------------
 * Pipeline definitions (mirroring web/bot.js, web/bidding-arbiter.js,
 * web/search-worker.js, web/mb-finesse-core.js, web/hybrid-worker-core.js)
 * ------------------------------------------------------------------------- */
const STAGES = {
  bid: {
    title: "01. Bidding Pipeline",
    meta: "TDSL rules · optional DDS arbitration · BEN neural priors · WASM fallback",
    viewBox: "0 0 1040 300",
    nodes: [
      {
        id: "b-ctx",
        step: "Step 1",
        title: "Hand & Auction",
        sub: "HCP, LTC, vul, legal bids",
        x: 20, y: 52, w: 155, h: 74,
        source: "web/tdsl.js",
        summary: "Extracts hand features (HCP, Total Points, Controls, Quick Tricks, Losing Trick Count, stoppers, Rule of 20/21, and shape), vulnerability, and the exact legal call list.",
        inputs: "13 cards, auction history, seat, dealer, vulnerability",
        outputs: "Feature map, legal bid IDs, auction token path",
      },
      {
        id: "b-tdsl",
        step: "Step 2",
        title: "TDSL Rule Tree",
        sub: "brill_minus.tdsl (depth 14)",
        x: 208, y: 52, w: 175, h: 74,
        ported: true,
        tag: "Ported rules",
        source: "web/assets/systems/brill_minus.tdsl",
        summary: "Walks the priority-ordered decision tree with no external .dsl fallback. Evaluates openings, responses, RKCB 1430, Checkback/NMF, 4SF, and the rules ported from MicroBridge.",
        portedNote: "Includes ported 3NT opening (25–27 balanced), vul-aware defense over strong 2♣ (X for 5–5 majors, 2NT for 5–5 minors), and Responsive Doubles across competitive raises.",
        inputs: "Feature map + auction node cursor",
        outputs: "Top-priority matching call or off-book miss",
      },
      {
        id: "b-arb",
        step: "Step 3",
        title: "Arbitration Gate",
        sub: "High-leverage contested spots",
        x: 416, y: 52, w: 170, h: 74,
        source: "web/bidding-arbiter.js",
        summary: "Routine and artificial/alerted bids return immediately for zero latency. Only contested 3-level/4+ level spots or close-priority terminal decisions trigger simulation.",
        inputs: "Matched TDSL candidates + auction level",
        outputs: "Direct return, or restricted arbitration candidate pool",
      },
      {
        id: "b-ben",
        step: "Step 4",
        title: "BEN Neural Priors",
        sub: "bidder.onnx + bidinfo.onnx",
        x: 619, y: 52, w: 170, h: 74,
        source: "web/ben.js",
        summary: "When an auction leaves the TDSL tree (or enters arbitration), BEN’s ONNX neural networks predict legal bid probabilities and expected hand shapes/strength.",
        inputs: "Encoded auction & hand tensor",
        outputs: "Neural probability distribution over legal bids",
      },
      {
        id: "b-hyb",
        step: "Step 5",
        title: "DDS Rollout Search",
        sub: "IMP-weighted world eval",
        x: 822, y: 52, w: 192, h: 74,
        source: "web/hybrid-worker-core.js",
        summary: "Samples auction-consistent opponent/partner hands, rolls out candidate auctions, solves double-dummy trick counts via DDS WASM, and blends IMP-weighted search with neural priors.",
        inputs: "Sampled worlds, candidate pool, searchWeight",
        outputs: "Selected bid + top alternatives + disclosure text",
      },
      {
        id: "b-fb",
        step: "Fallback",
        title: "WASM / JS Heuristic",
        sub: "bridge_bot.wasm → heuristic.js",
        x: 619, y: 188, w: 205, h: 70,
        fallback: true,
        source: "web/bot.js",
        summary: "If ONNX neural inference fails or is unavailable, the engine falls back cleanly to bridge_bot.wasm and then heuristic.js, attaching a synthesized explanation.",
        inputs: "Hand + current auction state",
        outputs: "Guaranteed legal bid with fallback explanation",
      },
    ],
    edges: [
      { from: "b-ctx", to: "b-tdsl" },
      { from: "b-tdsl", to: "b-arb", label: "match" },
      { from: "b-arb", to: "b-ben", label: "contested" },
      { from: "b-ben", to: "b-hyb" },
      { from: "b-tdsl", to: "b-ben", label: "off-book", path: "M 295 126 C 295 170, 565 170, 619 98", dashed: true },
      { from: "b-ben", to: "b-fb", label: "unavailable", dashed: true },
    ],
  },

  lead: {
    title: "02. Opening Lead Pipeline",
    meta: "ONNX lead priors · auction-consistent sampling · DDS WASM · keycard tracking",
    viewBox: "0 0 1040 300",
    nodes: [
      {
        id: "l-ctx",
        step: "Step 1",
        title: "Lead Context",
        sub: "39 unseen cards, NT vs suit",
        x: 20, y: 52, w: 162, h: 74,
        source: "web/bot.js",
        summary: "Packages the leader’s 13 cards, final contract strain (NT or trump suit), full annotated auction, and vulnerability. Dummy is not visible yet.",
        inputs: "Leader hand, contract, auctionLog",
        outputs: "Opening-lead visibility packet",
      },
      {
        id: "l-ben",
        step: "Step 2",
        title: "BEN Lead Model",
        sub: "lead_nt.onnx / lead_suit.onnx",
        x: 218, y: 52, w: 175, h: 74,
        source: "web/ben.js",
        summary: "Selects the NT or suit ONNX lead model to score all 13 legal opening leads using the full auction history.",
        inputs: "Leader hand + encoded auction",
        outputs: "Prior probability per candidate lead",
      },
      {
        id: "l-bel",
        step: "Step 3",
        title: "Belief Sampling",
        sub: "Filter impossible worlds",
        x: 429, y: 52, w: 180, h: 74,
        ported: true,
        tag: "Ported inference",
        source: "web/mb-finesse-core.js",
        summary: "Generates sampled full deals matching the auction. BeliefStateCore scores each world’s likelihood from bidding constraints before DDS solving.",
        portedNote: "Applies MicroBridge’s asmHgenp negative inference: defending NT or a minor contract softly penalizes worlds giving declarer + dummy an unbid 8+ card major fit.",
        inputs: "39 unseen cards + auction constraints",
        outputs: "Log-likelihood-weighted world pool",
      },
      {
        id: "l-dds",
        step: "Step 4",
        title: "Boosted DDS Eval",
        sub: "DDS WASM across worlds",
        x: 645, y: 52, w: 175, h: 74,
        ported: true,
        tag: "Keycard key",
        source: "web/search-worker.js",
        summary: "Applies the opening-lead adaptive sample boost and evaluates exact trick outcomes for every candidate lead across sampled worlds using DDS WASM.",
        portedNote: "Runs @SET_BOTH_FINESS_INFO to tag two-way finesse keycard holders (Q/J/T) so opposite honor layouts are tracked distinctly.",
        inputs: "Weighted worlds + candidate leads",
        outputs: "Expected tricks & contract make rates",
      },
      {
        id: "l-pick",
        step: "Step 5",
        title: "Weighted Selection",
        sub: "Search + neural blend",
        x: 856, y: 52, w: 162, h: 74,
        source: "web/hybrid-worker-core.js",
        summary: "Combines DDS search scores with BEN’s lead prior using searchWeight (0.85 default) and returns the winning lead plus top alternatives.",
        inputs: "DDS stats + BEN prior scores",
        outputs: "Final opening lead + reasoning",
      },
      {
        id: "l-fb",
        step: "Fallback",
        title: "BEN / WASM / JS",
        sub: "Graceful lead fallback",
        x: 429, y: 188, w: 205, h: 70,
        fallback: true,
        source: "web/bot.js",
        summary: "If hybrid search fails or times out, keeps BEN’s neural opening lead. If neural models are unavailable, falls back to bridge_bot.wasm or heuristic.js.",
        inputs: "Leader hand + contract",
        outputs: "Guaranteed legal opening lead",
      },
    ],
    edges: [
      { from: "l-ctx", to: "l-ben" },
      { from: "l-ben", to: "l-bel" },
      { from: "l-bel", to: "l-dds" },
      { from: "l-dds", to: "l-pick" },
      { from: "l-ben", to: "l-fb", label: "fallback", path: "M 305 126 L 305 223 L 429 223", dashed: true },
    ],
  },

  play: {
    title: "03. Card Play Pipeline",
    meta: "Seat-specific ONNX · anti-peeking DDS · SuitC · endgame tie-breakers",
    viewBox: "0 0 1040 300",
    nodes: [
      {
        id: "p-fast",
        step: "Step 1",
        title: "Legal / Seat Gate",
        sub: "Forced card short-circuit",
        x: 18, y: 52, w: 146, h: 74,
        source: "web/bot.js",
        summary: "Computes legal plays from remaining hand and trick led suit. For suggestion calls with only 1 legal card, returns immediately with zero search cost.",
        inputs: "Current hand + current trick",
        outputs: "Legal card list (or instant forced card)",
      },
      {
        id: "p-ben",
        step: "Step 2",
        title: "Seat ONNX Model",
        sub: "decl / dummy / lefty / righty",
        x: 192, y: 52, w: 152, h: 74,
        source: "web/ben.js",
        summary: "Picks the exact position- and strain-specific network (e.g. decl_nt, dummy_suit, lefty_nt, righty_suit) to generate prior card probabilities.",
        inputs: "Visible hands + trick history",
        outputs: "Card probability prior",
      },
      {
        id: "p-bel",
        step: "Step 3",
        title: "Belief Sampling",
        sub: "Voids + no-8-card major fit",
        x: 372, y: 52, w: 155, h: 74,
        ported: true,
        tag: "Ported inference",
        source: "web/mb-finesse-core.js",
        summary: "Samples worlds matching observed voids, fourth-hand card inferences, and auction bounds. Exact endgame enumeration kicks in automatically when few cards remain.",
        portedNote: "Applies asmHgenp negative inference when defending NT or minor contracts to penalize sampled worlds with an unbid 8+ card major fit.",
        inputs: "Trick history + auction + visible hands",
        outputs: "Weighted worlds or exact endgame set",
      },
      {
        id: "p-solv",
        step: "Step 4",
        title: "Anti-Peek + Solvers",
        sub: "DDS WASM + SuitC WASM",
        x: 555, y: 52, w: 162, h: 74,
        ported: true,
        tag: "Anti-peeking",
        source: "web/search-worker.js",
        summary: "Solves each world with DDS WASM and routes isolated single-suit safety-play ties through SuitC WASM (with pure-JS SuitC-Lite fallback).",
        portedNote: "Runs @CHK_SPECIAL_HAND (swaps the 10 with 4th hand’s lowest spot on 3rd-hand two-way finesses so DDS cannot peek) and @SET_BOTH_FINESS_INFO keycard signatures.",
        inputs: "Sampled worlds + playLevel",
        outputs: "Trick expectations + SuitC tiebreaks",
      },
      {
        id: "p-wave",
        step: "Step 5",
        title: "2nd-Wave Blend",
        sub: "searchWeight + pimcWeight",
        x: 745, y: 52, w: 132, h: 74,
        source: "web/hybrid-worker-core.js",
        summary: "Runs adaptive second-wave samples when top candidates are close, then combines search scores, PIMC playouts, and neural priors.",
        inputs: "First-wave candidates + time budget",
        outputs: "Ranked candidate card list",
      },
      {
        id: "p-tie",
        step: "Step 6",
        title: "Endgame Tiebreak",
        sub: "Hold trump / defer finesse",
        x: 905, y: 52, w: 120, h: 74,
        ported: true,
        tag: "Ported @A6",
        source: "web/mb-finesse-core.js",
        summary: "Runs strictly within ε = 0.008 of the top candidate on declarer’s lead, using only publicly played card counts (never hidden hands).",
        portedNote: "@A6_10 holds the sole remaining trump in the last 3 tricks; @A6_5 defers broken AQ/AJ/KJ/QT finesses when an equal safe suit exists.",
        inputs: "Top tied candidates + public played cards",
        outputs: "Final card played",
      },
      {
        id: "p-fb",
        step: "Fallback",
        title: "BEN / WASM / JS",
        sub: "No-stall play fallback",
        x: 372, y: 188, w: 205, h: 70,
        fallback: true,
        source: "web/bot.js",
        summary: "If hybrid worker search fails or neural assets are unavailable, gracefully falls back to the BEN card, then bridge_bot.wasm, then heuristic.js.",
        inputs: "Legal cards + trick state",
        outputs: "Guaranteed legal card",
      },
    ],
    edges: [
      { from: "p-fast", to: "p-ben" },
      { from: "p-ben", to: "p-bel" },
      { from: "p-bel", to: "p-solv" },
      { from: "p-solv", to: "p-wave" },
      { from: "p-wave", to: "p-tie" },
      { from: "p-ben", to: "p-fb", label: "fallback", path: "M 268 126 L 268 223 L 372 223", dashed: true },
    ],
  },
};

/* -------------------------------------------------------------------------
 * Bidding sandbox scenarios (run live against real brill_minus.tdsl!)
 * ------------------------------------------------------------------------- */
const BID_SCENARIOS = [
  {
    id: "open3nt",
    label: "26 HCP Balanced Opening (Ported 3NT)",
    hand: "SAKQ2 HAKQ2 DKQ2 CA2",
    auction: [],
    seat: 0,
    vulToggle: false,
    note: "Previously fell into 2♣ because brill_minus.tdsl lacked an OPEN_3NT rule. Ported from MicroBridge ROOT 3N.",
  },
  {
    id: "def2cMaj",
    label: "Defense vs 2♣: 5–5 Majors (Vul Sensitive)",
    hand: "SQJT32 HKJT32 D32 C2",
    auction: [{ type: "bid", level: 2, denomination: 0, seat: 0, tok: "2C" }],
    seat: 1,
    vulToggle: true,
    note: "Ported from MicroBridge ON 2C (!184): with 6 HCP / 10 TP and 5–5 majors, doubles non-vulnerable and passes vulnerable.",
  },
  {
    id: "def2cMin",
    label: "Defense vs 2♣: 5–5 Minors (Unusual 2NT)",
    hand: "S32 H2 DKQJT2 CAKJ32",
    auction: [{ type: "bid", level: 2, denomination: 0, seat: 0, tok: "2C" }],
    seat: 1,
    vulToggle: true,
    note: "Ported from MicroBridge ON 2C (!41): shows both minors immediately over opponent’s strong 2♣.",
  },
  {
    id: "respxMinor",
    label: "Responsive Double: 1♣ – X – 2♣",
    hand: "SKT92 HQJ32 D32 C432",
    auction: [
      { type: "bid", level: 1, denomination: 0, seat: 0, tok: "1C" },
      { type: "double", seat: 1, tok: "X" },
      { type: "bid", level: 2, denomination: 0, seat: 2, tok: "2C" },
    ],
    seat: 3,
    vulToggle: false,
    note: "Ported from MicroBridge (!56): with 4–4 majors and 6+ HCP after partner’s takeout X and a raise, X asks partner to pick a major.",
  },
  {
    id: "respxMajor",
    label: "Responsive Double: 1♥ – 1♠ – 2♥",
    hand: "S32 H432 DKQ32 CAJ42",
    auction: [
      { type: "bid", level: 1, denomination: 2, seat: 0, tok: "1H" },
      { type: "bid", level: 1, denomination: 3, seat: 1, tok: "1S" },
      { type: "bid", level: 2, denomination: 2, seat: 2, tok: "2H" },
    ],
    seat: 3,
    vulToggle: false,
    note: "Previously an empty node in brill_minus.tdsl. Now offers Responsive Double X (4–4 minors, 9+ HCP) plus raises and cuebids.",
  },
];

/* -------------------------------------------------------------------------
 * App state
 * ------------------------------------------------------------------------- */
let activeStage = "bid";
let activeNodeId = STAGES.bid.nodes[0].id;
let visitedNodes = new Set([activeNodeId]);
let autoTimer = null;

let tdslTree = null;
let tdslError = null;
let bidScenarioId = BID_SCENARIOS[0].id;
let bidVul = "None";

let leadContractDenom = 4; // 4 = NT, 0 = Clubs, 2 = Hearts
let playLevel = 4; // 4 = anti-peeking ON, 0 = DD mode OFF
let tieMode = "trump"; // "trump" (@A6_10) or "finesse" (@A6_5)

const els = {
  tabs: [...document.querySelectorAll(".stage-tab")],
  flowTitle: document.getElementById("flow-title"),
  flowMeta: document.getElementById("flow-meta"),
  flowSvg: document.getElementById("flow-svg"),
  btnPrev: document.getElementById("btn-prev"),
  btnPlay: document.getElementById("btn-play"),
  btnNext: document.getElementById("btn-next"),
  detailKicker: document.getElementById("detail-kicker"),
  detailTitle: document.getElementById("detail-title"),
  detailSummary: document.getElementById("detail-summary"),
  detailNote: document.getElementById("detail-note"),
  detailIo: document.getElementById("detail-io"),
  sandboxTitle: document.getElementById("sandbox-title"),
  sandboxSubtitle: document.getElementById("sandbox-subtitle"),
  sandboxControls: document.getElementById("sandbox-controls"),
  sandboxBody: document.getElementById("sandbox-body"),
};

function stopAuto() {
  if (autoTimer) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  els.btnPlay.textContent = "Auto step";
  els.btnPlay.classList.remove("is-playing");
}

function toggleAuto() {
  if (autoTimer) {
    stopAuto();
    return;
  }
  els.btnPlay.textContent = "Stop";
  els.btnPlay.classList.add("is-playing");
  autoTimer = setInterval(() => {
    const nodes = STAGES[activeStage].nodes;
    const idx = nodes.findIndex((n) => n.id === activeNodeId);
    const nextIdx = (idx + 1) % nodes.length;
    selectNode(nodes[nextIdx].id, { keepAuto: true });
  }, 2400);
}

function selectStage(stageKey) {
  stopAuto();
  activeStage = stageKey;
  const stage = STAGES[stageKey];
  activeNodeId = stage.nodes[0].id;
  visitedNodes = new Set([activeNodeId]);

  for (const tab of els.tabs) {
    const isActive = tab.dataset.stage === stageKey;
    tab.classList.toggle("is-active", isActive);
    tab.setAttribute("aria-selected", String(isActive));
  }

  els.flowTitle.textContent = stage.title;
  els.flowMeta.textContent = stage.meta;
  els.flowSvg.setAttribute("viewBox", stage.viewBox);

  renderFlow();
  renderDetail();
  renderSandbox();
}

function selectNode(nodeId, { keepAuto = false } = {}) {
  if (!keepAuto) stopAuto();
  activeNodeId = nodeId;
  visitedNodes.add(nodeId);
  renderFlow();
  renderDetail();
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function renderFlow() {
  const stage = STAGES[activeStage];
  const nodeMap = new Map(stage.nodes.map((n) => [n.id, n]));
  const svg = els.flowSvg;
  svg.replaceChildren();

  // Arrowhead markers
  const defs = svgEl("defs");
  const makeMarker = (id, fill) => {
    const m = svgEl("marker", {
      id,
      viewBox: "0 0 10 10",
      refX: "8.5",
      refY: "5",
      markerWidth: "6",
      markerHeight: "6",
      orient: "auto-start-reverse",
    });
    m.appendChild(svgEl("path", { d: "M 0 1.5 L 8.5 5 L 0 8.5 z", fill }));
    return m;
  };
  defs.appendChild(makeMarker("arr-default", "#4a6c6d"));
  defs.appendChild(makeMarker("arr-active", "#c9a15b"));
  svg.appendChild(defs);

  // Edges
  for (const e of stage.edges) {
    const from = nodeMap.get(e.from);
    const to = nodeMap.get(e.to);
    if (!from || !to) continue;
    const isAct = e.from === activeNodeId || e.to === activeNodeId;
    const d =
      e.path ||
      `M ${from.x + from.w} ${from.y + from.h / 2} L ${to.x} ${to.y + to.h / 2}`;
    const pathEl = svgEl("path", {
      d,
      class: `flow-edge${e.dashed ? " is-dashed" : ""}${isAct ? " is-active" : ""}`,
      "marker-end": isAct ? "url(#arr-active)" : "url(#arr-default)",
    });
    svg.appendChild(pathEl);

    if (e.label) {
      let lx = (from.x + from.w + to.x) / 2;
      let ly = (from.y + from.h / 2 + to.y + to.h / 2) / 2 - 7;
      if (e.from === "b-tdsl" && e.to === "b-ben") {
        lx = 468;
        ly = 162;
      } else if (e.from === "b-ben" && e.to === "b-fb") {
        lx = 716;
        ly = 164;
      } else if (e.from === "l-ben" && e.to === "l-fb") {
        lx = 362;
        ly = 215;
      } else if (e.from === "p-ben" && e.to === "p-fb") {
        lx = 316;
        ly = 215;
      }
      const lbl = svgEl("text", { x: lx, y: ly, "text-anchor": "middle", class: "flow-edge-label" });
      lbl.textContent = e.label;
      svg.appendChild(lbl);
    }
  }

  // Nodes
  for (const n of stage.nodes) {
    const isActive = n.id === activeNodeId;
    const isVisited = visitedNodes.has(n.id) && !isActive;
    const g = svgEl("g", {
      class: `flow-node${n.ported ? " is-ported" : ""}${n.fallback ? " is-fallback" : ""}${isActive ? " is-active" : ""}${isVisited ? " is-visited" : ""}`,
      tabindex: "0",
      role: "button",
      "aria-label": `${n.step}: ${n.title}`,
      "aria-pressed": String(isActive),
    });

    g.appendChild(svgEl("rect", {
      x: n.x,
      y: n.y,
      width: n.w,
      height: n.h,
      rx: 10,
      class: "node-box",
    }));

    const stepTxt = svgEl("text", { x: n.x + 12, y: n.y + 20, class: "node-step" });
    stepTxt.textContent = n.step;
    g.appendChild(stepTxt);

    if (n.tag) {
      const tagTxt = svgEl("text", { x: n.x + n.w - 12, y: n.y + 20, "text-anchor": "end", class: "node-tag" });
      tagTxt.textContent = n.tag;
      g.appendChild(tagTxt);
    }

    const titleTxt = svgEl("text", { x: n.x + 12, y: n.y + 42, class: "node-title" });
    titleTxt.textContent = n.title;
    g.appendChild(titleTxt);

    const subTxt = svgEl("text", { x: n.x + 12, y: n.y + 59, class: "node-sub" });
    subTxt.textContent = n.sub;
    g.appendChild(subTxt);

    g.addEventListener("click", () => selectNode(n.id));
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        selectNode(n.id);
      }
    });
    svg.appendChild(g);
  }

  const idx = stage.nodes.findIndex((n) => n.id === activeNodeId);
  els.btnPrev.disabled = idx <= 0;
  els.btnNext.disabled = idx >= stage.nodes.length - 1;
}

function renderDetail() {
  const stage = STAGES[activeStage];
  const node = stage.nodes.find((n) => n.id === activeNodeId) || stage.nodes[0];

  els.detailKicker.innerHTML = `<span>${node.step}</span><span class="sep">·</span><span class="source-name">${node.source}</span>`;
  els.detailTitle.textContent = node.title;
  els.detailSummary.textContent = node.summary;

  if (node.portedNote) {
    els.detailNote.textContent = node.portedNote;
    els.detailNote.hidden = false;
  } else {
    els.detailNote.hidden = true;
  }

  els.detailIo.innerHTML = `
    <div class="io-row">
      <span class="io-label">Reads</span>
      <p class="io-value">${node.inputs}</p>
    </div>
    <div class="io-row">
      <span class="io-label">Produces</span>
      <p class="io-value">${node.outputs}</p>
    </div>
  `;
}

/* -------------------------------------------------------------------------
 * Stage-specific live sandboxes
 * ------------------------------------------------------------------------- */
function renderSandbox() {
  if (activeStage === "bid") renderBidSandbox();
  else if (activeStage === "lead") renderLeadSandbox();
  else renderPlaySandbox();
}

function renderBidSandbox() {
  els.sandboxTitle.textContent = "Try the live TDSL bidding engine";
  els.sandboxSubtitle.textContent = "Runs web/assets/systems/brill_minus.tdsl directly in your browser using web/tdsl.js.";

  const sc = BID_SCENARIOS.find((s) => s.id === bidScenarioId) || BID_SCENARIOS[0];
  els.sandboxControls.innerHTML = `
    <select class="sandbox-select" id="bid-scenario-sel" aria-label="Select bidding scenario">
      ${BID_SCENARIOS.map((s) => `<option value="${s.id}" ${s.id === sc.id ? "selected" : ""}>${s.label}</option>`).join("")}
    </select>
    ${sc.vulToggle ? `
      <div class="seg-toggle" role="group" aria-label="Vulnerability">
        <button class="seg-btn ${bidVul === "None" ? "is-active" : ""}" data-vul="None" type="button">Non-vul</button>
        <button class="seg-btn ${bidVul === "Both" ? "is-active" : ""}" data-vul="Both" type="button">Vulnerable</button>
      </div>
    ` : ""}
  `;

  els.sandboxControls.querySelector("#bid-scenario-sel").addEventListener("change", (ev) => {
    bidScenarioId = ev.target.value;
    renderBidSandbox();
  });
  for (const btn of els.sandboxControls.querySelectorAll("[data-vul]")) {
    btn.addEventListener("click", () => {
      bidVul = btn.dataset.vul;
      renderBidSandbox();
    });
  }

  if (tdslError) {
    els.sandboxBody.innerHTML = `<p class="result-explain">Could not load brill_minus.tdsl: ${tdslError}</p>`;
    return;
  }
  if (!tdslTree) {
    els.sandboxBody.innerHTML = `<p class="result-explain">Loading brill_minus.tdsl…</p>`;
    return;
  }

  const cards = parseHand(sc.hand);
  const vul = sc.vulToggle ? bidVul : "None";
  const feats = extractTdslFeatures(cards, sc.auction, { seat: sc.seat, vulnerability: vul });
  const res = evaluateTdslTree(tdslTree, {
    cards,
    auctionLog: sc.auction,
    seat: sc.seat,
    vulnerability: vul,
  });

  const aucText = sc.auction.length ? sc.auction.map((c) => fmtAction(c)).join(" – ") : "Opening seat (no bids yet)";
  const callText = res?.action ? fmtAction(res.action) : "Off-book → BEN";
  const ruleMeta = res?.ruleId
    ? `Rule ${res.ruleId} · Priority ${res.priority ?? "—"} · Node ${res.nodeName || "root"}`
    : `No rule matched (${res?.reason || "fallback"})`;

  els.sandboxBody.innerHTML = `
    <div class="sim-grid">
      <div class="sim-hand-block">
        <h4>Sample hand (${feats.hcp} HCP · ${feats.total_points} TP · LTC ${feats.losing_trick_count})</h4>
        <div class="hand-display">${formatHandRows(cards)}</div>
        <div class="auction-strip">Auction so far: <strong>${aucText}</strong> · ${vul === "Both" ? "Vulnerable" : "Non-vulnerable"}</div>
      </div>
      <div class="sim-output-block">
        <h4>TDSL engine output</h4>
        <div class="result-call">${callText}</div>
        <p class="result-meta">${ruleMeta}</p>
        <p class="result-explain">${sc.note}</p>
      </div>
    </div>
  `;
}

function renderLeadSandbox() {
  els.sandboxTitle.textContent = "Live belief-state filter: “No 8-card major fit”";
  els.sandboxSubtitle.textContent = "Runs hasNoEightCardMajorFitViolation() from web/mb-finesse-core.js on candidate worlds before DDS solving.";

  els.sandboxControls.innerHTML = `
    <div class="seg-toggle" role="group" aria-label="Contract strain">
      <button class="seg-btn ${leadContractDenom === 4 ? "is-active" : ""}" data-denom="4" type="button">Defend 3NT</button>
      <button class="seg-btn ${leadContractDenom === 0 ? "is-active" : ""}" data-denom="0" type="button">Defend 5♣</button>
      <button class="seg-btn ${leadContractDenom === 2 ? "is-active" : ""}" data-denom="2" type="button">Defend 4♥</button>
    </div>
  `;
  for (const btn of els.sandboxControls.querySelectorAll("[data-denom]")) {
    btn.addEventListener("click", () => {
      leadContractDenom = Number(btn.dataset.denom);
      renderLeadSandbox();
    });
  }

  const mkWorld = (dH, mH, dS, mS) => {
    const fill = (suit, n, startRank = 2) => Array.from({ length: n }, (_, i) => cardId(suit, startRank + i));
    return [
      [...fill(2, dH), ...fill(3, dS)],
      [cardId(0, 2)],
      [...fill(2, mH, 7), ...fill(3, mS, 7)],
      [cardId(1, 2)],
    ];
  };

  const worlds = [
    { name: "Balanced 4–3 / 3–3", desc: "N/S 7♥, 6♠ (typical NT)", hands: mkWorld(4, 3, 3, 3) },
    { name: "Hidden 4–4 Hearts", desc: "N/S 8♥ (unlikely in unbid NT)", hands: mkWorld(4, 4, 2, 3) },
    { name: "Hidden 5–4 Spades", desc: "N/S 9♠ (very unlikely)", hands: mkWorld(2, 2, 5, 4) },
    { name: "Hidden 6–4 Hearts", desc: "N/S 10♥ (near impossible)", hands: mkWorld(6, 4, 2, 1) },
  ];

  const auctionLog = leadContractDenom === 2
    ? [{ seat: 0, type: "bid", level: 1, denomination: 2 }, { seat: 2, type: "bid", level: 4, denomination: 2 }]
    : [{ seat: 0, type: "bid", level: 1, denomination: 4 }, { seat: 2, type: "bid", level: 3, denomination: 4 }];

  const rowsHtml = worlds
    .map((w) => {
      const check = finesseCore.hasNoEightCardMajorFitViolation(w.hands, {
        declarer: 0,
        contract: { level: 3, denomination: leadContractDenom },
        seat: 1,
        auctionLog,
      });
      const relWeight = Math.exp(check.penalty);
      const pct = Math.round(relWeight * 100);
      return `
        <div class="world-row">
          <div class="world-label">
            <strong>${w.name}</strong>
            <span>${w.desc}</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${check.violated ? "is-penalized" : ""}" style="width: ${Math.max(2, pct)}%"></div>
          </div>
          <div class="world-score ${check.violated ? "is-penalized" : ""}">${check.violated ? `${check.penalty.toFixed(1)} logL` : "0.0 logL"}</div>
        </div>
      `;
    })
    .join("");

  const label = leadContractDenom === 2 ? "major suit (4♥)" : leadContractDenom === 0 ? "minor suit (5♣)" : "notrump (3NT)";
  els.sandboxBody.innerHTML = `
    <p class="result-explain" style="margin-top:0;margin-bottom:18px;">
      Defending <strong>${label}</strong>: ${leadContractDenom === 2
        ? "the penalty is disabled automatically because declarer’s side actually agreed a major contract."
        : "worlds giving declarer + dummy an unbid 8+ card major fit receive a soft log-likelihood penalty so sampling focuses on realistic hands."}
    </p>
    <div class="world-list">${rowsHtml}</div>
  `;
}

function renderPlaySandbox() {
  els.sandboxTitle.textContent = "Live anti-peeking & endgame tie-breakers";
  els.sandboxSubtitle.textContent = "Runs neutralizeSpecialFinesseInWorld() and applyEndgameTieBreakers() from web/mb-finesse-core.js.";

  els.sandboxControls.innerHTML = `
    <div class="seg-toggle" role="group" aria-label="Play level">
      <button class="seg-btn ${playLevel === 4 ? "is-active" : ""}" data-lvl="4" type="button">Level 4 (anti-peek on)</button>
      <button class="seg-btn ${playLevel === 0 ? "is-active" : ""}" data-lvl="0" type="button">Level 0 (DD off)</button>
    </div>
    <div class="seg-toggle" role="group" aria-label="Endgame tie example">
      <button class="seg-btn ${tieMode === "trump" ? "is-active" : ""}" data-tie="trump" type="button">@A6_10 Hold Trump</button>
      <button class="seg-btn ${tieMode === "finesse" ? "is-active" : ""}" data-tie="finesse" type="button">@A6_5 Defer Finesse</button>
    </div>
  `;
  for (const btn of els.sandboxControls.querySelectorAll("[data-lvl]")) {
    btn.addEventListener("click", () => {
      playLevel = Number(btn.dataset.lvl);
      renderPlaySandbox();
    });
  }
  for (const btn of els.sandboxControls.querySelectorAll("[data-tie]")) {
    btn.addEventListener("click", () => {
      tieMode = btn.dataset.tie;
      renderPlaySandbox();
    });
  }

  // Anti-peeking demo
  const baseHands = [
    [cardId(3, 14), cardId(3, 9), cardId(3, 2)],
    [cardId(3, 10), cardId(3, 3)],
    [cardId(3, 13), cardId(3, 11), cardId(3, 4)],
    [cardId(3, 12), cardId(3, 8), cardId(3, 6), cardId(3, 5)],
  ];
  const rw = finesseCore.neutralizeSpecialFinesseInWorld(baseHands, {
    declarer: 0,
    trick: [{ seat: 0, card: cardId(3, 2) }, { seat: 1, card: cardId(3, 3) }],
    playLevel,
  });
  const renderSeat = (seatIdx) =>
    rw.hands[seatIdx]
      .slice()
      .sort((a, b) => cardRank(b) - cardRank(a))
      .map((c) => {
        const hit = rw.applied && (c === rw.movedCard || c === rw.swappedCard);
        return `<span class="${hit ? "card-swapped" : ""}">${fmtCard(c)}</span>`;
      })
      .join(" ");

  // Endgame tie-breaker demo
  const tieCands = tieMode === "trump"
    ? [
        { card: cardId(3, 14), label: "A♠ (sole trump)", combinedScore: 0.700 },
        { card: cardId(0, 14), label: "A♣ (side suit)", combinedScore: 0.698 },
      ]
    : [
        { card: cardId(2, 14), label: "A♥ (broken AQ tenace)", combinedScore: 0.600 },
        { card: cardId(0, 14), label: "A♣ (safe AK suit)", combinedScore: 0.598 },
      ];
  const tieState = tieMode === "trump"
    ? {
        seat: 0,
        declarer: 0,
        contract: { level: 4, denomination: 3 },
        trick: [],
        currentHands: [[cardId(3, 14), cardId(0, 14), cardId(1, 14)], null, [cardId(0, 2), cardId(1, 2), cardId(2, 2)], null],
        playedCards: [],
      }
    : {
        seat: 0,
        declarer: 0,
        contract: { level: 3, denomination: 4 },
        trick: [],
        currentHands: [[cardId(2, 14), cardId(2, 12), cardId(0, 14), cardId(1, 2)], null, [cardId(2, 2), cardId(0, 13), cardId(0, 2), cardId(1, 3)], null],
        playedCards: [cardId(2, 3), cardId(2, 4), cardId(2, 5), cardId(2, 6), cardId(2, 7), cardId(2, 8), cardId(2, 9)],
      };
  const tiePick = finesseCore.applyEndgameTieBreakers(tieCands, tieState);

  els.sandboxBody.innerHTML = `
    <div class="play-sim-stack">
      <div class="sim-grid">
        <div>
          <h4>@CHK_SPECIAL_HAND world passed to DDS WASM</h4>
          <div class="table-mini">
            <div class="mini-seat-n"><span class="mini-seat-name">North (declarer)</span>${renderSeat(0)}</div>
            <div class="mini-seat-w"><span class="mini-seat-name">West (4th)</span>${renderSeat(3)}</div>
            <div class="mini-center">${rw.applied ? "T♠ ↔ 5♠ swapped" : "Original world"}</div>
            <div class="mini-seat-e"><span class="mini-seat-name">East (2nd)</span>${renderSeat(1)}</div>
            <div class="mini-seat-s"><span class="mini-seat-name">South (dummy)</span>${renderSeat(2)}</div>
          </div>
        </div>
        <div>
          <h4>Why it matters</h4>
          <p class="result-explain" style="margin-top:0;">
            ${rw.applied
              ? "Active at Play Level 4: East’s T♠ is swapped with West’s lowest spot (5♠) strictly inside the temporary DDS input so the double-dummy solver cannot peek at where the 10 sits on declarer’s 3rd-hand play."
              : "Disabled at Play Level 0: DDS receives the unmodified world, allowing exact double-dummy play."}
          </p>
        </div>
      </div>

      <hr class="play-sim-divider" />

      <div class="sim-grid">
        <div>
          <h4>Endgame tie-breaker candidates (Δ ≤ 0.008)</h4>
          <div class="tie-list">
            ${tieCands
              .map((cand) => {
                const chosen = cand.card === tiePick.card;
                return `<div class="tie-row ${chosen ? "is-chosen" : ""}"><strong>${cand.label}</strong><span>${cand.combinedScore.toFixed(3)}${chosen ? ` · Selected (${tiePick.note})` : ""}</span></div>`;
              })
              .join("")}
          </div>
        </div>
        <div>
          <h4>Public-information rule</h4>
          <p class="result-explain" style="margin-top:0;">
            ${tieMode === "trump"
              ? "With 3 tricks left and only 1 trump remaining on declarer’s side, @A6_10 keeps the trump for control and switches to an equal-value side suit."
              : "With 3 hearts still out (calculated strictly from public playedCards, never hidden hands), @A6_5 avoids opening the broken AQ tenace when a safe equal-value suit exists."}
          </p>
        </div>
      </div>
    </div>
  `;
}

/* -------------------------------------------------------------------------
 * Bootstrap
 * ------------------------------------------------------------------------- */
for (const tab of els.tabs) {
  tab.addEventListener("click", () => selectStage(tab.dataset.stage));
}

els.btnPrev.addEventListener("click", () => {
  const nodes = STAGES[activeStage].nodes;
  const idx = nodes.findIndex((n) => n.id === activeNodeId);
  if (idx > 0) selectNode(nodes[idx - 1].id);
});

els.btnNext.addEventListener("click", () => {
  const nodes = STAGES[activeStage].nodes;
  const idx = nodes.findIndex((n) => n.id === activeNodeId);
  if (idx < nodes.length - 1) selectNode(nodes[idx + 1].id);
});

els.btnPlay.addEventListener("click", toggleAuto);

selectStage("bid");

// Load real brill_minus.tdsl so the Bidding sandbox executes the actual rule file
fetch("./assets/systems/brill_minus.tdsl")
  .then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  })
  .then((text) => {
    tdslTree = parseTreeDsl(text);
    if (activeStage === "bid") renderBidSandbox();
  })
  .catch((err) => {
    tdslError = err?.message || String(err);
    if (activeStage === "bid") renderBidSandbox();
  });
