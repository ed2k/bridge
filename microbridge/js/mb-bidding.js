/* MicroBridge Binary Bidding Table Engine (BIDTBL00..48.SAY + alert.SAY)
 * Decodes and matches MicroBridge's 20-byte binary rules directly following
 * asm/asmSertbl.pas and asm/asmSerbid.pas, with an off-book fallback bidder
 * when an auction leaves the compiled SAYC table.
 */

import {
  CLUBS,
  DIAMONDS,
  HEARTS,
  SPADES,
  NT,
  SEAT_NAMES,
  auctionStatus,
  isCallLegal,
  isSideVulnerable,
  formatBidToken,
} from "./mb-core.js";
import { evaluateMicroBridgeHand } from "./mb-hand-eval.js";

const PAGE_SIZE = 40960;
const REC_SIZE = 20;

export class MicroBridgeBidder {
  constructor({ bidtblBytes = null, alerts = {} } = {}) {
    this.bidtbl = bidtblBytes; // Uint8Array (49 * 40960)
    this.alerts = alerts || {};
    this.reset();
  }

  loadData(bidtblBytes, alerts = {}) {
    this.bidtbl = bidtblBytes instanceof Uint8Array ? bidtblBytes : new Uint8Array(bidtblBytes);
    this.alerts = alerts || {};
  }

  reset() {
    // Tree cursors per partnership: NS (side 0) and EW (side 1)
    this.sideCursor = [
      { page: 0, offset: 0, opened: false, inTable: true },
      { page: 0, offset: 0, opened: false, inTable: true },
    ];
    this.activeSide = null; // 0 = NS opened first, 1 = EW opened first
    this.tablePage = 0;
    this.tableOffset = 0;
    this.inTable = Boolean(this.bidtbl && this.bidtbl.length >= PAGE_SIZE);
    this.nopBids = 0;
    this.oppEntered = false;
    // Inferred bidding bounds per seat (0=N, 1=E, 2=S, 3=W)
    this.bounds = [0, 1, 2, 3].map(() => ({
      hcpMin: 0,
      hcpMax: 40,
      tpMin: 0,
      tpMax: 40,
      suitMin: [0, 0, 0, 0],
      suitMax: [13, 13, 13, 13],
      lastRule: null,
    }));
  }

  getAlertText(alertCode) {
    if (!alertCode || alertCode === 0) return "";
    return this.alerts[String(alertCode)] || "";
  }

  readRecord(page, byteOffset) {
    if (!this.bidtbl) return null;
    const base = page * PAGE_SIZE + byteOffset;
    if (base < 0 || base + REC_SIZE > this.bidtbl.length) return null;
    const b = this.bidtbl.subarray(base, base + REC_SIZE);
    const word = (off) => b[off] | (b[off + 1] << 8);

    const suitCode = (b[1] >> 5) & 7; // 0..3=C..S, 4=NT, 5=X, 6=XX, 7=Pass
    const level = (b[1] >> 2) & 7;
    const tpMin = b[0] & 0x1f;
    const tpMaxRaw = (word(0) >> 5) & 0x1f;
    const hcpMin = b[2] & 0x1f;
    const hcpMaxRaw = (word(2) >> 5) & 0x1f;
    const hcpPlusFlag = (b[3] & 4) !== 0;
    const hcpMinusFlag = (b[3] & 8) !== 0;
    const plyPlusFlag = (b[3] & 0x10) !== 0;
    const plyMinusFlag = (b[3] & 0x20) !== 0;
    const scoringMode = (b[3] >> 6) & 3; // 0=any, 1=MP, 2=IMP
    const cntMin = b[4] & 0x0f;
    const cntMax = (b[4] >> 4) & 0x0f;
    const eot = (b[5] >> 2) & 3;
    const vulFlag = b[5] & 3;
    const wkFlag = (b[5] >> 4) & 1;
    const prt = (b[5] >> 5) & 7;
    const eob = (b[6] & 1) !== 0;
    const stp = (b[6] >> 1) & 1;
    const st = (b[6] >> 3) & 3;
    const extVul = (b[6] >> 5) & 3;
    const alt = b[7];
    const dpOrPly = (b[17] & 1) !== 0;
    const dpMin = b[16] & 0x0f;
    const dpMaxRaw = (b[16] >> 4) & 0x0f;
    const nxtSgn = b[17] >> 2;
    const nxtAdr = (word(18) & 0x7ff) * REC_SIZE;

    const suits = [];
    for (let s = 0; s < 4; s += 1) {
      const sw = word(8 + s * 2);
      suits.push({
        lMinRaw: sw & 0x1f,
        lMaxRaw: (sw >> 5) & 0x1f,
        qual: (sw >> 10) & 0x3f, // b[9+2s] >> 2
      });
    }

    return {
      raw: b,
      suitCode,
      level,
      tpMin,
      tpMax: tpMaxRaw === 31 ? 127 : tpMaxRaw,
      hcpMin,
      hcpMax: hcpMaxRaw === 31 ? 127 : hcpMaxRaw,
      hcpPlusFlag,
      hcpMinusFlag,
      plyPlusFlag,
      plyMinusFlag,
      scoringMode,
      cntMin,
      cntMax,
      eot,
      vulFlag,
      wkFlag,
      prt,
      eob,
      stp,
      st,
      extVul,
      alt,
      dpOrPly,
      dpMin,
      dpMaxRaw,
      nxtSgn,
      nxtAdr,
      suits,
    };
  }

  recordToCall(rec) {
    if (rec.suitCode === 7) return { type: "pass" };
    if (rec.suitCode === 5) return { type: "double" };
    if (rec.suitCode === 6) return { type: "redouble" };
    return { type: "bid", level: rec.level, denomination: rec.suitCode };
  }

  resolveLen(raw, handEval) {
    if ((raw & 0x10) === 0) return raw;
    const refSuit = (raw >> 2) & 3;
    let dl = handEval.len[refSuit];
    const adj = raw & 3;
    if (adj === 1) dl += 1;
    else if (adj !== 0) dl -= 1;
    return dl;
  }

  rangeDev(val, min, max) {
    if (val < min) return min - val;
    if (val > max) return val - max;
    return 0;
  }

  // Mirrors asm_SERTBL deviation calculation (0 = exact match, 99 = hard reject)
  matchRule(rec, handEval, ctx) {
    let mat = 0;
    let diffSol = 0;
    const minor4 = rec.suitCode <= 1 && rec.level >= 4;

    // Scoring mode check (0=any, 1=MP/teamMode=0, 2=IMP/teamMode=1)
    if (rec.scoringMode !== 0 && (rec.scoringMode - 1) !== ctx.teamMode) {
      return 99;
    }

    // Vulnerability check
    if (rec.vulFlag !== 0) {
      if (rec.vulFlag === 3) {
        let ev = rec.extVul;
        const isNs = ctx.seat % 2 === 0;
        if (isNs && ev === 1) ev = 2;
        else if (isNs && ev === 2) ev = 1;
        if (ev !== ctx.vulCode) return 99;
      } else {
        if ((rec.vulFlag >> 1) !== ctx.sideVul) return 99;
      }
    }

    // Total Points check (TP + LPT + FIT9 + SHPT)
    const tpVal = Math.max(0, handEval.tp + handEval.lp + ctx.fit9 + (minor4 ? 0 : ctx.shpt));
    const tpDev = this.rangeDev(tpVal, rec.tpMin, rec.tpMax);
    const tpPenalty = ctx.slamZone ? tpDev * 2 : tpDev;
    mat += tpPenalty;

    // HCP check
    let hcpVal = handEval.hcp;
    if (ctx.nopBids >= 5 && handEval.lp > 0) hcpVal += 1;
    let hcpDev = this.rangeDev(hcpVal, rec.hcpMin, rec.hcpMax);
    if (handEval.lp > 0 && hcpDev > 0 && ctx.nopBids >= 5) {
      if (this.rangeDev(hcpVal - 1, rec.hcpMin, rec.hcpMax) === 0) {
        diffSol = hcpDev;
        hcpDev = 0;
      }
    }
    const hcpPen = ctx.slamZone ? hcpDev * 2 : hcpDev;
    if (hcpPen > tpPenalty) {
      mat += hcpPen - tpPenalty;
    }

    // HCP+ / HCP- half-point tie flags
    if (rec.hcpMinusFlag && hcpVal === rec.hcpMax) {
      if (handEval.hcpPlus || handEval.lpPlus || (ctx.nopBids < 5 && handEval.lp > 0)) mat += 1;
    }
    if (rec.hcpPlusFlag && hcpVal === rec.hcpMin) {
      if (!handEval.hcpPlus && !handEval.lpPlus && !(ctx.nopBids < 5 && handEval.lp > 0)) mat += 1;
    }

    // DP or Playing-Tricks check
    let dpMax = 127;
    if (!rec.dpOrPly) {
      dpMax = rec.dpMaxRaw === 15 ? 127 : rec.dpMaxRaw;
      mat += this.rangeDev(handEval.dp, rec.dpMin, dpMax);
    } else {
      const plyMin = rec.dpMin * 2 + (rec.plyPlusFlag ? 1 : 0);
      const plyMax = rec.dpMaxRaw * 2 + (rec.plyMinusFlag ? 0 : 1);
      const pDev = this.rangeDev(handEval.plyTrk2, plyMin, plyMax);
      mat += pDev + ((pDev + 1) >> 1);
    }

    // Controls check (2*A + K)
    const cntDev = this.rangeDev(handEval.controls, rec.cntMin, rec.cntMax);
    mat += cntDev * 2;

    // Four suits: length + strength / A-K-Q checks
    for (let s = 0; s < 4; s += 1) {
      const sc = rec.suits[s];
      const lMin = this.resolveLen(sc.lMinRaw, handEval);
      const lMax = this.resolveLen(sc.lMaxRaw, handEval);
      const len = handEval.len[s];
      let matMinus = (dpMax <= 2 && lMin === 2 && len === 1) ? 1 : 0;
      let lDev = this.rangeDev(len, lMin, lMax);
      if (ctx.slamZone) lDev *= 2;
      mat += lDev * 3;

      let qual = sc.qual;
      if (qual === 0x37) qual = 0x1a;
      if (qual === 0x30) mat -= matMinus;

      const hi = qual & 0x30;
      if (hi === 0x30) {
        // Minimum strength requirement
        let sMin = qual & 7;
        if ((qual & 0x0f) >= 7 && (sc.lMinRaw & 0x10) === 0) {
          const extra = len - sc.lMinRaw;
          if (extra > 0) sMin = Math.max(0, sMin - extra);
        }
        let sVal = handEval.strg[s];
        const m6 = handEval.masks[s] & 0x3f;
        if (m6 === 0x3a || m6 === 0x3c) sVal = 4; // KJ109x or QJ109x
        let sDev = this.rangeDev(sVal, sMin, 127);
        if (ctx.slamZone) sDev *= 2;
        mat += sDev + (sDev >> 1);
      } else if ((qual & 0x0c) === 0x0c) {
        // Maximum strength requirement
        const sMax = qual & 3;
        let sVal = handEval.strg[s];
        const m6 = handEval.masks[s] & 0x3f;
        if (m6 === 0x3a || m6 === 0x3c) sVal = 4;
        let sDev = this.rangeDev(sVal, 0, sMax);
        if (ctx.slamZone) sDev *= 2;
        mat += sDev + (sDev >> 1);
      } else {
        // Exact A / K / Q presence/absence flags
        if (hi === 0x10) {
          if (!handEval.ace[s]) {
            if (qual === 0x1a && handEval.king[s]) mat += 1;
            else mat += 5;
          }
        } else if (hi === 0x00 && handEval.ace[s]) {
          mat += 5;
        }
        const mid = qual & 0x0c;
        if (mid === 0x04 && !handEval.king[s]) mat += 5;
        else if (mid === 0x00 && handEval.king[s]) mat += 5;
        const lo = qual & 0x03;
        if (lo === 0x01 && !handEval.queen[s]) mat += 5;
        else if (lo === 0x00 && handEval.queen[s]) mat += 5;
      }
    }

    if (rec.wkFlag === 1) {
      if (mat !== 0) return 99;
      mat = diffSol === 0 ? 0 : diffSol === 1 ? 1 : 2;
    } else {
      mat += diffSol;
    }

    return mat;
  }

  readBlock(page, byteOffset) {
    if (!this.bidtbl) return [];
    const recs = [];
    let off = byteOffset;
    for (let guard = 0; guard < 512; guard += 1) {
      const rec = this.readRecord(page, off);
      if (!rec) break;
      recs.push({ ...rec, byteOffset: off });
      if (rec.eob) break;
      off += REC_SIZE;
    }
    return recs;
  }

  buildMatchContext(seat, handEval, auctionLog, dealer, vulnerability, teamMode = 1) {
    const partnerSeat = (seat + 2) % 4;
    const pb = this.bounds[partnerSeat];
    let fit9 = 0;
    let fit8 = false;
    for (let s = 0; s < 4; s += 1) {
      const combinedMin = handEval.len[s] + pb.suitMin[s];
      if (combinedMin >= 8) {
        fit8 = true;
        if (combinedMin >= 9) fit9 += (combinedMin - 8) - handEval.is4333;
      }
    }
    fit9 = Math.max(0, fit9);

    const vStr = String(vulnerability || "None").toLowerCase();
    const vulCode = vStr === "both" ? 3 : vStr === "ew" ? 2 : vStr === "ns" ? 1 : 0;
    const sideVul = isSideVulnerable(vulnerability, seat) ? 1 : 0;
    const combMin = pb.tpMin + handEval.tp + handEval.lp + fit9;
    const slamZone = (handEval.plyTrk2 >= 20 || combMin >= 30) ? 2 : combMin >= 29 ? 1 : 0;

    return {
      seat,
      teamMode: teamMode ? 1 : 0,
      vulCode,
      sideVul,
      fit9,
      fit8,
      shpt: 0,
      slamZone,
      nopBids: this.nopBids,
      auctionLog,
      dealer,
    };
  }

  // Record a call (from either AI or human) to advance the binary tree cursor and bounds
  recordCall(call, seat, { rule = null } = {}) {
    if (!call) return;
    const st = auctionStatus([], 0);
    void st;

    const b = this.bounds[seat];
    if (rule) {
      if (rule.tpMin > 0) b.tpMin = Math.max(b.tpMin, rule.tpMin);
      if (rule.tpMax < 127) b.tpMax = Math.min(b.tpMax, rule.tpMax);
      if (rule.hcpMin > 0) b.hcpMin = Math.max(b.hcpMin, rule.hcpMin);
      if (rule.hcpMax < 127) b.hcpMax = Math.min(b.hcpMax, rule.hcpMax);
      for (let s = 0; s < 4; s += 1) {
        const sc = rule.suits[s];
        if ((sc.lMinRaw & 0x10) === 0 && sc.lMinRaw > 0) {
          b.suitMin[s] = Math.max(b.suitMin[s], sc.lMinRaw);
        }
        if ((sc.lMaxRaw & 0x10) === 0 && sc.lMaxRaw < 13) {
          b.suitMax[s] = Math.min(b.suitMax[s], sc.lMaxRaw);
        }
      }
      b.lastRule = rule;
    }

    if (call.type === "pass" && this.activeSide === null) {
      return;
    }

    const isDefendingSide = this.activeSide !== null && (seat % 2) !== this.activeSide;
    if (isDefendingSide && call.type !== "pass") {
      this.oppEntered = true;
    }

    // Compiled BIDTBL00..48.SAY skips silent defenders' passes once nopBids >= 4
    // (after opener's rebid, the tree jumps straight to responder's node).
    if (this.inTable && this.bidtbl && isDefendingSide && !this.oppEntered && this.nopBids >= 4) {
      if (call.type !== "pass") {
        this.inTable = false;
      }
      this.nopBids += 1;
      return;
    }

    if (this.inTable && this.bidtbl) {
      const targetRec = rule || this.findMatchingRuleForCall(call, this.tablePage, this.tableOffset);
      if (targetRec) {
        if (this.activeSide === null && call.type !== "pass") {
          this.activeSide = seat % 2;
        }
        if (targetRec.eot >= 2) {
          this.inTable = false;
        } else {
          this.tablePage = targetRec.nxtSgn;
          this.tableOffset = targetRec.nxtAdr;
        }
      } else {
        this.inTable = false;
      }
    }

    if (this.activeSide !== null) this.nopBids += 1;
  }

  findMatchingRuleForCall(call, page, offset) {
    const block = this.readBlock(page, offset);
    for (const rec of block) {
      const rc = this.recordToCall(rec);
      if (
        rc.type === call.type
        && (call.type !== "bid" || (rc.level === call.level && rc.denomination === call.denomination))
      ) {
        return rec;
      }
    }
    return null;
  }

  chooseBid({ seat, hand, auctionLog, dealer, vulnerability, teamMode = 1, blevel = 2 }) {
    const st = auctionStatus(auctionLog, dealer);
    if (st.complete) return { call: { type: "pass" }, source: "complete", alert: "", rule: null };

    const handEval = evaluateMicroBridgeHand(hand);
    const ctx = this.buildMatchContext(seat, handEval, auctionLog, dealer, vulnerability, teamMode);

    const isSilentDefenderAtLateNode = (
      this.activeSide !== null
      && (seat % 2) !== this.activeSide
      && !this.oppEntered
      && this.nopBids >= 4
    );

    // Stage 1: Lookup compiled MicroBridge BIDTBL00..48.SAY binary rule tree
    if (this.inTable && this.bidtbl && !isSilentDefenderAtLateNode) {
      const block = this.readBlock(this.tablePage, this.tableOffset);
      let best = null;
      let bestMat = 999;
      let bestPrt = -1;

      for (const rec of block) {
        if (rec.suitCode === 5 && st.doubled !== 0) continue;
        const call = this.recordToCall(rec);
        if (!isCallLegal(call, auctionLog, dealer)) continue;

        const mat = this.matchRule(rec, handEval, ctx);
        if (mat < bestMat || (mat === bestMat && rec.prt > bestPrt)) {
          bestMat = mat;
          bestPrt = rec.prt;
          best = { rec, call, mat };
        }
      }

      const maxAllowedMat = ctx.slamZone === 2 ? 1 : 3;
      if (best && best.mat <= maxAllowedMat) {
        const alertText = this.getAlertText(best.rec.alt);
        return {
          call: best.call,
          source: `SAYC Table (p${this.tablePage}:${best.rec.byteOffset}, dev=${best.mat})`,
          alert: alertText,
          alertCode: best.rec.alt,
          rule: best.rec,
          eval: handEval,
        };
      }
    }

    // Stage 2: Off-book fallback bidder (Maximum/Reasonable level + fit + competitive logic)
    const fallback = this.offBookBid(seat, handEval, auctionLog, dealer, vulnerability, teamMode, blevel);
    return {
      ...fallback,
      eval: handEval,
    };
  }

  offBookBid(seat, handEval, auctionLog, dealer, vulnerability, teamMode, blevel) {
    const st = auctionStatus(auctionLog, dealer);
    const partnerSeat = (seat + 2) % 4;
    const pb = this.bounds[partnerSeat];
    const sideVul = isSideVulnerable(vulnerability, seat);

    // Estimate combined partnership strength using partner's inferred lower bounds (relaxed slightly by blevel)
    const aggr = (blevel - 2) * 0.5 + (teamMode === 1 && sideVul ? 0.5 : 0);
    const pHcp = Math.max(pb.hcpMin, pb.hcpMax < 40 ? Math.round((pb.hcpMin + pb.hcpMax) / 2) : pb.hcpMin);
    const pTp = Math.max(pb.tpMin, pb.tpMax < 40 ? Math.round((pb.tpMin + pb.tpMax) / 2) : pb.tpMin);
    const combHcp = handEval.hcp + pHcp + aggr;
    const combTp = handEval.tp + pTp + aggr;

    // Track suits bid by opponents so off-book fallback never raises their suit
    const oppSuits = new Set();
    for (const c of auctionLog || []) {
      if (c?.type === "bid" && c.denomination < 4 && c.seat != null && (c.seat % 2) !== (seat % 2)) {
        oppSuits.add(c.denomination);
      }
    }

    // Find best fit suit (8+ cards combined with partner's known minimum), excluding opponents' suits
    let bestFit = -1;
    let bestFitLen = 0;
    for (let s = 3; s >= 0; s -= 1) {
      if (oppSuits.has(s)) continue;
      const tot = handEval.len[s] + pb.suitMin[s];
      if (tot >= 8 && tot > bestFitLen) {
        bestFitLen = tot;
        bestFit = s;
      }
    }

    const tryBid = (level, denom, reason) => {
      const call = { type: "bid", level, denomination: denom };
      if (isCallLegal(call, auctionLog, dealer)) {
        return { call, source: `Off-book (${reason})`, alert: "", rule: null };
      }
      return null;
    };

    // High-level slam check with strong combined values & controls
    if (combTp >= 33 && handEval.controls >= 4 && bestFit >= 0) {
      const c = tryBid(6, bestFit, "slam try with fit");
      if (c) return c;
    }
    if (combHcp >= 33 && handEval.balanced) {
      const c = tryBid(6, NT, "balanced slam values");
      if (c) return c;
    }

    // Major / NT game decisions
    if (bestFit >= HEARTS && combTp >= 25.5) {
      const c = tryBid(4, bestFit, `major game (${bestFitLen}-card fit)`);
      if (c) return c;
    }
    if (combHcp >= 25 && (!st.highest || st.highest.level < 3 || (st.highest.level === 3 && st.highest.denomination < NT))) {
      const c = tryBid(3, NT, "game values in NT");
      if (c) return c;
    }

    // Partscore fit compete up to the Law of Total Tricks (or level 3)
    if (bestFit >= 0 && st.highest && st.highest.seat % 2 !== seat % 2) {
      const lawLevel = Math.min(4, Math.max(1, bestFitLen - 6));
      if (st.highest.level < lawLevel && combTp >= 19) {
        const c = tryBid(st.highest.level + 1, bestFit, "competitive raise");
        if (c) return c;
      }
    }

    // Penalty double against overbid opponents
    if (st.highest && st.highest.seat % 2 !== seat % 2 && st.doubled === 0) {
      const oppSuit = st.highest.denomination;
      if (
        (st.highest.level >= 4 && handEval.hcp >= 13 && (oppSuit === NT || handEval.len[oppSuit] >= 4))
        || (st.highest.level >= 5 && handEval.hcp >= 10 && handEval.nAce >= 2)
      ) {
        return { call: { type: "double" }, source: "Off-book (penalty X)", alert: "", rule: null };
      }
    }

    return { call: { type: "pass" }, source: "Off-book (Pass)", alert: "", rule: null };
  }

  getBoundsSnapshot() {
    return this.bounds.map((b, seat) => ({
      seat,
      name: SEAT_NAMES[seat],
      hcpMin: b.hcpMin,
      hcpMax: b.hcpMax,
      tpMin: b.tpMin,
      tpMax: b.tpMax,
      suitMin: [...b.suitMin],
      suitMax: [...b.suitMax],
    }));
  }
}

export function describeBidCall(call, alertText = "") {
  return `${formatBidToken(call)}${alertText ? ` [${alertText}]` : ""}`;
}
