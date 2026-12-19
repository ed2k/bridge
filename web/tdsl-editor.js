import {
  FALLBACK_NODE_NAME,
  auctionLogToTdslTokens,
  indexTdslSections,
  parseTreeDsl,
  traceTdslNode,
} from "./tdsl.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function spliceLines(fullText, startLine, endLine, replacementText) {
  const lines = String(fullText || "").split(/\r?\n/);
  const replacementLines = String(replacementText ?? "").replace(/\r\n/g, "\n").split("\n");
  const before = lines.slice(0, startLine);
  const after = lines.slice(endLine + 1);
  return [...before, ...replacementLines, ...after].join("\n");
}

function extractLines(fullText, startLine, endLine) {
  const lines = String(fullText || "").split(/\r?\n/);
  return lines.slice(startLine, endLine + 1).join("\n");
}

export function initTdslEditor({
  bot,
  getLiveAuctionLog,
  onApplied,
  openModal,
  closeModal,
}) {
  const dialog = document.querySelector("#tdsl-editor-dialog");
  if (!dialog) {
    return { open: async () => {}, syncLiveState: () => {} };
  }

  const modeSectionBtn = dialog.querySelector("#tdsl-mode-section");
  const modeFullBtn = dialog.querySelector("#tdsl-mode-full");
  const liveNodeBtn = dialog.querySelector("#tdsl-jump-live");
  const validateBtn = dialog.querySelector("#tdsl-validate-btn");
  const importBtn = dialog.querySelector("#tdsl-import-btn");
  const importInput = dialog.querySelector("#tdsl-import-file");
  const exportBtn = dialog.querySelector("#tdsl-export-btn");
  const resetBtn = dialog.querySelector("#tdsl-reset-btn");
  const revertBtn = dialog.querySelector("#tdsl-revert-btn");
  const saveBtn = dialog.querySelector("#tdsl-save-btn");

  const titleEl = dialog.querySelector("#tdsl-editor-title");
  const metaBadge = dialog.querySelector("#tdsl-editor-meta");
  const filterInput = dialog.querySelector("#tdsl-node-filter");
  const sectionCountEl = dialog.querySelector("#tdsl-section-count");
  const sectionListEl = dialog.querySelector("#tdsl-section-list");
  const sidebarEl = dialog.querySelector("#tdsl-sidebar");
  const activePathEl = dialog.querySelector("#tdsl-active-path");
  const activeLinesEl = dialog.querySelector("#tdsl-active-lines");
  const findInput = dialog.querySelector("#tdsl-find-input");
  const findNextBtn = dialog.querySelector("#tdsl-find-next");
  const textarea = dialog.querySelector("#tdsl-code-textarea");
  const statusEl = dialog.querySelector("#tdsl-editor-status");

  function currentSystemMeta() {
    if (typeof bot.tdsl?.getSystemMeta === "function") {
      return bot.tdsl.getSystemMeta();
    }
    return { id: "brill_minus", label: "Brill minus", fileName: "brill_minus.tdsl" };
  }

  const state = {
    mode: "section", // "section" | "full"
    workingFullText: "",
    sections: [],
    selectedSectionName: "root",
    selectedSectionRange: null, // { startLine, endLine }
    dirtySection: false,
    dirtyUnsaved: false,
    liveNodeName: null,
    lastFindIndex: -1,
  };

  function setStatus(message, tone = "neutral") {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.remove("is-ok", "is-err", "is-warn");
    if (tone === "ok") statusEl.classList.add("is-ok");
    else if (tone === "err") statusEl.classList.add("is-err");
    else if (tone === "warn") statusEl.classList.add("is-warn");
  }

  function refreshLiveAuctionNode() {
    state.liveNodeName = null;
    try {
      const tree = bot.tdsl?.tree;
      const auctionLog = getLiveAuctionLog?.() || [];
      if (tree && auctionLog.length) {
        const tokens = auctionLogToTdslTokens(auctionLog);
        const traced = traceTdslNode(tree, tokens);
        if (traced?.nodeName && traced.nodeName !== FALLBACK_NODE_NAME) {
          state.liveNodeName = traced.nodeName;
        }
      }
    } catch {
      state.liveNodeName = null;
    }
    if (liveNodeBtn) {
      liveNodeBtn.disabled = !state.liveNodeName;
      liveNodeBtn.title = state.liveNodeName
        ? `Jump to active table auction node (${state.liveNodeName})`
        : "No active auction node in TDSL tree";
    }
  }

  function commitCurrentBufferToWorkingText() {
    if (!textarea) return state.workingFullText;
    if (state.mode === "full") {
      if (textarea.value !== state.workingFullText) {
        state.workingFullText = textarea.value;
        state.sections = indexTdslSections(state.workingFullText);
        state.dirtyUnsaved = state.workingFullText !== (bot.tdsl?.sourceText || "");
      }
      state.dirtySection = false;
      return state.workingFullText;
    }
    if (state.dirtySection && state.selectedSectionRange) {
      const { startLine, endLine } = state.selectedSectionRange;
      state.workingFullText = spliceLines(state.workingFullText, startLine, endLine, textarea.value);
      state.sections = indexTdslSections(state.workingFullText);
      const updated = state.sections.find((s) => s.name === state.selectedSectionName)
        || state.sections.find((s) => s.startLine === startLine)
        || state.sections[0];
      if (updated) {
        state.selectedSectionName = updated.name;
        state.selectedSectionRange = { startLine: updated.startLine, endLine: updated.endLine };
      }
      state.dirtySection = false;
      state.dirtyUnsaved = state.workingFullText !== (bot.tdsl?.sourceText || "");
    }
    return state.workingFullText;
  }

  function updateHeaderMeta() {
    if (!metaBadge) return;
    const isCustom = Boolean(bot.tdsl?.isCustom);
    const rules = bot.tdsl?.tree?.ruleCount ?? 0;
    const nodes = bot.tdsl?.tree?.nodeCount ?? 0;
    const tag = state.dirtyUnsaved
      ? "Unsaved changes"
      : isCustom
        ? "Local edit active"
        : "Bundled default";
    metaBadge.textContent = `${tag} · ${rules.toLocaleString()} rules · ${nodes.toLocaleString()} nodes`;
    metaBadge.classList.toggle("is-custom", isCustom || state.dirtyUnsaved);
    if (revertBtn) revertBtn.disabled = !state.dirtyUnsaved;
    if (resetBtn) resetBtn.disabled = !isCustom && !state.dirtyUnsaved;
  }

  function renderSectionList() {
    if (!sectionListEl) return;
    const query = (filterInput?.value || "").trim().toLowerCase();
    const matched = query
      ? state.sections.filter((sec) =>
          sec.name.toLowerCase().includes(query) || sec.displayPath.toLowerCase().includes(query),
        )
      : state.sections;

    const MAX_RENDER = 260;
    const shown = matched.slice(0, MAX_RENDER);
    if (sectionCountEl) {
      sectionCountEl.textContent = matched.length > MAX_RENDER
        ? `${shown.length} of ${matched.length} nodes (filter to narrow)`
        : `${matched.length} node${matched.length === 1 ? "" : "s"}`;
    }

    if (!shown.length) {
      sectionListEl.innerHTML = `<div class="tdsl-node-empty">No matching TDSL nodes.</div>`;
      return;
    }

    sectionListEl.innerHTML = shown.map((sec) => {
      const isSelected = state.mode === "section" && sec.name === state.selectedSectionName;
      const isLive = Boolean(state.liveNodeName && sec.name === state.liveNodeName);
      const indentPx = Math.min(sec.depth, 4) * 10;
      const lineSpan = `L${sec.startLine + 1}–${sec.endLine + 1}`;
      return `<button
        type="button"
        class="tdsl-node-item${isSelected ? " is-selected" : ""}${isLive ? " is-live" : ""}"
        data-section-name="${escapeHtml(sec.name)}"
        style="padding-left:${10 + indentPx}px"
      >
        <span class="tdsl-node-name">${escapeHtml(sec.displayPath)}${isLive ? " ★" : ""}</span>
        <span class="tdsl-node-meta">${sec.ruleCount}R · ${lineSpan}</span>
      </button>`;
    }).join("");
  }

  function renderEditorBuffer() {
    if (!textarea) return;
    modeSectionBtn?.classList.toggle("is-selected", state.mode === "section");
    modeSectionBtn?.setAttribute("aria-pressed", String(state.mode === "section"));
    modeFullBtn?.classList.toggle("is-selected", state.mode === "full");
    modeFullBtn?.setAttribute("aria-pressed", String(state.mode === "full"));
    if (sidebarEl) {
      sidebarEl.classList.toggle("is-dimmed", state.mode === "full");
    }

    const sysMeta = currentSystemMeta();
    if (titleEl) titleEl.textContent = `${sysMeta.label} TDSL`;
    if (textarea) textarea.setAttribute("aria-label", `${sysMeta.label} TDSL source code`);

    if (state.mode === "full") {
      textarea.value = state.workingFullText;
      const totalLines = state.workingFullText.split(/\r?\n/).length;
      if (activePathEl) activePathEl.textContent = `${sysMeta.fileName} (Full source)`;
      if (activeLinesEl) activeLinesEl.textContent = `${totalLines.toLocaleString()} lines`;
      state.dirtySection = false;
      state.lastFindIndex = -1;
      updateHeaderMeta();
      renderSectionList();
      return;
    }

    let sec = state.sections.find((s) => s.name === state.selectedSectionName);
    if (!sec) {
      sec = state.sections[0] || null;
      state.selectedSectionName = sec?.name || "";
    }
    if (!sec) {
      textarea.value = state.workingFullText;
      state.selectedSectionRange = null;
      if (activePathEl) activePathEl.textContent = sysMeta.fileName;
      if (activeLinesEl) activeLinesEl.textContent = "";
      updateHeaderMeta();
      renderSectionList();
      return;
    }

    state.selectedSectionRange = { startLine: sec.startLine, endLine: sec.endLine };
    textarea.value = extractLines(state.workingFullText, sec.startLine, sec.endLine);
    textarea.scrollTop = 0;
    state.dirtySection = false;
    state.lastFindIndex = -1;
    if (activePathEl) activePathEl.textContent = sec.displayPath;
    if (activeLinesEl) {
      activeLinesEl.textContent = `L${sec.startLine + 1}–L${sec.endLine + 1} · ${sec.ruleCount} rule${sec.ruleCount === 1 ? "" : "s"}`;
    }
    updateHeaderMeta();
    renderSectionList();
  }

  function selectSection(name) {
    commitCurrentBufferToWorkingText();
    state.mode = "section";
    state.selectedSectionName = name;
    renderEditorBuffer();
  }

  function switchMode(nextMode) {
    if (state.mode === nextMode) return;
    commitCurrentBufferToWorkingText();
    state.mode = nextMode;
    renderEditorBuffer();
  }

  function validateCurrentText() {
    const candidate = commitCurrentBufferToWorkingText();
    try {
      const parsed = parseTreeDsl(candidate);
      setStatus(
        `Valid TDSL (${parsed.name}) · ${parsed.ruleCount.toLocaleString()} rules across ${parsed.nodeCount.toLocaleString()} nodes.`,
        "ok",
      );
      return { ok: true, text: candidate, tree: parsed };
    } catch (error) {
      setStatus(error?.message || "Invalid TDSL syntax.", "err");
      return { ok: false, error };
    }
  }

  function saveLocalEdit() {
    const checked = validateCurrentText();
    if (!checked.ok) return;
    try {
      const result = bot.tdsl.applyCustomText(checked.text, { persist: true });
      state.workingFullText = bot.tdsl.sourceText || checked.text;
      state.sections = indexTdslSections(state.workingFullText);
      state.dirtySection = false;
      state.dirtyUnsaved = false;
      refreshLiveAuctionNode();
      renderEditorBuffer();
      const warning = result.storageWarning ? ` (in-memory only: ${result.storageWarning})` : " (saved locally in browser)";
      setStatus(
        `Applied Brill minus · ${result.tree.ruleCount.toLocaleString()} rules · ${result.tree.nodeCount.toLocaleString()} nodes${warning}.`,
        result.storageWarning ? "warn" : "ok",
      );
      onApplied?.();
    } catch (error) {
      setStatus(error?.message || "Failed to apply TDSL edit.", "err");
    }
  }

  function revertUnsaved() {
    state.workingFullText = bot.tdsl?.sourceText || bot.tdsl?.defaultText || "";
    state.sections = indexTdslSections(state.workingFullText);
    state.dirtySection = false;
    state.dirtyUnsaved = false;
    renderEditorBuffer();
    setStatus("Reverted unsaved editor changes.", "neutral");
  }

  async function resetToBundledDefault() {
    try {
      await bot.tdsl.resetToDefault();
      state.workingFullText = bot.tdsl.sourceText || "";
      state.sections = indexTdslSections(state.workingFullText);
      state.dirtySection = false;
      state.dirtyUnsaved = false;
      refreshLiveAuctionNode();
      renderEditorBuffer();
      const sysMeta = currentSystemMeta();
      setStatus(`Restored bundled ${sysMeta.label} TDSL and cleared local override.`, "ok");
      onApplied?.();
    } catch (error) {
      setStatus(error?.message || "Could not reset TDSL to default.", "err");
    }
  }

  function exportTdslFile() {
    const sysMeta = currentSystemMeta();
    const content = commitCurrentBufferToWorkingText();
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = sysMeta.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Exported ${sysMeta.fileName}.`, "ok");
  }

  function findNextInTextarea() {
    if (!textarea || !findInput) return;
    const query = findInput.value.trim();
    if (!query) return;
    const haystack = textarea.value.toLowerCase();
    const needle = query.toLowerCase();
    let idx = haystack.indexOf(needle, Math.max(0, state.lastFindIndex + 1));
    if (idx < 0 && state.lastFindIndex >= 0) {
      idx = haystack.indexOf(needle, 0);
    }
    if (idx < 0) {
      setStatus(`"${query}" not found in current view.`, "warn");
      return;
    }
    state.lastFindIndex = idx;
    textarea.focus();
    textarea.setSelectionRange(idx, idx + query.length);
    const linesBefore = textarea.value.slice(0, idx).split("\n").length - 1;
    const approxLineHeight = 18;
    textarea.scrollTop = Math.max(0, linesBefore * approxLineHeight - textarea.clientHeight * 0.35);
    setStatus(`Matched "${query}" at line ${linesBefore + 1 + (state.mode === "section" && state.selectedSectionRange ? state.selectedSectionRange.startLine : 0)}.`, "neutral");
  }

  modeSectionBtn?.addEventListener("click", () => switchMode("section"));
  modeFullBtn?.addEventListener("click", () => switchMode("full"));
  liveNodeBtn?.addEventListener("click", () => {
    refreshLiveAuctionNode();
    if (!state.liveNodeName) return;
    const match = state.sections.find((s) => s.name === state.liveNodeName);
    if (match) {
      if (filterInput) filterInput.value = "";
      selectSection(match.name);
      setStatus(`Jumped to live auction node: ${match.displayPath}`, "neutral");
    } else {
      setStatus(`Live node "${state.liveNodeName}" not indexed in current buffer.`, "warn");
    }
  });
  validateBtn?.addEventListener("click", () => validateCurrentText());
  saveBtn?.addEventListener("click", () => saveLocalEdit());
  revertBtn?.addEventListener("click", () => revertUnsaved());
  resetBtn?.addEventListener("click", () => resetToBundledDefault());
  exportBtn?.addEventListener("click", () => exportTdslFile());

  importBtn?.addEventListener("click", () => {
    if (importInput) {
      importInput.value = "";
      importInput.click();
    }
  });
  importInput?.addEventListener("change", async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      parseTreeDsl(text);
      state.workingFullText = text;
      state.sections = indexTdslSections(text);
      state.selectedSectionName = state.sections[0]?.name || "root";
      state.dirtySection = false;
      state.dirtyUnsaved = text !== (bot.tdsl?.sourceText || "");
      renderEditorBuffer();
      setStatus(`Loaded ${file.name} into editor. Click "Save local edit" to apply.`, "ok");
    } catch (error) {
      setStatus(`Import failed: ${error?.message || "Invalid TDSL file."}`, "err");
    }
  });

  filterInput?.addEventListener("input", () => renderSectionList());
  sectionListEl?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-section-name]");
    if (!btn) return;
    selectSection(btn.dataset.sectionName);
  });

  findNextBtn?.addEventListener("click", () => findNextInTextarea());
  findInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      findNextInTextarea();
    }
  });

  textarea?.addEventListener("input", () => {
    if (state.mode === "section") {
      state.dirtySection = true;
    } else {
      state.workingFullText = textarea.value;
    }
    state.dirtyUnsaved = true;
    updateHeaderMeta();
  });

  // Insert 2 spaces on Tab since TDSL forbids tab characters in indentation
  textarea?.addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      textarea.value = `${textarea.value.slice(0, start)}  ${textarea.value.slice(end)}`;
      textarea.selectionStart = textarea.selectionEnd = start + 2;
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveLocalEdit();
    }
  });

  async function open() {
    if (bot.tdsl?.status === "idle") {
      await bot.tdsl.init().catch(() => {});
    } else if (bot.tdsl?.status === "loading" && bot.tdsl.loadPromise) {
      await bot.tdsl.loadPromise.catch(() => {});
    }

    state.workingFullText = bot.tdsl?.sourceText || bot.tdsl?.defaultText || "";
    state.sections = indexTdslSections(state.workingFullText);
    state.dirtySection = false;
    state.dirtyUnsaved = false;
    refreshLiveAuctionNode();

    if (state.liveNodeName && state.sections.some((s) => s.name === state.liveNodeName)) {
      state.selectedSectionName = state.liveNodeName;
    } else if (!state.sections.some((s) => s.name === state.selectedSectionName)) {
      state.selectedSectionName = state.sections[0]?.name || "root";
    }

    if (filterInput) filterInput.value = "";
    renderEditorBuffer();
    const sysMeta = currentSystemMeta();
    setStatus(
      bot.tdsl?.isCustom
        ? `Editing locally customized ${sysMeta.label} TDSL. Use Ctrl/Cmd+S or Save local edit to apply.`
        : `Viewing bundled ${sysMeta.label} TDSL. Edit any node and click Save local edit to test immediately.`,
      "neutral",
    );
    openModal(dialog);
  }

  return {
    open,
    close: () => closeModal(dialog),
    syncLiveState: () => {
      if (!dialog.open) return;
      refreshLiveAuctionNode();
      renderSectionList();
    },
  };
}
