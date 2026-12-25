import express from "express";
import crypto from "node:crypto";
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

// --- WebRTC Signaling & Room Presence (REST + SSE) ---
const RTC_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RTC_CODE_RE = /^[A-Z2-9]{6}$/;
const RTC_VALID_ROLES = new Set(["north", "east", "west", "watch"]);
const RTC_VALID_SIGNAL_TYPES = new Set(["offer", "answer", "ice"]);
const RTC_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const RTC_HOST_DISCONNECT_GRACE_MS = 60 * 1000;
const RTC_PEER_DISCONNECT_GRACE_MS = 15 * 1000;
const RTC_MAX_ROOMS = 100;
const RTC_MAX_PEERS_PER_ROOM = 8;
const RTC_MAX_QUEUE = 64;
const rtcRooms = new Map();

function rtcRandomCode() {
  const bytes = crypto.randomBytes(6);
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    code += RTC_CODE_ALPHABET[bytes[i] % RTC_CODE_ALPHABET.length];
  }
  return code;
}

function rtcRandomToken() {
  return crypto.randomBytes(18).toString("base64url");
}

function rtcTokenMatches(expected, provided) {
  if (typeof expected !== "string" || typeof provided !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function rtcSanitizeName(value, fallback = "Player") {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24);
  return cleaned || fallback;
}

function rtcNormalizeCode(value) {
  const code = String(value || "").trim().toUpperCase();
  return RTC_CODE_RE.test(code) ? code : null;
}

function rtcWriteSse(res, event, payload) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

function rtcDeliver(peer, event, payload) {
  if (!peer) return;
  if (peer.res && rtcWriteSse(peer.res, event, payload)) {
    return;
  }
  if (peer.queue.length >= RTC_MAX_QUEUE) {
    peer.queue.shift();
  }
  peer.queue.push({ event, payload });
}

function rtcPublicPeer(peer) {
  return {
    id: peer.id,
    name: peer.name,
    role: peer.role,
    isHost: Boolean(peer.isHost),
  };
}

function rtcOccupiedSeats(room) {
  const seats = { north: null, east: null, south: "Host", west: null };
  for (const peer of room.peers.values()) {
    if (peer.isHost) {
      seats.south = peer.name;
    } else if (peer.role === "north" || peer.role === "east" || peer.role === "west") {
      if (!seats[peer.role]) seats[peer.role] = peer.name;
    }
  }
  return seats;
}

function rtcCleanupExpiredRooms() {
  const now = Date.now();
  for (const [code, room] of rtcRooms.entries()) {
    if (now - room.updatedAt > RTC_ROOM_TTL_MS) {
      for (const peer of room.peers.values()) {
        if (peer.heartbeat) clearInterval(peer.heartbeat);
        if (peer.res && !peer.res.writableEnded) {
          try {
            peer.res.end();
          } catch {
            // ignore
          }
        }
      }
      rtcRooms.delete(code);
    }
  }
}

function rtcCloseRoom(code) {
  const room = rtcRooms.get(code);
  if (!room) return;
  for (const peer of room.peers.values()) {
    if (!peer.isHost) {
      rtcDeliver(peer, "room:closed", { code });
    }
    if (peer.heartbeat) clearInterval(peer.heartbeat);
    if (peer.res && !peer.res.writableEnded) {
      try {
        peer.res.end();
      } catch {
        // ignore
      }
    }
  }
  rtcRooms.delete(code);
}

function rtcRemovePeer(code, peerId) {
  const room = rtcRooms.get(code);
  if (!room) return;
  const peer = room.peers.get(peerId);
  if (!peer) return;
  if (peer.heartbeat) clearInterval(peer.heartbeat);
  if (peer.disconnectTimer) clearTimeout(peer.disconnectTimer);
  room.peers.delete(peerId);
  room.updatedAt = Date.now();
  if (peer.isHost) {
    rtcCloseRoom(code);
    return;
  }
  const host = room.peers.get(room.hostId);
  if (host) {
    rtcDeliver(host, "peer:left", { peerId: peer.id, name: peer.name, role: peer.role });
  }
}

const rtcSweepTimer = setInterval(rtcCleanupExpiredRooms, 10 * 60 * 1000);
if (typeof rtcSweepTimer.unref === "function") rtcSweepTimer.unref();

app.post("/api/rtc/rooms", (req, res) => {
  rtcCleanupExpiredRooms();
  if (rtcRooms.size >= RTC_MAX_ROOMS) {
    return res.status(503).json({ error: "Room limit reached. Try again shortly." });
  }
  let code = rtcRandomCode();
  for (let i = 0; i < 8 && rtcRooms.has(code); i += 1) {
    code = rtcRandomCode();
  }
  if (rtcRooms.has(code)) {
    return res.status(503).json({ error: "Could not allocate a unique room code." });
  }

  const hostId = `p_${crypto.randomBytes(6).toString("hex")}`;
  const hostToken = rtcRandomToken();
  const hostName = rtcSanitizeName(req.body?.name, "Host");
  const now = Date.now();
  const hostPeer = {
    id: hostId,
    token: hostToken,
    name: hostName,
    role: "south",
    isHost: true,
    res: null,
    heartbeat: null,
    queue: [],
  };
  const room = {
    code,
    hostId,
    createdAt: now,
    updatedAt: now,
    peers: new Map([[hostId, hostPeer]]),
  };
  rtcRooms.set(code, room);
  return res.status(201).json({
    code,
    peerId: hostId,
    hostId,
    token: hostToken,
    name: hostName,
    occupiedSeats: rtcOccupiedSeats(room),
  });
});

app.get("/api/rtc/rooms/:code", (req, res) => {
  const code = rtcNormalizeCode(req.params.code);
  if (!code) return res.status(400).json({ error: "Invalid room code." });
  const room = rtcRooms.get(code);
  if (!room) return res.status(404).json({ exists: false, error: "Room not found." });
  return res.json({
    exists: true,
    code: room.code,
    peerCount: room.peers.size,
    occupiedSeats: rtcOccupiedSeats(room),
  });
});

app.post("/api/rtc/rooms/:code/join", (req, res) => {
  const code = rtcNormalizeCode(req.params.code);
  if (!code) return res.status(400).json({ error: "Enter a 6-character room code." });
  const room = rtcRooms.get(code);
  if (!room) return res.status(404).json({ error: "Room not found or has closed." });
  if (room.peers.size >= RTC_MAX_PEERS_PER_ROOM) {
    return res.status(409).json({ error: "This room is full." });
  }

  const requestedRole = String(req.body?.role || "watch").trim().toLowerCase();
  const role = RTC_VALID_ROLES.has(requestedRole) ? requestedRole : "watch";
  const name = rtcSanitizeName(req.body?.name, "Guest");
  const peerId = `p_${crypto.randomBytes(6).toString("hex")}`;
  const token = rtcRandomToken();
  const peer = {
    id: peerId,
    token,
    name,
    role,
    isHost: false,
    res: null,
    heartbeat: null,
    queue: [],
  };

  room.peers.set(peerId, peer);
  room.updatedAt = Date.now();
  const host = room.peers.get(room.hostId);
  if (host) {
    rtcDeliver(host, "peer:joined", rtcPublicPeer(peer));
  }

  return res.status(201).json({
    code: room.code,
    peerId,
    hostId: room.hostId,
    token,
    name,
    role,
    occupiedSeats: rtcOccupiedSeats(room),
  });
});

app.get("/api/rtc/rooms/:code/events", (req, res) => {
  const code = rtcNormalizeCode(req.params.code);
  const peerId = String(req.query?.peerId || "").trim();
  const token = String(req.query?.token || "").trim();
  if (!code || !peerId || !token) {
    return res.status(400).json({ error: "Missing signaling credentials." });
  }
  const room = rtcRooms.get(code);
  if (!room) return res.status(404).json({ error: "Room not found." });
  const peer = room.peers.get(peerId);
  if (!peer || !rtcTokenMatches(peer.token, token)) {
    return res.status(403).json({ error: "Invalid signaling token." });
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  if (peer.heartbeat) clearInterval(peer.heartbeat);
  if (peer.disconnectTimer) {
    clearTimeout(peer.disconnectTimer);
    peer.disconnectTimer = null;
  }
  if (peer.res && peer.res !== res && !peer.res.writableEnded) {
    try {
      peer.res.end();
    } catch {
      // ignore
    }
  }
  peer.res = res;
  room.updatedAt = Date.now();

  rtcWriteSse(res, "connected", {
    code,
    peerId: peer.id,
    hostId: room.hostId,
  });
  while (peer.queue.length > 0) {
    const item = peer.queue.shift();
    rtcWriteSse(res, item.event, item.payload);
  }

  peer.heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try {
      res.write(": keepalive\n\n");
    } catch {
      // ignore
    }
  }, 20000);
  if (typeof peer.heartbeat.unref === "function") peer.heartbeat.unref();

  req.on("close", () => {
    // Only schedule removal if this stream is still the active stream for the peer
    if (peer.res === res) {
      peer.res = null;
      if (peer.heartbeat) {
        clearInterval(peer.heartbeat);
        peer.heartbeat = null;
      }
      const graceMs = peer.isHost ? RTC_HOST_DISCONNECT_GRACE_MS : RTC_PEER_DISCONNECT_GRACE_MS;
      peer.disconnectTimer = setTimeout(() => {
        if (!peer.res) {
          rtcRemovePeer(code, peerId);
        }
      }, graceMs);
      if (typeof peer.disconnectTimer.unref === "function") peer.disconnectTimer.unref();
    }
  });
});

app.post("/api/rtc/rooms/:code/signal", (req, res) => {
  const code = rtcNormalizeCode(req.params.code);
  if (!code) return res.status(400).json({ error: "Invalid room code." });
  const room = rtcRooms.get(code);
  if (!room) return res.status(404).json({ error: "Room not found." });

  const fromId = String(req.body?.from || "").trim();
  const toId = String(req.body?.to || "").trim();
  const token = String(req.body?.token || "").trim();
  const type = String(req.body?.type || "").trim().toLowerCase();
  const data = req.body?.data;

  if (!RTC_VALID_SIGNAL_TYPES.has(type)) {
    return res.status(400).json({ error: "Invalid signal type." });
  }
  if (!data || typeof data !== "object") {
    return res.status(400).json({ error: "Invalid signal payload." });
  }
  const fromPeer = room.peers.get(fromId);
  const toPeer = room.peers.get(toId);
  if (!fromPeer || !rtcTokenMatches(fromPeer.token, token)) {
    return res.status(403).json({ error: "Invalid sender credentials." });
  }
  if (!toPeer) {
    return res.status(404).json({ error: "Target peer not found." });
  }
  // Star topology: only host <-> peer signaling is allowed
  if (!fromPeer.isHost && !toPeer.isHost) {
    return res.status(403).json({ error: "Signals must route through the room host." });
  }

  room.updatedAt = Date.now();
  rtcDeliver(toPeer, "rtc:signal", {
    from: fromPeer.id,
    to: toPeer.id,
    type,
    data,
  });
  return res.json({ ok: true });
});

app.post("/api/rtc/rooms/:code/leave", (req, res) => {
  const code = rtcNormalizeCode(req.params.code);
  if (!code) return res.status(400).json({ error: "Invalid room code." });
  const room = rtcRooms.get(code);
  if (!room) return res.json({ ok: true });

  const peerId = String(req.body?.peerId || "").trim();
  const token = String(req.body?.token || "").trim();
  const peer = room.peers.get(peerId);
  if (!peer) return res.json({ ok: true });
  if (!rtcTokenMatches(peer.token, token)) {
    return res.status(403).json({ error: "Invalid peer credentials." });
  }
  rtcRemovePeer(code, peerId);
  return res.json({ ok: true });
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
