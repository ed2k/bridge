import {
  DENOMINATIONS,
  DENOMINATION_SHORT,
  RED_SUITS,
  SEATS,
  SUIT_SYMBOLS,
  cardRank,
  cardSuit,
  handShape,
  rankLabel,
} from "./game.js";
import { actionForBidId, bidIdForAction } from "./ben_features.js";

const SUIT_NAMES_LOWER = ["clubs", "diamonds", "hearts", "spades"];

export function formatPrettyCard(cardId) {
  const suit = cardSuit(cardId);
  const rank = rankLabel(cardRank(cardId));
  return `${SUIT_SYMBOLS[suit]}${rank}`;
}

export function formatPrettyBid(action) {
  if (!action || typeof action !== "object") return "—";
  if (action.type === "pass") return "Pass";
  if (action.type === "double") return "Double";
  if (action.type === "redouble") return "Redouble";
  if (action.type === "bid") {
    const denom = action.denomination;
    if (denom >= 0 && denom <= 3) return `${action.level}${SUIT_SYMBOLS[denom]}`;
    return `${action.level}NT`;
  }
  return "—";
}

export function isRedBidAction(action) {
  return action?.type === "bid" && RED_SUITS.has(action.denomination);
}

function pct(value) {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

function formatSuitSymbolsInText(text) {
  return String(text || "")
    .replace(/\b([1-7])S\b/g, "$1♠")
    .replace(/\b([1-7])H\b/g, "$1♥")
    .replace(/\b([1-7])D\b/g, "$1♦")
    .replace(/\b([1-7])C\b/g, "$1♣");
}

function formatTdslPredicate(rawClause) {
  const clause = String(rawClause || "").trim();
  if (!clause) return "";

  const suitMap = {
    spade_len: "♠",
    heart_len: "♥",
    diamond_len: "♦",
    club_len: "♣",
  };

  let m = clause.match(/^(hcp|total_points|controls|losing_trick_count|rkcb_keycards)\s*(>=|<=|==|>|<)\s*(\d+)$/);
  if (m) {
    const [, field, op, valStr] = m;
    const val = Number(valStr);
    const labelMap = {
      hcp: "HCP",
      total_points: "pts",
      controls: "controls",
      losing_trick_count: "LTC",
      rkcb_keycards: "keycards",
    };
    const unit = labelMap[field];
    if (op === ">=") return `${val}+ ${unit}`;
    if (op === ">") return `${val + 1}+ ${unit}`;
    if (op === "<=") return `≤${val} ${unit}`;
    if (op === "<") return `≤${Math.max(0, val - 1)} ${unit}`;
    return `${val} ${unit}`;
  }

  m = clause.match(/^(spade_len|heart_len|diamond_len|club_len)\s*(>=|<=|==|>|<)\s*(\d+)$/);
  if (m) {
    const [, field, op, valStr] = m;
    const val = Number(valStr);
    const sym = suitMap[field];
    if (op === ">=") return `${val}+ ${sym}`;
    if (op === ">") return `${val + 1}+ ${sym}`;
    if (op === "<=") return `≤${val} ${sym}`;
    if (op === "<") return `≤${Math.max(0, val - 1)} ${sym}`;
    return `${val} ${sym}`;
  }

  if (clause === "balanced") return "balanced";
  if (clause === "semi_balanced") return "semi-balanced";
  if (clause === "!balanced") return "unbalanced";
  if (clause === "s_has_king") return "♠K";
  if (clause === "h_has_king") return "♥K";
  if (clause === "d_has_king") return "♦K";
  if (clause === "c_has_king") return "♣K";
  if (clause === "rkcb_has_queen") return "trump Q";
  if (clause === "!rkcb_has_queen") return "no trump Q";
  if (clause === "vul" || clause === "is_vul") return "vulnerable";
  if (clause === "!vul" || clause === "!is_vul") return "non-vulnerable";

  return "";
}

export function formatTdslRequirements(reqText) {
  const raw = String(reqText || "").trim();
  if (!raw) return "";

  const clauses = raw.split(/\s*&&\s*/).map((s) => s.trim()).filter(Boolean);
  if (!clauses.length) return "";

  // Merge paired min/max bounds for hcp, total_points, and suit lengths
  const ranges = new Map();
  const orderedTokens = [];

  for (const clause of clauses) {
    const m = clause.match(/^(hcp|total_points|spade_len|heart_len|diamond_len|club_len)\s*(>=|<=|==|>|<)\s*(\d+)$/);
    if (m) {
      const [, field, op, valStr] = m;
      const val = Number(valStr);
      if (!ranges.has(field)) {
        ranges.set(field, { min: null, max: null, eq: null });
        orderedTokens.push({ kind: "range", field });
      }
      const entry = ranges.get(field);
      if (op === ">=") entry.min = entry.min == null ? val : Math.max(entry.min, val);
      else if (op === ">") entry.min = entry.min == null ? val + 1 : Math.max(entry.min, val + 1);
      else if (op === "<=") entry.max = entry.max == null ? val : Math.min(entry.max, val);
      else if (op === "<") entry.max = entry.max == null ? Math.max(0, val - 1) : Math.min(entry.max, Math.max(0, val - 1));
      else if (op === "==") entry.eq = val;
    } else {
      const formatted = formatTdslPredicate(clause);
      if (formatted) orderedTokens.push({ kind: "text", text: formatted });
    }
  }

  const unitLabel = {
    hcp: "HCP",
    total_points: "pts",
    spade_len: "♠",
    heart_len: "♥",
    diamond_len: "♦",
    club_len: "♣",
  };

  const parts = [];
  for (const token of orderedTokens) {
    if (token.kind === "text") {
      if (!parts.includes(token.text)) parts.push(token.text);
      continue;
    }
    const r = ranges.get(token.field);
    const unit = unitLabel[token.field];
    let text = "";
    if (r.eq != null) {
      text = `${r.eq} ${unit}`;
    } else if (r.min != null && r.max != null) {
      text = r.min === r.max ? `${r.min} ${unit}` : `${r.min}–${r.max} ${unit}`;
    } else if (r.min != null) {
      text = `${r.min}+ ${unit}`;
    } else if (r.max != null) {
      text = `≤${r.max} ${unit}`;
    }
    if (text && !parts.includes(text)) parts.push(text);
  }

  return parts.slice(0, 5).join(", ");
}

function isInternalCode(text) {
  const s = String(text || "").trim();
  return /^[A-Z0-9_]+$/.test(s) && s.includes("_");
}

function cleanBidExplanation(rawExplanation, action, decision) {
  let raw = String(rawExplanation || "").trim();
  // Strip trailing internal fallback routing notes like "(no rule matched — continuing with BEN/Hybrid)"
  raw = raw.replace(/\s*\([^)]*continuing with BEN\/Hybrid\)\s*$/i, "").trim();

  let desc = "";
  let req = "";
  const sepIdx = raw.indexOf("::");
  if (sepIdx >= 0) {
    desc = raw.slice(0, sepIdx).trim();
    req = raw.slice(sepIdx + 2).trim();
  } else {
    desc = raw;
    req = String(decision?.requires || "").trim();
  }

  if (isInternalCode(desc)) desc = "";
  desc = formatSuitSymbolsInText(desc);
  const prettyReq = formatTdslRequirements(req);

  if (desc && prettyReq) {
    // Avoid duplicating HCP/suit requirements if desc already states them clearly
    const lowerDesc = desc.toLowerCase();
    const firstToken = prettyReq.split(",")[0].trim().toLowerCase();
    if (firstToken && lowerDesc.includes(firstToken)) {
      return desc;
    }
    return `${desc} (${prettyReq})`;
  }
  if (desc) return desc;
  if (prettyReq) return `${formatPrettyBid(action)} — shows ${prettyReq}`;
  return "";
}

function summarizeEngineTag(decision) {
  if (!decision) return "Bot";
  if (decision.engine === "TDSL") return "Brill JPS Diff";
  if (decision.engine === "Hybrid") return decision.model || "BEN + DDS";
  if (decision.engine === "BEN") return "BEN neural";
  if (decision.engine === "WASM") return "WASM heuristic";
  if (decision.engine === "Forced") return "Forced";
  return decision.engine || "Bot";
}

export function formatBidSuggestion(result, context) {
  const action = result?.action || null;
  const decision = result?.decision || null;
  const label = formatPrettyBid(action);
  const isRed = isRedBidAction(action);

  let reason = cleanBidExplanation(decision?.explanation, action, decision);

  // Add solver context for Hybrid bids when no rule-based tree matched
  const stats = decision?.stats;
  const selectedBidId = action ? bidIdForAction(action) : null;
  const chosenCand = selectedBidId != null
    ? (decision?.candidates || []).find((c) => (c.id ?? (c.action ? bidIdForAction(c.action) : null)) === selectedBidId)
    : null;

  if (!reason) {
    const hcp = (context?.cards || []).reduce(
      (sum, card) => sum + ({ 14: 4, 13: 3, 12: 2, 11: 1 }[cardRank(card)] || 0),
      0,
    );
    if (action?.type === "pass") {
      reason = `Pass with ${hcp} HCP — no clear bid available.`;
    } else if (action?.type === "double") {
      reason = `Double with ${hcp} HCP.`;
    } else if (action?.type === "redouble") {
      reason = `Redouble to show extra strength (${hcp} HCP).`;
    } else {
      reason = `Bid ${label} based on hand strength (${hcp} HCP) and auction.`;
    }
  }

  const evidenceParts = [];
  if (decision?.engine === "Hybrid" && stats?.worlds > 0) {
    evidenceParts.push(`Evaluated across ${stats.worlds} sampled deals`);
  }
  if (chosenCand?.neuralScore != null && decision?.engine === "BEN") {
    evidenceParts.push(`neural confidence ${pct(chosenCand.neuralScore)}`);
  } else if (chosenCand?.score != null && decision?.engine === "BEN") {
    evidenceParts.push(`neural confidence ${pct(chosenCand.score)}`);
  }
  if (evidenceParts.length) {
    const suffix = evidenceParts.join(" · ");
    reason = reason.endsWith(".") ? `${reason} ${suffix}.` : `${reason}. ${suffix}.`;
  }

  const alternatives = [];
  for (const cand of decision?.candidates || []) {
    const candAction = cand.action || (cand.id != null ? actionForBidId(cand.id) : null);
    if (!candAction) continue;
    const candId = cand.id ?? bidIdForAction(candAction);
    if (candId === selectedBidId) continue;
    const candLabel = formatPrettyBid(candAction);
    let metric = "";
    if (decision?.engine === "TDSL" && cand.score != null) {
      metric = `p${cand.score}`;
    } else if (Number.isFinite(cand.score) && cand.score >= 0.05 && cand.score <= 1) {
      metric = pct(cand.score);
    }
    if (decision?.engine !== "TDSL" && Number.isFinite(cand.score) && cand.score < 0.05) continue;
    alternatives.push({
      label: candLabel,
      metric,
      isRed: isRedBidAction(candAction),
    });
    if (alternatives.length >= 2) break;
  }

  return {
    phase: "bid",
    seat: context?.seat ?? decision?.seat ?? null,
    label,
    actionLabel: action?.type === "bid" ? `Bid ${label}` : label,
    isRed,
    alert: Boolean(decision?.alert || action?.alert),
    engineTag: summarizeEngineTag(decision),
    reason,
    alternatives,
  };
}

function getPlayedSet(context) {
  const played = new Set();
  for (const trick of context?.trickHistory || []) {
    for (const play of trick.cards || []) played.add(play.card);
  }
  for (const play of context?.trick || []) played.add(play.card);
  return played;
}

function isMasterCardInSuit(cardId, context) {
  const suit = cardSuit(cardId);
  const rank = cardRank(cardId);
  if (rank === 14) return true;
  const played = getPlayedSet(context);
  for (let r = rank + 1; r <= 14; r += 1) {
    const higherCardId = suit * 13 + (r - 2);
    if (!played.has(higherCardId)) return false;
  }
  return true;
}

function trickCardPower(cardId, leadSuit, trump) {
  const suit = cardSuit(cardId);
  if (trump !== null && suit === trump) return 2;
  if (suit === leadSuit) return 1;
  return 0;
}

function currentTrickWinningPlay(trick, trump) {
  if (!trick?.length) return null;
  const leadSuit = cardSuit(trick[0].card);
  let best = trick[0];
  let bestPower = trickCardPower(best.card, leadSuit, trump);
  for (let i = 1; i < trick.length; i += 1) {
    const p = trick[i];
    const pw = trickCardPower(p.card, leadSuit, trump);
    if (pw > bestPower || (pw === bestPower && cardRank(p.card) > cardRank(best.card))) {
      best = p;
      bestPower = pw;
    }
  }
  return best;
}

function cardBeatsPlay(cardId, targetPlay, leadSuit, trump) {
  if (!targetPlay) return true;
  const pCard = trickCardPower(cardId, leadSuit, trump);
  const pTarget = trickCardPower(targetPlay.card, leadSuit, trump);
  if (pCard !== pTarget) return pCard > pTarget;
  return cardRank(cardId) > cardRank(targetPlay.card);
}

function describeTacticalCardPlay(cardId, context) {
  const seat = context?.seat;
  const trick = context?.trick || [];
  const trickHistory = context?.trickHistory || [];
  const legal = context?.legalCards || context?.cards || [];
  const hand = context?.cards || [];
  const trump = context?.contract && context.contract.denomination < 4
    ? context.contract.denomination
    : null;
  const isDeclarerSide = context?.declarer != null && (seat % 2 === context.declarer % 2);
  const handOwner = seat === context?.dummy && isDeclarerSide
    ? `${SEATS[seat]} dummy`
    : SEATS[seat] || "your hand";
  const suit = cardSuit(cardId);
  const rank = cardRank(cardId);
  const cardPretty = formatPrettyCard(cardId);
  const suitName = SUIT_NAMES_LOWER[suit];
  const suitCards = hand
    .filter((c) => cardSuit(c) === suit)
    .sort((a, b) => cardRank(b) - cardRank(a));
  const suitLen = suitCards.length;

  // Forced single legal play
  if (legal.length <= 1) {
    if (hand.length <= 1) return `Last card remaining in ${handOwner}.`;
    if (trick.length > 0 && suit === cardSuit(trick[0].card)) {
      return `Forced play — only remaining ${suitName} card in ${handOwner}.`;
    }
    return `Only legal play available.`;
  }

  // Case 1: Opening lead
  if (trick.length === 0 && trickHistory.length === 0) {
    const idxInSuit = suitCards.indexOf(cardId);
    const hasTouchBelow = idxInSuit >= 0 && idxInSuit + 1 < suitCards.length
      && cardRank(suitCards[idxInSuit + 1]) === rank - 1;
    if (rank >= 11 && idxInSuit === 0 && hasTouchBelow) {
      return `Lead top of touching honors (${cardPretty}) in ${suitName} to establish safe winners.`;
    }
    if (trump !== null && suit === trump) {
      return `Opening trump lead (${cardPretty}) to cut down declarer's ruffs.`;
    }
    if (trump !== null && suitLen === 1) {
      return `Singleton opening lead (${cardPretty}) looking for a ruff.`;
    }
    if (trump !== null && suitLen === 2 && idxInSuit === 0) {
      return `Top-of-doubleton opening lead (${cardPretty}) in ${suitName}.`;
    }
    if (suitLen >= 4 && idxInSuit === 3) {
      return `Fourth-best opening lead (${cardPretty}) from your ${suitLen}-card ${suitName} suit.`;
    }
    if (suitLen >= 4) {
      return `Lead ${cardPretty} from your ${suitLen}-card ${suitName} suit to start developing tricks.`;
    }
    return `Opening lead ${cardPretty} in ${suitName} to stay passive and protect honors.`;
  }

  // Case 2: Leading to a later trick
  if (trick.length === 0) {
    const master = isMasterCardInSuit(cardId, context);
    if (master) {
      if (trump !== null && suit === trump && isDeclarerSide) {
        return `Draw trumps with master ${cardPretty}.`;
      }
      return `Cash master ${cardPretty} while you hold the lead.`;
    }
    if (trump !== null && suit === trump && isDeclarerSide) {
      return `Lead trump ${cardPretty} to pull enemy trumps and protect side winners.`;
    }
    // Check if leading toward honor(s) in partner's visible hand (declarer/dummy)
    if (isDeclarerSide && context?.initialHands) {
      const partnerSeat = (seat + 2) % 4;
      const played = getPlayedSet(context);
      const partnerCards = (context.initialHands[partnerSeat] || []).filter((c) => !played.has(c));
      const partnerSuit = partnerCards.filter((c) => cardSuit(c) === suit);
      const partnerHasHonor = partnerSuit.some((c) => cardRank(c) >= 12);
      if (partnerHasHonor && rank <= 10) {
        const partnerName = partnerSeat === context.dummy ? "dummy's" : "declarer's";
        return `Lead low ${cardPretty} toward ${partnerName} ${suitName} honors.`;
      }
    }
    if (suitLen >= 4) {
      return `Lead ${cardPretty} to work on your ${suitLen}-card ${suitName} suit.`;
    }
    return `Lead ${cardPretty} to retain control and force opponents to open new suits.`;
  }

  // Case 3: Following suit
  const leadSuit = cardSuit(trick[0].card);
  const currentWinner = currentTrickWinningPlay(trick, trump);
  const partnerWinning = currentWinner != null && (currentWinner.seat % 2 === seat % 2);
  const beats = cardBeatsPlay(cardId, currentWinner, leadSuit, trump);
  const sortedLegal = [...legal].sort((a, b) => cardRank(a) - cardRank(b));
  const isLowest = cardId === sortedLegal[0];

  if (suit === leadSuit) {
    const winningLegal = sortedLegal.filter((c) => cardBeatsPlay(c, currentWinner, leadSuit, trump));
    const isCheapestWinner = winningLegal.length > 0 && cardId === winningLegal[0];

    if (trick.length === 3) {
      if (partnerWinning && isLowest) {
        return `Partner already wins this trick — play low ${cardPretty} to save higher cards.`;
      }
      if (beats && isCheapestWinner) {
        return `Win the trick cheaply in 4th seat with ${cardPretty}.`;
      }
      if (!beats && isLowest) {
        return `Cannot beat the trick — play your lowest ${suitName} (${cardPretty}).`;
      }
    }

    if (partnerWinning && isLowest) {
      return `Partner currently holds the trick — play low ${cardPretty} to preserve honors.`;
    }
    if (beats && trick.length === 2) {
      return isCheapestWinner
        ? `Win or force out higher honors in 3rd seat with ${cardPretty}.`
        : `Step up in 3rd seat with ${cardPretty} to capture or pressure the trick.`;
    }
    if (beats && trick.length === 1) {
      return `Play ${cardPretty} in 2nd seat to win or contest ${suitName} immediately.`;
    }
    if (!beats && isLowest) {
      return `Duck with your lowest ${suitName} (${cardPretty}) to keep higher cards intact.`;
    }
    return `Follow suit with ${cardPretty} to preserve your best ${suitName} holding.`;
  }

  // Case 4: Void in led suit — ruffing or discarding
  if (trump !== null && suit === trump) {
    const alreadyRuffed = currentWinner && cardSuit(currentWinner.card) === trump;
    if (beats) {
      return alreadyRuffed
        ? `Overruff with ${cardPretty} to take control of the trick.`
        : `Ruff ${SUIT_NAMES_LOWER[leadSuit]} with ${cardPretty} to win the trick.`;
    }
    return `Play trump ${cardPretty} on the ${SUIT_NAMES_LOWER[leadSuit]} lead.`;
  }

  return `Void in ${SUIT_NAMES_LOWER[leadSuit]} — discard ${cardPretty} while protecting key winners and guards.`;
}

export function formatPlaySuggestion(result, context) {
  const card = result?.card;
  const decision = result?.decision || null;
  if (card == null) return null;

  const suit = cardSuit(card);
  const label = formatPrettyCard(card);
  const isRed = RED_SUITS.has(suit);
  const seat = context?.seat ?? decision?.seat ?? null;
  const isDummyTurn = seat != null && seat === context?.dummy && context?.declarer != null && (seat % 2 === context.declarer % 2);
  const seatLabel = isDummyTurn
    ? `${SEATS[seat]} dummy`
    : seat === context?.declarer && seat === 0
      ? "North (declarer)"
      : (SEATS[seat] || "South");

  const isDeclarerSide = context?.declarer != null && seat != null && (seat % 2 === context.declarer % 2);
  const candidates = decision?.candidates || [];
  const chosen = candidates.find((c) => c.card === card) || null;
  const runnerUp = candidates.find((c) => c.card !== card) || null;
  const stats = decision?.stats || null;

  // Use specialized technique explanation if the engine produced one; otherwise use tactical classification
  let reason = decision?.explanation
    ? formatSuitSymbolsInText(decision.explanation)
    : describeTacticalCardPlay(card, context);

  // Append concrete solver metrics when available (and not already stated in technique text)
  const metricsParts = [];
  if (chosen && (chosen.actorTricks != null || chosen.ddsTricks != null) && !decision?.explanation) {
    if (isDeclarerSide && chosen.actorTricks != null) {
      const trText = stats?.exactWorlds > 0 && stats.exactWorlds === stats.worlds
        ? `Exact ${Math.round(chosen.actorTricks)} tricks`
        : `Projects ${chosen.actorTricks.toFixed(1)} tricks`;
      const makeText = chosen.goalProbability != null ? ` (${pct(chosen.goalProbability)} to make)` : "";
      metricsParts.push(`${trText}${makeText}`);
      if (runnerUp?.actorTricks != null && (chosen.actorTricks - runnerUp.actorTricks) >= 0.15) {
        metricsParts.push(`vs ${formatPrettyCard(runnerUp.card)} (${runnerUp.actorTricks.toFixed(1)} tr)`);
      }
    } else if (chosen.ddsTricks != null) {
      const setText = chosen.goalProbability != null ? ` (${pct(chosen.goalProbability)} to set)` : "";
      metricsParts.push(`Holds declarer to ${chosen.ddsTricks.toFixed(1)} tricks${setText}`);
      if (runnerUp?.ddsTricks != null && (runnerUp.ddsTricks - chosen.ddsTricks) >= 0.15) {
        metricsParts.push(`vs ${formatPrettyCard(runnerUp.card)} (${runnerUp.ddsTricks.toFixed(1)} tr)`);
      }
    }
  } else if (chosen && chosen.score != null && decision?.engine === "BEN" && !decision?.explanation) {
    metricsParts.push(`Neural preference ${pct(chosen.score)}`);
  }

  if (metricsParts.length) {
    const suffix = metricsParts.join(" ");
    reason = reason.endsWith(".") ? `${reason} ${suffix}.` : `${reason}. ${suffix}.`;
  }

  const alternatives = [];
  for (const cand of candidates) {
    if (cand.card == null || cand.card === card) continue;
    let metric = "";
    if (isDeclarerSide && cand.actorTricks != null) {
      metric = `${cand.actorTricks.toFixed(1)} tr`;
    } else if (!isDeclarerSide && cand.ddsTricks != null) {
      metric = `${cand.ddsTricks.toFixed(1)} decl tr`;
    } else if (Number.isFinite(cand.score) && cand.score >= 0.05 && cand.score <= 1) {
      metric = pct(cand.score);
    }
    alternatives.push({
      card: cand.card,
      label: formatPrettyCard(cand.card),
      metric,
      isRed: RED_SUITS.has(cardSuit(cand.card)),
    });
    if (alternatives.length >= 2) break;
  }

  return {
    phase: "play",
    seat,
    seatLabel,
    card,
    label,
    actionLabel: `Play ${label}`,
    isRed,
    alert: false,
    engineTag: summarizeEngineTag(decision),
    reason,
    alternatives,
  };
}
