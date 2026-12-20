import {
  NORTH,
  EAST,
  SOUTH,
  WEST,
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  SEAT_LETTERS,
  SEAT_FROM_CHAR,
  SUIT_ORDER_DESC,
  SUIT_LETTERS,
  CHAR_TO_RANK,
  RANK_CHARS,
  cardSuit,
  cardRank,
  makeCard,
  parseCardToken,
  formatCardAscii,
  handsToPbn,
  normalizeVulnerability,
  parseContractString,
  formatContract,
  parseBidToken,
  formatBidToken,
  deriveContractFromAuction,
  sortHandDesc,
  scoreContract,
  scoreDiffToImps,
  isSideVulnerable,
  computeHandMetrics,
  trickWinner,
} from "./bridge-core.js";

function fillMissingHand(hands) {
  const missingIdx = hands.findIndex((h) => !h || h.length === 0);
  if (missingIdx < 0) return hands;
  const presentCount = hands.filter((h) => h && h.length === 13).length;
  if (presentCount !== 3) return hands;
  const used = new Set(hands.flat());
  const missing = [];
  for (let c = 0; c < 52; c += 1) {
    if (!used.has(c)) missing.push(c);
  }
  const out = hands.map((h) => [...h]);
  out[missingIdx] = sortHandDesc(missing);
  return out;
}

export function parsePbnDealString(dealStr) {
  const m = String(dealStr || "").trim().match(/^([NESW]):(.+)$/i);
  if (!m) return null;
  const firstSeat = SEAT_FROM_CHAR[m[1].toUpperCase()];
  const parts = m[2].trim().split(/\s+/);
  if (parts.length < 3 || parts.length > 4) return null;
  const hands = [[], [], [], []];
  for (let i = 0; i < parts.length; i += 1) {
    const seat = (firstSeat + i) % 4;
    if (parts[i] === "-") {
      hands[seat] = [];
      continue;
    }
    const suits = parts[i].split(".");
    if (suits.length !== 4) return null;
    const cards = [];
    for (let si = 0; si < 4; si += 1) {
      const suit = SUIT_ORDER_DESC[si];
      const str = suits[si].toUpperCase().replace(/10/g, "T");
      for (const ch of str) {
        const rank = CHAR_TO_RANK[ch];
        if (rank) cards.push(makeCard(suit, rank));
      }
    }
    hands[seat] = sortHandDesc(cards);
  }
  const filled = fillMissingHand(hands);
  if (!filled.every((h) => h.length === 13)) return null;
  return filled;
}

export function parsePbn(text) {
  const deals = [];
  const raw = String(text || "").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");

  let cur = null;
  let section = null; // "auction" | "play" | null
  let notes = {};
  let playLeader = null;

  const flushPlayRows = (d) => {
    if (!d || !d._rawPlayRows?.length || !d.hands || !d.contract) return;
    const colStart = d._playLeader ?? ((d.declarer + 1) % 4);
    const trump = d.contract.denomination;
    let leader = colStart;
    const playSeq = [];
    for (const row of d._rawPlayRows) {
      const seatCard = new Map();
      for (let k = 0; k < row.length && k < 4; k += 1) {
        if (row[k] != null) seatCard.set((colStart + k) % 4, row[k]);
      }
      let matchesColOrder = true;
      for (const [s, c] of seatCard.entries()) {
        if (!d.hands[s].includes(c)) { matchesColOrder = false; break; }
      }
      const trick = [];
      if (matchesColOrder) {
        for (let k = 0; k < 4; k += 1) {
          const s = (leader + k) % 4;
          if (!seatCard.has(s)) break;
          const c = seatCard.get(s);
          trick.push({ seat: s, card: c });
          playSeq.push(c);
        }
      } else {
        for (const c of row) {
          if (c == null) continue;
          const owner = d.hands.findIndex((h) => h.includes(c));
          if (owner >= 0) {
            trick.push({ seat: owner, card: c });
            playSeq.push(c);
          }
        }
      }
      if (trick.length === 4) {
        leader = trickWinner(trick, trump);
      }
    }
    d.play = playSeq;
    delete d._rawPlayRows;
    delete d._playLeader;
  };

  const finalize = () => {
    if (!cur || !cur.hands) return;
    // Attach auction notes
    for (const call of cur.auction) {
      if (call.noteKey && notes[call.noteKey]) {
        call.explanation = notes[call.noteKey];
        call.alert = true;
      }
      delete call.noteKey;
    }
    if (!cur.contract && cur.auction.length) {
      const derived = deriveContractFromAuction(cur.auction, cur.dealer);
      cur.contract = derived.contract;
      cur.declarer = cur.declarer ?? derived.declarer;
    }
    flushPlayRows(cur);
    if (cur.result == null && cur.play.length >= 4 && cur.contract && cur.declarer != null) {
      // Compute tricks from full play if result wasn't given
      let ns = 0;
      let ew = 0;
      let leader = playLeader ?? ((cur.declarer + 1) % 4);
      for (let i = 0; i + 3 < cur.play.length; i += 4) {
        const trick = [];
        for (let k = 0; k < 4; k += 1) {
          trick.push({ seat: (leader + k) % 4, card: cur.play[i + k] });
        }
        const w = trickWinner(trick, cur.contract.denomination);
        if (w % 2 === 0) ns += 1; else ew += 1;
        leader = w;
      }
      if (cur.play.length === 52) {
        cur.result = cur.declarer % 2 === 0 ? ns : ew;
      }
    }
    delete cur._rawPlayRows;
    delete cur._playLeader;
    deals.push(cur);
  };

  const ensureCur = () => {
    if (!cur) {
      cur = {
        id: `deal-${Date.now()}-${deals.length + 1}`,
        board: String(deals.length + 1),
        event: "",
        site: "",
        date: "",
        names: ["North", "East", "South", "West"],
        dealer: NORTH,
        vulnerability: "None",
        scoring: "IMP",
        hands: null,
        contract: null,
        declarer: null,
        result: null,
        auction: [],
        play: [],
        comments: "",
        highlighted: false,
        ddTable: null,
        par: null,
      };
      notes = {};
      playLeader = null;
    }
    return cur;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("%")) {
      if (!line && cur && cur.hands && section !== "auction") {
        // Blank line can separate boards in PBN
        // Peek ahead: if next non-empty line starts a new Event/Board/Deal tag, finalize
        let j = i + 1;
        while (j < lines.length && !lines[j].trim()) j += 1;
        if (j < lines.length && /^\[(Event|Board|Deal)\s+"/i.test(lines[j].trim())) {
          finalize();
          cur = null;
          section = null;
        }
      }
      continue;
    }

    if (line.startsWith("{")) {
      let comment = line.slice(1);
      while (!comment.includes("}") && i + 1 < lines.length) {
        i += 1;
        comment += "\n" + lines[i];
      }
      const cleaned = comment.replace(/}.*$/, "").trim();
      if (cleaned) {
        const d = ensureCur();
        d.comments = d.comments ? `${d.comments}\n${cleaned}` : cleaned;
      }
      continue;
    }

    const tagMatch = line.match(/^\[([A-Za-z0-9_]+)\s+"(.*)"\]$/);
    if (tagMatch) {
      const tag = tagMatch[1];
      const val = tagMatch[2];
      if ((tag === "Event" || tag === "Board" || tag === "Deal") && cur && cur.hands && (tag === "Deal" || cur.board !== "" && tag === "Event")) {
        if (tag === "Deal" || (tag === "Event" && cur.hands)) {
          finalize();
          cur = null;
          section = null;
        }
      }
      const d = ensureCur();
      section = null;
      if (tag === "Event") d.event = val;
      else if (tag === "Site") d.site = val;
      else if (tag === "Date") d.date = val;
      else if (tag === "Board") d.board = val;
      else if (tag === "North") d.names[NORTH] = val || "North";
      else if (tag === "East") d.names[EAST] = val || "East";
      else if (tag === "South") d.names[SOUTH] = val || "South";
      else if (tag === "West") d.names[WEST] = val || "West";
      else if (tag === "Dealer") {
        const s = SEAT_FROM_CHAR[val.trim().toUpperCase()[0]];
        if (s != null) d.dealer = s;
      } else if (tag === "Vulnerable") {
        d.vulnerability = normalizeVulnerability(val);
      } else if (tag === "Scoring") {
        d.scoring = val || "IMP";
      } else if (tag === "Deal") {
        d.hands = parsePbnDealString(val);
      } else if (tag === "Declarer") {
        const s = SEAT_FROM_CHAR[val.trim().toUpperCase()[0]];
        if (s != null) d.declarer = s;
      } else if (tag === "Contract") {
        d.contract = parseContractString(val);
      } else if (tag === "Result") {
        const n = Number(val);
        if (Number.isInteger(n) && n >= 0 && n <= 13) d.result = n;
      } else if (tag === "Auction") {
        const s = SEAT_FROM_CHAR[val.trim().toUpperCase()[0]];
        if (s != null) d.dealer = s;
        section = "auction";
      } else if (tag === "Play") {
        const s = SEAT_FROM_CHAR[val.trim().toUpperCase()[0]];
        if (s != null) {
          playLeader = s;
          d._playLeader = s;
        }
        section = "play";
      } else if (tag === "Note") {
        const nm = val.match(/^(\d+):(.*)$/);
        if (nm) notes[nm[1]] = nm[2].trim();
      }
      continue;
    }

    if (section === "auction" && cur) {
      const tokens = line.replace(/\{[^}]*\}/g, "").split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok === "*" || tok === "AP") continue;
        const noteMatch = tok.match(/^=(\d+)=$/);
        if (noteMatch && cur.auction.length) {
          cur.auction[cur.auction.length - 1].noteKey = noteMatch[1];
          continue;
        }
        const parsed = parseBidToken(tok);
        if (parsed) {
          cur.auction.push({
            ...parsed,
            alert: tok.endsWith("!"),
            explanation: "",
          });
        }
      }
    } else if (section === "play" && cur) {
      // PBN play lines list 4 columns starting from Play tag leader, in fixed column order (LHO, Dummy, RHO, Declarer)
      // We normalize to trick-by-trick play order starting from the actual trick winner!
      const tokens = line.replace(/\{[^}]*\}/g, "").split(/\s+/).filter(Boolean);
      if (!cur._rawPlayRows) cur._rawPlayRows = [];
      const row = [];
      for (const tok of tokens) {
        if (tok === "*") break;
        if (tok === "-") { row.push(null); continue; }
        const cid = parseCardToken(tok);
        if (cid != null) row.push(cid);
      }
      if (row.length) cur._rawPlayRows.push(row);
    }
  }

  if (cur) {
    finalize();
  }
  return deals;
}

function parseLinHands(mdVal) {
  // LIN md format: <dealer 1=S,2=W,3=N,4=E><S-hand>,<W-hand>,<N-hand>[,<E-hand>]
  if (!mdVal || mdVal.length < 2) return null;
  const dealerDigit = Number(mdVal[0]);
  const dealerMap = { 1: SOUTH, 2: WEST, 3: NORTH, 4: EAST };
  const dealer = dealerMap[dealerDigit] ?? SOUTH;
  const handParts = mdVal.slice(1).split(",");
  const seatOrder = [SOUTH, WEST, NORTH, EAST];
  const hands = [[], [], [], []];

  for (let i = 0; i < Math.min(4, handParts.length); i += 1) {
    const str = handParts[i].trim().toUpperCase();
    if (!str) continue;
    const seat = seatOrder[i];
    let suit = SPADES;
    const cards = [];
    for (let j = 0; j < str.length; j += 1) {
      const ch = str[j];
      const si = SUIT_LETTERS.indexOf(ch);
      if (si >= 0) {
        suit = si;
      } else {
        const rank = CHAR_TO_RANK[ch];
        if (rank) cards.push(makeCard(suit, rank));
      }
    }
    hands[seat] = sortHandDesc(cards);
  }
  const filled = fillMissingHand(hands);
  if (!filled.every((h) => h.length === 13)) return null;
  return { dealer, hands: filled };
}

export function parseLin(text) {
  let raw = String(text || "").trim();
  // Handle BBO handviewer URLs
  if (/lin=/i.test(raw)) {
    try {
      const url = new URL(raw);
      const linParam = url.searchParams.get("lin");
      if (linParam) raw = linParam;
    } catch {
      const m = raw.match(/[?&]lin=([^&#]+)/i);
      if (m) raw = decodeURIComponent(m[1].replace(/\+/g, " "));
    }
  }

  // Split multi-board LIN files (each board has an md| token)
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const chunks = [];
  let buf = "";
  for (const line of lines) {
    if (/\bmd\|/i.test(line) && /\bmd\|/i.test(buf)) {
      chunks.push(buf);
      buf = line;
    } else {
      buf += (buf ? "|" : "") + line;
    }
  }
  if (buf) chunks.push(buf);

  const deals = [];
  for (const chunk of chunks) {
    const tokens = chunk.split("|");
    let names = ["North", "East", "South", "West"];
    let dealer = NORTH;
    let hands = null;
    let vulnerability = "None";
    let board = String(deals.length + 1);
    let event = "BBO LIN Import";
    const auction = [];
    const play = [];
    let claim = null;
    const comments = [];

    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const key = tokens[i].trim().toLowerCase();
      const val = tokens[i + 1].trim();
      if (key === "pn") {
        // LIN pn order: South, West, North, East
        const p = val.split(",");
        if (p[0]) names[SOUTH] = p[0].trim();
        if (p[1]) names[WEST] = p[1].trim();
        if (p[2]) names[NORTH] = p[2].trim();
        if (p[3]) names[EAST] = p[3].trim();
      } else if (key === "md") {
        const parsed = parseLinHands(val);
        if (parsed) {
          dealer = parsed.dealer;
          hands = parsed.hands;
        }
      } else if (key === "sv") {
        const v = val.toLowerCase();
        if (v === "b") vulnerability = "Both";
        else if (v === "n") vulnerability = "NS";
        else if (v === "e") vulnerability = "EW";
        else vulnerability = "None";
      } else if (key === "ah") {
        const bm = val.match(/(\d+)/);
        board = bm ? bm[1] : val || board;
      } else if (key === "vg") {
        const parts = val.split(",");
        if (parts[0]) event = parts[0].trim();
      } else if (key === "mb") {
        const parsed = parseBidToken(val);
        if (parsed) {
          auction.push({
            ...parsed,
            alert: val.includes("!"),
            explanation: "",
          });
        }
      } else if (key === "an" && auction.length) {
        auction[auction.length - 1].explanation = val;
        auction[auction.length - 1].alert = true;
      } else if (key === "pc") {
        const cid = parseCardToken(val);
        if (cid != null) play.push(cid);
      } else if (key === "mc") {
        const n = Number(val);
        if (Number.isInteger(n) && n >= 0 && n <= 13) claim = n;
      } else if (key === "nt" && val) {
        comments.push(val);
      }
    }

    if (!hands) continue;
    const { contract, declarer } = deriveContractFromAuction(auction, dealer);
    deals.push({
      id: `lin-${Date.now()}-${deals.length + 1}`,
      board,
      event,
      site: "BBO",
      date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
      names,
      dealer,
      vulnerability,
      scoring: "IMP",
      hands,
      contract,
      declarer,
      result: claim,
      auction,
      play,
      comments: comments.join("\n"),
      highlighted: false,
      ddTable: null,
      par: null,
    });
  }
  return deals;
}

export function parseBboMyHandsHtml(html) {
  const s = String(html || "");
  const linMatches = [];
  const seen = new Set();
  const re = /[?&]lin=([^"'&\s<>]+)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    let raw = m[1];
    try { raw = decodeURIComponent(raw.replace(/\+/g, " ")); } catch { /* ignore */ }
    if (!seen.has(raw) && /md\|/i.test(raw)) {
      seen.add(raw);
      linMatches.push(raw);
    }
  }
  if (!linMatches.length) return [];
  return parseLin(linMatches.join("\n"));
}

export function parseBridgeText(text) {
  const s = String(text || "").trim();
  if (!s) return [];
  if (/<html|<table|<a\s+href/i.test(s) && /[?&]lin=/i.test(s)) {
    const htmlDeals = parseBboMyHandsHtml(s);
    if (htmlDeals.length) return htmlDeals;
  }
  if (/\[Deal\s+"/i.test(s)) return parsePbn(s);
  if (/(?:^|\||[?&]lin=|md\|)/i.test(s)) return parseLin(s);
  return parsePbn(s);
}

export function exportPbn(deals) {
  return deals.map((d) => {
    const lines = [
      `[Event "${d.event || "DoubleDummySolver"}"]`,
      `[Site "${d.site || "NoServer"}"]`,
      `[Date "${d.date || new Date().toISOString().slice(0, 10).replace(/-/g, ".")}"]`,
      `[Board "${d.board || "1"}"]`,
      `[West "${d.names?.[WEST] || "West"}"]`,
      `[North "${d.names?.[NORTH] || "North"}"]`,
      `[East "${d.names?.[EAST] || "East"}"]`,
      `[South "${d.names?.[SOUTH] || "South"}"]`,
      `[Dealer "${SEAT_LETTERS[d.dealer ?? NORTH]}"]`,
      `[Vulnerable "${d.vulnerability || "None"}"]`,
      `[Deal "${handsToPbn(d.hands, NORTH)}"]`,
      `[Scoring "${d.scoring || "IMP"}"]`,
      `[Declarer "${d.declarer != null ? SEAT_LETTERS[d.declarer] : ""}"]`,
      `[Contract "${d.contract ? formatContract(d.contract, null, { ascii: true }) : "Pass"}"]`,
      `[Result "${d.result != null ? d.result : ""}"]`,
    ];

    if (d.par) {
      lines.push(`[OptimumScore "NS ${d.par.nsScore}"]`);
    }

    if (d.auction?.length) {
      lines.push(`[Auction "${SEAT_LETTERS[d.dealer ?? NORTH]}"]`);
      const notes = [];
      let row = [];
      for (const call of d.auction) {
        let tok = formatBidToken(call, { ascii: true });
        if (call.explanation) {
          notes.push(call.explanation);
          tok += ` =${notes.length}=`;
        }
        row.push(tok);
        if (row.length === 4) {
          lines.push(row.join(" "));
          row = [];
        }
      }
      if (row.length) lines.push(row.join(" "));
      notes.forEach((n, idx) => lines.push(`[Note "${idx + 1}:${n}"]`));
    }

    if (d.play?.length && d.contract && d.declarer != null) {
      const colStart = (d.declarer + 1) % 4;
      lines.push(`[Play "${SEAT_LETTERS[colStart]}"]`);
      let leader = colStart;
      for (let i = 0; i < d.play.length; i += 4) {
        const trick = [];
        const seatMap = new Map();
        for (let k = 0; k < 4 && i + k < d.play.length; k += 1) {
          const s = (leader + k) % 4;
          const c = d.play[i + k];
          trick.push({ seat: s, card: c });
          seatMap.set(s, c);
        }
        const row = [];
        for (let k = 0; k < 4; k += 1) {
          const s = (colStart + k) % 4;
          row.push(seatMap.has(s) ? formatCardAscii(seatMap.get(s)) : "-");
        }
        lines.push(row.join(" "));
        if (trick.length === 4) {
          leader = trickWinner(trick, d.contract.denomination);
        }
      }
    }

    if (d.comments?.trim()) {
      lines.push(`{${d.comments.trim()}}`);
    }
    return lines.join("\n");
  }).join("\n\n") + "\n";
}

export function exportLin(deal) {
  const dealerToLin = { [SOUTH]: "1", [WEST]: "2", [NORTH]: "3", [EAST]: "4" };
  const vulToLin = { None: "o", NS: "n", EW: "e", Both: "b" };
  const fmtHandLin = (cards) =>
    SUIT_ORDER_DESC.map((suit) => {
      const ranks = (cards || [])
        .filter((c) => cardSuit(c) === suit)
        .sort((a, b) => cardRank(b) - cardRank(a))
        .map((c) => RANK_CHARS[c % 13])
        .join("");
      return `${SUIT_LETTERS[suit]}${ranks}`;
    }).join("");

  const parts = [
    `pn|${deal.names[SOUTH]},${deal.names[WEST]},${deal.names[NORTH]},${deal.names[EAST]}`,
    `st|`,
    `md|${dealerToLin[deal.dealer ?? NORTH]}${fmtHandLin(deal.hands[SOUTH])},${fmtHandLin(deal.hands[WEST])},${fmtHandLin(deal.hands[NORTH])},`,
    `rh|`,
    `ah|Board ${deal.board || 1}`,
    `sv|${vulToLin[deal.vulnerability || "None"] || "o"}`,
  ];

  for (const call of deal.auction || []) {
    const tok = call.type === "pass" ? "p" : call.type === "double" ? "d" : call.type === "redouble" ? "r" : formatBidToken(call, { ascii: true }).replace("NT", "N");
    parts.push(`mb|${tok}${call.alert ? "!" : ""}`);
    if (call.explanation) parts.push(`an|${call.explanation.replace(/\|/g, " ")}`);
  }
  for (const card of deal.play || []) {
    parts.push(`pc|${formatCardAscii(card)}`);
  }
  if (deal.result != null) parts.push(`mc|${deal.result}`);
  if (deal.comments?.trim()) parts.push(`nt|${deal.comments.trim().replace(/\|/g, " ")}`);
  return parts.join("|") + "|";
}

export function exportBboUrl(deal) {
  return `https://www.bridgebase.com/tools/handviewer.html?lin=${encodeURIComponent(exportLin(deal))}`;
}

export function exportCsv(deals) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = [
    "Board", "Event", "Dealer", "Vul", "North", "East", "South", "West",
    "Contract", "Declarer", "Result", "DD Tricks", "Diff", "Actual NS", "Par", "Par NS", "IMPs vs Par",
    "N HCP", "E HCP", "S HCP", "W HCP",
  ];
  const rows = [header.map(esc).join(",")];
  for (const d of deals) {
    const metrics = d.hands.map(computeHandMetrics);
    const ddTricks = (d.ddTable && d.contract && d.declarer != null)
      ? d.ddTable[[3, 2, 1, 0, 4][d.contract.denomination] * 4 + d.declarer]
      : "";
    const diff = (d.result != null && ddTricks !== "") ? d.result - ddTricks : "";
    let actualNs = "";
    if (d.contract && d.declarer != null && d.result != null) {
      const vul = isSideVulnerable(d.vulnerability, d.declarer);
      const sc = scoreContract(d.contract, d.result, d.contract.doubled, vul);
      actualNs = d.declarer % 2 === 0 ? sc : -sc;
    } else if (!d.contract) {
      actualNs = 0;
    }
    const parNs = d.par ? d.par.nsScore : "";
    const impsVsPar = (actualNs !== "" && parNs !== "") ? scoreDiffToImps(actualNs - parNs) : "";
    rows.push([
      d.board, d.event, SEAT_LETTERS[d.dealer], d.vulnerability,
      d.names[NORTH], d.names[EAST], d.names[SOUTH], d.names[WEST],
      d.contract ? formatContract(d.contract, null, { ascii: true }) : "Pass",
      d.declarer != null ? SEAT_LETTERS[d.declarer] : "",
      d.result ?? "",
      ddTricks,
      diff,
      actualNs,
      d.par?.label || "",
      parNs,
      impsVsPar,
      metrics[NORTH].hcp, metrics[EAST].hcp, metrics[SOUTH].hcp, metrics[WEST].hcp,
    ].map(esc).join(","));
  }
  return rows.join("\n") + "\n";
}
