import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const webDir = path.join(__dirname, "web");

app.use(
  express.static(webDir, {
    setHeaders(res, filePath) {
      if (filePath.endsWith(".wasm")) {
        res.setHeader("Content-Type", "application/wasm");
      } else if (filePath.endsWith(".mjs") || filePath.endsWith(".js")) {
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      } else if (filePath.endsWith(".onnx")) {
        res.setHeader("Content-Type", "application/octet-stream");
      }
    },
  }),
);

app.get("/", (_req, res) => {
  res.sendFile(path.join(webDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Bridge Room server listening on http://${HOST}:${PORT}`);
});
