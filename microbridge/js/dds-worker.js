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

let dds = null;
let readyPromise = null;

async function initialize() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    await importScriptWithRetry("../assets/dds/dds_web_wasm.js");
    await importScriptWithRetry("./dds-core.js");
    const response = await fetch(new URL("../assets/dds/dds_web_wasm.wasm", self.location.href));
    if (!response.ok) throw new Error(`DDS WASM request failed: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    dds = new DDSBridgeCore.DDSBridge({ factory: createDdsModule, wasmBinary });
    await dds.init();
    return dds;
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
      self.postMessage({ type: "ready", dds: true });
    } catch (error) {
      self.postMessage({ type: "ready", dds: false, error: error?.message || String(error) });
    }
    return;
  }
  if (!["calc-table", "solve-plays"].includes(message.type)) return;

  try {
    const bridge = await initialize();
    const cacheHitsBefore = bridge.cacheHits;
    const value = message.type === "calc-table"
      ? bridge.calcTable(message.pbn)
      : bridge.solvePlays(message.position);
    self.postMessage({
      type: "result",
      id: message.id,
      value,
      cacheHits: bridge.cacheHits - cacheHitsBefore,
    });
  } catch (error) {
    self.postMessage({ type: "error", id: message.id, message: error?.message || String(error) });
  }
};
