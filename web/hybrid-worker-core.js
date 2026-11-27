(function (root) {
  "use strict";

  const ALL_CARDS = Array.from({ length: 52 }, (_, index) => index);
  const RANK_POINTS = { 14: 4, 13: 3, 12: 2, 11: 1 };
  const DENOMINATION_TO_DDS = [3, 2, 1, 0, 4];

  function cardSuit(card) {
    return Math.floor(card / 13);
  }

  function cardRank(card) {
    return (card % 13) + 2;
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function mean(values) {
    return values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
  }

  function mulberry32(seed) {
    let state = seed >>> 0;
    return () => {
      state += 0x6d2b79f5;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function shuffled(values, random) {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [result[index], result[other]] = [result[other], result[index]];
    }
    return result;
  }

  function handMetrics(hand) {
    const shape = [0, 0, 0, 0];
    let hcp = 0;
    for (const card of hand) {
      shape[cardSuit(card)] += 1;
      hcp += RANK_POINTS[cardRank(card)] || 0;
    }
    return { hcp, shape };
  }

  function publicPlayedCards(context) {
    const cards = [];
    for (const trick of context.trickHistory || []) {
      for (const play of trick.cards || []) cards.push(play.card);
    }
    for (const play of context.trick || []) cards.push(play.card);
    return cards;
  }

  function inferVoids(context) {
    const voids = Array.from({ length: 4 }, () => new Set());
    const tricks = [...(context.trickHistory || []), ...(context.trick?.length ? [{ cards: context.trick }] : [])];
    for (const trick of tricks) {
      if (!trick.cards?.length) continue;
      const leadSuit = cardSuit(trick.cards[0].card);
      for (const play of trick.cards.slice(1)) {
        if (cardSuit(play.card) !== leadSuit) voids[play.seat].add(leadSuit);
      }
    }
    return voids.map((suits) => [...suits]);
  }

  function auctionLikelihood(world, context) {
    let likelihood = 1;
    let highest = null;
    let passes = 0;
    for (const call of context.auctionLog || []) {
      if (!["bid", "pass", "double", "redouble"].includes(call.type)) continue;
      const { hcp, shape } = handMetrics(world[call.seat]);
      if (call.type === "bid") {
        const expected = 9 + call.level * 3 + (call.denomination === 4 ? 0 : 1);
        const shapeBonus = shape[call.denomination] >= 5 ? 0.18 : 0;
        likelihood *= clamp(Math.exp(-Math.abs(hcp - expected) / 5) + shapeBonus, 0.01, 1);
        highest = call;
        passes = 0;
      } else if (call.type === "pass") {
        passes += 1;
        if (!highest) likelihood *= hcp < 12 ? 0.92 : 0.12;
        else if (highest.seat % 2 === call.seat % 2) likelihood *= hcp < 8 + highest.level * 2 ? 0.88 : 0.22;
        else likelihood *= hcp < 10 + highest.level * 3 ? 0.9 : 0.18;
      } else {
        likelihood *= highest && highest.seat % 2 !== call.seat % 2 && hcp >= 12 ? 0.55 : 0.04;
        passes = 0;
      }
      if ((!highest && passes >= 4) || (highest && passes >= 3)) break;
    }
    return Math.max(0.0001, likelihood);
  }

  function worldKey(world) {
    return world.map((hand) => [...hand].sort((left, right) => left - right).join(",")).join("|");
  }

  function enumerateWorlds(deck, seats, counts, visible, limit) {
    const worlds = [];
    const hands = visible.map((hand) => hand == null ? [] : [...hand]);
    const visit = (seatIndex, pool) => {
      if (worlds.length >= limit) return;
      if (seatIndex === seats.length) {
        worlds.push(hands.map((hand) => [...hand]));
        return;
      }
      const seat = seats[seatIndex];
      const count = counts[seat];
      const choose = (start, picked) => {
        if (worlds.length >= limit) return;
        if (picked.length === count) {
          hands[seat] = picked;
          visit(seatIndex + 1, pool.filter((card) => !picked.includes(card)));
          hands[seat] = [];
          return;
        }
        const needed = count - picked.length;
        for (let index = start; index <= pool.length - needed; index += 1) {
          picked.push(pool[index]);
          choose(index + 1, picked);
          picked.pop();
          if (worlds.length >= limit) return;
        }
      };
      choose(0, []);
    };
    visit(0, deck);
    return worlds;
  }

  function sampleWorlds(context, options, random) {
    const visible = context.visibleHands || Array.from({ length: 4 }, () => null);
    if (visible.length !== 4) throw new Error("Visible information must describe four seats.");
    const played = publicPlayedCards(context);
    const used = new Set([...played, ...visible.filter(Array.isArray).flat()]);
    const deck = ALL_CARDS.filter((card) => !used.has(card));
    const seats = visible.map((hand, seat) => hand == null ? seat : -1).filter((seat) => seat >= 0);
    const counts = context.handSizes || visible.map((hand) => hand?.length ?? 0);
    const expected = seats.reduce((total, seat) => total + counts[seat], 0);
    if (deck.length !== expected) throw new Error(`Information set mismatch: ${deck.length} cards for ${expected} slots.`);

    const voids = context.voids || inferVoids(context);
    const validWorld = (world) => seats.every((seat) => voids[seat].every((suit) => world[seat].every((card) => cardSuit(card) !== suit)));
    if (!seats.length) return [{ world: visible.map((hand) => [...hand]), exact: true }];

    const combinationLimit = options.maxExactWorlds ?? 512;
    let combinationCount = 1;
    let remaining = deck.length;
    for (const seat of seats.slice(0, -1)) {
      const count = counts[seat];
      let combinations = 1;
      for (let index = 1; index <= count; index += 1) {
        combinations = combinations * (remaining - index + 1) / index;
      }
      combinationCount *= combinations;
      remaining -= count;
    }
    const canEnumerate = deck.length <= 14 && combinationCount <= combinationLimit && seats.length <= 3;
    if (canEnumerate) {
      const enumerated = enumerateWorlds(deck, seats, counts, visible, combinationLimit).filter(validWorld);
      if (enumerated.length) return enumerated.map((world) => ({ world, exact: true }));
    }

    const target = clamp(Math.round(options.samples || 4), 1, 32);
    const worlds = [];
    const seen = new Set();
    let relaxation = 1;
    const maxAttempts = target * 300 + 500;
    for (let attempt = 0; attempt < maxAttempts && worlds.length < target; attempt += 1) {
      const pool = shuffled(deck, random);
      const world = visible.map((hand) => hand == null ? [] : [...hand]);
      let offset = 0;
      for (const seat of seats) {
        world[seat] = pool.slice(offset, offset + counts[seat]);
        offset += counts[seat];
      }
      if (!validWorld(world)) continue;
      const key = worldKey(world);
      if (seen.has(key)) continue;
      const acceptance = context.phase === "bid" ? auctionLikelihood(world, context) : 1;
      if (random() > clamp(acceptance * relaxation, 0, 1)) continue;
      seen.add(key);
      worlds.push({ world, exact: false });
      if (worlds.length === Math.max(1, Math.floor(target / 2))) relaxation = 2.5;
    }
    if (!worlds.length) {
      const pool = shuffled(deck, random);
      const world = visible.map((hand) => hand == null ? [] : [...hand]);
      let offset = 0;
      for (const seat of seats) {
        world[seat] = pool.slice(offset, offset + counts[seat]);
        offset += counts[seat];
      }
      worlds.push({ world, exact: false });
    }
    return worlds;
  }

  function trickWinner(trick, trump) {
    const leadSuit = cardSuit(trick[0].card);
    let winner = trick[0];
    for (const play of trick.slice(1)) {
      const suit = cardSuit(play.card);
      const winnerSuit = cardSuit(winner.card);
      if ((suit === trump && winnerSuit !== trump) || (suit === winnerSuit && cardRank(play.card) > cardRank(winner.card))) {
        winner = play;
      }
    }
    return winner.seat;
  }

  function legalCards(hand, trick) {
    if (!trick.length) return [...hand];
    const leadSuit = cardSuit(trick[0].card);
    const followers = hand.filter((card) => cardSuit(card) === leadSuit);
    return followers.length ? followers : [...hand];
  }

  function choosePlayoutCard(hand, trick, trump, seat, random) {
    const legal = legalCards(hand, trick);
    if (!legal.length) return hand[0];
    const sorted = [...legal].sort((left, right) => cardRank(left) - cardRank(right));
    if (!trick.length) {
      const shape = handMetrics(hand).shape;
      let suit = shape.indexOf(Math.max(...shape));
      if (trump !== 4 && shape[suit] === shape[trump] && shape[trump] > 0) suit = trump;
      const candidates = sorted.filter((card) => cardSuit(card) === suit);
      return candidates[Math.floor(random() * Math.min(2, candidates.length))];
    }
    const winner = trickWinner(trick, trump);
    if (winner % 2 === seat % 2) return sorted[0];
    const winning = sorted.filter((card) => trickWinner([...trick, { seat, card }], trump) === seat);
    if (winning.length) return winning[0];
    if (legal.length !== hand.length) return sorted[0];
    const nonTrump = sorted.filter((card) => cardSuit(card) !== trump);
    return nonTrump[0] ?? sorted[0];
  }

  function simulateWorld(context, world, candidate, random) {
    const hands = world.map((hand) => [...hand]);
    const trick = (context.trick || []).map((play) => ({ ...play }));
    const trump = context.contract.denomination;
    const declarer = context.declarer;
    let seat = context.seat;
    let declarerTricks = (context.trickHistory || []).filter((completed) => completed.winner % 2 === declarer % 2).length;
    const hand = hands[seat];
    const index = hand.indexOf(candidate);
    if (index < 0) throw new Error("PIMC candidate is not in the sampled hand.");
    hand.splice(index, 1);
    trick.push({ seat, card: candidate });
    if (trick.length === 4) {
      const winner = trickWinner(trick, trump);
      if (winner % 2 === declarer % 2) declarerTricks += 1;
      seat = winner;
      trick.length = 0;
    } else {
      seat = (seat + 1) % 4;
    }

    for (let steps = 0; hands.some((remaining) => remaining.length); steps += 1) {
      if (steps > 52) throw new Error("PIMC rollout exceeded the deal length.");
      const card = choosePlayoutCard(hands[seat], trick, trump, seat, random);
      hands[seat].splice(hands[seat].indexOf(card), 1);
      trick.push({ seat, card });
      if (trick.length === 4) {
        const winner = trickWinner(trick, trump);
        if (winner % 2 === declarer % 2) declarerTricks += 1;
        seat = winner;
        trick.length = 0;
      } else {
        seat = (seat + 1) % 4;
      }
    }
    return declarerTricks;
  }

  function simulateFromStart(world, contract, random) {
    const hands = world.map((hand) => [...hand]);
    const trump = contract.denomination;
    const declarer = contract.seat;
    let seat = (declarer + 1) % 4;
    let trick = [];
    let declarerTricks = 0;
    for (let steps = 0; hands.some((remaining) => remaining.length); steps += 1) {
      if (steps > 52) throw new Error("PIMC rollout exceeded the deal length.");
      const card = choosePlayoutCard(hands[seat], trick, trump, seat, random);
      hands[seat].splice(hands[seat].indexOf(card), 1);
      trick.push({ seat, card });
      if (trick.length === 4) {
        const winner = trickWinner(trick, trump);
        if (winner % 2 === declarer % 2) declarerTricks += 1;
        seat = winner;
        trick = [];
      } else {
        seat = (seat + 1) % 4;
      }
    }
    return declarerTricks;
  }

  function scoreContract(contract, tricks, doubled = 0, vulnerable = false) {
    if (!contract) return 0;
    const target = contract.level + 6;
    const undertricks = target - tricks;
    if (undertricks > 0) {
      let penalty;
      if (!doubled) {
        penalty = undertricks * (vulnerable ? 100 : 50);
      } else {
        const first = vulnerable ? 200 : 100;
        const second = vulnerable ? 300 : 200;
        const later = vulnerable ? 300 : 300;
        penalty = first + (undertricks >= 2 ? second : 0) + Math.max(0, undertricks - 2) * later;
        if (doubled === 2) penalty *= 2;
      }
      return -penalty;
    }

    const minor = contract.denomination <= 1;
    const nt = contract.denomination === 4;
    const trickScore = nt ? 40 + (contract.level - 1) * 30 : (minor ? 20 : 30) * contract.level;
    let score = trickScore + (trickScore >= 100 ? 300 : 50);
    if (contract.level === 6) score += 500;
    if (contract.level === 7) score += 1000;
    if (doubled) score += doubled === 2 ? 100 : 50;
    const overtricks = tricks - target;
    if (overtricks) {
      const unit = doubled ? (doubled === 2 ? 200 : 100) : (minor ? 20 : 30);
      score += overtricks * unit;
    }
    return score;
  }

  function actionForBidId(id) {
    if (id === 2) return { type: "pass" };
    if (id === 3) return { type: "double" };
    if (id === 4) return { type: "redouble" };
    if (id >= 5 && id <= 39) {
      const value = id - 5;
      return { type: "bid", level: Math.floor(value / 5) + 1, denomination: value % 5 };
    }
    return null;
  }

  function bidIdForAction(action) {
    if (!action) return 1;
    if (action.type === "pass") return 2;
    if (action.type === "double") return 3;
    if (action.type === "redouble") return 4;
    if (action.type === "bid") return 5 + (action.level - 1) * 5 + action.denomination;
    return 1;
  }

  function doubledState(auctionLog) {
    let doubled = 0;
    for (const call of auctionLog || []) {
      if (call.type === "bid") doubled = 0;
      else if (call.type === "double") doubled = 1;
      else if (call.type === "redouble") doubled = 2;
    }
    return doubled;
  }

  function legalBidIds(auctionLog) {
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const doubled = doubledState(auctionLog);
    const ids = [2];
    for (let level = 1; level <= 7; level += 1) {
      for (let denomination = 0; denomination < 5; denomination += 1) {
        if (!highest || level > highest.level || (level === highest.level && denomination > highest.denomination)) {
          ids.push(5 + (level - 1) * 5 + denomination);
        }
      }
    }
    if (highest && doubled === 0) ids.push(3);
    if (highest && doubled === 1) ids.push(4);
    return ids;
  }

  function chooseHeuristicBid(hand, seat, auctionLog, random) {
    const { hcp, shape } = handMetrics(hand);
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const legal = legalBidIds(auctionLog);
    if (!highest) {
      if (hcp >= 15 && hcp <= 17 && Math.max(...shape) <= 5 && shape[4] <= 2) return actionForBidId(9);
      if (hcp >= 12) {
        const major = shape[3] >= 5 ? 3 : shape[2] >= 5 ? 2 : -1;
        if (major >= 0) return actionForBidId(5 + major);
        return actionForBidId(shape[0] >= 4 ? 5 : 6);
      }
      return { type: "pass" };
    }

    const partner = highest.seat % 2 === seat % 2;
    if (partner) {
      const support = hcp + Math.max(0, shape[highest.denomination] - 3);
      const targetLevel = support >= 33 ? 6 : support >= 28 ? 5 : support >= 23 ? 4 : support >= 19 ? 3 : support >= 14 ? 2 : 1;
      if (targetLevel > highest.level && hcp >= 6) {
        const denomination = highest.denomination;
        return actionForBidId(5 + (targetLevel - 1) * 5 + denomination);
      }
      return { type: "pass" };
    }

    if (hcp >= 15) {
      let suit = shape.indexOf(Math.max(...shape));
      if (suit === 4) suit = 3;
      const level = hcp >= 22 ? 2 : 1;
      const id = 5 + (level - 1) * 5 + suit;
      if (legal.includes(id)) return actionForBidId(id);
    }
    if (hcp >= 18 && legal.includes(3) && random() < 0.25) return { type: "double" };
    return { type: "pass" };
  }

  function auctionComplete(auctionLog) {
    const calls = (auctionLog || []).filter((call) => ["bid", "pass", "double", "redouble"].includes(call.type));
    const highest = [...calls].reverse().find((call) => call.type === "bid") || null;
    const passes = calls.slice(-(highest ? 3 : 4)).filter((call) => call.type === "pass").length;
    return highest ? passes === 3 : passes === 4;
  }

  function rolloutAuction(world, context, candidate, random) {
    const log = [...(context.auctionLog || []), { ...candidate, seat: context.seat }];
    let nextSeat = (context.seat + 1) % 4;
    for (let count = log.length; count < 40 && !auctionComplete(log); count += 1) {
      const action = chooseHeuristicBid(world[nextSeat], nextSeat, log, random);
      log.push({ ...action, seat: nextSeat });
      nextSeat = (nextSeat + 1) % 4;
    }
    const highest = [...log].reverse().find((call) => call.type === "bid") || null;
    if (!highest) return { contract: null, declarerTricks: null, log };
    const doubled = doubledState(log);
    return { contract: { level: highest.level, denomination: highest.denomination, seat: highest.seat }, doubled, log };
  }

  function normalizeScores(candidates) {
    const values = candidates.map((candidate) => Number(candidate.score) || 0);
    const maximum = Math.max(...values);
    const exponentials = values.map((value) => Math.exp(value - maximum));
    const total = exponentials.reduce((sum, value) => sum + value, 0) || 1;
    return exponentials.map((value) => value / total);
  }

  function searchUtility(actorScore, goalProbability, actorTricks) {
    const scorePart = Math.tanh(actorScore / 12);
    return clamp((scorePart + 1) / 2 * 0.55 + goalProbability * 0.35 + actorTricks / 13 * 0.1, 0, 1);
  }

  function ddsTimeBudget(deadline) {
    return Math.max(20, Math.min(500, (deadline - performance.now()) * 0.45));
  }

  function combineCandidates(candidates, options) {
    const neural = normalizeScores(candidates);
    const weight = options.search ? clamp(Number(options.searchWeight ?? 0.8), 0, 1) : 0;
    return candidates.map((candidate, index) => ({
      ...candidate,
      neuralScore: Number(candidate.score) || 0,
      neuralProbability: neural[index],
      searchScore: candidate.searchScore == null ? null : clamp(candidate.searchScore, 0, 1),
      score: weight && candidate.searchScore != null
        ? (1 - weight) * neural[index] + weight * candidate.searchScore
        : neural[index],
    })).sort((left, right) => right.score - left.score || right.neuralScore - left.neuralScore || 0);
  }

  async function evaluatePlay(request, dds, deadline) {
    const { context, options } = request;
    const started = performance.now();
    const random = mulberry32(request.seed ?? hashString(JSON.stringify(context)));
    const samples = sampleWorlds({ ...context, phase: "play" }, options, random);
    const candidates = request.candidates.slice(0, clamp(options.candidateCount || 4, 1, 12));
    const values = candidates.map(() => ({ dds: [], pimc: [], ddsMake: [], pimcMake: [] }));
    const target = context.contract.level + 6;
    const actorDeclarerSide = context.seat % 2 === context.declarer % 2;
    const futureTricks = 13 - (context.trickHistory || []).length;
    let ddsSolves = 0;
    let pimcPlayouts = 0;
    let errors = 0;
    let lastError = null;

    for (const sample of samples) {
      if (performance.now() >= deadline) break;
      const world = sample.world;
      if (options.dds && dds) {
        try {
          const pbn = dds.toPbn(world);
          const scores = await dds.solvePlays({
            pbn,
            trump: DENOMINATION_TO_DDS[context.contract.denomination],
            first: context.trick?.[0]?.seat ?? (context.declarer + 1) % 4,
            trick: context.trick || [],
          }, ddsTimeBudget(deadline));
          ddsSolves += 1;
          const past = (context.trickHistory || []).filter((trick) => trick.winner % 2 === context.declarer % 2).length;
          candidates.forEach((candidate, index) => {
            const sideScore = scores[candidate.card];
            if (sideScore == null) return;
            const declarerFuture = actorDeclarerSide ? sideScore : futureTricks - sideScore;
            const total = past + declarerFuture;
            values[index].dds.push(total);
            values[index].ddsMake.push(total >= target ? 1 : 0);
          });
        } catch (error) {
          errors += 1;
          lastError = error;
          dds = null;
        }
      }
      if (options.pimc) {
        for (let index = 0; index < candidates.length; index += 1) {
          if (performance.now() >= deadline) break;
          const playouts = clamp(Math.round(options.playouts || 1), 1, 4);
          for (let playout = 0; playout < playouts; playout += 1) {
            const total = simulateWorld(context, world, candidates[index].card, random);
            values[index].pimc.push(total);
            values[index].pimcMake.push(total >= target ? 1 : 0);
            pimcPlayouts += 1;
          }
        }
      }
    }

    const pimcWeight = options.dds && options.pimc ? clamp(Number(options.pimcWeight ?? 0.25), 0, 1) : 1;
    const evaluated = candidates.map((candidate, index) => {
      const value = values[index];
      const ddsTricks = value.dds.length ? mean(value.dds) : null;
      const pimcTricks = value.pimc.length ? mean(value.pimc) : null;
      const tricks = ddsTricks == null ? pimcTricks : pimcTricks == null ? ddsTricks : ddsTricks * (1 - pimcWeight) + pimcTricks * pimcWeight;
      const makeProbability = value.ddsMake.length
        ? mean(value.ddsMake) * (1 - pimcWeight) + mean(value.pimcMake) * pimcWeight
        : mean(value.pimcMake);
      if (tricks == null) return { ...candidate, searchScore: null };
      const actorScore = scoreContract(context.contract, tricks, context.doubled || 0, false) * (actorDeclarerSide ? 1 : -1);
      const actorTricks = actorDeclarerSide ? tricks : 13 - tricks;
      const goalProbability = actorDeclarerSide ? makeProbability : 1 - makeProbability;
      return {
        ...candidate,
        ddsTricks,
        pimcTricks,
        makeProbability,
        searchScore: searchUtility(actorScore, goalProbability, actorTricks),
      };
    });

    if (evaluated.every((candidate) => candidate.searchScore == null) && (options.dds || options.pimc)) {
      throw new Error(`Hybrid play search failed after ${errors} solver errors${lastError ? `: ${lastError.message}` : "."}`);
    }
    const ranked = combineCandidates(evaluated, options);
    return {
      selected: ranked[0].card,
      candidates: ranked,
      stats: {
        worlds: samples.length,
        exactWorlds: samples.filter((sample) => sample.exact).length,
        ddsSolves,
        pimcPlayouts,
        errors,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
      },
    };
  }

  async function evaluateBid(request, dds, deadline) {
    const { context, options } = request;
    const started = performance.now();
    const random = mulberry32(request.seed ?? hashString(JSON.stringify(context)));
    const samples = sampleWorlds({ ...context, phase: "bid" }, options, random);
    const candidates = request.candidates.slice(0, clamp(options.candidateCount || 3, 1, 8));
    const values = candidates.map(() => ({ scores: [], goals: [], tricks: [] }));
    let ddsSolves = 0;
    let pimcPlayouts = 0;
    let errors = 0;
    let lastError = null;
    let completed = 0;

    for (const sample of samples) {
      if (performance.now() >= deadline) break;
      for (let index = 0; index < candidates.length; index += 1) {
        if (performance.now() >= deadline) break;
        const candidate = candidates[index];
        const action = actionForBidId(candidate.id);
        if (!action) continue;
        const rollout = rolloutAuction(sample.world, context, action, random);
        let declarerTricks = null;
        if (rollout.contract && options.dds && dds) {
          try {
            const table = await dds.calcTable(dds.toPbn(sample.world), ddsTimeBudget(deadline));
            declarerTricks = table[DENOMINATION_TO_DDS[rollout.contract.denomination] * 4 + rollout.contract.seat];
            ddsSolves += 1;
          } catch (error) {
            errors += 1;
            lastError = error;
            dds = null;
          }
        }
        if (rollout.contract && declarerTricks == null && options.pimc) {
          declarerTricks = simulateFromStart(sample.world, rollout.contract, random);
          pimcPlayouts += 1;
        }
        if (!rollout.contract) {
          values[index].scores.push(0);
          values[index].goals.push(0.5);
          values[index].tricks.push(6.5);
          completed += 1;
        } else if (declarerTricks != null) {
          const declarerSide = rollout.contract.seat % 2 === context.seat % 2;
          const score = scoreContract(rollout.contract, declarerTricks, rollout.doubled || 0, false);
          values[index].scores.push(declarerSide ? score : -score);
          const make = declarerTricks >= rollout.contract.level + 6 ? 1 : 0;
          values[index].goals.push(declarerSide ? make : 1 - make);
          values[index].tricks.push(declarerSide ? declarerTricks : 13 - declarerTricks);
          completed += 1;
        }
      }
    }

    const evaluated = candidates.map((candidate, index) => {
      const value = values[index];
      if (!value.scores.length) return { ...candidate, searchScore: null };
      return {
        ...candidate,
        expectedScore: mean(value.scores),
        goalProbability: mean(value.goals),
        expectedTricks: mean(value.tricks),
        searchScore: searchUtility(mean(value.scores), mean(value.goals), mean(value.tricks)),
      };
    });
    if (evaluated.every((candidate) => candidate.searchScore == null) && (options.dds || options.pimc)) {
      throw new Error(`Hybrid auction search failed after ${errors} solver errors.`);
    }
    const ranked = combineCandidates(evaluated, options);
    return {
      selected: ranked[0].id,
      candidates: ranked,
      stats: {
        worlds: samples.length,
        exactWorlds: samples.filter((sample) => sample.exact).length,
        rollouts: completed,
        ddsSolves,
        pimcPlayouts,
        errors,
        lastError: lastError?.message || null,
        durationMs: Math.max(1, Math.round(performance.now() - started)),
      },
    };
  }

  async function evaluateDecision(request, dds) {
    const options = {
      samples: 4,
      candidateCount: request.phase === "bid" ? 3 : 4,
      searchWeight: 0.8,
      pimcWeight: 0.25,
      playouts: 1,
      maxExactWorlds: 512,
      ...request.options,
    };
    if (!options.search || (!options.dds && !options.pimc)) {
      const ranked = combineCandidates(request.candidates, { ...options, search: false });
      return {
        selected: request.phase === "bid" ? ranked[0].id : ranked[0].card,
        candidates: ranked,
        stats: { worlds: 0, exactWorlds: 0, ddsSolves: 0, pimcPlayouts: 0, rollouts: 0, errors: 0, durationMs: 1 },
      };
    }
    const now = performance.now();
    const deadline = now + clamp(Number(options.timeBudgetMs || 1200), 50, 10000);
    return request.phase === "bid"
    ? await evaluateBid(request, dds, deadline)
    : await evaluatePlay(request, dds, deadline);
  }

  const api = {
    actionForBidId,
    auctionComplete,
    bidIdForAction,
    chooseHeuristicBid,
    combineCandidates,
    doubledState,
    evaluateDecision,
    handMetrics,
    inferVoids,
    legalBidIds,
    legalCards,
    mulberry32,
    publicPlayedCards,
    rolloutAuction,
    sampleWorlds,
    scoreContract,
    simulateFromStart,
    simulateWorld,
    trickWinner,
  };
  root.HybridWorkerCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
