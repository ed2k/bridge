/**
 * cot-model.js — Pure-JS FP16 Chain-of-Thought transformer bidder.
 * Ported from ed2k/bid web/cot_model.js (MIT + NO CLAUDE License / MITNC-1.0).
 *
 * Runs a nanoGPT-lite pre-LN transformer (tok/pos embeddings, N pre-LN blocks
 * with fused-QKV causal attention and exact GELU MLPs, final LN, untied LM head)
 * with KV-cached greedy generation directly in the browser or Node.js without
 * ONNX/WASM runtime dependencies.
 *
 * Optional weights (manifest.json + weights.bin in fp16 or fp32) can be loaded
 * via `CotBidderModel.CotModel.fromUrl(baseUrl)` or passed directly as
 * `new CotBidderModel.CotModel(manifest, weightsArrayBuffer)`.
 */
(function (root) {
  "use strict";

  const SPECIALS = { PAD: "<pad>", BOS: "<bos>", SEP: "<sep>", EOT: "<eot>" };
  const SEAT_NAMES = ["N", "E", "S", "W"];
  const STRAIN_NAMES = ["C", "D", "H", "S", "NT"];
  const STRAIN_TO_INDEX = { C: 0, D: 1, H: 2, S: 3, N: 4, NT: 4 };

  // ---- FP16 IEEE-754 half-precision decoder ---------------------------------
  function f16ToFloat32(uint16) {
    const out = new Float32Array(uint16.length);
    const i32 = new Int32Array(out.buffer);
    for (let i = 0; i < uint16.length; i += 1) {
      const h = uint16[i];
      const sign = (h & 0x8000) << 16;
      let exp = (h & 0x7c00) >> 10;
      let man = h & 0x03ff;
      let bits;
      if (exp === 0) {
        if (man === 0) {
          bits = sign;
        } else {
          let e = -1;
          man <<= 1;
          while ((man & 0x0400) === 0) {
            man <<= 1;
            e -= 1;
          }
          exp = 127 + e - 15 + 1;
          man &= 0x03ff;
          bits = sign | (exp << 23) | (man << 13);
        }
      } else if (exp === 0x1f) {
        bits = sign | 0x7f800000 | (man << 13);
      } else {
        bits = sign | ((exp - 15 + 127) << 23) | (man << 13);
      }
      i32[i] = bits;
    }
    return out;
  }

  // ---- Tokenizer & Prompt Formatter -----------------------------------------
  const CALL_PAT = "(?<!\\w)(?:[1-7](?:NT|[CDHS])|PASS|XX?)(?!\\w)";
  const TOKEN_RE = new RegExp(
    `${CALL_PAT}|>=|<=|==|!=|<[^>]+>|[A-Za-z_][A-Za-z0-9_]*|\\d|[^\\w\\s]`,
    "g",
  );

  function tokenizeLine(line) {
    return String(line).match(TOKEN_RE) || [];
  }

  function formatNumSplit(val) {
    return String(val).split("").join(" ");
  }

  function formatStatePrefix(dealer, vuln, seat, turn, auctionStrs, handText) {
    const auc = auctionStrs && auctionStrs.length ? auctionStrs.join(" ") : "-";
    return [
      `STATE dealer = ${dealer} vuln = ${formatNumSplit(vuln)}`,
      `seat = ${seat} turn = ${formatNumSplit(turn)}`,
      `AUCTION ${auc}`,
      `HAND ${handText}`,
    ];
  }

  function rankLabel(r) {
    if (r === 14) return "A";
    if (r === 13) return "K";
    if (r === 12) return "Q";
    if (r === 11) return "J";
    if (r === 10) return "T";
    return String(r);
  }

  /**
   * Formats a hand into CoT prompt format: "S : A K 2 H : ... C : -".
   * Accepts either an integer card array (0..51, 0..12=C, 13..25=D, 26..38=H, 39..51=S)
   * or an object `{ suits: { S, H, D, C } }` of descending ranks (2..14).
   */
  function handStr(hand) {
    const bySuit = { S: [], H: [], D: [], C: [] };
    if (Array.isArray(hand)) {
      const suitOrder = ["C", "D", "H", "S"];
      for (const card of hand) {
        const s = suitOrder[Math.floor(card / 13)];
        const r = (card % 13) + 2;
        if (s) bySuit[s].push(r);
      }
      for (const k of ["S", "H", "D", "C"]) {
        bySuit[k].sort((a, b) => b - a);
      }
    } else if (hand && hand.suits) {
      for (const k of ["S", "H", "D", "C"]) {
        const src = hand.suits[k] || hand.suits[k.toLowerCase()] || [];
        bySuit[k] = [...src].sort((a, b) => b - a);
      }
    }
    return ["S", "H", "D", "C"].map((k) => {
      const ranks = bySuit[k];
      return `${k} : ${ranks.length ? ranks.map(rankLabel).join(" ") : "-"}`;
    }).join(" ");
  }

  function callToToken(call) {
    if (typeof call === "string") return call.toUpperCase();
    if (!call) return "PASS";
    if (call.type === "pass") return "PASS";
    if (call.type === "double") return "X";
    if (call.type === "redouble") return "XX";
    if (call.type === "bid" && call.level >= 1 && call.level <= 7) {
      const strain = STRAIN_NAMES[call.denomination] || "NT";
      return `${call.level}${strain === "NT" ? "NT" : strain}`;
    }
    return "PASS";
  }

  function erf(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * ax);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t
      - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
    return sign * y;
  }

  // ---- Transformer Forward Pass with KV Cache -------------------------------
  class CotModel {
    constructor(manifest, weightsBuf) {
      this.cfg = manifest.config;
      this.vocab = manifest.vocab;
      this.inv = {};
      for (const tok of Object.keys(this.vocab)) {
        this.inv[this.vocab[tok]] = tok;
      }
      this.block = this.cfg.block;
      this.d = this.cfg.n_embd;
      this.tensors = {};

      const u8 = weightsBuf instanceof Uint8Array
        ? new Uint8Array(weightsBuf.buffer, weightsBuf.byteOffset, weightsBuf.byteLength)
        : new Uint8Array(weightsBuf);

      for (const [name, meta] of Object.entries(manifest.tensors)) {
        const shape = meta.shape;
        let data;
        if (manifest.dtype === "fp16") {
          const u16 = new Uint16Array(u8.buffer, u8.byteOffset, u8.byteLength / 2);
          data = f16ToFloat32(u16.subarray(meta.offset / 2, (meta.offset + meta.bytes) / 2));
        } else {
          const count = shape.reduce((a, b) => a * b, 1);
          data = new Float32Array(u8.buffer, u8.byteOffset + meta.offset, count);
        }
        this.tensors[name] = { data, shape };
      }
    }

    static async fromUrl(baseUrl) {
      const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
      const [mRes, wRes] = await Promise.all([
        fetch(`${cleanBase}/manifest.json`),
        fetch(`${cleanBase}/weights.bin`),
      ]);
      if (!mRes.ok) throw new Error(`CoT manifest fetch failed (${mRes.status})`);
      if (!wRes.ok) throw new Error(`CoT weights fetch failed (${wRes.status})`);
      const [manifest, weightsBuf] = await Promise.all([mRes.json(), wRes.arrayBuffer()]);
      return new CotModel(manifest, weightsBuf);
    }

    t(name) {
      return this.tensors[name].data;
    }

    ln(out, x, prefix, offset, n) {
      const g = this.t(`${prefix}.weight`);
      const b = this.t(`${prefix}.bias`);
      let mean = 0;
      for (let i = 0; i < n; i += 1) mean += x[offset + i];
      mean /= n;
      let variance = 0;
      for (let i = 0; i < n; i += 1) {
        const diff = x[offset + i] - mean;
        variance += diff * diff;
      }
      variance /= n;
      const inv = 1 / Math.sqrt(variance + 1e-5);
      for (let i = 0; i < n; i += 1) {
        out[offset + i] = (x[offset + i] - mean) * inv * g[i] + b[i];
      }
    }

    embed(tokenId, pos) {
      const d = this.d;
      const out = new Float32Array(d);
      const tok = this.t("tok_emb.weight").subarray(tokenId * d, tokenId * d + d);
      const posw = this.t("pos_emb.weight").subarray(pos * d, pos * d + d);
      for (let i = 0; i < d; i += 1) out[i] = tok[i] + posw[i];
      return out;
    }

    logitsFor(hidden) {
      const d = this.d;
      const V = this.cfg.vocab_size;
      const W = this.t("head.weight");
      const logits = new Float32Array(V);
      for (let v = 0; v < V; v += 1) {
        let s = 0;
        const row = v * d;
        const w = W.subarray(row, row + d);
        for (let i = 0; i < d; i += 1) s += w[i] * hidden[i];
        logits[v] = s;
      }
      return logits;
    }

    forwardStep(pos, xEmbed, kv) {
      const d = this.d;
      const heads = this.cfg.n_head;
      const hs = d / heads;
      const cur = xEmbed.slice();

      for (let layer = 0; layer < this.cfg.n_layer; layer += 1) {
        const p = `blocks.${layer}`;
        const ln1 = new Float32Array(d);
        this.ln(ln1, cur, `${p}.ln1`, 0, d);

        const W = this.t(`${p}.attn.qkv.weight`);
        const B = this.t(`${p}.attn.qkv.bias`);
        const qkv = new Float32Array(3 * d);
        for (let r = 0; r < 3 * d; r += 1) {
          let s = B[r];
          const row = r * d;
          const w = W.subarray(row, row + d);
          for (let i = 0; i < d; i += 1) s += w[i] * ln1[i];
          qkv[r] = s;
        }

        const kc = kv[layer].k;
        const vc = kv[layer].v;
        for (let r = 0; r < d; r += 1) {
          kc[pos * d + r] = qkv[d + r];
          vc[pos * d + r] = qkv[2 * d + r];
        }

        const attOut = new Float32Array(d);
        const PW = this.t(`${p}.attn.proj.weight`);
        const scale = 1 / Math.sqrt(hs);
        for (let hI = 0; hI < heads; hI += 1) {
          const off = hI * hs;
          const q = qkv.subarray(off, off + hs);
          const scores = new Float32Array(pos + 1);
          let max = -Infinity;
          for (let t = 0; t <= pos; t += 1) {
            let s = 0;
            const krow = kc.subarray(t * d + off, t * d + off + hs);
            for (let i = 0; i < hs; i += 1) s += q[i] * krow[i];
            s *= scale;
            scores[t] = s;
            if (s > max) max = s;
          }
          let sum = 0;
          for (let t = 0; t <= pos; t += 1) {
            scores[t] = Math.exp(scores[t] - max);
            sum += scores[t];
          }
          const y = new Float32Array(hs);
          for (let t = 0; t <= pos; t += 1) {
            const psc = scores[t] / sum;
            const vrow = vc.subarray(t * d + off, t * d + off + hs);
            for (let i = 0; i < hs; i += 1) y[i] += psc * vrow[i];
          }
          for (let r = 0; r < d; r += 1) {
            let s = 0;
            const row = r * d + off;
            for (let i = 0; i < hs; i += 1) s += PW[row + i] * y[i];
            attOut[r] += s;
          }
        }
        const PB = this.t(`${p}.attn.proj.bias`);
        for (let r = 0; r < d; r += 1) cur[r] += attOut[r] + PB[r];

        const ln2 = new Float32Array(d);
        this.ln(ln2, cur, `${p}.ln2`, 0, d);
        const W1 = this.t(`${p}.mlp.0.weight`);
        const B1 = this.t(`${p}.mlp.0.bias`);
        const W2 = this.t(`${p}.mlp.2.weight`);
        const B2 = this.t(`${p}.mlp.2.bias`);
        const h = new Float32Array(4 * d);
        for (let r = 0; r < 4 * d; r += 1) {
          let s = B1[r];
          const row = r * d;
          const w = W1.subarray(row, row + d);
          for (let i = 0; i < d; i += 1) s += w[i] * ln2[i];
          h[r] = 0.5 * s * (1 + erf(s / Math.SQRT2));
        }
        for (let r = 0; r < d; r += 1) {
          let s = B2[r];
          const row = r * 4 * d;
          const w = W2.subarray(row, row + 4 * d);
          for (let i = 0; i < 4 * d; i += 1) s += w[i] * h[i];
          cur[r] += s;
        }
      }

      const lnf = new Float32Array(d);
      this.ln(lnf, cur, "ln_f", 0, d);
      return { hidden: lnf, last: cur };
    }

    prefill(ids, kv) {
      const d = this.d;
      const T = ids.length;
      const x = new Float32Array(T * d);
      for (let t = 0; t < T; t += 1) {
        x.set(this.embed(ids[t], t), t * d);
      }

      const heads = this.cfg.n_head;
      const hs = d / heads;
      const scale = 1 / Math.sqrt(hs);

      for (let layer = 0; layer < this.cfg.n_layer; layer += 1) {
        const p = `blocks.${layer}`;
        const ln1 = new Float32Array(T * d);
        for (let t = 0; t < T; t += 1) this.ln(ln1, x, `${p}.ln1`, t * d, d);

        const W = this.t(`${p}.attn.qkv.weight`);
        const B = this.t(`${p}.attn.qkv.bias`);
        const qkv = new Float32Array(T * 3 * d);
        for (let t = 0; t < T; t += 1) {
          const xr = t * d;
          for (let r = 0; r < 3 * d; r += 1) {
            let s = B[r];
            const row = r * d;
            const w = W.subarray(row, row + d);
            for (let i = 0; i < d; i += 1) s += w[i] * ln1[xr + i];
            qkv[t * 3 * d + r] = s;
          }
        }

        const kc = kv[layer].k;
        const vc = kv[layer].v;
        for (let t = 0; t < T; t += 1) {
          for (let r = 0; r < d; r += 1) {
            kc[t * d + r] = qkv[t * 3 * d + d + r];
            vc[t * d + r] = qkv[t * 3 * d + 2 * d + r];
          }
        }

        const attAll = new Float32Array(T * d);
        const PW = this.t(`${p}.attn.proj.weight`);
        for (let hI = 0; hI < heads; hI += 1) {
          const off = hI * hs;
          for (let t = 0; t < T; t += 1) {
            const q = qkv.subarray(t * 3 * d + off, t * 3 * d + off + hs);
            const scores = new Float32Array(t + 1);
            let max = -Infinity;
            for (let u = 0; u <= t; u += 1) {
              let s2 = 0;
              const krow = kc.subarray(u * d + off, u * d + off + hs);
              for (let i = 0; i < hs; i += 1) s2 += q[i] * krow[i];
              s2 *= scale;
              scores[u] = s2;
              if (s2 > max) max = s2;
            }
            let sum = 0;
            for (let u = 0; u <= t; u += 1) {
              scores[u] = Math.exp(scores[u] - max);
              sum += scores[u];
            }
            const y = new Float32Array(hs);
            for (let u = 0; u <= t; u += 1) {
              const psc = scores[u] / sum;
              const vrow = vc.subarray(u * d + off, u * d + off + hs);
              for (let i = 0; i < hs; i += 1) y[i] += psc * vrow[i];
            }
            for (let r = 0; r < d; r += 1) {
              let s3 = 0;
              const row = r * d + off;
              for (let i = 0; i < hs; i += 1) s3 += PW[row + i] * y[i];
              attAll[t * d + r] += s3;
            }
          }
        }

        const PB = this.t(`${p}.attn.proj.bias`);
        for (let t = 0; t < T; t += 1) {
          for (let r = 0; r < d; r += 1) {
            x[t * d + r] += attAll[t * d + r] + PB[r];
          }
        }

        const ln2 = new Float32Array(T * d);
        for (let t = 0; t < T; t += 1) this.ln(ln2, x, `${p}.ln2`, t * d, d);
        const W1 = this.t(`${p}.mlp.0.weight`);
        const B1 = this.t(`${p}.mlp.0.bias`);
        const W2 = this.t(`${p}.mlp.2.weight`);
        const B2 = this.t(`${p}.mlp.2.bias`);
        for (let t = 0; t < T; t += 1) {
          const xr = t * d;
          const h = new Float32Array(4 * d);
          for (let r = 0; r < 4 * d; r += 1) {
            let s = B1[r];
            const row = r * d;
            const w = W1.subarray(row, row + d);
            for (let i = 0; i < d; i += 1) s += w[i] * ln2[xr + i];
            h[r] = 0.5 * s * (1 + erf(s / Math.SQRT2));
          }
          for (let r = 0; r < d; r += 1) {
            let s = B2[r];
            const row = r * 4 * d;
            const w = W2.subarray(row, row + 4 * d);
            for (let i = 0; i < 4 * d; i += 1) s += w[i] * h[i];
            x[xr + r] += s;
          }
        }
      }

      const lnf = new Float32Array(T * d);
      for (let t = 0; t < T; t += 1) this.ln(lnf, x, "ln_f", t * d, d);
      return { hidden: lnf.subarray((T - 1) * d, T * d) };
    }

    generate(promptIds, maxNew = 48) {
      const V = this.cfg.vocab_size;
      let ids = promptIds.slice();
      let kv = null;
      const generated = [];
      let confSum = 0;

      for (let step = 0; step < maxNew; step += 1) {
        if (ids.length > this.block) {
          ids = ids.slice(ids.length - this.block);
          kv = null;
        }
        let logits;
        if (!kv) {
          kv = [];
          for (let l = 0; l < this.cfg.n_layer; l += 1) {
            kv.push({
              k: new Float32Array(this.block * this.d),
              v: new Float32Array(this.block * this.d),
            });
          }
          const { hidden } = this.prefill(ids, kv);
          logits = this.logitsFor(hidden);
        } else {
          const pos = ids.length - 1;
          const emb = this.embed(ids[pos], pos);
          const r = this.forwardStep(pos, emb, kv);
          logits = this.logitsFor(r.hidden);
        }

        let best = 0;
        let max = logits[0];
        for (let v = 1; v < V; v += 1) {
          if (logits[v] > max) {
            max = logits[v];
            best = v;
          }
        }
        let sum = 0;
        for (let v = 0; v < V; v += 1) {
          logits[v] = Math.exp(logits[v] - max);
          sum += logits[v];
        }
        confSum += logits[best] / sum;
        if (best === this.vocab[SPECIALS.EOT]) break;
        ids.push(best);
        generated.push(best);
      }
      return {
        ids: generated,
        avgConfidence: generated.length ? confSum / generated.length : 0,
      };
    }
  }

  // ---- Bid Parsing & Legality Checking --------------------------------------
  function bidLegal(bidStr, auctionTokens, seatI, dealerI) {
    const tok = String(bidStr || "").toUpperCase();
    if (tok === "PASS" || tok === "P") return true;
    const normAuc = (auctionTokens || []).map((t) => (t === "PASS" ? "P" : String(t).toUpperCase()));
    if (tok === "X" || tok === "XX") {
      let lastNp = null;
      for (let i = 0; i < normAuc.length; i += 1) {
        if (normAuc[i] !== "P") lastNp = { i, tok: normAuc[i] };
      }
      if (!lastNp) return false;
      const seatOf = (dealerI + lastNp.i) % 4;
      const isOpp = seatOf % 2 !== seatI % 2;
      if (tok === "X") {
        return isOpp && lastNp.tok !== "X" && lastNp.tok !== "XX";
      }
      return isOpp && lastNp.tok === "X";
    }
    const m = tok.match(/^([1-7])(C|D|H|S|NT|N)$/);
    if (!m) return false;
    const lvl = parseInt(m[1], 10);
    const strain = STRAIN_TO_INDEX[m[2]];
    let lastBid = null;
    for (const a of normAuc) {
      const bm = a.match(/^([1-7])(C|D|H|S|NT|N)$/);
      if (bm) lastBid = { lvl: parseInt(bm[1], 10), strain: STRAIN_TO_INDEX[bm[2]] };
    }
    if (!lastBid) return true;
    return lvl > lastBid.lvl || (lvl === lastBid.lvl && strain > lastBid.strain);
  }

  function extractBid(text) {
    const parts = String(text || "").trim().split(/\s+/);
    const lastBID = parts.lastIndexOf("BID");
    if (lastBID < 0 || lastBID + 1 >= parts.length) return null;
    const atom = parts[lastBID + 1].toUpperCase();
    if (atom === "PASS" || atom === "P") return { type: "pass", token: "PASS" };
    if (atom === "X" || atom === "DBL") return { type: "double", token: "X" };
    if (atom === "XX" || atom === "RDBL") return { type: "redouble", token: "XX" };
    const m = atom.match(/^([1-7])(C|D|H|S|NT|N)$/);
    if (!m) return null;
    const level = parseInt(m[1], 10);
    const denomination = STRAIN_TO_INDEX[m[2]];
    const strainName = STRAIN_NAMES[denomination];
    return { type: "bid", level, denomination, token: `${level}${strainName}` };
  }

  function predictBid(model, { hand, auctionLog = [], seat = 0, dealer = 0, vulnerability = "None", maxNew = 48 } = {}) {
    const auctionTokens = (auctionLog || []).map(callToToken);
    const lines = formatStatePrefix(
      SEAT_NAMES[dealer] || "N",
      vulnerability,
      SEAT_NAMES[seat] || "N",
      auctionTokens.length,
      auctionTokens,
      handStr(hand),
    );
    const V = model.vocab;
    const ids = [];
    if (V[SPECIALS.BOS] !== undefined) ids.push(V[SPECIALS.BOS]);
    for (const ln of lines) {
      for (const tok of tokenizeLine(ln)) {
        if (V[tok] !== undefined) ids.push(V[tok]);
      }
    }
    if (V[SPECIALS.SEP] !== undefined) ids.push(V[SPECIALS.SEP]);
    const gen = model.generate(ids, maxNew);
    const genTokens = gen.ids.map((id) => model.inv[id] || "?");
    const cotText = genTokens.join(" ");
    const parsed = extractBid(cotText);
    const legal = parsed ? bidLegal(parsed.token, auctionTokens, seat, dealer) : false;
    return {
      call: legal ? parsed : { type: "pass", token: "PASS" },
      rawCall: parsed,
      legal,
      fallbackPass: !legal,
      cotText,
      confidence: gen.avgConfidence,
    };
  }

  const api = {
    SPECIALS,
    f16ToFloat32,
    tokenizeLine,
    formatStatePrefix,
    handStr,
    bidLegal,
    extractBid,
    CotModel,
    predictBid,
  };

  root.CotBidderModel = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
