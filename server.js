import express from "express";
import dns from "node:dns/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateBidExplanation,
  evaluateBridgeBidDecision,
  evaluateBridgeLeadDecision,
  getAdvisorEnvStatus,
} from "./decision-advisor.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: "64kb" }));
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const noserverDir = path.join(__dirname, "noserver");
const microbridgeDir = path.join(__dirname, "microbridge");
const webDir = path.join(__dirname, "web");
const ortDistDir = path.join(__dirname, "node_modules", "onnxruntime-web", "dist");

const RAW_ENV_REMOTE_API_URL = (process.env.REMOTE_SEAT_API_URL || "").trim();
const DEFAULT_REMOTE_API_URL =
  !RAW_ENV_REMOTE_API_URL ||
  /^https?:\/\/brill\.aalborgdata\.dk(\/seat-api\.html?)?\/?$/i.test(RAW_ENV_REMOTE_API_URL)
    ? "https://brillservice.aalborgdata.dk"
    : RAW_ENV_REMOTE_API_URL;
const REMOTE_API_TOKEN = (process.env.REMOTE_SEAT_API_TOKEN || "").trim();
const EXTRA_ALLOWED_HOSTS = (process.env.REMOTE_SEAT_API_ALLOWED_HOSTS || "")
  .split(",")
  .map((entry) => entry.trim().toLowerCase())
  .filter(Boolean);

const SEAT_API_ALLOWED_PARAMS = new Set([
  "hand",
  "dummy",
  "played",
  "seat",
  "dealer",
  "ctx",
  "vul",
  "matchtype",
  "board",
  "meanings",
  "partnerMeanings",
  "ourSystem",
  "theirSystem",
  "ourCarding",
  "theirCarding",
]);

const ACTION_PATHS = Object.freeze({
  probe: "",
  bid: "/bid",
  lead: "/lead",
  play: "/play",
});

const REMOTE_TIMEOUT_MS = 40000;
const MAX_RESPONSE_BYTES = 512 * 1024;

function getAllowedHostPatterns() {
  const patterns = new Set(["brill.aalborgdata.dk", "*.aalborgdata.dk", ...EXTRA_ALLOWED_HOSTS]);
  if (DEFAULT_REMOTE_API_URL) {
    try {
      const parsed = new URL(DEFAULT_REMOTE_API_URL);
      if (parsed.protocol === "https:" && parsed.hostname) {
        patterns.add(parsed.hostname.toLowerCase());
      }
    } catch {
      // Ignore malformed env default
    }
  }
  return [...patterns];
}

function hostnameMatchesPattern(hostname, pattern) {
  const host = hostname.toLowerCase();
  const pat = pattern.toLowerCase();
  if (pat.startsWith("*.")) {
    const suffix = pat.slice(1);
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === pat;
}

function isPrivateOrReservedIp(ip) {
  if (!ip) return true;
  const normalized = ip.toLowerCase();

  if (normalized.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  if (version === 6) {
    if (normalized === "::" || normalized === "::1") return true;
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
    if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
      return true;
    }
    if (normalized.startsWith("ff")) return true;
    return false;
  }

  return true;
}

async function validateProxyTarget(rawTarget) {
  const candidate = (rawTarget || DEFAULT_REMOTE_API_URL || "").trim();
  if (!candidate) {
    throw Object.assign(new Error("No remote Seat API URL provided."), { statusCode: 400 });
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw Object.assign(new Error("Invalid remote Seat API URL."), { statusCode: 400 });
  }

  if (parsed.protocol !== "https:") {
    throw Object.assign(new Error("Server proxy only permits HTTPS Seat API URLs."), { statusCode: 400 });
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(new Error("Credentials in URL are not allowed."), { statusCode: 400 });
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    net.isIP(hostname)
  ) {
    throw Object.assign(new Error("Target host is not permitted through the server proxy."), { statusCode: 403 });
  }

  const allowedPatterns = getAllowedHostPatterns();
  if (!allowedPatterns.some((pattern) => hostnameMatchesPattern(hostname, pattern))) {
    throw Object.assign(
      new Error(`Host "${hostname}" is not in the server proxy allowlist.`),
      { statusCode: 403 },
    );
  }

  let records;
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw Object.assign(new Error(`Unable to resolve remote host "${hostname}".`), { statusCode: 502 });
  }

  if (!records.length || records.some((record) => isPrivateOrReservedIp(record.address))) {
    throw Object.assign(new Error("Resolved target address is not permitted."), { statusCode: 403 });
  }

  return parsed;
}

function shouldAttachServerToken(targetUrl) {
  if (!REMOTE_API_TOKEN || !DEFAULT_REMOTE_API_URL) return false;
  try {
    const defaultUrl = new URL(DEFAULT_REMOTE_API_URL);
    const defaultBase = defaultUrl.pathname.replace(/\/+$/, "");
    const targetBase = targetUrl.pathname.replace(/\/+$/, "");
    return defaultUrl.origin.toLowerCase() === targetUrl.origin.toLowerCase() && targetBase === defaultBase;
  } catch {
    return false;
  }
}

async function readBoundedText(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw Object.assign(new Error("Remote Seat API response exceeded size limit."), { statusCode: 502 });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function setAssetHeaders(res, filePath) {
  if (filePath.endsWith(".wasm")) {
    res.setHeader("Content-Type", "application/wasm");
  } else if (filePath.endsWith(".mjs") || filePath.endsWith(".js")) {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    if (!filePath.includes("node_modules") && !filePath.includes("/assets/")) {
      res.setHeader("Cache-Control", "no-store");
    }
  } else if (filePath.endsWith(".onnx") || filePath.endsWith(".bin")) {
    res.setHeader("Content-Type", "application/octet-stream");
  } else if (filePath.endsWith(".html") || filePath.endsWith(".css")) {
    res.setHeader("Cache-Control", "no-store");
  } else if (filePath.endsWith(".tdsl")) {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
  }
}

app.get("/api/remote-bot/config", (_req, res) => {
  res.json({
    defaultUrl: DEFAULT_REMOTE_API_URL || "",
    hasServerToken: Boolean(REMOTE_API_TOKEN && DEFAULT_REMOTE_API_URL),
    allowedHosts: getAllowedHostPatterns(),
  });
});

app.get("/api/decision-advisor/status", (_req, res) => {
  res.json(getAdvisorEnvStatus());
});

app.post("/api/decision-advisor/bid", async (req, res) => {
  try {
    const result = await evaluateBridgeBidDecision(req.body || {});
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || "Decision advisor bid evaluation failed.",
      code: error.code || null,
    });
  }
});

app.post("/api/decision-advisor/lead", async (req, res) => {
  try {
    const result = await evaluateBridgeLeadDecision(req.body || {});
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || "Decision advisor lead evaluation failed.",
      code: error.code || null,
    });
  }
});

app.post("/api/decision-advisor/parse-explanation", async (req, res) => {
  try {
    const result = await evaluateBidExplanation(req.body || {});
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      error: error.message || "Decision advisor explanation parsing failed.",
      code: error.code || null,
    });
  }
});

app.get("/api/remote-bot/:action", async (req, res) => {
  const action = String(req.params.action || "");
  if (!Object.prototype.hasOwnProperty.call(ACTION_PATHS, action)) {
    return res.status(404).json({ error: "Unknown Seat API action." });
  }

  let baseUrl;
  try {
    const rawTarget = typeof req.query.target === "string" ? req.query.target : "";
    baseUrl = await validateProxyTarget(rawTarget);
  } catch (error) {
    return res.status(error.statusCode || 400).json({
      error: error.message || "Invalid target URL.",
      transport: "server-proxy",
    });
  }

  const normalizedBasePath = baseUrl.pathname.replace(/\/+$/, "");
  const outbound = new URL(baseUrl.origin + normalizedBasePath + (ACTION_PATHS[action] || "/"));
  for (const [key, value] of baseUrl.searchParams.entries()) {
    outbound.searchParams.set(key, value);
  }

  if (action !== "probe") {
    for (const [key, value] of Object.entries(req.query)) {
      if (!SEAT_API_ALLOWED_PARAMS.has(key)) continue;
      if (typeof value === "string") {
        outbound.searchParams.set(key, value);
      }
    }
  }

  const headers = {
    Accept: "application/json, text/plain;q=0.8",
  };
  if (shouldAttachServerToken(baseUrl)) {
    headers.Authorization = `Bearer ${REMOTE_API_TOKEN}`;
  }

  let currentUrl = outbound;
  try {
    let upstream = null;
    for (let hop = 0; hop < 3; hop += 1) {
      upstream = await fetch(currentUrl.href, {
        method: "GET",
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
      });
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get("location");
        if (!location) break;
        const resolved = new URL(location, currentUrl.href);
        await validateProxyTarget(resolved.href);
        // Never forward server token across origins after redirect
        if (resolved.origin.toLowerCase() !== baseUrl.origin.toLowerCase()) {
          delete headers.Authorization;
        }
        currentUrl = resolved;
        continue;
      }
      break;
    }

    const contentType = upstream.headers.get("content-type") || "";
    const text = await readBoundedText(upstream, MAX_RESPONSE_BYTES);
    const bodySnippet = text.trim().slice(0, 400);
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = null;
    }

    if (!upstream.ok) {
      const message =
        (parsed && typeof parsed.error === "string" && parsed.error) ||
        `Remote Seat API returned HTTP ${upstream.status}.`;
      return res.status(upstream.status).json({
        error: message,
        outboundUrl: currentUrl.href,
        upstreamStatus: upstream.status,
        contentType,
        bodySnippet,
        transport: "server-proxy",
      });
    }

    if (action === "probe") {
      return res.json({
        ok: true,
        status: upstream.status,
        outboundUrl: currentUrl.href,
        contentType,
        bodySnippet: parsed ? "" : bodySnippet,
        isJson: Boolean(parsed && typeof parsed === "object"),
        capabilities: parsed && typeof parsed === "object" ? parsed : {},
      });
    }

    if (!parsed || typeof parsed !== "object") {
      return res.status(502).json({
        error: `Remote Seat API /${action} returned non-JSON response (${contentType || "unknown content-type"}).`,
        outboundUrl: currentUrl.href,
        upstreamStatus: upstream.status,
        contentType,
        bodySnippet,
        transport: "server-proxy",
      });
    }

    return res.json(parsed);
  } catch (error) {
    const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
    return res.status(error.statusCode || (isTimeout ? 504 : 502)).json({
      error: isTimeout
        ? `Remote Seat API request timed out after ${REMOTE_TIMEOUT_MS} ms.`
        : error?.cause?.message
          ? `${error.message} (${error.cause.message})`
          : error?.message || "Failed to reach remote Seat API.",
      outboundUrl: currentUrl.href,
      upstreamStatus: null,
      contentType: "",
      bodySnippet: "",
      transport: "server-proxy",
    });
  }
});

app.use("/assets/ort", express.static(ortDistDir, { setHeaders: setAssetHeaders }));
app.use("/noserver", express.static(noserverDir, { setHeaders: setAssetHeaders }));
app.use("/microbridge", express.static(microbridgeDir, { setHeaders: setAssetHeaders }));
app.get("/micro-bridge", (_req, res) => {
  res.redirect(302, "/microbridge/");
});
app.use(express.static(webDir, { setHeaders: setAssetHeaders }));

app.get("/", (_req, res) => {
  res.sendFile(path.join(webDir, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Bridge Room server listening on http://${HOST}:${PORT}`);
});
