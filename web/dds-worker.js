importScripts("./assets/dds/dds_web_wasm.js");
importScripts("./dds-core.js");

let dds = null;
let readyPromise = null;

async function initialize() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    const response = await fetch(new URL("./assets/dds/dds_web_wasm.wasm", self.location.href));
    if (!response.ok) throw new Error(`DDS WASM request failed: ${response.status}`);
    const wasmBinary = await response.arrayBuffer();
    dds = new DDSBridgeCore.DDSBridge({ factory: createDdsModule, wasmBinary });
    await dds.init();
    return dds;
  })();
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
