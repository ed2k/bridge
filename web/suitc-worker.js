importScripts("./assets/suitc/suitc_web_wasm.js");
importScripts("./suitc-core.js");

let suitc = null;
let readyPromise = null;

async function initialize() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    const response = await fetch(new URL("./assets/suitc/suitc_web_wasm.wasm", self.location.href));
    if (!response.ok) throw new Error(`SuitC WASM request failed: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    suitc = new SuitCBridgeCore.SuitCBridge({ factory: createSuitCModule, wasmBinary });
    await suitc.init();
    return suitc;
  })();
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
