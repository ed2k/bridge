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
  RANK_CHARS,
  cardSuit,
  cardRank,
  makeCard,
  sortHandDesc,
  deriveContractFromAuction,
  formatBidToken,
  computeHandMetrics,
  defaultBoardMeta,
} from "./bridge-core.js";

export class CustomDealerController {
  constructor(rootEl, { onSaveDeal }) {
    this.rootEl = rootEl;
    this.onSaveDeal = onSaveDeal;
    this.resetState();
  }

  resetState(boardNum = 1) {
    const meta = defaultBoardMeta(boardNum);
    this.state = {
      editingDealId: null,
      board: String(boardNum),
      event: "Custom Deal",
      dealer: meta.dealer,
      vulnerability: meta.vulnerability,
      scoring: "IMP",
      names: ["North", "East", "South", "West"],
      hands: [[], [], [], []],
      activeSeat: NORTH,
      auction: [],
      alertNext: false,
      alertText: "",
      comments: "",
    };
  }

  loadDeal(deal, { asEdit = false } = {}) {
    this.state = {
      editingDealId: asEdit ? deal.id : null,
      board: String(deal.board || "1"),
      event: deal.event || "Custom Deal",
      dealer: deal.dealer ?? NORTH,
      vulnerability: deal.vulnerability || "None",
      scoring: deal.scoring || "IMP",
      names: [...(deal.names || ["North", "East", "South", "West"])],
      hands: deal.hands.map((h) => sortHandDesc(h)),
      activeSeat: NORTH,
      auction: (deal.auction || []).map((c) => ({ ...c })),
      alertNext: false,
      alertText: "",
      comments: deal.comments || "",
    };
    this.render();
  }

  ownerOf(card) {
    for (let s = 0; s < 4; s += 1) {
      if (this.state.hands[s].includes(card)) return s;
    }
    return -1;
  }

  toggleCard(card) {
    const owner = this.ownerOf(card);
    if (owner >= 0) {
      this.state.hands[owner] = this.state.hands[owner].filter((c) => c !== card);
    } else {
      const target = this.state.activeSeat;
      if (this.state.hands[target].length >= 13) return;
      this.state.hands[target] = sortHandDesc([...this.state.hands[target], card]);
      if (this.state.hands[target].length === 13) {
        for (let offset = 1; offset <= 3; offset += 1) {
          const next = (target + offset) % 4;
          if (this.state.hands[next].length < 13) {
            this.state.activeSeat = next;
            break;
          }
        }
      }
    }
    this.render();
  }

  finishRandom() {
    const used = new Set(this.state.hands.flat());
    const pool = [];
    for (let c = 0; c < 52; c += 1) {
      if (!used.has(c)) pool.push(c);
    }
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    let idx = 0;
    for (let s = 0; s < 4; s += 1) {
      while (this.state.hands[s].length < 13 && idx < pool.length) {
        this.state.hands[s].push(pool[idx++]);
      }
      this.state.hands[s] = sortHandDesc(this.state.hands[s]);
    }
    this.render();
  }

  swapHands(a, b) {
    if (a === b) return;
    const tmp = this.state.hands[a];
    this.state.hands[a] = this.state.hands[b];
    this.state.hands[b] = tmp;
    this.render();
  }

  getAuctionStatus() {
    let highest = null;
    let doubled = 0;
    let passes = 0;
    let seat = this.state.dealer;
    for (const call of this.state.auction) {
      if (call.type === "bid") {
        highest = { level: call.level, denomination: call.denomination, seat };
        doubled = 0;
        passes = 0;
      } else if (call.type === "double") {
        doubled = 1;
        passes = 0;
      } else if (call.type === "redouble") {
        doubled = 2;
        passes = 0;
      } else {
        passes += 1;
      }
      seat = (seat + 1) % 4;
    }
    const complete = (!highest && passes >= 4) || (highest && passes >= 3);
    return { highest, doubled, passes, nextSeat: seat, complete };
  }

  canBid(level, denom) {
    const st = this.getAuctionStatus();
    if (st.complete) return false;
    if (!st.highest) return true;
    return level > st.highest.level || (level === st.highest.level && denom > st.highest.denomination);
  }

  canDouble() {
    const st = this.getAuctionStatus();
    return !st.complete && st.highest && st.doubled === 0 && (st.nextSeat % 2 !== st.highest.seat % 2);
  }

  canRedouble() {
    const st = this.getAuctionStatus();
    return !st.complete && st.highest && st.doubled === 1 && (st.nextSeat % 2 === st.highest.seat % 2);
  }

  pushCall(call) {
    const st = this.getAuctionStatus();
    if (st.complete) return;
    this.state.auction.push({
      ...call,
      alert: Boolean(this.state.alertNext || this.state.alertText.trim()),
      explanation: this.state.alertText.trim(),
    });
    this.state.alertNext = false;
    this.state.alertText = "";
    this.render();
  }

  allPass() {
    while (!this.getAuctionStatus().complete) {
      this.state.auction.push({ type: "pass", alert: false, explanation: "" });
    }
    this.render();
  }

  allDealt() {
    return this.state.hands.every((h) => h.length === 13);
  }

  save(asNew = false) {
    if (!this.allDealt()) {
      alert("All four hands must contain 13 cards before saving. Click 'Finish Dealing Randomly' to fill remaining cards.");
      return;
    }
    const { contract, declarer } = deriveContractFromAuction(this.state.auction, this.state.dealer);
    const deal = {
      id: (!asNew && this.state.editingDealId) ? this.state.editingDealId : `custom-${Date.now()}`,
      board: this.state.board.trim() || "1",
      event: this.state.event.trim() || "Custom Deal",
      site: "NoServer Custom Dealer",
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      names: this.state.names.map((n, i) => n.trim() || SEAT_NAMES[i]),
      dealer: this.state.dealer,
      vulnerability: this.state.vulnerability,
      scoring: this.state.scoring,
      hands: this.state.hands.map((h) => sortHandDesc(h)),
      contract,
      declarer,
      result: null,
      auction: this.state.auction.map((c) => ({ ...c })),
      play: [],
      comments: this.state.comments.trim(),
      highlighted: false,
      ddTable: null,
      par: null,
    };
    this.onSaveDeal?.(deal, { replaceExisting: !asNew && Boolean(this.state.editingDealId) });
  }

  render() {
    const st = this.state;
    const auct = this.getAuctionStatus();
    const dealtTotal = st.hands.reduce((sum, h) => sum + h.length, 0);

    const deckHtml = SUIT_ORDER_DESC.map((suit) => {
      const isRed = suit === 1 || suit === 2;
      const suitCls = ["suit-c", "suit-d", "suit-h", "suit-s"][suit] || "";
      const cards = [];
      for (let rank = 14; rank >= 2; rank -= 1) {
        const cid = makeCard(suit, rank);
        const owner = this.ownerOf(cid);
        const cls = owner >= 0 ? "cd-card is-used" : "cd-card";
        cards.push(
          `<button class="${cls} ${isRed ? "suit-red" : "suit-black"} ${suitCls}" data-card="${cid}" title="${owner >= 0 ? `Assigned to ${SEAT_NAMES[owner]} (click to remove)` : `Deal to ${SEAT_NAMES[st.activeSeat]}`}">
            ${RANK_CHARS[rank - 2]}${owner >= 0 ? `<span class="cd-owner">${SEAT_LETTERS[owner]}</span>` : ""}
          </button>`,
        );
      }
      return `<div class="cd-suit-row"><span class="cd-suit-sym ${isRed ? "suit-red" : "suit-black"} ${suitCls}">${SUIT_SYMBOLS[suit]}</span><div class="cd-suit-cards">${cards.join("")}</div></div>`;
    }).join("");

    const handsHtml = [NORTH, EAST, SOUTH, WEST].map((seat) => {
      const cards = st.hands[seat];
      const metrics = computeHandMetrics(cards);
      const isActive = st.activeSeat === seat;
      const suitsHtml = SUIT_ORDER_DESC.map((suit) => {
        const isRed = suit === 1 || suit === 2;
        const suitCards = cards.filter((c) => cardSuit(c) === suit).sort((a, b) => cardRank(b) - cardRank(a));
        const chips = suitCards.length
          ? suitCards.map((c) => `<button class="cd-mini-card ${isRed ? "suit-red" : "suit-black"}" data-card="${c}" title="Click to remove">${RANK_CHARS[c % 13]}</button>`).join("")
          : `<span class="muted">—</span>`;
        return `<div class="cd-hand-suit"><span class="${isRed ? "suit-red" : "suit-black"}">${SUIT_SYMBOLS[suit]}</span> ${chips}</div>`;
      }).join("");
      return `
        <div class="cd-hand-box ${isActive ? "is-active" : ""}" data-select-seat="${seat}">
          <div class="cd-hand-hdr">
            <strong>${SEAT_NAMES[seat]} (${cards.length}/13)</strong>
            <span class="muted">${metrics.hcp} HCP</span>
          </div>
          <input type="text" class="cd-name-input" data-name-seat="${seat}" value="${escapeAttr(st.names[seat])}" placeholder="${SEAT_NAMES[seat]}" />
          <div class="cd-hand-suits">${suitsHtml}</div>
        </div>
      `;
    }).join("");

    const bidPadRows = [];
    for (let lvl = 1; lvl <= 7; lvl += 1) {
      const cells = [];
      for (let d = 0; d < 5; d += 1) {
        const ok = this.canBid(lvl, d);
        const isRed = d === 1 || d === 2;
        cells.push(`<button class="btn-bid ${isRed ? "suit-red" : ""}" data-bid="${lvl}:${d}" ${ok ? "" : "disabled"}>${lvl}${DENOM_SYMBOLS[d]}</button>`);
      }
      bidPadRows.push(`<div class="cd-bid-row">${cells.join("")}</div>`);
    }

    const auctionCells = [];
    for (let i = 0; i < st.dealer; i += 1) auctionCells.push(`<div class="auc-cell muted">·</div>`);
    for (const c of st.auction) {
      const isRed = c.type === "bid" && (c.denomination === 1 || c.denomination === 2);
      const alertMark = c.alert ? `<span class="alert-dot" title="${escapeAttr(c.explanation || "Alerted")}">!</span>` : "";
      auctionCells.push(`<div class="auc-cell ${isRed ? "suit-red" : ""}">${formatBidToken(c)}${alertMark}</div>`);
    }

    this.rootEl.innerHTML = `
      <div class="cd-layout">
        <div class="card-panel">
          <div class="panel-header">
            <h3>Custom Deal Editor (${dealtTotal}/52 dealt)</h3>
            <div class="btn-group">
              <button class="btn btn-primary" id="cdFinishBtn">Finish Dealing Randomly</button>
              <button class="btn" id="cdResetBtn">Clear Hands</button>
            </div>
          </div>

          <div class="cd-meta-grid">
            <label>Board # <input id="cdBoard" type="text" value="${escapeAttr(st.board)}" /></label>
            <label>Event <input id="cdEvent" type="text" value="${escapeAttr(st.event)}" /></label>
            <label>Dealer
              <select id="cdDealer">
                ${SEAT_NAMES.map((n, i) => `<option value="${i}" ${st.dealer === i ? "selected" : ""}>${n}</option>`).join("")}
              </select>
            </label>
            <label>Vulnerability
              <select id="cdVul">
                ${["None", "NS", "EW", "Both"].map((v) => `<option value="${v}" ${st.vulnerability === v ? "selected" : ""}>${v}</option>`).join("")}
              </select>
            </label>
            <label>Scoring
              <select id="cdScoring">
                <option value="IMP" ${st.scoring === "IMP" ? "selected" : ""}>IMP</option>
                <option value="MP" ${st.scoring === "MP" ? "selected" : ""}>Matchpoints</option>
              </select>
            </label>
            <div class="cd-swap-box">
              <span>Swap:</span>
              <select id="cdSwapA">${SEAT_LETTERS.map((l, i) => `<option value="${i}">${l}</option>`).join("")}</select>
              <select id="cdSwapB">${SEAT_LETTERS.map((l, i) => `<option value="${i}" ${i === 2 ? "selected" : ""}>${l}</option>`).join("")}</select>
              <button class="btn btn-sm" id="cdSwapBtn">Swap</button>
            </div>
          </div>

          <div class="cd-deck-panel">
            <div class="muted" style="margin-bottom:6px">Click a seat below to target it (currently <strong>${SEAT_NAMES[st.activeSeat]}</strong>), then click cards to deal or remove:</div>
            ${deckHtml}
          </div>

          <div class="cd-hands-grid">${handsHtml}</div>
        </div>

        <div class="card-panel">
          <div class="panel-header">
            <h3>Auction & Notes</h3>
            <span class="badge">${auct.complete ? "Auction Complete" : `To bid: ${SEAT_NAMES[auct.nextSeat]}`}</span>
          </div>

          <div class="cd-bid-pad">
            ${bidPadRows.join("")}
            <div class="cd-bid-actions">
              <button class="btn" id="cdPassBtn" ${auct.complete ? "disabled" : ""}>Pass</button>
              <button class="btn" id="cdDblBtn" ${this.canDouble() ? "" : "disabled"}>X</button>
              <button class="btn" id="cdRdblBtn" ${this.canRedouble() ? "" : "disabled"}>XX</button>
              <button class="btn" id="cdAllPassBtn" ${auct.complete ? "disabled" : ""}>All Pass</button>
              <button class="btn" id="cdTakeBackBtn" ${st.auction.length ? "" : "disabled"}>Take Back</button>
              <button class="btn" id="cdClearBidsBtn" ${st.auction.length ? "" : "disabled"}>Clear</button>
            </div>
            <div class="cd-alert-row">
              <label class="checkbox-inline"><input type="checkbox" id="cdAlertChk" ${st.alertNext ? "checked" : ""} /> Alert next bid</label>
              <input type="text" id="cdAlertText" value="${escapeAttr(st.alertText)}" placeholder="Optional explanation / alert note..." />
            </div>
          </div>

          <div class="auc-grid" style="margin-top:10px">
            <div class="auc-hdr">N</div><div class="auc-hdr">E</div><div class="auc-hdr">S</div><div class="auc-hdr">W</div>
            ${auctionCells.join("")}
          </div>

          <label style="display:block;margin-top:12px">Deal Comments
            <textarea id="cdComments" rows="3" placeholder="Notes on bidding or play...">${escapeHtml(st.comments)}</textarea>
          </label>

          <div class="cd-save-bar">
            <button class="btn btn-primary" id="cdSaveNewBtn" ${this.allDealt() ? "" : "disabled"}>Save as New Deal & Solve</button>
            ${st.editingDealId ? `<button class="btn" id="cdSaveUpdateBtn" ${this.allDealt() ? "" : "disabled"}>Update Current Deal</button>` : ""}
          </div>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  bindEvents() {
    const r = this.rootEl;
    r.querySelector("#cdFinishBtn")?.addEventListener("click", () => this.finishRandom());
    r.querySelector("#cdResetBtn")?.addEventListener("click", () => {
      this.state.hands = [[], [], [], []];
      this.state.activeSeat = NORTH;
      this.render();
    });
    r.querySelector("#cdBoard")?.addEventListener("input", (e) => { this.state.board = e.target.value; });
    r.querySelector("#cdEvent")?.addEventListener("input", (e) => { this.state.event = e.target.value; });
    r.querySelector("#cdDealer")?.addEventListener("change", (e) => {
      this.state.dealer = Number(e.target.value);
      this.state.auction = [];
      this.render();
    });
    r.querySelector("#cdVul")?.addEventListener("change", (e) => { this.state.vulnerability = e.target.value; });
    r.querySelector("#cdScoring")?.addEventListener("change", (e) => { this.state.scoring = e.target.value; });
    r.querySelector("#cdSwapBtn")?.addEventListener("click", () => {
      const a = Number(r.querySelector("#cdSwapA").value);
      const b = Number(r.querySelector("#cdSwapB").value);
      this.swapHands(a, b);
    });

    r.querySelectorAll("[data-card]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleCard(Number(btn.dataset.card));
      });
    });
    r.querySelectorAll("[data-select-seat]").forEach((box) => {
      box.addEventListener("click", (e) => {
        if (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON") return;
        this.state.activeSeat = Number(box.dataset.selectSeat);
        this.render();
      });
    });
    r.querySelectorAll("[data-name-seat]").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        this.state.names[Number(inp.dataset.nameSeat)] = e.target.value;
      });
    });

    r.querySelectorAll("[data-bid]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [lvl, d] = btn.dataset.bid.split(":").map(Number);
        this.pushCall({ type: "bid", level: lvl, denomination: d });
      });
    });
    r.querySelector("#cdPassBtn")?.addEventListener("click", () => this.pushCall({ type: "pass" }));
    r.querySelector("#cdDblBtn")?.addEventListener("click", () => this.pushCall({ type: "double" }));
    r.querySelector("#cdRdblBtn")?.addEventListener("click", () => this.pushCall({ type: "redouble" }));
    r.querySelector("#cdAllPassBtn")?.addEventListener("click", () => this.allPass());
    r.querySelector("#cdTakeBackBtn")?.addEventListener("click", () => {
      this.state.auction.pop();
      this.render();
    });
    r.querySelector("#cdClearBidsBtn")?.addEventListener("click", () => {
      this.state.auction = [];
      this.render();
    });
    r.querySelector("#cdAlertChk")?.addEventListener("change", (e) => { this.state.alertNext = e.target.checked; });
    r.querySelector("#cdAlertText")?.addEventListener("input", (e) => { this.state.alertText = e.target.value; });
    r.querySelector("#cdComments")?.addEventListener("input", (e) => { this.state.comments = e.target.value; });
    r.querySelector("#cdSaveNewBtn")?.addEventListener("click", () => this.save(true));
    r.querySelector("#cdSaveUpdateBtn")?.addEventListener("click", () => this.save(false));
  }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, "&quot;");
}
