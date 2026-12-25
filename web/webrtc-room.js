import { EAST, NORTH, SOUTH, WEST } from "./game.js";

const ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];

export const ROLE_TO_SEAT = Object.freeze({
  north: NORTH,
  east: EAST,
  south: SOUTH,
  west: WEST,
  watch: null,
});

export const SEAT_TO_ROLE = Object.freeze({
  [NORTH]: "north",
  [EAST]: "east",
  [SOUTH]: "south",
  [WEST]: "west",
});

export function normalizeRole(role) {
  const key = String(role || "watch").trim().toLowerCase();
  if (key === "north" || key === "east" || key === "west" || key === "watch") return key;
  return "watch";
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    throw new Error(body?.error || `Request failed (${res.status})`);
  }
  return body;
}

/**
 * Host-authoritative WebRTC star-topology room manager.
 * Signaling runs via Express REST + SSE (/api/rtc/*);
 * gameplay traffic runs directly over ordered RTCDataChannel("bridge").
 */
export class BridgeRtcRoom {
  constructor({
    onStatus = () => {},
    onRoster = () => {},
    onState = () => {},
    onPeerAction = () => {},
    onPeerSeatChange = () => {},
    onGetSnapshot = () => null,
    onError = () => {},
  } = {}) {
    this.onStatus = onStatus;
    this.onRoster = onRoster;
    this.onState = onState;
    this.onPeerAction = onPeerAction;
    this.onPeerSeatChange = onPeerSeatChange;
    this.onGetSnapshot = onGetSnapshot;
    this.onError = onError;

    this.mode = "idle"; // "idle" | "host" | "join"
    this.status = "disconnected"; // "disconnected" | "connecting" | "connected" | "error"
    this.statusText = "";
    this.code = null;
    this.peerId = null;
    this.hostId = null;
    this.token = null;
    this.name = "";
    this.role = "watch"; // joiner role: "north" | "east" | "west" | "watch"
    this.mySeat = null; // host: SOUTH, joiner: 0/1/3 or null
    this.openTableForWatchers = true;

    this.eventSource = null;
    this.peers = new Map(); // host only: peerId -> { id, name, role, pc, dc, connected, iceQueue }
    this.hostPc = null; // joiner only
    this.hostDc = null; // joiner only
    this.hostIceQueue = [];
    this.seatClaims = { [NORTH]: null, [EAST]: null, [SOUTH]: null, [WEST]: null };
    this.roster = [];
    this.seq = 0;
    this.lastAppliedSeq = -1;
    this.closedIntentionally = false;
  }

  get isActive() {
    return this.mode === "host" || this.mode === "join";
  }

  get isHost() {
    return this.mode === "host";
  }

  get isJoiner() {
    return this.mode === "join";
  }

  get isConnected() {
    if (this.mode === "host") return this.status === "connected";
    if (this.mode === "join") return this.hostDc?.readyState === "open";
    return false;
  }

  setStatus(status, text = "") {
    this.status = status;
    this.statusText = text;
    this.onStatus({
      mode: this.mode,
      status: this.status,
      text: this.statusText,
      code: this.code,
      role: this.role,
      mySeat: this.mySeat,
    });
  }

  async lookupRoom(code) {
    const clean = String(code || "").trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(clean)) {
      throw new Error("Room code must be 6 letters or numbers.");
    }
    return fetchJson(`/api/rtc/rooms/${encodeURIComponent(clean)}`);
  }

  async hostRoom({ name = "Host", openTableForWatchers = true } = {}) {
    await this.leave();
    this.closedIntentionally = false;
    this.mode = "host";
    this.name = String(name || "Host").trim().slice(0, 24) || "Host";
    this.role = "south";
    this.mySeat = SOUTH;
    this.openTableForWatchers = Boolean(openTableForWatchers);
    this.seq = 0;
    this.seatClaims = { [NORTH]: null, [EAST]: null, [SOUTH]: "HOST", [WEST]: null };
    this.setStatus("connecting", "Creating room…");

    try {
      const data = await fetchJson("/api/rtc/rooms", {
        method: "POST",
        body: JSON.stringify({ name: this.name }),
      });
      this.code = data.code;
      this.peerId = data.peerId;
      this.hostId = data.hostId;
      this.token = data.token;
      this.openEventStream();
      this.emitRoster();
      this.setStatus("connected", `Hosting room ${this.code}`);
      return { code: this.code };
    } catch (error) {
      this.resetLocalState();
      this.setStatus("error", error?.message || "Could not create room.");
      this.onError(error);
      throw error;
    }
  }

  async joinRoom({ code, name = "Guest", preferredRole = "watch" } = {}) {
    const cleanCode = String(code || "").trim().toUpperCase();
    if (!/^[A-Z2-9]{6}$/.test(cleanCode)) {
      const err = new Error("Enter a valid 6-character room code.");
      this.setStatus("error", err.message);
      throw err;
    }

    await this.leave();
    this.closedIntentionally = false;
    this.mode = "join";
    this.name = String(name || "Guest").trim().slice(0, 24) || "Guest";
    this.role = normalizeRole(preferredRole);
    this.mySeat = ROLE_TO_SEAT[this.role];
    this.lastAppliedSeq = -1;
    this.setStatus("connecting", `Joining ${cleanCode}…`);

    try {
      const data = await fetchJson(`/api/rtc/rooms/${encodeURIComponent(cleanCode)}/join`, {
        method: "POST",
        body: JSON.stringify({ name: this.name, role: this.role }),
      });
      this.code = data.code;
      this.peerId = data.peerId;
      this.hostId = data.hostId;
      this.token = data.token;
      this.role = normalizeRole(data.role);
      this.mySeat = ROLE_TO_SEAT[this.role];
      this.openEventStream();
      this.setStatus("connecting", "Connecting WebRTC data channel…");
      return { code: this.code, role: this.role };
    } catch (error) {
      this.resetLocalState();
      this.setStatus("error", error?.message || "Could not join room.");
      this.onError(error);
      throw error;
    }
  }

  openEventStream() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    const qs = new URLSearchParams({ peerId: this.peerId, token: this.token });
    const es = new EventSource(`/api/rtc/rooms/${encodeURIComponent(this.code)}/events?${qs.toString()}`);
    this.eventSource = es;

    es.addEventListener("peer:joined", (event) => {
      if (this.mode !== "host") return;
      const peer = safeJsonParse(event.data);
      if (!peer || peer.id === this.peerId) return;
      this.handleHostPeerJoined(peer).catch((err) => this.onError(err));
    });

    es.addEventListener("peer:left", (event) => {
      if (this.mode !== "host") return;
      const info = safeJsonParse(event.data);
      if (!info?.peerId) return;
      this.handleHostPeerLeft(info.peerId);
    });

    es.addEventListener("rtc:signal", (event) => {
      const msg = safeJsonParse(event.data);
      if (!msg) return;
      this.handleSignal(msg).catch((err) => this.onError(err));
    });

    es.addEventListener("room:closed", () => {
      if (this.mode !== "join" || this.closedIntentionally) return;
      this.resetLocalState();
      this.setStatus("disconnected", "Host closed the room.");
      this.emitRoster();
    });

    es.onerror = () => {
      if (this.closedIntentionally) return;
      if (es.readyState === EventSource.CLOSED && this.isActive && !this.isConnected) {
        this.setStatus("error", "Signaling connection lost.");
      }
    };
  }

  async sendSignal(to, type, data) {
    if (!this.code || !this.peerId || !this.token) return;
    await fetchJson(`/api/rtc/rooms/${encodeURIComponent(this.code)}/signal`, {
      method: "POST",
      body: JSON.stringify({
        from: this.peerId,
        to,
        token: this.token,
        type,
        data,
      }),
    });
  }

  async handleHostPeerJoined(info) {
    if (this.peers.has(info.id)) {
      this.handleHostPeerLeft(info.id);
    }
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const dc = pc.createDataChannel("bridge", { ordered: true });
    const peer = {
      id: info.id,
      name: info.name || "Guest",
      role: "watch",
      preferredRole: normalizeRole(info.role),
      pc,
      dc,
      connected: false,
      iceQueue: [],
    };
    this.peers.set(peer.id, peer);

    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.peers.has(peer.id)) return;
      this.sendSignal(peer.id, "ice", event.candidate.toJSON()).catch(() => {});
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        this.handleHostPeerLeft(peer.id);
      }
    };

    dc.onopen = () => {
      peer.connected = true;
      const assigned = this.assignSeatForPeer(peer, peer.preferredRole);
      this.emitRoster();
      this.broadcastRoster();
      this.sendToPeer(peer, {
        type: "role:assigned",
        role: assigned.role,
        mySeat: assigned.seat,
        reason: assigned.reason || "",
      });
      this.syncPeer(peer);
      this.onPeerSeatChange({ peerId: peer.id, role: assigned.role, seat: assigned.seat, reason: "joined" });
    };

    dc.onmessage = (event) => {
      const msg = safeJsonParse(event.data);
      if (!msg || typeof msg !== "object") return;
      this.handleHostDataMessage(peer, msg);
    };

    dc.onclose = () => {
      if (this.peers.has(peer.id)) {
        this.handleHostPeerLeft(peer.id);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal(peer.id, "offer", pc.localDescription.toJSON());
    this.emitRoster();
  }

  handleHostPeerLeft(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    let freedSeat = null;
    for (const seat of [NORTH, EAST, WEST]) {
      if (this.seatClaims[seat] === peerId) {
        this.seatClaims[seat] = null;
        freedSeat = seat;
      }
    }
    try {
      peer.dc?.close();
    } catch {
      // ignore
    }
    try {
      peer.pc?.close();
    } catch {
      // ignore
    }
    this.emitRoster();
    this.broadcastRoster();
    if (freedSeat !== null) {
      this.onPeerSeatChange({ peerId, role: "watch", seat: freedSeat, reason: "left" });
    }
  }

  assignSeatForPeer(peer, requestedRole) {
    const role = normalizeRole(requestedRole);
    const oldSeat = ROLE_TO_SEAT[peer.role];
    if (oldSeat !== null && oldSeat !== undefined && this.seatClaims[oldSeat] === peer.id) {
      this.seatClaims[oldSeat] = null;
    }

    if (role === "watch") {
      peer.role = "watch";
      return { role: "watch", seat: null, reason: "" };
    }

    const seat = ROLE_TO_SEAT[role];
    const currentHolder = this.seatClaims[seat];
    if (!currentHolder || currentHolder === peer.id) {
      this.seatClaims[seat] = peer.id;
      peer.role = role;
      return { role, seat, reason: "" };
    }

    // Seat already taken by another human peer -> fall back to watching
    peer.role = "watch";
    const seatLabel = role.charAt(0).toUpperCase() + role.slice(1);
    return {
      role: "watch",
      seat: null,
      reason: `${seatLabel} is already taken — watching instead.`,
    };
  }

  handleHostDataMessage(peer, msg) {
    if (msg.type === "hello") {
      if (typeof msg.name === "string" && msg.name.trim()) {
        peer.name = msg.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 24) || peer.name;
      }
      this.emitRoster();
      this.broadcastRoster();
      return;
    }

    if (msg.type === "claim-seat") {
      const prevSeat = ROLE_TO_SEAT[peer.role];
      const assigned = this.assignSeatForPeer(peer, msg.role);
      this.emitRoster();
      this.broadcastRoster();
      this.sendToPeer(peer, {
        type: "role:assigned",
        role: assigned.role,
        mySeat: assigned.seat,
        reason: assigned.reason || "",
      });
      this.syncPeer(peer);
      this.onPeerSeatChange({
        peerId: peer.id,
        role: assigned.role,
        seat: assigned.seat,
        prevSeat: prevSeat === undefined ? null : prevSeat,
        reason: "switch",
      });
      return;
    }

    if (msg.type === "request-sync") {
      this.syncPeer(peer);
      return;
    }

    if (msg.type === "action:bid" || msg.type === "action:play") {
      const seat = ROLE_TO_SEAT[peer.role];
      if (seat === null || seat === undefined) return;
      this.onPeerAction({
        peerId: peer.id,
        peerName: peer.name,
        peerSeat: seat,
        type: msg.type,
        payload: msg.payload || null,
      });
    }
  }

  async handleSignal(msg) {
    if (this.mode === "host") {
      const peer = this.peers.get(msg.from);
      if (!peer) return;
      if (msg.type === "answer") {
        await peer.pc.setRemoteDescription(new RTCSessionDescription(msg.data));
        while (peer.iceQueue.length > 0) {
          const cand = peer.iceQueue.shift();
          await peer.pc.addIceCandidate(cand).catch(() => {});
        }
      } else if (msg.type === "ice") {
        const cand = new RTCIceCandidate(msg.data);
        if (peer.pc.remoteDescription) {
          await peer.pc.addIceCandidate(cand).catch(() => {});
        } else {
          peer.iceQueue.push(cand);
        }
      }
      return;
    }

    if (this.mode === "join") {
      if (msg.type === "offer") {
        await this.handleJoinerOffer(msg.from, msg.data);
      } else if (msg.type === "ice") {
        const cand = new RTCIceCandidate(msg.data);
        if (this.hostPc && this.hostPc.remoteDescription) {
          await this.hostPc.addIceCandidate(cand).catch(() => {});
        } else {
          this.hostIceQueue.push(cand);
        }
      }
    }
  }

  async handleJoinerOffer(hostId, offerDesc) {
    if (this.hostPc) {
      try {
        this.hostPc.close();
      } catch {
        // ignore
      }
    }
    this.hostId = hostId;
    this.hostIceQueue = [];
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.hostPc = pc;

    pc.onicecandidate = (event) => {
      if (!event.candidate || this.mode !== "join") return;
      this.sendSignal(this.hostId, "ice", event.candidate.toJSON()).catch(() => {});
    };

    pc.onconnectionstatechange = () => {
      if (this.closedIntentionally || this.mode !== "join") return;
      if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        this.setStatus("error", "Connection to host interrupted.");
      }
    };

    pc.ondatachannel = (event) => {
      const dc = event.channel;
      this.hostDc = dc;

      dc.onopen = () => {
        this.setStatus("connected", `Connected to room ${this.code}`);
        this.sendToHost({ type: "hello", name: this.name });
        this.sendToHost({ type: "request-sync" });
      };

      dc.onmessage = (msgEvent) => {
        const msg = safeJsonParse(msgEvent.data);
        if (!msg || typeof msg !== "object") return;
        this.handleJoinerDataMessage(msg);
      };

      dc.onclose = () => {
        if (this.closedIntentionally || this.mode !== "join") return;
        this.setStatus("disconnected", "Disconnected from host.");
      };
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offerDesc));
    while (this.hostIceQueue.length > 0) {
      const cand = this.hostIceQueue.shift();
      await pc.addIceCandidate(cand).catch(() => {});
    }
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.sendSignal(this.hostId, "answer", pc.localDescription.toJSON());
  }

  handleJoinerDataMessage(msg) {
    if (msg.type === "role:assigned") {
      this.role = normalizeRole(msg.role);
      this.mySeat = msg.mySeat === null || msg.mySeat === undefined ? null : Number(msg.mySeat);
      const seatLabel = this.mySeat === null
        ? "Watching"
        : `Playing ${this.role.charAt(0).toUpperCase() + this.role.slice(1)}`;
      const statusText = msg.reason ? msg.reason : `Room ${this.code} · ${seatLabel}`;
      this.setStatus("connected", statusText);
      return;
    }

    if (msg.type === "room:roster" && Array.isArray(msg.roster)) {
      this.roster = msg.roster;
      this.onRoster({
        roster: this.roster,
        seatClaims: msg.seatClaims || null,
        openTableForWatchers: Boolean(msg.openTableForWatchers),
      });
      return;
    }

    if (msg.type === "state:sync" && msg.snapshot) {
      const seq = Number(msg.seq);
      if (Number.isFinite(seq) && seq < this.lastAppliedSeq) return;
      if (Number.isFinite(seq)) this.lastAppliedSeq = seq;
      this.onState({
        snapshot: msg.snapshot,
        role: this.role,
        mySeat: this.mySeat,
      });
      return;
    }

    if (msg.type === "action:rejected" && msg.message) {
      this.onError(new Error(msg.message));
    }
  }

  buildRosterList() {
    const list = [
      {
        id: this.peerId || "host",
        name: this.name || "Host",
        role: "south",
        seat: SOUTH,
        isHost: true,
        connected: true,
      },
    ];
    for (const peer of this.peers.values()) {
      list.push({
        id: peer.id,
        name: peer.name,
        role: peer.role,
        seat: ROLE_TO_SEAT[peer.role],
        isHost: false,
        connected: peer.connected,
      });
    }
    return list;
  }

  emitRoster() {
    if (this.mode !== "host") return;
    this.roster = this.buildRosterList();
    this.onRoster({
      roster: this.roster,
      seatClaims: { ...this.seatClaims },
      openTableForWatchers: this.openTableForWatchers,
    });
  }

  sendToPeer(peer, payload) {
    if (!peer?.dc || peer.dc.readyState !== "open") return false;
    try {
      peer.dc.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  sendToHost(payload) {
    if (!this.hostDc || this.hostDc.readyState !== "open") return false;
    try {
      this.hostDc.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  broadcastRoster() {
    if (this.mode !== "host") return;
    const msg = {
      type: "room:roster",
      roster: this.buildRosterList(),
      seatClaims: { ...this.seatClaims },
      openTableForWatchers: this.openTableForWatchers,
    };
    for (const peer of this.peers.values()) {
      this.sendToPeer(peer, msg);
    }
  }

  setOpenTableForWatchers(enabled) {
    if (this.mode !== "host") return;
    this.openTableForWatchers = Boolean(enabled);
    this.emitRoster();
    this.broadcastRoster();
    this.broadcastState();
  }

  syncPeer(peer) {
    if (this.mode !== "host" || !peer?.connected) return;
    const seat = ROLE_TO_SEAT[peer.role];
    const snapshot = this.onGetSnapshot({
      peerId: peer.id,
      role: peer.role,
      seat,
      openTableForWatchers: this.openTableForWatchers,
    });
    if (!snapshot) return;
    this.sendToPeer(peer, {
      type: "state:sync",
      seq: this.seq,
      snapshot,
    });
  }

  broadcastState() {
    if (this.mode !== "host") return;
    this.seq += 1;
    for (const peer of this.peers.values()) {
      if (peer.connected) this.syncPeer(peer);
    }
  }

  notifyActionRejected(peerId, message) {
    const peer = this.peers.get(peerId);
    if (peer) {
      this.sendToPeer(peer, { type: "action:rejected", message });
    }
  }

  requestRole(role) {
    if (this.mode !== "join") return false;
    const clean = normalizeRole(role);
    return this.sendToHost({ type: "claim-seat", role: clean });
  }

  sendBid(action) {
    if (this.mode !== "join") return false;
    return this.sendToHost({ type: "action:bid", payload: { action } });
  }

  sendPlay(cardId, seat) {
    if (this.mode !== "join") return false;
    return this.sendToHost({ type: "action:play", payload: { cardId, seat } });
  }

  getSeatHolder(seat) {
    if (this.mode === "host") {
      if (seat === SOUTH) return { id: this.peerId, name: this.name, isSelf: true, isHost: true };
      const holderId = this.seatClaims[seat];
      if (!holderId) return null;
      const peer = this.peers.get(holderId);
      return peer ? { id: peer.id, name: peer.name, isSelf: false, isHost: false } : null;
    }
    if (this.mode === "join") {
      const entry = this.roster.find((p) => p.seat === seat);
      if (!entry) return null;
      return {
        id: entry.id,
        name: entry.name,
        isSelf: entry.seat === this.mySeat,
        isHost: Boolean(entry.isHost),
      };
    }
    return null;
  }

  isRemoteHumanSeat(seat) {
    if (this.mode !== "host") return false;
    if (seat === SOUTH) return false;
    const holderId = this.seatClaims[seat];
    return Boolean(holderId && this.peers.has(holderId));
  }

  resetLocalState() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    for (const peer of this.peers.values()) {
      try {
        peer.dc?.close();
      } catch {
        // ignore
      }
      try {
        peer.pc?.close();
      } catch {
        // ignore
      }
    }
    this.peers.clear();
    if (this.hostDc) {
      try {
        this.hostDc.close();
      } catch {
        // ignore
      }
      this.hostDc = null;
    }
    if (this.hostPc) {
      try {
        this.hostPc.close();
      } catch {
        // ignore
      }
      this.hostPc = null;
    }
    this.hostIceQueue = [];
    this.mode = "idle";
    this.code = null;
    this.peerId = null;
    this.hostId = null;
    this.token = null;
    this.role = "watch";
    this.mySeat = null;
    this.seatClaims = { [NORTH]: null, [EAST]: null, [SOUTH]: null, [WEST]: null };
    this.roster = [];
    this.lastAppliedSeq = -1;
  }

  async leave() {
    this.closedIntentionally = true;
    const code = this.code;
    const peerId = this.peerId;
    const token = this.token;
    this.resetLocalState();
    this.setStatus("disconnected", "");
    this.onRoster({ roster: [], seatClaims: null, openTableForWatchers: this.openTableForWatchers });

    if (code && peerId && token) {
      try {
        await fetch(`/api/rtc/rooms/${encodeURIComponent(code)}/leave`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ peerId, token }),
        });
      } catch {
        // ignore cleanup network errors
      }
    }
  }
}
