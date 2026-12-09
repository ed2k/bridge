import { GoogleGenAI } from "@google/genai";

const MODEL_ID = "gemini-decision-1";
const VALID_SEATS = new Set(["N", "E", "S", "W"]);
const VALID_VUL = new Set(["None", "NS", "EW", "Both", "All", "NONE", "BOTH", "ALL"]);
const BID_LABEL_RE = /^(PASS|P|X|XX|[1-7](?:C|D|H|S|NT))$/i;
const CARD_LABEL_RE = /^([2-9TJQKA]|10)[CDHS]$/i;

let cachedClient = null;
let cachedKey = "";

function resolveApiKey() {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.API_KEY ||
    ""
  ).trim();
}

export function isDecisionAdvisorConfigured() {
  return Boolean(resolveApiKey());
}

export function getAdvisorEnvStatus() {
  return {
    configured: isDecisionAdvisorConfigured(),
    model: MODEL_ID,
  };
}

function getDecisionsClient() {
  const apiKey = resolveApiKey();
  if (!apiKey) {
    throw Object.assign(new Error("GEMINI_API_KEY is not configured on the server."), {
      statusCode: 503,
      code: "API_KEY_MISSING",
    });
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

function normalizeBidLabel(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "P") return "PASS";
  if (!BID_LABEL_RE.test(s)) {
    throw Object.assign(new Error(`Invalid bid label: ${raw}`), { statusCode: 400 });
  }
  return s;
}

function normalizeCardLabel(raw) {
  let s = String(raw || "").trim().toUpperCase();
  if (s.startsWith("10")) s = "T" + s.slice(2);
  if (!CARD_LABEL_RE.test(s)) {
    throw Object.assign(new Error(`Invalid card label: ${raw}`), { statusCode: 400 });
  }
  return s;
}

function describeBid(label) {
  if (label === "PASS") return "Pass (take no further action).";
  if (label === "X") return "Double (takeout, negative, or penalty depending on the auction).";
  if (label === "XX") return "Redouble.";
  const level = label[0];
  const strain = label.slice(1);
  const strainNames = { C: "Clubs", D: "Diamonds", H: "Hearts", S: "Spades", NT: "No Trump" };
  return `Bid ${level} ${strainNames[strain] || strain}.`;
}

function describeCard(label) {
  const rankNames = {
    A: "Ace", K: "King", Q: "Queen", J: "Jack", T: "Ten",
    "9": "Nine", "8": "Eight", "7": "Seven", "6": "Six",
    "5": "Five", "4": "Four", "3": "Three", "2": "Two",
  };
  const suitNames = { S: "Spades", H: "Hearts", D: "Diamonds", C: "Clubs" };
  return `Lead the ${rankNames[label[0]] || label[0]} of ${suitNames[label[1]] || label[1]} (${label}).`;
}

function formatAuctionText(auction) {
  if (!Array.isArray(auction) || auction.length === 0) return "(Opening bid — no prior calls)";
  return auction
    .slice(0, 60)
    .map((entry) => {
      if (typeof entry === "string") return entry.trim();
      const seat = String(entry?.seat || "?").toUpperCase();
      const call = String(entry?.call || "?").toUpperCase();
      return `${seat}:${call}`;
    })
    .join("  ");
}

function extractErrorStatus(error) {
  if (Number.isInteger(error?.statusCode)) return error.statusCode;
  if (Number.isInteger(error?.status)) return error.status;
  if (Number.isInteger(error?.code)) return error.code;
  const msg = String(error?.message || "");
  if (msg.includes("402") || msg.includes("payment_required")) return 402;
  if (msg.includes("403") || msg.includes("PERMISSION_DENIED")) return 403;
  if (msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED")) return 429;
  if (msg.includes("400") || msg.includes("INVALID_ARGUMENT") || msg.includes("API_KEY_INVALID")) return 400;
  if (msg.includes("404") || msg.includes("NOT_FOUND")) return 404;
  return 502;
}

function extractErrorCode(error) {
  const msg = String(error?.message || "");
  if (msg.includes("payment_required") || msg.includes("402")) return "PAYMENT_REQUIRED";
  if (msg.includes("API_KEY_INVALID")) return "API_KEY_INVALID";
  if (msg.includes("PERMISSION_DENIED")) return "PERMISSION_DENIED";
  if (msg.includes("RESOURCE_EXHAUSTED")) return "RESOURCE_EXHAUSTED";
  if (msg.includes("NOT_FOUND")) return "NOT_FOUND";
  return error?.code || null;
}

export async function evaluateBridgeBidDecision(payload) {
  const seat = String(payload?.seat || "").trim().toUpperCase();
  const dealer = String(payload?.dealer || "").trim().toUpperCase();
  const vulnerability = String(payload?.vulnerability || "None").trim();
  const hand = String(payload?.hand || "").trim();
  const hcp = Number(payload?.hcp);
  const shape = Array.isArray(payload?.shape) ? payload.shape.map(Number) : null;
  const auction = Array.isArray(payload?.auction) ? payload.auction : [];
  const rawCandidates = Array.isArray(payload?.candidates) ? payload.candidates : [];

  if (!VALID_SEATS.has(seat) || !VALID_SEATS.has(dealer)) {
    throw Object.assign(new Error("seat and dealer must be one of N, E, S, W."), { statusCode: 400 });
  }
  if (!VALID_VUL.has(vulnerability)) {
    throw Object.assign(new Error("Invalid vulnerability value."), { statusCode: 400 });
  }
  if (!hand || hand.length > 40) {
    throw Object.assign(new Error("hand must be a non-empty S.H.D.C string."), { statusCode: 400 });
  }
  if (rawCandidates.length < 2 || rawCandidates.length > 6) {
    throw Object.assign(new Error("candidates must contain between 2 and 6 legal bids."), { statusCode: 400 });
  }

  const seenLabels = new Set();
  const candidates = [];
  for (const item of rawCandidates) {
    const label = normalizeBidLabel(typeof item === "string" ? item : item?.label);
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    const note = typeof item === "object" && item?.note ? String(item.note).slice(0, 120) : "";
    candidates.push({ label, key: `bid_${label}`, note });
  }
  if (candidates.length < 2) {
    throw Object.assign(new Error("At least 2 distinct candidate bids are required."), { statusCode: 400 });
  }

  const choiceCriteria = {};
  for (const cand of candidates) {
    choiceCriteria[cand.key] = cand.note ? `${describeBid(cand.label)} ${cand.note}` : describeBid(cand.label);
  }

  const partnerSeatMap = { N: "S", S: "N", E: "W", W: "E" };
  const partnerSeat = partnerSeatMap[seat];
  const partnerHasBid = auction.some((entry) => {
    const s = typeof entry === "string" ? entry.split(":")[0] : entry?.seat;
    const c = typeof entry === "string" ? entry.split(":")[1] : entry?.call;
    return String(s || "").toUpperCase() === partnerSeat && !["P", "PASS"].includes(String(c || "").toUpperCase());
  });
  const hasDoubleCandidate = candidates.some((cand) => cand.label === "X");

  const contextBlock = [
    "Contract Bridge Bidding Decision (Duplicate IMP scoring)",
    "Partnership System: Standard 2/1 Game Forcing, 15-17 1NT, 5-card majors, Weak Twos, Negative Doubles, Michaels Cuebids, Unusual 2NT.",
    `Dealer: ${dealer} | Acting Seat: ${seat} (Partner: ${partnerSeat}) | Vulnerability: ${vulnerability}`,
    `Acting Hand (S.H.D.C): ${hand}${Number.isFinite(hcp) ? ` | HCP: ${hcp}` : ""}${shape?.length === 4 ? ` | Shape (S-H-D-C): ${shape.join("-")}` : ""}`,
    `Auction so far: ${formatAuctionText(auction)}`,
    `Candidate legal calls under consideration: ${candidates.map((c) => c.label).join(", ")}`,
  ].join("\n");

  const questions = {
    best_bid: {
      type: "choice",
      instructions:
        "At Duplicate IMP scoring playing standard 2/1 Game Forcing, which single candidate call is the best bridge bid with this hand given the auction and vulnerability?",
      criteria: choiceCriteria,
    },
    auction_stance: {
      type: "score",
      instructions:
        "At Duplicate IMP scoring, how aggressively should the acting hand bid right now?",
      criteria: [
        "Sell out / pass: values are already shown or bidding higher risks a bad penalty.",
        "Compete partscore: compete cautiously for a partscore.",
        "Invitational / constructive: show extra values or invite game.",
        "Force to game or slam: commit to game, slam, or a strong high-level action.",
      ],
    },
  };

  if (partnerHasBid) {
    questions.partner_forcing = {
      type: "noul",
      instructions: "In standard 2/1 bridge bidding, is partner's most recent non-pass call forcing on the acting seat?",
      criteria: {
        true_description: "Partner's last call is forcing (cannot be passed unless opponents intervened in a way that removes the force).",
        false_description: "Partner's last call is non-forcing, invitational, signoff, or limited.",
      },
    };
  }

  if (hasDoubleCandidate) {
    questions.double_sound = {
      type: "noul",
      instructions:
        "At Duplicate IMP scoring, is doubling (X) right now sound and expected to gain IMPs rather than risk doubling opponents into a making contract?",
      criteria: {
        true_description: "Doubling is sound (either a textbook takeout/negative double or a high-confidence penalty double at IMPs).",
        false_description: "Doubling is risky, undisciplined, or likely to concede a huge doubled making contract at IMPs.",
      },
    };
  }

  const started = performance.now();
  const decisionsAi = getDecisionsClient();
  let result;
  try {
    result = await decisionsAi.decisions.create({
      model: MODEL_ID,
      input: contextBlock,
      questions,
    });
  } catch (error) {
    throw Object.assign(new Error(error?.message || "Gemini Decisions API bid evaluation failed."), {
      statusCode: extractErrorStatus(error),
      code: extractErrorCode(error),
    });
  }

  if (!result?.answers?.best_bid || result.answers.best_bid.type !== "choice") {
    throw Object.assign(
      new Error("Gemini Decisions API returned no valid best_bid answer."),
      { statusCode: 502, promptFeedback: result?.prompt_feedback || null },
    );
  }

  const bestBidAnswer = result.answers.best_bid;
  const probabilitiesByBid = {};
  for (const cand of candidates) {
    probabilitiesByBid[cand.label] = Number(bestBidAnswer.probabilities?.[cand.key] ?? 0);
  }
  const chosenBid = String(bestBidAnswer.choice || "").replace(/^bid_/, "");

  return {
    model: MODEL_ID,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
    chosenBid,
    confidence: Number(bestBidAnswer.confidence ?? 0),
    probabilities: probabilitiesByBid,
    auctionStance: result.answers.auction_stance?.type === "score"
      ? {
          score: Number(result.answers.auction_stance.score ?? 0),
          confidence: Number(result.answers.auction_stance.confidence ?? 0),
        }
      : null,
    partnerForcing: result.answers.partner_forcing?.type === "noul"
      ? {
          probability: Number(result.answers.partner_forcing.noul ?? 0.5),
          confidence: Number(result.answers.partner_forcing.confidence ?? 0),
        }
      : null,
    doubleSound: result.answers.double_sound?.type === "noul"
      ? {
          probability: Number(result.answers.double_sound.noul ?? 0.5),
          confidence: Number(result.answers.double_sound.confidence ?? 0),
        }
      : null,
  };
}

export async function evaluateBridgeLeadDecision(payload) {
  const seat = String(payload?.seat || "").trim().toUpperCase();
  const dealer = String(payload?.dealer || "").trim().toUpperCase();
  const declarer = String(payload?.declarer || "").trim().toUpperCase();
  const vulnerability = String(payload?.vulnerability || "None").trim();
  const contract = String(payload?.contract || "").trim().toUpperCase();
  const hand = String(payload?.hand || "").trim();
  const hcp = Number(payload?.hcp);
  const shape = Array.isArray(payload?.shape) ? payload.shape.map(Number) : null;
  const auction = Array.isArray(payload?.auction) ? payload.auction : [];
  const rawCandidates = Array.isArray(payload?.candidates) ? payload.candidates : [];

  if (!VALID_SEATS.has(seat) || !VALID_SEATS.has(dealer) || !VALID_SEATS.has(declarer)) {
    throw Object.assign(new Error("seat, dealer, and declarer must be one of N, E, S, W."), { statusCode: 400 });
  }
  if (!VALID_VUL.has(vulnerability)) {
    throw Object.assign(new Error("Invalid vulnerability value."), { statusCode: 400 });
  }
  if (!contract || contract.length > 10) {
    throw Object.assign(new Error("contract is required (e.g. 4S, 3NT, 4HX)."), { statusCode: 400 });
  }
  if (!hand || hand.length > 40) {
    throw Object.assign(new Error("hand must be a non-empty S.H.D.C string."), { statusCode: 400 });
  }
  if (rawCandidates.length < 2 || rawCandidates.length > 6) {
    throw Object.assign(new Error("candidates must contain between 2 and 6 legal opening leads."), { statusCode: 400 });
  }

  const seenCards = new Set();
  const candidates = [];
  for (const item of rawCandidates) {
    const label = normalizeCardLabel(typeof item === "string" ? item : item?.label);
    if (seenCards.has(label)) continue;
    seenCards.add(label);
    const note = typeof item === "object" && item?.note ? String(item.note).slice(0, 120) : "";
    candidates.push({ label, key: `lead_${label}`, note });
  }
  if (candidates.length < 2) {
    throw Object.assign(new Error("At least 2 distinct candidate leads are required."), { statusCode: 400 });
  }

  const choiceCriteria = {};
  for (const cand of candidates) {
    choiceCriteria[cand.key] = cand.note ? `${describeCard(cand.label)} ${cand.note}` : describeCard(cand.label);
  }

  const contextBlock = [
    "Contract Bridge Opening Lead Decision (Duplicate IMP scoring)",
    `Contract: ${contract} by ${declarer} | Opening Leader: ${seat} | Dealer: ${dealer} | Vulnerability: ${vulnerability}`,
    `Leader Hand (S.H.D.C): ${hand}${Number.isFinite(hcp) ? ` | HCP: ${hcp}` : ""}${shape?.length === 4 ? ` | Shape (S-H-D-C): ${shape.join("-")}` : ""}`,
    `Full Auction: ${formatAuctionText(auction)}`,
    `Candidate legal opening leads under consideration: ${candidates.map((c) => c.label).join(", ")}`,
  ].join("\n");

  const questions = {
    best_lead: {
      type: "choice",
      instructions:
        "At Duplicate IMP scoring (primary goal: defeat the contract), which single candidate card is the best opening lead given the contract, auction, and leader's hand?",
      criteria: choiceCriteria,
    },
    lead_style: {
      type: "score",
      instructions: "What opening lead strategy does this contract and auction call for?",
      criteria: [
        "Passive / safe lead: avoid blowing a trick against a tight contract.",
        "Trump lead: cut down declarer's ruffing power in a suit contract.",
        "Standard sequence or fourth-best lead in a long or partner-bid suit.",
        "Aggressive attacking lead: cash quick winners or seek a ruff before declarer sets up discards.",
      ],
    },
  };

  const started = performance.now();
  const decisionsAi = getDecisionsClient();
  let result;
  try {
    result = await decisionsAi.decisions.create({
      model: MODEL_ID,
      input: contextBlock,
      questions,
    });
  } catch (error) {
    throw Object.assign(new Error(error?.message || "Gemini Decisions API lead evaluation failed."), {
      statusCode: extractErrorStatus(error),
      code: extractErrorCode(error),
    });
  }

  if (!result?.answers?.best_lead || result.answers.best_lead.type !== "choice") {
    throw Object.assign(
      new Error("Gemini Decisions API returned no valid best_lead answer."),
      { statusCode: 502, promptFeedback: result?.prompt_feedback || null },
    );
  }

  const bestLeadAnswer = result.answers.best_lead;
  const probabilitiesByCard = {};
  for (const cand of candidates) {
    probabilitiesByCard[cand.label] = Number(bestLeadAnswer.probabilities?.[cand.key] ?? 0);
  }
  const chosenLead = String(bestLeadAnswer.choice || "").replace(/^lead_/, "");

  return {
    model: MODEL_ID,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
    chosenLead,
    confidence: Number(bestLeadAnswer.confidence ?? 0),
    probabilities: probabilitiesByCard,
    leadStyle: result.answers.lead_style?.type === "score"
      ? {
          score: Number(result.answers.lead_style.score ?? 0),
          confidence: Number(result.answers.lead_style.confidence ?? 0),
        }
      : null,
  };
}

const EXPLANATION_CACHE = new Map();
const EXPLANATION_CACHE_MAX = 500;

const HCP_BUCKET_BOUNDS = {
  hcp_0_5: [0, 5],
  hcp_6_9: [6, 9],
  hcp_10_12: [10, 12],
  hcp_13_15: [13, 15],
  hcp_15_17: [15, 17],
  hcp_18_21: [18, 21],
  hcp_22_plus: [22, 37],
};

function suitConstraintFromChoice(answer) {
  if (!answer || answer.type !== "choice") return null;
  const choice = String(answer.choice || "");
  const conf = Number(answer.confidence ?? 0);
  if (choice === "unspecified" || conf < 0.72) return null;
  if (choice === "short_0_1") return { min: 0, max: 1, confidence: conf };
  if (choice === "short_2_3") return { min: 0, max: 3, confidence: conf };
  if (choice === "len_4_plus") return { min: 4, max: 13, confidence: conf };
  if (choice === "len_5_plus") return { min: 5, max: 13, confidence: conf };
  if (choice === "len_6_plus") return { min: 6, max: 13, confidence: conf };
  return null;
}

export async function evaluateBidExplanation(payload) {
  const call = normalizeBidLabel(payload?.call || payload?.bid || "");
  const explanation = String(payload?.explanation || "").trim().slice(0, 600);
  const alert = Boolean(payload?.alert);
  const auction = Array.isArray(payload?.auction) ? payload.auction : [];
  if (!explanation) {
    throw Object.assign(new Error("explanation must be a non-empty string."), { statusCode: 400 });
  }

  const cacheKey = `${call}|${alert ? "1" : "0"}|${explanation}`;
  if (EXPLANATION_CACHE.has(cacheKey)) {
    const cached = EXPLANATION_CACHE.get(cacheKey);
    return { ...cached, cached: true, durationMs: 0 };
  }

  const contextBlock = [
    "Contract Bridge Opponent Bid Explanation Analysis",
    `Opponent's Call: ${call}${alert ? " (Alerted)" : ""}`,
    `Opponent's Disclosed Explanation: "${explanation}"`,
    auction.length ? `Auction context before this call: ${formatAuctionText(auction)}` : "",
  ].filter(Boolean).join("\n");

  const suitCriteria = {
    short_0_1: "Promises shortness: void or singleton (0-1 cards, e.g. splinter or shortness showing).",
    short_2_3: "Promises at most 2-3 cards or explicitly denies a 4+ card suit.",
    len_4_plus: "Promises 4+ cards (or a 4-card suit).",
    len_5_plus: "Promises 5+ cards.",
    len_6_plus: "Promises 6+ cards (e.g. weak two, long suit, or preempt).",
    unspecified: "No clear length constraint is stated or implied for this suit.",
  };

  const questions = {
    is_artificial: {
      type: "noul",
      instructions:
        "Does the disclosed explanation indicate an artificial/conventional bid (e.g. transfer, Stayman, splinter, cuebid, Michaels, Bergen, Blackwood, Gerber, relay, or asking bid) rather than a natural bid in the named suit?",
      criteria: {
        true_description: "Artificial or conventional bid whose named suit is not simply a natural suit being shown.",
        false_description: "Natural bid (or standard natural Pass/Double/NT).",
      },
    },
    is_balanced: {
      type: "noul",
      instructions:
        "Does the disclosed explanation specifically promise a balanced or semi-balanced hand (e.g. no singleton/void)?",
      criteria: {
        true_description: "Balanced or semi-balanced distribution is promised.",
        false_description: "Unbalanced, distributional, or distribution not constrained to balanced.",
      },
    },
    hcp_range: {
      type: "choice",
      instructions:
        "What high-card point (HCP) strength range does the disclosed explanation promise for the bidder's hand?",
      criteria: {
        hcp_0_5: "Very weak (0-5 HCP).",
        hcp_6_9: "Weak, preemptive, or minimum response (6-9 HCP).",
        hcp_10_12: "Invitational, limit raise, or light opening (10-12 HCP).",
        hcp_13_15: "Standard opening or medium strength (13-15 HCP).",
        hcp_15_17: "Strong 1NT / medium-strong range (15-17 HCP).",
        hcp_18_21: "Very strong, jump shift, or 2NT range (18-21 HCP).",
        hcp_22_plus: "Strong 2C / game-forcing powerhouse (22+ HCP).",
        hcp_unspecified: "No clear HCP range is stated or implied.",
      },
    },
    suit_S: {
      type: "choice",
      instructions: "What length in SPADES does this bid explanation promise or deny?",
      criteria: suitCriteria,
    },
    suit_H: {
      type: "choice",
      instructions: "What length in HEARTS does this bid explanation promise or deny?",
      criteria: suitCriteria,
    },
    suit_D: {
      type: "choice",
      instructions: "What length in DIAMONDS does this bid explanation promise or deny?",
      criteria: suitCriteria,
    },
    suit_C: {
      type: "choice",
      instructions: "What length in CLUBS does this bid explanation promise or deny?",
      criteria: suitCriteria,
    },
  };

  const started = performance.now();
  const decisionsAi = getDecisionsClient();
  let result;
  try {
    result = await decisionsAi.decisions.create({
      model: MODEL_ID,
      input: contextBlock,
      questions,
    });
  } catch (error) {
    throw Object.assign(new Error(error?.message || "Gemini Decisions API explanation parsing failed."), {
      statusCode: extractErrorStatus(error),
      code: extractErrorCode(error),
    });
  }

  const answers = result?.answers;
  if (!answers) {
    throw Object.assign(new Error("Gemini Decisions API returned no explanation answers."), {
      statusCode: 502,
      promptFeedback: result?.prompt_feedback || null,
    });
  }

  const hcpAns = answers.hcp_range?.type === "choice" ? answers.hcp_range : null;
  const hcpChoice = hcpAns?.choice || "hcp_unspecified";
  const hcpConf = Number(hcpAns?.confidence ?? 0);
  const hcpBounds = hcpConf >= 0.55 ? HCP_BUCKET_BOUNDS[hcpChoice] || null : null;

  const isArtProb = answers.is_artificial?.type === "noul" ? Number(answers.is_artificial.noul ?? 0.5) : 0.5;
  const isBalProb = answers.is_balanced?.type === "noul" ? Number(answers.is_balanced.noul ?? 0.5) : 0.5;

  // Suit indices match game.js / hybrid-worker-core.js: 0=C, 1=D, 2=H, 3=S
  const suits = {};
  const cSuit = suitConstraintFromChoice(answers.suit_C);
  const dSuit = suitConstraintFromChoice(answers.suit_D);
  const hSuit = suitConstraintFromChoice(answers.suit_H);
  const sSuit = suitConstraintFromChoice(answers.suit_S);
  if (cSuit) suits[0] = cSuit;
  if (dSuit) suits[1] = dSuit;
  if (hSuit) suits[2] = hSuit;
  if (sSuit) suits[3] = sSuit;

  const parsedMeaning = {
    source: "decision-1",
    isArtificial: isArtProb >= 0.65,
    artificialProb: isArtProb,
    balancedProb: isBalProb,
    hcpMin: hcpBounds ? hcpBounds[0] : null,
    hcpMax: hcpBounds ? hcpBounds[1] : null,
    hcpConfidence: hcpBounds ? hcpConf : 0,
    suits,
  };

  const output = {
    model: MODEL_ID,
    durationMs: Math.max(1, Math.round(performance.now() - started)),
    cached: false,
    parsedMeaning,
  };

  if (EXPLANATION_CACHE.size >= EXPLANATION_CACHE_MAX) {
    const firstKey = EXPLANATION_CACHE.keys().next().value;
    if (firstKey !== undefined) EXPLANATION_CACHE.delete(firstKey);
  }
  EXPLANATION_CACHE.set(cacheKey, output);
  return output;
}
