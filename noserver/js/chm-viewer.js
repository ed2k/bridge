/**
 * Microsoft HTML Help (CHM / hh.exe) style viewer for standalone web apps.
 * Parses Aspose-exported CHM HTML files (ANSWERS.html, BIDDEF.html) into
 * navigable topics with Hide/Show, Back, Forward, Home, Print, Options,
 * Contents, Search (with highlight), and Favorites (persisted in localStorage).
 */

const FAV_STORAGE_PREFIX = "bc_chm_favs_v1_";

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function escAttr(s) {
  return esc(s).replace(/"/g, "&quot;");
}

function parseChmHtml(rawHtml, baseDir) {
  const doc = new DOMParser().parseFromString(rawHtml, "text/html");

  // Fix relative image URLs and strip fixed pixel/pt widths that cause horizontal overflow
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (src && !/^https?:|^data:|^\//i.test(src)) {
      img.setAttribute("src", `${baseDir}/${src.replace(/^\.\//, "")}`);
    }
    img.style.maxWidth = "100%";
    img.style.height = "auto";
  });
  doc.querySelectorAll("table, td, th, col, p, div").forEach((el) => {
    if (el.style.width && el.style.width !== "100%") {
      el.style.width = "";
    }
    if (el.hasAttribute("width")) {
      el.removeAttribute("width");
    }
  });

  const tables = [...doc.querySelectorAll("table")];
  const topics = [];

  for (let i = 0; i < tables.length; i += 1) {
    const bodyTable = tables[i];
    const anchor = bodyTable.querySelector('a[name^="chmtopic"]');
    if (!anchor) continue;

    const id = anchor.getAttribute("name");
    // Preceding table with #408080 header holds the topic title
    let title = "";
    if (i > 0) {
      const prev = tables[i - 1];
      const hdrTd = prev.querySelector("td");
      if (hdrTd) title = hdrTd.textContent.replace(/\s+/g, " ").trim();
    }
    if (!title) title = id;

    const bodyTd = bodyTable.querySelector("td") || bodyTable;
    const html = bodyTd.innerHTML;
    const text = bodyTd.textContent.replace(/\s+/g, " ").trim();
    topics.push({ id, title, html, text });
  }

  // Fallback if no chmtopic anchors found
  if (!topics.length) {
    topics.push({
      id: "chmtopic1",
      title: doc.title || "Help",
      html: doc.body.innerHTML,
      text: doc.body.textContent || "",
    });
  }

  return topics;
}

function highlightHtmlTerms(html, query) {
  const q = String(query || "").trim();
  if (!q) return html;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${escaped})`, "gi");
  const wrap = document.createElement("div");
  wrap.innerHTML = html;

  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (re.test(node.nodeValue)) {
        const span = document.createElement("span");
        span.innerHTML = esc(node.nodeValue).replace(re, "<mark class=\"hh-mark\">$1</mark>");
        node.replaceWith(...span.childNodes);
      }
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE && node.tagName !== "SCRIPT" && node.tagName !== "STYLE") {
      [...node.childNodes].forEach(walk);
    }
  };
  walk(wrap);
  return wrap.innerHTML;
}

export class ChmHelpViewer {
  constructor(rootEl, { url, storageKey }) {
    this.rootEl = rootEl;
    this.url = url;
    this.baseDir = url.slice(0, url.lastIndexOf("/"));
    this.favKey = `${FAV_STORAGE_PREFIX}${storageKey}`;

    this.topics = [];
    this.currentIdx = 0;
    this.history = [];
    this.historyPos = -1;

    this.sidebarVisible = true;
    this.activeTab = "contents"; // contents | search | favorites
    this.searchQuery = "";
    this.searchResults = [];
    this.selectedSearchIdx = -1;
    this.highlightSearch = true;

    this.favorites = this.loadFavorites();
    this.selectedFavIdx = -1;
  }

  loadFavorites() {
    try {
      const raw = localStorage.getItem(this.favKey);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  saveFavorites() {
    try {
      localStorage.setItem(this.favKey, JSON.stringify(this.favorites));
    } catch {
      // ignore
    }
  }

  async init() {
    this.rootEl.innerHTML = `<div class="hh-loading">Loading Help document...</div>`;
    const resp = await fetch(this.url);
    if (!resp.ok) throw new Error(`Failed to load ${this.url} (${resp.status})`);
    const rawHtml = await resp.text();
    this.topics = parseChmHtml(rawHtml, this.baseDir);
    this.navigateTo(0, { pushHistory: true });
  }

  navigateTo(idx, { pushHistory = true } = {}) {
    if (idx < 0 || idx >= this.topics.length) return;
    this.currentIdx = idx;
    if (pushHistory) {
      if (this.history[this.historyPos] !== idx) {
        this.history = this.history.slice(0, this.historyPos + 1);
        this.history.push(idx);
        this.historyPos = this.history.length - 1;
      }
    }
    this.render();
  }

  navigateById(id) {
    const idx = this.topics.findIndex((t) => t.id === id);
    if (idx >= 0) this.navigateTo(idx, { pushHistory: true });
  }

  goBack() {
    if (this.historyPos > 0) {
      this.historyPos -= 1;
      this.navigateTo(this.history[this.historyPos], { pushHistory: false });
    }
  }

  goForward() {
    if (this.historyPos < this.history.length - 1) {
      this.historyPos += 1;
      this.navigateTo(this.history[this.historyPos], { pushHistory: false });
    }
  }

  goHome() {
    this.navigateTo(0, { pushHistory: true });
  }

  runSearch(query) {
    this.searchQuery = String(query || "").trim();
    if (!this.searchQuery) {
      this.searchResults = [];
      this.selectedSearchIdx = -1;
      this.render();
      return;
    }
    const qLower = this.searchQuery.toLowerCase();
    const matches = [];
    this.topics.forEach((t, idx) => {
      const hay = `${t.title} ${t.text}`.toLowerCase();
      let count = 0;
      let pos = 0;
      while ((pos = hay.indexOf(qLower, pos)) !== -1) {
        count += 1;
        pos += qLower.length;
      }
      if (count > 0) {
        matches.push({ idx, title: t.title, count });
      }
    });
    matches.sort((a, b) => b.count - a.count || a.idx - b.idx);
    this.searchResults = matches;
    this.selectedSearchIdx = matches.length ? 0 : -1;
    this.render();
  }

  printCurrentTopic() {
    const topic = this.topics[this.currentIdx];
    if (!topic) return;
    const w = window.open("", "_blank", "width=820,height=640");
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(topic.title)}</title><style>body{font-family:Arial,sans-serif;font-size:12pt;padding:16px;background:#fff;color:#000}h2{background:#408080;color:#fff;padding:8px 10px;margin:0 0 12px}</style></head><body><h2>${esc(topic.title)}</h2>${topic.html}</body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  render() {
    const topic = this.topics[this.currentIdx] || { id: "", title: "", html: "" };
    const canBack = this.historyPos > 0;
    const canFwd = this.historyPos < this.history.length - 1;
    const canPrev = this.currentIdx > 0;
    const canNext = this.currentIdx < this.topics.length - 1;

    const topicHtml = (this.highlightSearch && this.searchQuery)
      ? highlightHtmlTerms(topic.html, this.searchQuery)
      : topic.html;

    // Sidebar tab content
    let sideBody = "";
    if (this.activeTab === "contents") {
      sideBody = `
        <div class="hh-tree" role="tree">
          ${this.topics.map((t, i) => `
            <button type="button" class="hh-tree-item ${i === this.currentIdx ? "is-active" : ""}" data-hh-topic="${i}" role="treeitem">
              <span class="hh-icon">${i === 0 ? "📖" : "📄"}</span>
              <span class="hh-tree-label">${esc(t.title)}</span>
            </button>
          `).join("")}
        </div>
      `;
    } else if (this.activeTab === "search") {
      sideBody = `
        <div class="hh-pane-pad">
          <label class="hh-label">Type in the keyword to find:</label>
          <input type="text" class="hh-input" id="hhSearchInput" value="${escAttr(this.searchQuery)}" placeholder="e.g. tournament, range, suit..." />
          <div class="hh-btn-row" style="justify-content:flex-end;margin:6px 0">
            <button type="button" class="hh-win-btn" id="hhBtnListTopics">List Topics</button>
          </div>
          <label class="hh-label">Select Topic to display (${this.searchResults.length}):</label>
          <div class="hh-listbox" id="hhSearchList">
            ${this.searchResults.length
              ? this.searchResults.map((r, i) => `
                <button type="button" class="hh-list-item ${i === this.selectedSearchIdx ? "is-selected" : ""}" data-hh-sidx="${i}">
                  ${esc(r.title)} <span class="hh-hit-cnt">(${r.count})</span>
                </button>
              `).join("")
              : `<div class="hh-empty">${this.searchQuery ? "No topics found." : "Enter a keyword and click List Topics."}</div>`}
          </div>
          <div class="hh-btn-row" style="justify-content:flex-end;margin-top:6px">
            <button type="button" class="hh-win-btn" id="hhBtnSearchDisplay" ${this.selectedSearchIdx < 0 ? "disabled" : ""}>Display</button>
          </div>
        </div>
      `;
    } else {
      sideBody = `
        <div class="hh-pane-pad">
          <label class="hh-label">Topics:</label>
          <div class="hh-listbox" id="hhFavList">
            ${this.favorites.length
              ? this.favorites.map((f, i) => `
                <button type="button" class="hh-list-item ${i === this.selectedFavIdx ? "is-selected" : ""}" data-hh-fidx="${i}">
                  ${esc(f.label)}
                </button>
              `).join("")
              : `<div class="hh-empty">No favorite topics saved yet.</div>`}
          </div>
          <div class="hh-btn-row" style="justify-content:flex-end;margin:6px 0 10px">
            <button type="button" class="hh-win-btn" id="hhBtnFavRemove" ${this.selectedFavIdx < 0 ? "disabled" : ""}>Remove</button>
            <button type="button" class="hh-win-btn" id="hhBtnFavDisplay" ${this.selectedFavIdx < 0 ? "disabled" : ""}>Display</button>
          </div>
          <label class="hh-label">Current topic:</label>
          <input type="text" class="hh-input" id="hhFavCurrentInput" value="${escAttr(topic.title)}" />
          <div class="hh-btn-row" style="justify-content:flex-end;margin-top:6px">
            <button type="button" class="hh-win-btn" id="hhBtnFavAdd">Add</button>
          </div>
        </div>
      `;
    }

    this.rootEl.innerHTML = `
      <div class="hh-shell">
        <div class="hh-toolbar">
          <button type="button" class="hh-tool-btn" id="hhBtnHide" title="${this.sidebarVisible ? "Hide navigation pane" : "Show navigation pane"}">
            <span class="hh-tool-ico">${this.sidebarVisible ? "◧" : "◨"}</span>
            <span>${this.sidebarVisible ? "Hide" : "Show"}</span>
          </button>
          <button type="button" class="hh-tool-btn" id="hhBtnBack" ${canBack ? "" : "disabled"}>
            <span class="hh-tool-ico">←</span>
            <span>Back</span>
          </button>
          <button type="button" class="hh-tool-btn" id="hhBtnForward" ${canFwd ? "" : "disabled"}>
            <span class="hh-tool-ico">→</span>
            <span>Forward</span>
          </button>
          <button type="button" class="hh-tool-btn" id="hhBtnHome">
            <span class="hh-tool-ico">🏠</span>
            <span>Home</span>
          </button>
          <button type="button" class="hh-tool-btn" id="hhBtnPrint">
            <span class="hh-tool-ico">🖨</span>
            <span>Print</span>
          </button>
          <div class="hh-opt-wrap">
            <button type="button" class="hh-tool-btn" id="hhBtnOptions">
              <span class="hh-tool-ico">⚙</span>
              <span>Options ▾</span>
            </button>
            <div class="hh-opt-menu" id="hhOptMenu" hidden>
              <button type="button" class="hh-opt-item" data-hh-opt="toggleSide">${this.sidebarVisible ? "Hide Tabs" : "Show Tabs"}</button>
              <div class="hh-opt-sep"></div>
              <button type="button" class="hh-opt-item" data-hh-opt="back" ${canBack ? "" : "disabled"}>Back</button>
              <button type="button" class="hh-opt-item" data-hh-opt="forward" ${canFwd ? "" : "disabled"}>Forward</button>
              <button type="button" class="hh-opt-item" data-hh-opt="home">Home</button>
              <button type="button" class="hh-opt-item" data-hh-opt="refresh">Refresh</button>
              <div class="hh-opt-sep"></div>
              <button type="button" class="hh-opt-item" data-hh-opt="print">Print...</button>
              <button type="button" class="hh-opt-item" data-hh-opt="highlight">${this.highlightSearch ? "Search Highlight Off" : "Search Highlight On"}</button>
            </div>
          </div>
        </div>

        <div class="hh-workspace ${this.sidebarVisible ? "" : "is-collapsed"}">
          ${this.sidebarVisible ? `
          <aside class="hh-sidebar">
            <div class="hh-tabs" role="tablist">
              <button type="button" class="hh-tab ${this.activeTab === "contents" ? "is-active" : ""}" data-hh-tab="contents">Contents</button>
              <button type="button" class="hh-tab ${this.activeTab === "search" ? "is-active" : ""}" data-hh-tab="search">Search</button>
              <button type="button" class="hh-tab ${this.activeTab === "favorites" ? "is-active" : ""}" data-hh-tab="favorites">Favorites</button>
            </div>
            <div class="hh-sidebar-body">${sideBody}</div>
          </aside>` : ""}

          <section class="hh-topic-pane">
            <div class="hh-topic-banner">
              <div class="hh-topic-title">${esc(topic.title)}</div>
              <div class="hh-topic-nav">
                <a href="#top" data-hh-nav="top">Top</a>
                ${canPrev ? `<a href="#prev" data-hh-nav="prev">Previous</a>` : ""}
                ${canNext ? `<a href="#next" data-hh-nav="next">Next</a>` : ""}
              </div>
            </div>
            <div class="hh-topic-body" id="hhTopicBody">${topicHtml}</div>
          </section>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  bindEvents() {
    const r = this.rootEl;

    r.querySelector("#hhBtnHide")?.addEventListener("click", () => {
      this.sidebarVisible = !this.sidebarVisible;
      this.render();
    });
    r.querySelector("#hhBtnBack")?.addEventListener("click", () => this.goBack());
    r.querySelector("#hhBtnForward")?.addEventListener("click", () => this.goForward());
    r.querySelector("#hhBtnHome")?.addEventListener("click", () => this.goHome());
    r.querySelector("#hhBtnPrint")?.addEventListener("click", () => this.printCurrentTopic());

    // Options dropdown
    const optBtn = r.querySelector("#hhBtnOptions");
    const optMenu = r.querySelector("#hhOptMenu");
    optBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      optMenu.hidden = !optMenu.hidden;
    });
    r.addEventListener("click", () => { if (optMenu) optMenu.hidden = true; });
    r.querySelectorAll("[data-hh-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.hhOpt;
        if (act === "toggleSide") { this.sidebarVisible = !this.sidebarVisible; this.render(); }
        else if (act === "back") this.goBack();
        else if (act === "forward") this.goForward();
        else if (act === "home") this.goHome();
        else if (act === "refresh") this.render();
        else if (act === "print") this.printCurrentTopic();
        else if (act === "highlight") { this.highlightSearch = !this.highlightSearch; this.render(); }
      });
    });

    // Left tabs
    r.querySelectorAll("[data-hh-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        this.activeTab = tab.dataset.hhTab;
        this.render();
      });
    });

    // Contents tree
    r.querySelectorAll("[data-hh-topic]").forEach((btn) => {
      btn.addEventListener("click", () => this.navigateTo(Number(btn.dataset.hhTopic)));
    });

    // Search tab
    const sInput = r.querySelector("#hhSearchInput");
    r.querySelector("#hhBtnListTopics")?.addEventListener("click", () => this.runSearch(sInput.value));
    sInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); this.runSearch(sInput.value); }
    });
    r.querySelectorAll("[data-hh-sidx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedSearchIdx = Number(btn.dataset.hhSidx);
        this.render();
      });
      btn.addEventListener("dblclick", () => {
        const item = this.searchResults[Number(btn.dataset.hhSidx)];
        if (item) this.navigateTo(item.idx);
      });
    });
    r.querySelector("#hhBtnSearchDisplay")?.addEventListener("click", () => {
      const item = this.searchResults[this.selectedSearchIdx];
      if (item) this.navigateTo(item.idx);
    });

    // Favorites tab
    r.querySelectorAll("[data-hh-fidx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.selectedFavIdx = Number(btn.dataset.hhFidx);
        this.render();
      });
      btn.addEventListener("dblclick", () => {
        const fav = this.favorites[Number(btn.dataset.hhFidx)];
        if (fav) this.navigateById(fav.id);
      });
    });
    r.querySelector("#hhBtnFavAdd")?.addEventListener("click", () => {
      const topic = this.topics[this.currentIdx];
      if (!topic) return;
      const label = (r.querySelector("#hhFavCurrentInput")?.value || topic.title).trim() || topic.title;
      if (!this.favorites.some((f) => f.id === topic.id && f.label === label)) {
        this.favorites.push({ id: topic.id, label });
        this.saveFavorites();
      }
      this.selectedFavIdx = this.favorites.length - 1;
      this.render();
    });
    r.querySelector("#hhBtnFavRemove")?.addEventListener("click", () => {
      if (this.selectedFavIdx < 0) return;
      this.favorites.splice(this.selectedFavIdx, 1);
      this.selectedFavIdx = Math.min(this.selectedFavIdx, this.favorites.length - 1);
      this.saveFavorites();
      this.render();
    });
    r.querySelector("#hhBtnFavDisplay")?.addEventListener("click", () => {
      const fav = this.favorites[this.selectedFavIdx];
      if (fav) this.navigateById(fav.id);
    });

    // Banner Top / Previous / Next links
    r.querySelectorAll("[data-hh-nav]").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const act = a.dataset.hhNav;
        if (act === "top") this.goHome();
        else if (act === "prev") this.navigateTo(this.currentIdx - 1);
        else if (act === "next") this.navigateTo(this.currentIdx + 1);
      });
    });

    // Intercept internal #chmtopicN links inside the topic body
    const bodyEl = r.querySelector("#hhTopicBody");
    bodyEl?.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href") || "";
      if (href.startsWith("#chmtopic")) {
        a.addEventListener("click", (e) => {
          e.preventDefault();
          this.navigateById(href.slice(1));
        });
      } else if (/^https?:/i.test(href)) {
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
    });
  }
}
