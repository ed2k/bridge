import {
  DENOMINATION_SHORT,
  SEATS,
  SEAT_LETTERS,
  SUIT_SYMBOLS,
  cardRank,
  cardSuit,
  formatContract,
  rankLabel,
} from "./game.js";

const SUIT_ORDER = [3, 2, 1, 0]; // S, H, D, C
const RANK_PBN = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
const DENOM_TO_DDS_ROW = [3, 2, 1, 0, 4]; // C, D, H, S, NT -> DDS S, H, D, C, NT

const ROLE_LABELS = {
  OPENING_LEAD: "Opening Lead",
  DECL: "Declarer",
  DUMMY: "Dummy",
  DEF: "Defense",
};

function cardHcp(cardId) {
  const r = cardRank(cardId);
  return r === 14 ? 4 : r === 13 ? 3 : r === 12 ? 2 : r === 11 ? 1 : 0;
}

function handHcp(cards) {
  return (cards || []).reduce((sum, c) => sum + cardHcp(c), 0);
}

function formatCardPretty(cardId) {
  if (!Number.isInteger(cardId) || cardId < 0 || cardId > 51) return "?";
  const r = cardRank(cardId);
  const rank = r === 10 ? "T" : rankLabel(r);
  return `${SUIT_SYMBOLS[cardSuit(cardId)]}${rank}`;
}

function formatHandSuits(cards) {
  const bySuit = [[], [], [], []];
  for (const c of cards || []) {
    bySuit[cardSuit(c)].push(cardRank(c));
  }
  const shape = [];
  const parts = SUIT_ORDER.map((suit) => {
    const ranks = bySuit[suit].sort((a, b) => b - a);
    shape.push(ranks.length);
    const rankStr = ranks.length
      ? ranks.map((r) => (r === 10 ? "T" : rankLabel(r))).join("")
      : "—";
    return `${SUIT_SYMBOLS[suit]} ${rankStr}`;
  });
  return {
    line: parts.join("  "),
    shapeText: shape.join("-"),
  };
}

function formatPbnDeal(hands) {
  if (!Array.isArray(hands) || hands.length !== 4) return "";
  const seatStrings = [0, 1, 2, 3].map((seat) => {
    const bySuit = [[], [], [], []];
    for (const c of hands[seat] || []) {
      bySuit[cardSuit(c)].push(c % 13);
    }
    return SUIT_ORDER.map((suit) =>
      bySuit[suit]
        .sort((a, b) => b - a)
        .map((r) => RANK_PBN[r])
        .join(""),
    ).join(".");
  });
  return `N:${seatStrings.join(" ")}`;
}

function signed(val) {
  if (!Number.isFinite(val)) return "—";
  return val > 0 ? `+${val}` : `${val}`;
}

function formatBidCall(entry) {
  if (!entry) return "";
  if (entry.type === "pass") return "Pass";
  if (entry.type === "double") return "X";
  if (entry.type === "redouble") return "XX";
  if (entry.type === "bid") {
    const base = entry.text || `${entry.level}${DENOMINATION_SHORT[entry.denomination] ?? "NT"}`;
    return `${base}${entry.alert ? "*" : ""}`;
  }
  return entry.text || "";
}

function buildImprovementSuggestions({ report, game, audit }) {
  const suggestions = [];
  const tags = report?.bidding?.tags || [];
  const parLabel = report?.par?.label || "Par";
  const bidImp = report?.bidding?.biddingImpVsParDeclarer ?? 0;

  if (tags.includes("MISSED_SLAM")) {
    suggestions.push(
      `Bidding — Missed slam: Final contract ${report.contractLabel} fell short of slam (${parLabel}; ${signed(bidImp)} IMP vs Par). Review slam-try, cuebid, or keycard continuation after the fit/strength was established.`,
    );
  } else if (tags.includes("MISSED_GAME")) {
    suggestions.push(
      `Bidding — Missed game: Stopped in ${report.contractLabel} when game was makeable (${parLabel}; ${signed(bidImp)} IMP vs Par). Check hand evaluation and invitational/forcing sequences.`,
    );
  } else if (tags.includes("OVERBID")) {
    suggestions.push(
      `Bidding — Overbid: ${report.contractLabel} was double-dummy unmakeable (${report.play?.ddTricks ?? "?"} DD tricks vs required ${(report.contract?.level ?? 0) + 6}; ${signed(bidImp)} IMP vs Par). Check where values were duplicated or over-valued.`,
    );
  } else if (tags.includes("PASSED_OUT_GAME")) {
    suggestions.push(
      `Bidding — Passed out a makeable game (${parLabel}). Check opening and balancing-seat thresholds.`,
    );
  } else if (tags.includes("SUBOPTIMAL_STRAIN")) {
    suggestions.push(
      `Bidding — Suboptimal strain: ${report.contractLabel} gave up points compared to ${parLabel} (${signed(bidImp)} IMP vs Par). Review strain selection (major vs NT vs minor).`,
    );
  } else if (tags.includes("PAR_CONTRACT") || tags.includes("SOLID_CONTRACT") || tags.includes("GOOD_SACRIFICE")) {
    suggestions.push(
      `Bidding — Solid auction (${tags.map((t) => t.replace(/_/g, " ")).join(", ")}; ${signed(bidImp)} IMP vs Par ${parLabel}).`,
    );
  }

  const mistakes = report?.play?.mistakes || [];
  const byRole = report?.play?.byRole || {};

  if (byRole.OPENING_LEAD?.count > 0) {
    const leadErr = mistakes.find((m) => m.role === "OPENING_LEAD");
    if (leadErr) {
      suggestions.push(
        `Opening Lead (${leadErr.seatName}) — Leading ${leadErr.playedLabel} cost ${leadErr.costTricks} trick${leadErr.costTricks === 1 ? "" : "s"}${leadErr.costImps ? ` (${leadErr.costImps} IMP)` : ""}; DDS preferred ${leadErr.bestLabels.slice(0, 3).join("/")}.`,
      );
    }
  }

  const declMistakes = mistakes.filter((m) => m.role === "DECL" || m.role === "DUMMY");
  if (declMistakes.length > 0) {
    const worst = [...declMistakes].sort((a, b) => (b.costImps - a.costImps) || (b.costTricks - a.costTricks))[0];
    const totalTricks = declMistakes.reduce((s, m) => s + m.costTricks, 0);
    const totalImps = declMistakes.reduce((s, m) => s + m.costImps, 0);
    suggestions.push(
      `Declarer/Dummy Play — ${declMistakes.length} trick-losing play${declMistakes.length === 1 ? "" : "s"} (-${totalTricks}T / -${totalImps} IMP total). Biggest turning point: Trick ${worst.trick} (${worst.seatName} played ${worst.playedLabel} instead of ${worst.bestLabels.slice(0, 3).join("/")}, costing ${worst.costTricks}T${worst.costImps ? ` / ${worst.costImps} IMP` : ""}).`,
    );
  }

  const defMistakes = mistakes.filter((m) => m.role === "DEF");
  if (defMistakes.length > 0) {
    const worst = [...defMistakes].sort((a, b) => (b.costImps - a.costImps) || (b.costTricks - a.costTricks))[0];
    const totalTricks = defMistakes.reduce((s, m) => s + m.costTricks, 0);
    const totalImps = defMistakes.reduce((s, m) => s + m.costImps, 0);
    suggestions.push(
      `Defense (after lead) — ${defMistakes.length} trick-losing play${defMistakes.length === 1 ? "" : "s"} (-${totalTricks}T / -${totalImps} IMP total). Biggest turning point: Trick ${worst.trick} (${worst.seatName} played ${worst.playedLabel} instead of ${worst.bestLabels.slice(0, 3).join("/")}, costing ${worst.costTricks}T${worst.costImps ? ` / ${worst.costImps} IMP` : ""}).`,
    );
  }

  if (mistakes.length === 0) {
    suggestions.push(
      `Card Play — Zero trick-losing plays detected across ${report?.play?.solves || 0} DDS solves.`,
    );
  }

  const auditMismatches = (audit?.items || []).filter((item) => item.status === "inconsistent");
  if (auditMismatches.length > 0) {
    suggestions.push(
      `Bid Disclosure Audit — ${auditMismatches.length} bid explanation mismatch${auditMismatches.length === 1 ? "" : "es"} detected (see Auction section below).`,
    );
  }

  return suggestions;
}

/**
 * Formats a complete 52-ply DDS postmortem analysis into clean, structured plain text
 * suitable for review, study notes, or sharing for improvement suggestions.
 */
export function formatPostmortemText({
  report,
  game,
  audit = null,
  biddingSystemLabel = "",
  opponentModeLabel = "",
} = {}) {
  if (!report || !game) return "";

  const lines = [];
  const dealStr = String(game.dealNumber ?? 1).padStart(2, "0");
  const dealerName = SEATS[game.dealer] ?? "North";
  const vul = game.vulnerability || "None";
  const contractText = game.contract
    ? `${formatContract(game.contract, game.doubled)} by ${SEATS[game.declarer]}`
    : "Passed out";

  lines.push(`=== BRIDGE POSTMORTEM ANALYSIS — DEAL #${dealStr} ===`);
  if (game.preset?.title) {
    lines.push(`Scenario: ${game.preset.title}${game.preset.technique ? ` (${game.preset.technique})` : ""}`);
  }
  lines.push(`Dealer: ${dealerName} | Vulnerability: ${vul}`);
  if (biddingSystemLabel || opponentModeLabel) {
    const meta = [];
    if (biddingSystemLabel) meta.push(`N/S System: ${biddingSystemLabel}`);
    if (opponentModeLabel) meta.push(`E/W Opponents: ${opponentModeLabel}`);
    lines.push(meta.join(" | "));
  }
  lines.push(`Contract: ${contractText}`);

  if (game.result) {
    const declSide = game.result.declarer % 2;
    const awardedSide = game.result.made ? declSide : 1 - declSide;
    const awardedScore = game.result.made ? game.result.score : -game.result.score;
    const nsScore = declSide === 0 ? game.result.score : -game.result.score;
    lines.push(
      `Result: ${game.result.declarerTricks}/${game.result.required} tricks (${game.result.title}) | Score: ${signed(awardedScore)} to ${awardedSide === 0 ? "N/S" : "E/W"} (NS: ${signed(nsScore)})`,
    );
  }

  lines.push(`Par: ${report.par?.label || "—"} (NS Par Score: ${signed(report.par?.nsScore ?? 0)})`);
  if (report.contract) {
    lines.push(
      `Double-Dummy: ${report.play?.ddTricks ?? "—"} DD tricks vs ${report.play?.actualTricks ?? "—"} actual | Bidding vs Par: ${signed(report.bidding?.biddingImpVsParDeclarer ?? 0)} IMP | Play vs DD: ${signed(report.play?.playImpDiffDeclarer ?? 0)} IMP | Total NS vs Par: ${signed(report.play?.totalImpVsParNs ?? 0)} IMP`,
    );
  }
  if (report.bidding?.tags?.length) {
    lines.push(`Bidding Tags: ${report.bidding.tags.map((t) => t.replace(/_/g, " ")).join(", ")}`);
  }
  lines.push("");

  // 1. All 4 Hands
  lines.push("--- HANDS ---");
  const initialHands = game.initialHands || game.hands || [];
  for (let seat = 0; seat < 4; seat += 1) {
    const cards = initialHands[seat] || [];
    const hcp = handHcp(cards);
    const { line, shapeText } = formatHandSuits(cards);
    const roleTags = [];
    if (seat === game.dealer) roleTags.push("Dealer");
    if (seat === game.declarer) roleTags.push("Declarer");
    else if (seat === game.dummy) roleTags.push("Dummy");
    const roleSuffix = roleTags.length ? ` [${roleTags.join(", ")}]` : "";
    lines.push(`${SEATS[seat].padEnd(5)} (${String(hcp).padStart(2)} HCP, ${shapeText})${roleSuffix}: ${line}`);
  }
  const pbn = formatPbnDeal(initialHands);
  if (pbn) {
    lines.push(`PBN: [Deal "${pbn}"]`);
  }
  lines.push("");

  // 2. DDS Makeable Table
  if (Array.isArray(report.table) && report.table.length === 20) {
    lines.push("--- DOUBLE-DUMMY MAKEABLE TRICKS ---");
    lines.push("Seat   ♣   ♦   ♥   ♠  NT");
    for (let seat = 0; seat < 4; seat += 1) {
      const cols = [0, 1, 2, 3, 4].map((denom) => {
        const val = report.table[DENOM_TO_DDS_ROW[denom] * 4 + seat];
        return String(val ?? "-").padStart(3);
      });
      lines.push(`${SEATS[seat].padEnd(5)} ${cols.join(" ")}`);
    }
    lines.push("");
  }

  // 3. Auction Transcript
  const auctionCalls = (game.auctionLog || []).filter((e) =>
    e && ["bid", "pass", "double", "redouble"].includes(e.type),
  );
  if (auctionCalls.length > 0) {
    lines.push("--- AUCTION ---");
    const auditByIndex = new Map();
    if (audit?.items?.length) {
      for (const item of audit.items) {
        if (item.index != null) auditByIndex.set(item.index, item);
      }
    }
    auctionCalls.forEach((entry, idx) => {
      const seatName = SEAT_LETTERS[entry.seat] || "?";
      const callStr = formatBidCall(entry).padEnd(5);
      const exp = entry.explanation || entry.means || "";
      const expPart = exp ? ` — ${exp}` : "";
      lines.push(`${String(idx + 1).padStart(2)}. ${seatName}: ${callStr}${expPart}`);
    });
    const mismatches = (audit?.items || []).filter((i) => i.status === "inconsistent");
    if (mismatches.length > 0) {
      lines.push("Explanation Mismatches:");
      for (const m of mismatches) {
        lines.push(`  - ${SEATS[m.seat] || "?"} ${m.callText || m.text || ""} (${m.actualSummary}): ${m.violations.join("; ")}`);
      }
    }
    lines.push("");
  }

  // 4. Trick-by-trick play
  const tricks = game.trickHistory || [];
  if (tricks.length > 0) {
    const mistakesByTrick = new Map();
    for (const m of report.play?.mistakes || []) {
      if (!mistakesByTrick.has(m.trick)) mistakesByTrick.set(m.trick, []);
      mistakesByTrick.get(m.trick).push(m);
    }

    lines.push("--- PLAY RECORD ---");
    tricks.forEach((trick, idx) => {
      const num = idx + 1;
      const cards = (trick.cards || []).map((p) => `${SEAT_LETTERS[p.seat]}:${formatCardPretty(p.card)}`).join("  ");
      const winner = trick.winner != null ? SEAT_LETTERS[trick.winner] : "?";
      const tMistakes = mistakesByTrick.get(num) || [];
      const errMark = tMistakes.length
        ? `  [! ${tMistakes.map((m) => `${m.seatShort} -${m.costTricks}T`).join(", ")}]`
        : "";
      lines.push(`T${String(num).padStart(2, "0")}: ${cards}  -> ${winner}${errMark}`);
    });
    lines.push("");
  }

  // 5. 52-ply DDS Mistakes & Role Summary
  const mistakes = report.play?.mistakes || [];
  lines.push(`--- 52-PLY DDS PLAY REVIEW (${report.play?.solves || 0} solves, ${report.durationMs || 0} ms) ---`);
  const byRole = report.play?.byRole || {};
  const roleSummaryParts = ["OPENING_LEAD", "DECL", "DUMMY", "DEF"].map((key) => {
    const r = byRole[key] || { count: 0, tricksLost: 0, impsLost: 0 };
    return `${ROLE_LABELS[key]}: ${r.count} (${r.tricksLost ? `-${r.tricksLost}T` : "0T"}${r.impsLost ? ` / -${r.impsLost} IMP` : ""})`;
  });
  lines.push(`By Role: ${roleSummaryParts.join(" | ")}`);

  if (mistakes.length === 0) {
    lines.push("Mistakes: None (zero trick-losing plays).");
  } else {
    lines.push("Trick-Losing Plays:");
    for (const m of mistakes) {
      const best = (m.bestLabels || []).slice(0, 4).join("/");
      const costStr = `-${m.costTricks}T${m.costImps ? ` / -${m.costImps} IMP` : ""}`;
      lines.push(
        `  - T${String(m.trick).padStart(2, "0")} (ply ${m.ply}, pos ${m.position}) ${ROLE_LABELS[m.role] || m.role} (${m.seatName}): played ${m.playedLabel}, best ${best} [${costStr}; DD declarer tricks ${m.declarerTricksBefore} -> ${m.declarerTricksAfter}]`,
      );
    }
  }
  lines.push("");

  // 6. Improvement Suggestions Summary
  lines.push("--- IMPROVEMENT SUGGESTIONS ---");
  const suggestions = buildImprovementSuggestions({ report, game, audit });
  for (const s of suggestions) {
    lines.push(`* ${s}`);
  }
  lines.push("");
  lines.push("Prompt idea: Paste this report to ask for targeted bidding, opening-lead, declarer-play, or defensive coaching.");

  return lines.join("\n");
}
