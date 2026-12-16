(function (root) {
  "use strict";

  const DENOMINATION_TO_DDS = [3, 2, 1, 0, 4]; // C, D, H, S, NT -> DDS S, H, D, C, NT
  const DENOM_SHORT = ["♣", "♦", "♥", "♠", "NT"];
  const DENOM_ASCII = ["C", "D", "H", "S", "NT"];
  const SUIT_SYMBOLS = ["♣", "♦", "♥", "♠"];
  const RANK_LABELS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"];
  const SEAT_NAMES = ["North", "East", "South", "West"];
  const SEAT_SHORT = ["N", "E", "S", "W"];

  const IMP_TABLE = [
    [20, 0], [50, 1], [90, 2], [130, 3], [170, 4], [220, 5],
    [270, 6], [320, 7], [370, 8], [430, 9], [500, 10], [600, 11],
    [750, 12], [900, 13], [1100, 14], [1300, 15], [1500, 16], [1750, 17],
    [2000, 18], [2250, 19], [2500, 20], [3000, 21], [3500, 22], [4000, 23],
  ];

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2;
  }

  function formatCard(card) {
    if (card == null || card < 0 || card > 51) return "?";
    return `${SUIT_SYMBOLS[cardSuit(card)]}${RANK_LABELS[card % 13]}`;
  }

  function formatContract(contract, doubled = 0) {
    if (!contract) return "Passed out";
    const dbl = doubled === 2 ? "XX" : doubled === 1 ? "X" : "";
    const seat = contract.declarer != null ? ` ${SEAT_SHORT[contract.declarer]}` : "";
    return `${contract.level}${DENOM_SHORT[contract.denomination] ?? "NT"}${dbl}${seat}`;
  }

  function formatContractAscii(contract, doubled = 0) {
    if (!contract) return "PASS";
    const dbl = doubled === 2 ? "XX" : doubled === 1 ? "X" : "";
    const seat = contract.declarer != null ? ` ${SEAT_SHORT[contract.declarer]}` : "";
    return `${contract.level}${DENOM_ASCII[contract.denomination] ?? "NT"}${dbl}${seat}`;
  }

  function scoreDiffToImps(diff) {
    const abs = Math.abs(Math.round(diff));
    const sign = diff < 0 ? -1 : 1;
    for (const [limit, imps] of IMP_TABLE) {
      if (abs < limit) return sign * imps;
    }
    return sign * 24;
  }

  function isSideVulnerable(vulnerability, side) {
    if (!vulnerability) return false;
    if (Array.isArray(vulnerability)) return Boolean(vulnerability[side % 2]);
    if (typeof vulnerability === "string") {
      const normalized = vulnerability.trim().toUpperCase();
      if (normalized === "BOTH" || normalized === "ALL") return true;
      return side % 2 === 0 ? (normalized === "NS" || normalized === "N-S") : (normalized === "EW" || normalized === "E-W");
    }
    return Boolean(side % 2 === 0 ? vulnerability.ns : vulnerability.ew);
  }

  function scoreContract(contract, tricks, doubled = 0, vulnerable = false) {
    const level = contract.level;
    const denomination = contract.denomination;
    const required = level + 6;
    const diff = tricks - required;

    if (diff < 0) {
      const down = -diff;
      if (doubled === 0) return -(down * (vulnerable ? 100 : 50));
      const mult = doubled === 2 ? 2 : 1;
      let penalty;
      if (vulnerable) {
        penalty = down === 1 ? 200 : 200 + (down - 1) * 300;
      } else if (down === 1) {
        penalty = 100;
      } else if (down === 2) {
        penalty = 300;
      } else if (down === 3) {
        penalty = 500;
      } else {
        penalty = 500 + (down - 3) * 300;
      }
      return -(penalty * mult);
    }

    const base = denomination === 4
      ? 40 + (level - 1) * 30
      : level * (denomination < 2 ? 20 : 30);
    const trickScore = base * (doubled === 2 ? 4 : doubled === 1 ? 2 : 1);
    const gameBonus = trickScore >= 100 ? (vulnerable ? 500 : 300) : 50;
    const slamBonus = level === 6 ? (vulnerable ? 750 : 500) : level === 7 ? (vulnerable ? 1500 : 1000) : 0;
    const insult = doubled === 2 ? 100 : doubled === 1 ? 50 : 0;
    const overtrickValue = doubled === 0
      ? (denomination < 2 ? 20 : 30)
      : (vulnerable ? 200 : 100) * (doubled === 2 ? 2 : 1);

    return trickScore + gameBonus + slamBonus + insult + diff * overtrickValue;
  }

  function trickWinner(trick, trump) {
    const leadSuit = cardSuit(trick[0].card);
    let best = trick[0];
    for (let i = 1; i < trick.length; i += 1) {
      const play = trick[i];
      const bestSuit = cardSuit(best.card);
      const playSuit = cardSuit(play.card);
      const bestTrump = trump !== 4 && bestSuit === trump;
      const playTrump = trump !== 4 && playSuit === trump;
      if (playTrump && !bestTrump) best = play;
      else if (playTrump === bestTrump && playSuit === bestSuit && cardRank(play.card) > cardRank(best.card)) best = play;
    }
    return best.seat;
  }

  function legalCards(hand, trick) {
    if (!trick.length) return [...hand];
    const leadSuit = cardSuit(trick[0].card);
    const follow = hand.filter((card) => cardSuit(card) === leadSuit);
    return follow.length ? follow : [...hand];
  }

  function bestMakeableForSide(table, side, vulnerability) {
    const seats = side === 0 ? [0, 2] : [1, 3];
    const vul = isSideVulnerable(vulnerability, side);
    let best = null;
    for (let denom = 0; denom <= 4; denom += 1) {
      for (const seat of seats) {
        const tricks = table[DENOMINATION_TO_DDS[denom] * 4 + seat];
        if (tricks < 7) continue;
        const maxLevel = tricks - 6;
        // Pick highest level that improves score (partscore vs game vs 6-slam vs 7-slam)
        for (let level = 1; level <= maxLevel; level += 1) {
          const score = scoreContract({ level, denomination: denom }, tricks, 0, vul);
          const candidate = { level, denomination: denom, declarer: seat, doubled: 0, tricks, score, side };
          if (
            !best
            || candidate.score > best.score
            || (candidate.score === best.score && (candidate.level < best.level || (candidate.level === best.level && candidate.denomination > best.denomination)))
          ) {
            best = candidate;
          }
        }
      }
    }
    return best;
  }

  /**
   * Computes standard duplicate Par contract and NS Par score from a 20-entry DDS makeable table.
   */
  function computePar(table, vulnerability = "None") {
    const bestNs = bestMakeableForSide(table, 0, vulnerability);
    const bestEw = bestMakeableForSide(table, 1, vulnerability);

    if (!bestNs && !bestEw) {
      return {
        nsScore: 0,
        contract: null,
        side: null,
        bestNs: null,
        bestEw: null,
        label: "Passed out (0)",
      };
    }

    // Determine who owns the highest-ranking makeable contract (or highest score if tied)
    const bidRank = (c) => c.level * 5 + c.denomination;
    let parSide;
    if (bestNs && !bestEw) parSide = 0;
    else if (!bestNs && bestEw) parSide = 1;
    else {
      // Check if one side can legally outbid the other's best makeable contract and still make
      const nsRank = bidRank(bestNs);
      const ewRank = bidRank(bestEw);
      parSide = nsRank >= ewRank ? 0 : 1;
    }

    // Iterate competitive bidding / sacrifice equilibrium up to 7NT
    let current = parSide === 0 ? bestNs : bestEw;
    let currentNsScore = parSide === 0 ? current.score : -current.score;

    for (let iter = 0; iter < 8; iter += 1) {
      const oppSide = 1 - current.side;
      const oppVul = isSideVulnerable(vulnerability, oppSide);
      const oppSeats = oppSide === 0 ? [0, 2] : [1, 3];
      const minRank = bidRank(current) + 1;

      let bestOverbid = null;
      for (let rank = minRank; rank <= 7 * 5 + 4; rank += 1) {
        const level = Math.floor(rank / 5);
        const denom = rank % 5;
        if (level < 1 || level > 7) continue;
        // Best declarer seat for oppSide in this strain
        let bestTricks = -1;
        let bestSeat = oppSeats[0];
        for (const s of oppSeats) {
          const tr = table[DENOMINATION_TO_DDS[denom] * 4 + s];
          if (tr > bestTricks) {
            bestTricks = tr;
            bestSeat = s;
          }
        }
        const makes = bestTricks >= level + 6;
        const doubled = makes ? 0 : 1;
        const sideScore = scoreContract({ level, denomination: denom }, bestTricks, doubled, oppVul);
        const nsScore = oppSide === 0 ? sideScore : -sideScore;
        const improvesForOpp = oppSide === 0 ? nsScore > currentNsScore : nsScore < currentNsScore;
        if (improvesForOpp) {
          const cand = {
            level,
            denomination: denom,
            declarer: bestSeat,
            doubled,
            tricks: bestTricks,
            score: sideScore,
            side: oppSide,
            nsScore,
          };
          if (
            !bestOverbid
            || (oppSide === 0 ? cand.nsScore > bestOverbid.nsScore : cand.nsScore < bestOverbid.nsScore)
          ) {
            bestOverbid = cand;
          }
        }
      }
      if (!bestOverbid) break;
      current = bestOverbid;
      currentNsScore = bestOverbid.nsScore;
    }

    const signed = currentNsScore > 0 ? `+${currentNsScore}` : `${currentNsScore}`;
    return {
      nsScore: currentNsScore,
      contract: {
        level: current.level,
        denomination: current.denomination,
        declarer: current.declarer,
        doubled: current.doubled,
        tricks: current.tricks,
        side: current.side,
      },
      side: current.side,
      bestNs,
      bestEw,
      label: `${formatContract(current, current.doubled)} (${signed} NS)`,
    };
  }

  function isGameContract(level, denomination) {
    if (denomination === 4) return level >= 3;
    if (denomination === 2 || denomination === 3) return level >= 4;
    return level >= 5;
  }

  function evalContractOnDistribution(trickCounts, solved, contract, doubled = 0, vulnerable = false) {
    if (!contract || !trickCounts || !solved) return null;
    const required = contract.level + 6;
    let made = 0;
    let meanTricksSum = 0;
    let scoreSum = 0;
    for (let t = 0; t <= 13; t += 1) {
      const w = trickCounts[t] || 0;
      if (!w) continue;
      meanTricksSum += t * w;
      if (t >= required) made += w;
      scoreSum += w * scoreContract(contract, t, doubled, vulnerable);
    }
    return {
      level: contract.level,
      denomination: contract.denomination,
      declarer: contract.declarer,
      doubled,
      makeProb: made / solved,
      meanTricks: meanTricksSum / solved,
      expectedScore: scoreSum / solved,
      isGame: isGameContract(contract.level, contract.denomination),
      isSlam: contract.level >= 6,
      label: formatContract(contract, doubled),
    };
  }

  function findBestContractOnDistribution(combinedCounts, solved, sideSeats, vulnerable, minLegalRank = 5) {
    const gameThreshold = vulnerable ? 0.38 : 0.44;
    let best = null;
    for (let denom = 0; denom <= 4; denom += 1) {
      for (const decl of sideSeats) {
        const counts = combinedCounts[denom][decl];
        for (let level = 1; level <= 7; level += 1) {
          const rank = level * 5 + denom;
          if (rank < minLegalRank) continue;
          const cand = evalContractOnDistribution(counts, solved, { level, denomination: denom, declarer: decl }, 0, vulnerable);
          if (!cand || cand.expectedScore <= 0) continue;
          // Enforce standard IMP break-even thresholds so low-probability games/slams
          // cannot win purely on raw point asymmetry.
          if (level === 7 && cand.makeProb < 0.65) continue;
          if (level === 6 && cand.makeProb < 0.48) continue;
          if (cand.isGame && !cand.isSlam && cand.makeProb < gameThreshold) continue;
          if (!cand.isGame && cand.makeProb < 0.45) continue;
          if (
            !best
            || cand.expectedScore > best.expectedScore + 0.5
            || (Math.abs(cand.expectedScore - best.expectedScore) <= 0.5
              && (cand.makeProb > best.makeProb + 0.01
                || (Math.abs(cand.makeProb - best.makeProb) <= 0.01
                  && (cand.level < best.level || (cand.level === best.level && cand.denomination > best.denomination)))))
          ) {
            best = cand;
          }
        }
      }
    }
    return best;
  }

  /**
   * Computes a strictly single-hand + auction probabilistic bidding evaluation.
   * Each partner on the target side is sampled knowing ONLY their own 13 cards
   * plus the disclosed auction calls (never peeking at partner's or opponents' cards).
   */
  async function computeProbabilisticEstimate(
    { hands, dealer = 0, vulnerability = "None", auctionLog = [], contract = null, doubled = 0, par = null, sampleCountPerSeat = 10, poolLimit = 1800 },
    dds,
    estimateContractOdds,
  ) {
    if (typeof estimateContractOdds !== "function") return null;

    const cleanAuction = Array.isArray(auctionLog)
      ? auctionLog.filter((c) => c && ["bid", "pass", "double", "redouble"].includes(c.type))
      : [];
    const targetSide = contract
      ? (contract.declarer % 2)
      : (par?.side != null ? par.side : 0);
    const sideSeats = targetSide === 0 ? [0, 2] : [1, 3];
    const evalSeats = contract
      ? [contract.declarer, (contract.declarer + 2) % 4]
      : sideSeats;
    const sideVul = isSideVulnerable(vulnerability, targetSide);
    const oppSide = 1 - targetSide;
    const oppVul = isSideVulnerable(vulnerability, oppSide);
    const ddBestOurSpec = targetSide === 0 ? par?.bestNs : par?.bestEw;
    const ddBestOppSpec = targetSide === 0 ? par?.bestEw : par?.bestNs;

    // Minimum contract rank our side could legally buy above the opponents' highest bid in the auction.
    let highestOppRank = 4;
    for (const call of cleanAuction) {
      if (call.type === "bid" && Number.isInteger(call.seat) && (call.seat % 2) === oppSide) {
        const rank = call.level * 5 + call.denomination;
        if (rank > highestOppRank) highestOppRank = rank;
      }
    }
    const minLegalRank = highestOppRank + 1;

    const combinedCounts = Array.from({ length: 5 }, () =>
      Array.from({ length: 4 }, () => Array(14).fill(0)),
    );
    let totalSolved = 0;
    const bySeat = [];

    for (const seat of evalSeats) {
      const res = await estimateContractOdds(
        {
          ownSeat: seat,
          ownCards: hands[seat],
          dealer,
          vulnerability,
          auctionLog: cleanAuction,
          sampleCount: sampleCountPerSeat,
          poolLimit,
        },
        dds,
      );
      if (!res || !res.solved || !res.byStrainDeclarer) continue;

      totalSolved += res.solved;
      const seatCounts = Array.from({ length: 5 }, (_, denom) =>
        Array.from({ length: 4 }, (_, decl) => res.byStrainDeclarer[denom][decl].trickCounts),
      );
      for (let denom = 0; denom < 5; denom += 1) {
        for (let decl = 0; decl < 4; decl += 1) {
          const src = seatCounts[denom][decl];
          const dst = combinedCounts[denom][decl];
          for (let t = 0; t <= 13; t += 1) dst[t] += src[t] || 0;
        }
      }

      const seatActual = contract
        ? evalContractOnDistribution(seatCounts[contract.denomination][contract.declarer], res.solved, contract, doubled, sideVul)
        : null;
      const seatDdBestOur = ddBestOurSpec
        ? evalContractOnDistribution(seatCounts[ddBestOurSpec.denomination][ddBestOurSpec.declarer], res.solved, ddBestOurSpec, 0, sideVul)
        : null;
      const seatPar = par?.contract
        ? evalContractOnDistribution(
            seatCounts[par.contract.denomination][par.contract.declarer],
            res.solved,
            par.contract,
            par.contract.doubled || 0,
            isSideVulnerable(vulnerability, par.contract.side),
          )
        : null;
      const seatBest = findBestContractOnDistribution(seatCounts, res.solved, sideSeats, sideVul, minLegalRank);

      bySeat.push({
        seat,
        seatName: SEAT_NAMES[seat],
        seatShort: SEAT_SHORT[seat],
        solved: res.solved,
        actual: seatActual,
        ddBestOur: seatDdBestOur,
        par: seatPar,
        bestContract: seatBest,
      });
    }

    if (totalSolved <= 0) return null;

    const actualContract = contract
      ? evalContractOnDistribution(combinedCounts[contract.denomination][contract.declarer], totalSolved, contract, doubled, sideVul)
      : null;
    const bestContract = findBestContractOnDistribution(combinedCounts, totalSolved, sideSeats, sideVul, minLegalRank);

    let bestSameStrain = null;
    if (contract) {
      const strainCounts = combinedCounts[contract.denomination][contract.declarer];
      for (let level = 1; level <= 7; level += 1) {
        const rank = level * 5 + contract.denomination;
        if (rank < minLegalRank) continue;
        const cand = evalContractOnDistribution(
          strainCounts,
          totalSolved,
          { level, denomination: contract.denomination, declarer: contract.declarer },
          0,
          sideVul,
        );
        if (cand && (!bestSameStrain || cand.expectedScore > bestSameStrain.expectedScore)) {
          bestSameStrain = cand;
        }
      }
    }

    const ddBestOur = ddBestOurSpec
      ? evalContractOnDistribution(combinedCounts[ddBestOurSpec.denomination][ddBestOurSpec.declarer], totalSolved, ddBestOurSpec, 0, sideVul)
      : null;
    const parContract = par?.contract
      ? evalContractOnDistribution(
          combinedCounts[par.contract.denomination][par.contract.declarer],
          totalSolved,
          par.contract,
          par.contract.doubled || 0,
          isSideVulnerable(vulnerability, par.contract.side),
        )
      : null;
    const oppBest = ddBestOppSpec
      ? evalContractOnDistribution(combinedCounts[ddBestOppSpec.denomination][ddBestOppSpec.declarer], totalSolved, ddBestOppSpec, 0, oppVul)
      : null;

    return {
      basis: "single-hand+bids",
      targetSide,
      minLegalRank,
      sampleCount: totalSolved,
      sampleCountPerSeat,
      hasAuction: cleanAuction.length > 0,
      seatsEvaluated: evalSeats,
      actualContract,
      bestContract,
      bestEv: bestContract ? bestContract.expectedScore : 0,
      bestSameStrain,
      ddBestOur,
      parContract,
      oppBest,
      bySeat,
    };
  }

  function classifyBidding({ contract, doubled = 0, ddTricks, par, vulnerability, probEstimate = null }) {
    const tags = [];
    if (!contract) {
      const impVsPar = scoreDiffToImps(-par.nsScore);
      if (probEstimate) {
        const bestProb = probEstimate.bestContract;
        const bestEv = probEstimate.bestEv ?? 0;
        const biddingImpProb = scoreDiffToImps(-bestEv);
        const targetVul = isSideVulnerable(vulnerability, probEstimate.targetSide ?? 0);
        const gameThresh = targetVul ? 0.38 : 0.44;
        if (bestProb && bestProb.isGame && bestProb.makeProb >= gameThresh && bestProb.expectedScore >= 120) {
          tags.push("PASSED_OUT_GAME");
        } else if (bestProb && bestProb.expectedScore >= 70 && bestProb.makeProb >= 0.55) {
          tags.push("PASSED_OUT_PARTSCORE");
        } else {
          tags.push("PAR_PASSED_OUT");
        }
        return {
          tags,
          ddScoreNs: 0,
          biddingImpProb,
          biddingImpVsParNs: impVsPar,
          biddingImpVsParDeclarer: 0,
          probBasis: true,
        };
      }
      if (Math.abs(par.nsScore) >= 400) tags.push("PASSED_OUT_GAME");
      else if (Math.abs(par.nsScore) >= 110) tags.push("PASSED_OUT_PARTSCORE");
      else tags.push("PAR_PASSED_OUT");
      return {
        tags,
        ddScoreNs: 0,
        biddingImpProb: null,
        biddingImpVsParNs: impVsPar,
        biddingImpVsParDeclarer: 0,
        probBasis: false,
      };
    }

    const declSide = contract.declarer % 2;
    const declVul = isSideVulnerable(vulnerability, declSide);
    const ddDeclarerScore = scoreContract(contract, ddTricks, doubled, declVul);
    const ddScoreNs = declSide === 0 ? ddDeclarerScore : -ddDeclarerScore;
    const diffForDeclSide = (declSide === 0 ? 1 : -1) * (ddScoreNs - par.nsScore);
    const impForDeclSide = scoreDiffToImps(diffForDeclSide);
    const impNs = scoreDiffToImps(ddScoreNs - par.nsScore);

    const bestOur = declSide === 0 ? par.bestNs : par.bestEw;
    const bestOpp = declSide === 0 ? par.bestEw : par.bestNs;
    const required = contract.level + 6;

    if (probEstimate && probEstimate.actualContract) {
      const actualProb = probEstimate.actualContract;
      const bestProb = probEstimate.bestContract;
      const ddBestOurProb = probEstimate.ddBestOur;
      const actualEv = actualProb.expectedScore;
      const actualMakeProb = actualProb.makeProb;
      const bestEv = probEstimate.bestEv ?? 0;
      const biddingImpProb = scoreDiffToImps(actualEv - bestEv);
      const actualIsGame = isGameContract(contract.level, contract.denomination);
      const gameThreshold = declVul ? 0.38 : 0.44;
      const slamThreshold = 0.48;

      if (ddTricks < required) {
        const oppEv = probEstimate.oppBest ? probEstimate.oppBest.expectedScore : (bestOpp ? bestOpp.score : 0);
        const isSacrifice = (bestOpp && ddDeclarerScore > -bestOpp.score)
          || (probEstimate.oppBest && probEstimate.oppBest.makeProb >= 0.5 && actualEv > -oppEv);
        if (isSacrifice) {
          tags.push("GOOD_SACRIFICE");
        } else if (actualMakeProb >= 0.44 || (biddingImpProb >= -1 && actualMakeProb >= 0.36)) {
          tags.push("UNLUCKY_LAY");
        } else {
          tags.push("OVERBID");
        }
      } else {
        if (actualMakeProb < 0.36 && (bestEv - actualEv) >= 60 && biddingImpProb <= -2) {
          tags.push("LUCKY_MAKE");
        } else if (
          (bestProb && bestProb.isSlam && contract.level < 6
            && bestProb.makeProb >= (bestProb.level === 7 ? 0.65 : slamThreshold)
            && (bestEv - actualEv) >= 100 && biddingImpProb <= -3)
          || (bestOur && bestOur.level >= 6 && contract.level < 6 && ddBestOurProb
            && ddBestOurProb.makeProb >= (bestOur.level === 7 ? 0.65 : slamThreshold)
            && (ddBestOurProb.expectedScore - actualEv) >= 100)
        ) {
          tags.push("MISSED_SLAM");
        } else if (
          !actualIsGame && (
            (bestProb && bestProb.isGame && bestProb.makeProb >= gameThreshold
              && (bestEv - actualEv) >= 60 && biddingImpProb <= -2)
            || (bestOur && bestOur.score >= 300 && ddBestOurProb
              && ddBestOurProb.makeProb >= gameThreshold
              && (ddBestOurProb.expectedScore - actualEv) >= 60)
          )
        ) {
          tags.push("MISSED_GAME");
        } else if (
          bestProb && bestProb.denomination !== contract.denomination
          && (bestEv - actualEv) >= 90 && biddingImpProb <= -3
        ) {
          tags.push("WRONG_STRAIN");
        }
      }

      if (!tags.length) {
        const ddHadHigherGameOrSlam = Boolean(
          bestOur && ((bestOur.level >= 6 && contract.level < 6) || (bestOur.score >= 300 && !actualIsGame)),
        );
        const ddHigherThreshold = bestOur?.level >= 6
          ? (bestOur.level === 7 ? 0.65 : slamThreshold)
          : gameThreshold;
        const ddHigherWasLowProb = Boolean(ddBestOurProb && ddBestOurProb.makeProb < ddHigherThreshold);

        if (ddHadHigherGameOrSlam && ddHigherWasLowProb && biddingImpProb >= -2) {
          tags.push("GOOD_STOP");
        } else if (Math.abs(biddingImpProb) <= 1 && Math.abs(impForDeclSide) <= 1) {
          tags.push("PAR_CONTRACT");
        } else if (biddingImpProb <= -3) {
          tags.push("UNDERBID");
        } else {
          tags.push("SOLID_CONTRACT");
        }
      }

      return {
        tags,
        ddDeclarerScore,
        ddScoreNs,
        biddingImpProb,
        biddingImpVsParNs: impNs,
        biddingImpVsParDeclarer: impForDeclSide,
        probBasis: true,
      };
    }

    if (ddTricks < required) {
      if (bestOpp && ddDeclarerScore > -bestOpp.score) {
        tags.push("GOOD_SACRIFICE");
      } else {
        tags.push("OVERBID");
      }
    } else if (bestOur) {
      if (bestOur.level >= 6 && contract.level < 6 && impForDeclSide <= -4) {
        tags.push("MISSED_SLAM");
      } else if (bestOur.score >= 300 && ddDeclarerScore < 300 && impForDeclSide <= -4) {
        tags.push("MISSED_GAME");
      } else if (
        bestOur.denomination !== contract.denomination
        && bestOur.score - ddDeclarerScore >= 100
      ) {
        tags.push("WRONG_STRAIN");
      }
    }

    if (!tags.length) {
      if (Math.abs(impForDeclSide) <= 1) tags.push("PAR_CONTRACT");
      else if (impForDeclSide <= -4) tags.push("UNDERBID");
      else tags.push("SOLID_CONTRACT");
    }

    return {
      tags,
      ddDeclarerScore,
      ddScoreNs,
      biddingImpProb: null,
      biddingImpVsParNs: impNs,
      biddingImpVsParDeclarer: impForDeclSide,
      probBasis: false,
    };
  }

  /**
   * Runs a full postmortem (1-hand + bids probabilistic estimate + double-dummy Par + up to 52-ply card-play review).
   */
  async function analyzeBoard(board, dds, helpers = {}) {
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    const hands = board.hands;
    if (!Array.isArray(hands) || hands.length !== 4) {
      throw new Error("Postmortem requires 4 initial hands.");
    }
    const vulnerability = board.vulnerability || "None";
    const dealer = Number.isInteger(board.dealer) ? ((board.dealer % 4) + 4) % 4 : 0;
    const auctionLog = Array.isArray(board.auctionLog) ? board.auctionLog : [];
    const timeoutMs = board.timeoutMs || 4000;
    const pbnFull = dds.toPbn(hands);
    const table = await dds.calcTable(pbnFull, timeoutMs);
    const par = computePar(table, vulnerability);

    const contract = board.contract || null;
    const doubled = board.doubled ?? contract?.doubled ?? 0;

    let probEstimate = null;
    if (typeof helpers?.estimateContractOdds === "function" && board.skipProbEstimate !== true) {
      try {
        probEstimate = await computeProbabilisticEstimate(
          {
            hands,
            dealer,
            vulnerability,
            auctionLog,
            contract,
            doubled,
            par,
            sampleCountPerSeat: board.probSampleCountPerSeat || 10,
            poolLimit: board.probPoolLimit || 1800,
          },
          dds,
          helpers.estimateContractOdds,
        );
      } catch {
        probEstimate = null;
      }
    }

    if (!contract) {
      const bidding = classifyBidding({ contract: null, doubled: 0, ddTricks: 0, par, vulnerability, probEstimate });
      const durationMs = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started));
      return {
        contract: null,
        contractLabel: "Passed out",
        par,
        probEstimate,
        table,
        bidding,
        play: {
          ddTricks: 0,
          actualTricks: 0,
          actualScoreNs: 0,
          playImpDiffNs: 0,
          playImpDiffDeclarer: 0,
          solves: 1,
          mistakes: [],
          byRole: {
            OPENING_LEAD: { count: 0, tricksLost: 0, impsLost: 0 },
            DECL: { count: 0, tricksLost: 0, impsLost: 0 },
            DUMMY: { count: 0, tricksLost: 0, impsLost: 0 },
            DEF: { count: 0, tricksLost: 0, impsLost: 0 },
          },
        },
        durationMs,
      };
    }

    const declarer = contract.declarer;
    const dummy = (declarer + 2) % 4;
    const declSide = declarer % 2;
    const declVul = isSideVulnerable(vulnerability, declSide);
    const denom = contract.denomination;
    const ddsTrump = DENOMINATION_TO_DDS[denom];
    const ddTricks = table[ddsTrump * 4 + declarer];

    const bidding = classifyBidding({ contract, doubled, ddTricks, par, vulnerability, probEstimate });

    // Walk every played card across completed tricks and solve non-forced decisions with DDS
    const trickHistory = board.trickHistory || [];
    const remHands = hands.map((h) => [...h]);
    const mistakes = [];
    const byRole = {
      OPENING_LEAD: { count: 0, tricksLost: 0, impsLost: 0 },
      DECL: { count: 0, tricksLost: 0, impsLost: 0 },
      DUMMY: { count: 0, tricksLost: 0, impsLost: 0 },
      DEF: { count: 0, tricksLost: 0, impsLost: 0 },
    };

    let pastDeclarerTricks = 0;
    let solves = 1; // calcTable
    let ply = 0;

    for (let ti = 0; ti < trickHistory.length; ti += 1) {
      const trickEntry = trickHistory[ti];
      const plays = trickEntry?.cards || [];
      if (!plays.length) continue;
      const futureTricks = 13 - ti;
      const curTrick = [];

      for (let pi = 0; pi < plays.length; pi += 1) {
        ply += 1;
        const { seat, card } = plays[pi];
        const legal = legalCards(remHands[seat], curTrick);
        const actorDeclSide = seat % 2 === declSide;

        if (legal.length > 1) {
          const pbn = dds.toPbn(remHands);
          const first = curTrick.length ? curTrick[0].seat : seat;
          const scores = await dds.solvePlays({
            pbn,
            trump: ddsTrump,
            first,
            trick: curTrick,
          }, timeoutMs);
          solves += 1;

          const playedSideScore = scores[card];
          if (playedSideScore != null) {
            let bestSideScore = -1;
            for (const c of legal) {
              const sc = scores[c];
              if (sc != null && sc > bestSideScore) bestSideScore = sc;
            }
            const costTricks = bestSideScore - playedSideScore;
            if (costTricks >= 1) {
              const bestCards = legal.filter((c) => scores[c] === bestSideScore);
              const declTricksBest = pastDeclarerTricks + (actorDeclSide ? bestSideScore : (futureTricks - bestSideScore));
              const declTricksPlayed = pastDeclarerTricks + (actorDeclSide ? playedSideScore : (futureTricks - playedSideScore));
              const scoreBest = scoreContract(contract, declTricksBest, doubled, declVul);
              const scorePlayed = scoreContract(contract, declTricksPlayed, doubled, declVul);
              // Cost from the actor's side perspective (positive number = loss by actor)
              const actorPointLoss = actorDeclSide ? (scoreBest - scorePlayed) : (scorePlayed - scoreBest);
              const costImps = Math.abs(scoreDiffToImps(actorPointLoss));

              const role = ti === 0 && pi === 0
                ? "OPENING_LEAD"
                : seat === declarer
                  ? "DECL"
                  : seat === dummy
                    ? "DUMMY"
                    : "DEF";

              byRole[role].count += 1;
              byRole[role].tricksLost += costTricks;
              byRole[role].impsLost += costImps;

              mistakes.push({
                ply,
                trick: ti + 1,
                position: pi + 1,
                seat,
                seatName: SEAT_NAMES[seat],
                seatShort: SEAT_SHORT[seat],
                role,
                actorSide: seat % 2 === 0 ? "NS" : "EW",
                playedCard: card,
                playedLabel: formatCard(card),
                bestCards,
                bestLabels: bestCards.map(formatCard),
                costTricks,
                costImps,
                declarerTricksBefore: declTricksBest,
                declarerTricksAfter: declTricksPlayed,
              });
            }
          }
        }

        // Remove played card from seat's remaining hand
        const idx = remHands[seat].indexOf(card);
        if (idx >= 0) remHands[seat].splice(idx, 1);
        curTrick.push({ seat, card });
      }

      const winner = trickEntry.winner != null ? trickEntry.winner : trickWinner(curTrick, denom);
      if (winner % 2 === declSide) pastDeclarerTricks += 1;
    }

    const actualTricks = board.actualDeclarerTricks != null ? board.actualDeclarerTricks : pastDeclarerTricks;
    const actualDeclarerScore = scoreContract(contract, actualTricks, doubled, declVul);
    const actualScoreNs = declSide === 0 ? actualDeclarerScore : -actualDeclarerScore;
    const playDiffDeclarer = actualDeclarerScore - bidding.ddDeclarerScore;
    const playImpDiffDeclarer = scoreDiffToImps(playDiffDeclarer);
    const playImpDiffNs = scoreDiffToImps(actualScoreNs - bidding.ddScoreNs);
    const totalImpVsParNs = scoreDiffToImps(actualScoreNs - par.nsScore);
    const durationMs = Math.max(1, Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - started));

    return {
      contract: { ...contract, doubled },
      contractLabel: formatContract(contract, doubled),
      contractAscii: formatContractAscii(contract, doubled),
      par,
      probEstimate,
      table,
      bidding,
      play: {
        ddTricks,
        actualTricks,
        actualDeclarerScore,
        actualScoreNs,
        playImpDiffNs,
        playImpDiffDeclarer,
        totalImpVsParNs,
        solves,
        mistakes,
        byRole,
      },
      durationMs,
    };
  }

  const api = {
    analyzeBoard,
    computePar,
    computeProbabilisticEstimate,
    classifyBidding,
    scoreContract,
    scoreDiffToImps,
    formatCard,
    formatContract,
    formatContractAscii,
  };
  root.PostmortemCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
