import {
  DENOMINATION_SHORT,
  SEAT_LETTERS,
  cardRank,
  cardSuit,
} from "./game.js";

const SUIT_ORDER_DESC = [3, 2, 1, 0]; // S, H, D, C
const SEAT_SUIT_LETTERS = ["C", "D", "H", "S"];
const SUIT_LETTER_TO_INDEX = { C: 0, D: 1, H: 2, S: 3 };
const RANK_TO_CHAR = {
  14: "A",
  13: "K",
  12: "Q",
  11: "J",
  10: "T",
  9: "9",
  8: "8",
  7: "7",
  6: "6",
  5: "5",
  4: "4",
  3: "3",
  2: "2",
};
const CHAR_TO_RANK = {
  A: 14,
  K: 13,
  Q: 12,
  J: 11,
  T: 10,
  "9": 9,
  "8": 8,
  "7": 7,
  "6": 6,
  "5": 5,
  "4": 4,
  "3": 3,
  "2": 2,
};
const DENOM_TO_SEAT_CHAR = ["C", "D", "H", "S", "N"];
const SEAT_CHAR_TO_DENOM = { C: 0, D: 1, H: 2, S: 3, N: 4, NT: 4 };

export const DEFAULT_SEAT_API_URL = "https://brillservice.aalborgdata.dk";
const REQUEST_TIMEOUT_MS = 45000;

function elapsedSince(started) {
  return Math.max(1, Math.round(performance.now() - started));
}

export function formatSeatHand(cards) {
  if (!Array.isArray(cards)) return "...";
  return SUIT_ORDER_DESC.map((suit) =>
    cards
      .filter((card) => cardSuit(card) === suit)
      .sort((a, b) => cardRank(b) - cardRank(a))
      .map((card) => RANK_TO_CHAR[cardRank(card)] || "")
      .join(""),
  ).join(".");
}

export function formatSeatCard(cardId) {
  const suit = SEAT_SUIT_LETTERS[cardSuit(cardId)];
  const rank = RANK_TO_CHAR[cardRank(cardId)];
  if (!suit || !rank) throw new Error(`Invalid card id: ${cardId}`);
  return `${suit}${rank}`;
}

export function parseSeatCard(token) {
  if (typeof token !== "string") return null;
  const cleaned = token.trim().toUpperCase();
  const match = cleaned.match(/^([SHDC])([AKQJT2-9]|10)$/);
  if (!match) return null;
  const suit = SUIT_LETTER_TO_INDEX[match[1]];
  const rank = match[2] === "10" ? 10 : CHAR_TO_RANK[match[2]];
  if (suit == null || rank == null) return null;
  return suit * 13 + (rank - 2);
}

export function formatSeatBidToken(call) {
  if (!call) return null;
  if (call.type === "pass") return "--";
  if (call.type === "double") return "Db";
  if (call.type === "redouble") return "Rd";
  if (call.type === "bid") {
    if (Number.isInteger(call.level) && Number.isInteger(call.denomination)) {
      return `${call.level}${DENOM_TO_SEAT_CHAR[call.denomination]}`;
    }
    if (typeof call.text === "string") {
      const m = call.text.trim().toUpperCase().match(/^([1-7])(C|D|H|S|NT|N)$/);
      if (m) return `${m[1]}${m[2] === "NT" ? "N" : m[2]}`;
    }
  }
  return null;
}

export function formatSeatAuction(auctionLog = []) {
  const tokens = [];
  for (const entry of auctionLog) {
    if (!["bid", "pass", "double", "redouble"].includes(entry?.type)) continue;
    const token = formatSeatBidToken(entry);
    if (token) tokens.push(token);
  }
  return tokens.join("");
}

export function formatSeatMeanings(auctionLog = [], askingSeat, manualAlerts = false) {
  const calls = auctionLog.filter((entry) =>
    ["bid", "pass", "double", "redouble"].includes(entry?.type),
  );
  if (!calls.length) return null;
  let hasAnyText = false;
  const meanings = calls.map((entry) => {
    const isOpponent = typeof entry.seat === "number" && entry.seat % 2 !== askingSeat % 2;
    if (!isOpponent) return "";
    const text = typeof entry.explanation === "string" ? entry.explanation.trim() : "";
    const alerted = Boolean(entry.alert);
    if (!text && !alerted) return "";
    hasAnyText = true;
    if (alerted && !manualAlerts) {
      return text ? `* ${text}` : "*";
    }
    return text;
  });
  return hasAnyText ? JSON.stringify(meanings) : null;
}

export function parseSeatBid(rawBid) {
  if (typeof rawBid !== "string") return null;
  const cleaned = rawBid.trim().toUpperCase();
  if (cleaned === "--" || cleaned === "P" || cleaned === "PASS") {
    return { type: "pass" };
  }
  if (cleaned === "DB" || cleaned === "X" || cleaned === "DOUBLE") {
    return { type: "double" };
  }
  if (cleaned === "RD" || cleaned === "XX" || cleaned === "REDOUBLE") {
    return { type: "redouble" };
  }
  const match = cleaned.match(/^([1-7])(C|D|H|S|NT|N)$/);
  if (!match) return null;
  const level = Number(match[1]);
  const denomination = SEAT_CHAR_TO_DENOM[match[2]];
  if (!Number.isInteger(level) || denomination == null) return null;
  return {
    type: "bid",
    level,
    denomination,
    label: `${level}${DENOMINATION_SHORT[denomination]}`,
  };
}

export function formatSeatPlayed(trickHistory = [], currentTrick = []) {
  const tokens = [];
  for (const trick of trickHistory) {
    for (const play of trick.cards || []) {
      tokens.push(formatSeatCard(play.card));
    }
  }
  for (const play of currentTrick) {
    tokens.push(formatSeatCard(play.card));
  }
  return tokens.join("");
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

export function validateSeatApiBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { ok: false, error: "Enter a remote Seat Robot API URL." };
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a valid URL (for example https://example.com/seat-api)." };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocalhost = host === "localhost" || host === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocalhost)) {
    return { ok: false, error: "Remote Seat API URL must use https:// (or http://localhost for local testing)." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Do not include credentials in the URL." };
  }
  if (/\.html?$/i.test(parsed.pathname)) {
    return {
      ok: false,
      error: "That looks like a documentation page (.html). Enter the Seat Robot API server base URL that serves /bid, /lead, and /play.",
    };
  }
  const normalizedPath = parsed.pathname
    .replace(/\/(bid|lead|play)\/?$/i, "")
    .replace(/\/+$/, "");
  const normalized = parsed.origin + normalizedPath + parsed.search;
  return { ok: true, url: normalized, parsed: new URL(normalized) };
}

function makeRemoteError(message, debug = {}) {
  const err = new Error(message);
  err.debug = debug;
  return err;
}

function normalizeRemoteCandidates(rawCandidates, phase) {
  if (!Array.isArray(rawCandidates)) return [];
  const out = [];
  for (const item of rawCandidates.slice(0, 5)) {
    if (!item || typeof item !== "object") continue;
    const score = Number(item.score ?? item.prob ?? item.value ?? item.instascore ?? NaN);
    if (phase === "bid") {
      const action = parseSeatBid(item.bid ?? item.call);
      if (!action) continue;
      out.push({
        label: action.type === "bid" ? `${action.level}${DENOMINATION_SHORT[action.denomination]}` : action.type,
        action,
        score: Number.isFinite(score) ? score : undefined,
      });
    } else {
      const card = parseSeatCard(item.card ?? item.play);
      if (card == null) continue;
      out.push({
        card,
        score: Number.isFinite(score) ? score : undefined,
      });
    }
  }
  return out;
}

export class RemoteSeatBot {
  constructor({ onStatus, onDecision } = {}) {
    this.onStatus = onStatus;
    this.onDecision = onDecision;
    this.mode = "local"; // "local" | "remote"
    this.baseUrl = DEFAULT_SEAT_API_URL;
    this.matchtype = "IMP";
    this.ourSystem = "";
    this.theirSystem = "";
    this.ourCarding = "";
    this.theirCarding = "";
    this.status = "idle"; // "idle" | "checking" | "ready" | "error"
    this.error = null;
    this.capabilities = null;
    this.unavailableSystems = new Set();
    this.lastTransport = "direct-browser";
    this.serverConfig = {
      proxyAvailable: false,
      defaultUrl: DEFAULT_SEAT_API_URL,
      hasServerToken: false,
      allowedHosts: [],
    };
    this.abortController = null;
  }

  setStatus(status, error = null) {
    this.status = status;
    this.error = error;
    this.onStatus?.(status, {
      error,
      capabilities: this.capabilities,
      mode: this.mode,
      baseUrl: this.baseUrl,
    });
  }

  emitDecision(decision) {
    try {
      this.onDecision?.(decision);
    } catch (error) {
      console.warn("Remote bot decision log callback failed.", error);
    }
  }

  get isActive() {
    return this.mode === "remote" && Boolean(this.baseUrl.trim());
  }

  get engineLabel() {
    const cap = this.capabilities;
    if (cap?.engine) {
      return cap.version ? `${cap.engine} ${cap.version}` : cap.engine;
    }
    if (cap?.default_model) return String(cap.default_model);
    if (this.baseUrl) {
      try {
        return new URL(this.baseUrl).hostname;
      } catch {
        return "Remote Seat API";
      }
    }
    return "Remote Seat API";
  }

  async loadServerConfig() {
    try {
      const response = await fetch("/api/remote-bot/config", { cache: "no-store" });
      if (!response.ok) return this.serverConfig;
      const data = await response.json();
      this.serverConfig = {
        proxyAvailable: true,
        defaultUrl: typeof data.defaultUrl === "string" ? data.defaultUrl : "",
        hasServerToken: Boolean(data.hasServerToken),
        allowedHosts: Array.isArray(data.allowedHosts) ? data.allowedHosts : [],
      };
      if (!this.baseUrl && this.serverConfig.defaultUrl) {
        this.baseUrl = this.serverConfig.defaultUrl;
      }
    } catch {
      // Static / browser-only mode: talk directly to remote Seat API without server relay.
      this.serverConfig.proxyAvailable = false;
    }
    return this.serverConfig;
  }

  configure(options = {}) {
    if (options.mode === "local" || options.mode === "remote") {
      this.mode = options.mode;
    }
    if (typeof options.baseUrl === "string") {
      const nextUrl = options.baseUrl.trim();
      if (nextUrl !== this.baseUrl) {
        this.baseUrl = nextUrl;
        this.capabilities = null;
        this.unavailableSystems.clear();
        if (this.status === "ready" || this.status === "error") {
          this.status = "idle";
          this.error = null;
        }
      }
    }
    if (options.matchtype === "IMP" || options.matchtype === "MP") {
      this.matchtype = options.matchtype;
    }
    if (typeof options.ourSystem === "string") this.ourSystem = options.ourSystem;
    if (typeof options.theirSystem === "string") this.theirSystem = options.theirSystem;
    if (typeof options.ourCarding === "string") this.ourCarding = options.ourCarding;
    if (typeof options.theirCarding === "string") this.theirCarding = options.theirCarding;
    this.setStatus(this.mode === "local" ? "idle" : this.status, this.mode === "local" ? null : this.error);
  }

  cancel() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  canUseProxy(parsedUrl) {
    if (!this.serverConfig.proxyAvailable || parsedUrl.protocol !== "https:") return false;
    const host = parsedUrl.hostname.toLowerCase();
    return this.serverConfig.allowedHosts.some((pattern) => hostnameMatchesPattern(host, pattern));
  }

  requiresServerTokenProxy(parsedUrl) {
    if (!this.serverConfig.hasServerToken || !this.serverConfig.defaultUrl) return false;
    if (!this.canUseProxy(parsedUrl)) return false;
    try {
      const defaultParsed = new URL(this.serverConfig.defaultUrl);
      const defaultBase = defaultParsed.pathname.replace(/\/+$/, "");
      const targetBase = parsedUrl.pathname.replace(/\/+$/, "");
      return defaultParsed.origin.toLowerCase() === parsedUrl.origin.toLowerCase() && defaultBase === targetBase;
    } catch {
      return false;
    }
  }

  shouldUseProxy(parsedUrl) {
    return this.requiresServerTokenProxy(parsedUrl);
  }

  async requestEndpoint(action, params = {}, { signal, forceProxy = false } = {}) {
    const started = performance.now();
    const check = validateSeatApiBaseUrl(this.baseUrl);
    if (!check.ok) {
      throw makeRemoteError(check.error, {
        action,
        method: "GET",
        requestUrl: this.baseUrl || "(empty)",
        transport: "validation",
        httpStatus: null,
        contentType: "",
        responseBody: "",
        durationMs: elapsedSince(started),
      });
    }

    const useProxy = forceProxy ? this.canUseProxy(check.parsed) : this.shouldUseProxy(check.parsed);
    const transport = useProxy ? "server-proxy" : "direct-browser";
    const basePath = check.parsed.pathname.replace(/\/+$/, "");
    const suffix = action === "probe" ? "/" : `/${action}`;
    const directUrl = new URL(check.parsed.origin + basePath + suffix);
    for (const [key, value] of check.parsed.searchParams.entries()) {
      directUrl.searchParams.set(key, value);
    }
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        directUrl.searchParams.set(key, String(value));
      }
    }

    let fetchUrl = directUrl.href;
    let proxyPath = null;
    if (useProxy) {
      const proxyUrl = new URL(`/api/remote-bot/${action}`, window.location.origin);
      proxyUrl.searchParams.set("target", check.url);
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) {
          proxyUrl.searchParams.set(key, String(value));
        }
      }
      fetchUrl = proxyUrl.href;
      proxyPath = proxyUrl.pathname + proxyUrl.search;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const response = await fetch(fetchUrl, {
        method: "GET",
        headers: { Accept: "application/json, text/plain;q=0.8" },
        signal: controller.signal,
      });

      const contentType = response.headers.get("content-type") || "";
      const rawText = await response.text();
      const bodySnippet = rawText.trim().slice(0, 400);
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = null;
      }

      if (!response.ok) {
        const errorCode = data && typeof data.error === "string" ? data.error : "";
        const errorMsg = data && typeof data.message === "string" ? data.message.trim() : "";
        const detail = errorCode
          ? (errorMsg ? `${errorCode} — ${errorMsg}` : errorCode)
          : `HTTP ${response.status} ${response.statusText || ""}`.trim();
        throw makeRemoteError(`Seat API ${action} failed: ${detail}`, {
          action,
          method: "GET",
          requestUrl: data?.outboundUrl || directUrl.href,
          proxyPath,
          transport: data?.transport || transport,
          httpStatus: data?.upstreamStatus ?? response.status,
          errorCode,
          errorMessage: errorMsg,
          contentType: data?.contentType || contentType,
          responseBody: data?.bodySnippet ?? bodySnippet,
          durationMs: elapsedSince(started),
        });
      }

      if (action === "probe") {
        this.lastTransport = transport;
        if (useProxy && data && typeof data === "object" && "capabilities" in data) {
          return {
            capabilities: data.capabilities || {},
            isJson: Boolean(data.isJson),
            contentType: data.contentType || contentType,
            requestUrl: data.outboundUrl || directUrl.href,
            bodySnippet: data.bodySnippet || "",
            httpStatus: data.status || response.status,
            transport,
            durationMs: elapsedSince(started),
          };
        }
        return {
          capabilities: data && typeof data === "object" ? data : {},
          isJson: Boolean(data && typeof data === "object"),
          contentType,
          requestUrl: directUrl.href,
          bodySnippet: data ? "" : bodySnippet,
          httpStatus: response.status,
          transport,
          durationMs: elapsedSince(started),
        };
      }

      if (!data || typeof data !== "object") {
        throw makeRemoteError(
          `Seat API /${action} returned non-JSON response (${contentType || "unknown content-type"}).`,
          {
            action,
            method: "GET",
            requestUrl: directUrl.href,
            proxyPath,
            transport,
            httpStatus: response.status,
            contentType,
            responseBody: bodySnippet,
            durationMs: elapsedSince(started),
          },
        );
      }

      this.lastTransport = transport;
      return {
        data,
        debug: {
          action,
          method: "GET",
          requestUrl: directUrl.href,
          proxyPath,
          transport,
          httpStatus: response.status,
          contentType,
          durationMs: elapsedSince(started),
        },
      };
    } catch (error) {
      if (error?.debug) throw error;
      if (!useProxy && !forceProxy && error instanceof TypeError && this.canUseProxy(check.parsed)) {
        return this.requestEndpoint(action, params, { signal, forceProxy: true });
      }
      if (error?.name === "AbortError") {
        throw makeRemoteError(
          signal?.aborted
            ? "Remote Seat API request cancelled."
            : `Remote Seat API request timed out after ${REQUEST_TIMEOUT_MS} ms.`,
          {
            action,
            method: "GET",
            requestUrl: directUrl.href,
            proxyPath,
            transport,
            httpStatus: null,
            contentType: "",
            responseBody: "",
            durationMs: elapsedSince(started),
          },
        );
      }
      const corsHint = !useProxy && error instanceof TypeError
        ? `Direct browser fetch failed (${error.message}). Likely CORS (server must send Access-Control-Allow-Origin: *), TLS/HTTPS error, or unreachable host. To proxy through this server, add "${check.parsed.hostname}" to REMOTE_SEAT_API_ALLOWED_HOSTS.`
        : error?.message || "Network error contacting remote Seat API.";
      throw makeRemoteError(corsHint, {
        action,
        method: "GET",
        requestUrl: directUrl.href,
        proxyPath,
        transport,
        httpStatus: null,
        contentType: "",
        responseBody: "",
        durationMs: elapsedSince(started),
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  async probe() {
    const check = validateSeatApiBaseUrl(this.baseUrl);
    if (!check.ok) {
      const err = makeRemoteError(check.error, {
        action: "probe",
        method: "GET",
        requestUrl: this.baseUrl || "(empty)",
        transport: "validation",
        httpStatus: null,
        contentType: "",
        responseBody: "",
        durationMs: 1,
      });
      this.setStatus("error", err);
      throw err;
    }
    this.setStatus("checking", null);
    try {
      const probed = await this.requestEndpoint("probe");
      if (!probed.isJson && /text\/html/i.test(probed.contentType)) {
        const htmlErr = makeRemoteError(
          `GET / returned HTML (${probed.contentType}) instead of a Seat Robot API response. This URL appears to be a webpage rather than a Seat API server.`,
          {
            action: "probe",
            method: "GET",
            requestUrl: probed.requestUrl,
            transport: probed.transport,
            httpStatus: probed.httpStatus,
            contentType: probed.contentType,
            responseBody: probed.bodySnippet,
            durationMs: probed.durationMs,
          },
        );
        this.setStatus("error", htmlErr);
        throw htmlErr;
      }

      this.capabilities = probed.capabilities || {};
      this.unavailableSystems.clear();
      const defaults = this.capabilities.defaults || {};
      if (!this.ourSystem && defaults.ourSystem) this.ourSystem = String(defaults.ourSystem);
      if (!this.ourCarding && defaults.ourCarding) this.ourCarding = String(defaults.ourCarding);
      this.setStatus("ready", null);
      return this.capabilities;
    } catch (error) {
      this.setStatus("error", error);
      throw error;
    }
  }

  optionalSystemParams() {
    const params = {};
    const cap = this.capabilities;
    if (!cap) return params;
    if (
      this.ourSystem &&
      !this.unavailableSystems.has(`our:${this.ourSystem}`) &&
      Array.isArray(cap.playsSystems) &&
      cap.playsSystems.includes(this.ourSystem)
    ) {
      params.ourSystem = this.ourSystem;
    }
    if (
      this.theirSystem &&
      !this.unavailableSystems.has(`their:${this.theirSystem}`) &&
      Array.isArray(cap.readsSystems) &&
      cap.readsSystems.includes(this.theirSystem)
    ) {
      params.theirSystem = this.theirSystem;
    }
    if (Array.isArray(cap.cardings) && cap.cardings.includes(this.ourCarding)) {
      params.ourCarding = this.ourCarding;
    }
    if (Array.isArray(cap.cardings) && cap.cardings.includes(this.theirCarding)) {
      params.theirCarding = this.theirCarding;
    }
    return params;
  }

  async requestActionWithSystemFallback(action, params, { signal } = {}) {
    try {
      return await this.requestEndpoint(action, params, { signal });
    } catch (error) {
      const code = String(error?.debug?.errorCode || "").toLowerCase();
      const msg = String(error?.message || "").toLowerCase();
      const isSystemUnavailable = code === "system-unavailable" || msg.includes("system-unavailable");
      const isTheirSystemRejected = msg.includes("theirsystem") && msg.includes("not one this server reads");

      if ((isSystemUnavailable || isTheirSystemRejected) && params.theirSystem) {
        this.unavailableSystems.add(`their:${params.theirSystem}`);
        this.theirSystem = "";
        const retryParams = { ...params };
        delete retryParams.theirSystem;
        return this.requestActionWithSystemFallback(action, retryParams, { signal });
      }

      if (isSystemUnavailable && params.ourSystem) {
        this.unavailableSystems.add(`our:${params.ourSystem}`);
        this.ourSystem = "";
        const retryParams = { ...params };
        delete retryParams.ourSystem;
        return this.requestActionWithSystemFallback(action, retryParams, { signal });
      }

      throw error;
    }
  }

  async bid(context) {
    const started = performance.now();
    this.cancel();
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const originalHand = context.initialHands?.[context.seat] ?? context.cards;
    const params = {
      hand: formatSeatHand(originalHand),
      seat: SEAT_LETTERS[context.seat],
      dealer: SEAT_LETTERS[context.dealer],
      ctx: formatSeatAuction(context.auctionLog),
      vul: context.vulnerability || "None",
      matchtype: this.matchtype,
      board: String(context.dealNumber ?? 1),
      ...this.optionalSystemParams(),
    };

    const meanings = formatSeatMeanings(
      context.auctionLog,
      context.seat,
      Boolean(this.capabilities?.manualAlerts),
    );
    if (meanings) params.meanings = meanings;

    const { data, debug } = await this.requestActionWithSystemFallback("bid", params, { signal });
    if (this.status !== "ready") this.setStatus("ready", null);

    const action = parseSeatBid(data.bid);
    if (!action) {
      throw makeRemoteError(
        `Remote Seat API /bid returned unparseable bid "${String(data.bid ?? "")}".`,
        {
          ...debug,
          responseBody: JSON.stringify(data).slice(0, 400),
        },
      );
    }

    const explanation = typeof data.explanation === "string" ? data.explanation.trim() : "";
    const means = typeof data.means === "string" ? data.means.trim() : "";
    const requires = typeof data.requires === "string" ? data.requires.trim() : "";
    const alert = Boolean(data.alert);
    const model = typeof data.model === "string" && data.model.trim() ? data.model.trim() : this.engineLabel;

    let parsedMeaning = null;
    if (!requires && alert && (explanation || means) && typeof fetch === "function" && typeof window !== "undefined") {
      try {
        const callLabel = action.type === "bid"
          ? `${action.level}${["C", "D", "H", "S", "NT"][action.denomination]}`
          : action.type === "double" ? "X" : action.type === "redouble" ? "XX" : "PASS";
        const resp = await fetch("/api/decision-advisor/parse-explanation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            call: callLabel,
            alert,
            explanation: means || explanation,
          }),
          signal: AbortSignal.timeout(1500),
        });
        if (resp.ok) {
          const parsed = await resp.json();
          if (parsed?.parsedMeaning) parsedMeaning = parsed.parsedMeaning;
        }
      } catch {
        // Best-effort enrichment; never block bridge play if offline or unconfigured
      }
    }

    const enrichedAction = {
      ...action,
      ...(explanation ? { explanation } : {}),
      ...(requires ? { requires } : {}),
      ...(parsedMeaning ? { parsedMeaning } : {}),
      ...(alert ? { alert } : {}),
    };

    const decision = {
      phase: "bid",
      stage: "auction",
      seat: context.seat,
      engine: "Remote API",
      model,
      selected: enrichedAction,
      candidates: normalizeRemoteCandidates(data.candidates, "bid"),
      legalCount: context.legalBidIds?.length ?? 36,
      durationMs: elapsedSince(started),
      explanation,
      alert,
      debug,
    };

    return { action: enrichedAction, decision };
  }

  async play(context) {
    const started = performance.now();
    this.cancel();
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const isOpeningLead =
      (context.trickHistory?.length ?? 0) === 0 && (context.trick?.length ?? 0) === 0;
    const dealer = SEAT_LETTERS[context.dealer];
    const ctx = formatSeatAuction(context.auctionLog);
    const vul = context.vulnerability || "None";
    const board = String(context.dealNumber ?? 1);
    const sysParams = this.optionalSystemParams();

    let actionName;
    let params;
    let askingSeat;

    if (isOpeningLead) {
      actionName = "lead";
      askingSeat = context.seat;
      const leaderOriginal = context.initialHands?.[context.seat] ?? context.cards;
      params = {
        hand: formatSeatHand(leaderOriginal),
        seat: SEAT_LETTERS[context.seat],
        dealer,
        ctx,
        vul,
        matchtype: this.matchtype,
        board,
        ...sysParams,
      };
    } else {
      actionName = "play";
      // Seat Robot API dummy convention:
      // When dummy owes a card, ask as declarer with hand=declarer's original 13 cards and dummy=dummy's original 13 cards.
      const isDummyTurn = context.seat === context.dummy;
      askingSeat = isDummyTurn ? context.declarer : context.seat;
      const handOriginal = context.initialHands?.[askingSeat] ?? context.cards;
      const dummyOriginal = context.initialHands?.[context.dummy] ?? [];
      params = {
        hand: formatSeatHand(handOriginal),
        dummy: formatSeatHand(dummyOriginal),
        played: formatSeatPlayed(context.trickHistory, context.trick),
        seat: SEAT_LETTERS[askingSeat],
        dealer,
        ctx,
        vul,
        matchtype: this.matchtype,
        board,
        ...sysParams,
      };
    }

    const meanings = formatSeatMeanings(
      context.auctionLog,
      askingSeat,
      Boolean(this.capabilities?.manualAlerts),
    );
    if (meanings) params.meanings = meanings;

    const { data, debug } = await this.requestActionWithSystemFallback(actionName, params, { signal });
    if (this.status !== "ready") this.setStatus("ready", null);

    const card = parseSeatCard(data.card);
    if (card == null) {
      throw makeRemoteError(
        `Remote Seat API /${actionName} returned unparseable card "${String(data.card ?? "")}".`,
        {
          ...debug,
          responseBody: JSON.stringify(data).slice(0, 400),
        },
      );
    }

    const model = typeof data.model === "string" && data.model.trim() ? data.model.trim() : this.engineLabel;
    const decision = {
      phase: "play",
      stage: isOpeningLead ? "opening-lead" : "card-play",
      seat: context.seat,
      engine: "Remote API",
      model,
      selected: card,
      candidates: normalizeRemoteCandidates(data.candidates, "play"),
      legalCount: context.legalCards?.length ?? context.cards.length,
      durationMs: elapsedSince(started),
      debug,
    };

    return { card, decision };
  }

  async notifyBoardOver({ seat, dealer, auctionLog, initialHands, dummy, trickHistory, trick, dealNumber, passedOut }) {
    if (!this.isActive) return;
    try {
      const params = {
        hand: formatSeatHand(initialHands?.[seat] ?? []),
        seat: SEAT_LETTERS[seat],
        dealer: SEAT_LETTERS[dealer],
        ctx: formatSeatAuction(auctionLog),
        vul: "None",
        played: passedOut ? "" : formatSeatPlayed(trickHistory, trick),
        board: String(dealNumber ?? 1),
        matchtype: this.matchtype,
      };
      if (!passedOut && dummy != null && initialHands?.[dummy]) {
        params.dummy = formatSeatHand(initialHands[dummy]);
      }
      await this.requestEndpoint("play", params);
    } catch {
      // Board-over notification is best effort per Seat Robot API §4
    }
  }
}
