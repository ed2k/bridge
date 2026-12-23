const loadedScripts = new Set();

async function importScriptWithRetry(relativePath, attempts = 4) {
  if (loadedScripts.has(relativePath)) return;
  const resolvedUrl = new URL(relativePath, self.location.href).href;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const url = attempt === 1
        ? resolvedUrl
        : `${resolvedUrl}${resolvedUrl.includes("?") ? "&" : "?"}retry=${attempt}&t=${Date.now()}`;
      importScripts(url);
      loadedScripts.add(relativePath);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
  }
  throw lastError || new Error(`Failed to load worker script: ${relativePath}`);
}

let suitc = null;
let readyPromise = null;

async function initialize() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    await importScriptWithRetry("../assets/suitc/suitc_web_wasm.js");
    await importScriptWithRetry("./suitc-core.js");
    const response = await fetch(new URL("../assets/suitc/suitc_web_wasm.wasm", self.location.href));
    if (!response.ok) throw new Error(`SuitC WASM request failed: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    suitc = new SuitCBridgeCore.SuitCBridge({ factory: createSuitCModule, wasmBinary });
    await suitc.init();
    return suitc;
  })().catch((error) => {
    readyPromise = null;
    throw error;
  });
  return readyPromise;
}

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type === "init") {
    try {
      await initialize();
      self.postMessage({ type: "ready", suitc: true });
    } catch (error) {
      self.postMessage({ type: "ready", suitc: false, error: error?.message || String(error) });
    }
    return;
  }
  if (message.type === "analyze-combination") {
    try {
      const bridge = await initialize();
      const value = await bridge.analyzeSuitCombination(message.payload || {});
      self.postMessage({
        type: "result",
        id: message.id,
        value,
        cacheHits: value.cached ? 1 : 0,
      });
    } catch (error) {
      self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
    }
    return;
  }

  if (message.type !== "evaluate-leads") return;

  try {
    const bridge = await initialize();
    const value = await bridge.evaluateSuitLeads(message.payload || {});
    self.postMessage({
      type: "result",
      id: message.id,
      value,
      cacheHits: value.cacheHits || 0,
    });
  } catch (error) {
    self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
  }
};
