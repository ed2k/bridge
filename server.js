import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const webDir = path.join(__dirname, "web");
const ortDistDir = path.join(__dirname, "node_modules", "onnxruntime-web", "dist");

function setAssetHeaders(res, filePath) {
  if (filePath.endsWith(".wasm")) {
    res.setHeader("Content-Type", "application/wasm");
  } else if (filePath.endsWith(".mjs") || filePath.endsWith(".js")) {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  } else if (filePath.endsWith(".onnx")) {
    res.setHeader("Content-Type", "application/octet-stream");
  }
}

app.use("/assets/ort", express.static(ortDistDir, { setHeaders: setAssetHeaders }));
app.use(express.static(webDir, { setHeaders: setAssetHeaders }));

app.get("/", (_req, res) => {
  res.sendFile(path.join(webDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Bridge Room server listening on http://${HOST}:${PORT}`);
});
