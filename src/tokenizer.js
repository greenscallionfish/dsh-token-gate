// Zero-dependency byte-level BPE encoder for DeepSeek's official tokenizer.json.
// No transformers, no Python, no network: load the JSON once, then count.
//
// Pipeline (mirrors HuggingFace `tokenizers`):
//   text -> pre_tokenizer (3 Isolated splits) -> per piece:
//   UTF-8 bytes -> byte-level chars -> greedy BPE merges (lowest rank first,
//   all occurrences merged per pass, exactly like GPT-2 / tokenizers `merge_all`)

import fs from "node:fs";
import { toByteChars } from "./bytes.js";
import { pretokenize } from "./pretokenize.js";

const CACHE_LIMIT = 200_000; // guard against pathological incompressible input

export class Tokenizer {
  constructor(json, { special = false } = {}) {
    this.version = json.version ?? "1.0";
    const model = json.model ?? {};
    if (model.type && model.type !== "BPE") {
      throw new Error(`unsupported model.type: ${model.type}`);
    }
    this.vocab = model.vocab ?? {};
    this.vocabSize = Object.keys(this.vocab).length;

    this.ranks = new Map();
    const merges = model.merges ?? [];
    for (let i = 0; i < merges.length; i++) {
      const m = merges[i];
      this.ranks.set(Array.isArray(m) ? `${m[0]} ${m[1]}` : m, i);
    }

    this.specials = [];
    if (special) {
      for (const t of json.added_tokens ?? []) {
        if (typeof t.content === "string" && t.content.length > 1) {
          this.specials.push({ text: t.content, id: t.id });
        }
      }
      this.specials.sort((a, b) => b.text.length - a.text.length);
    }

    this._countCache = new Map();
    this._idCache = new Map();
    this._vocabMap = null;
    this.stats = { pieces: 0, chars: 0, hits: 0, misses: 0 };
  }

  static load(path, opts) {
    return new Tokenizer(JSON.parse(fs.readFileSync(path, "utf8")), opts);
  }

  get vocabMap() {
    if (!this._vocabMap) this._vocabMap = new Map(Object.entries(this.vocab));
    return this._vocabMap;
  }

  /** Greedy BPE on a byte-level-char word. Returns merged symbols. */
  bpeWord(word) {
    if (word.length <= 1) return [word];
    let sym = Array.from(word);
    const ranks = this.ranks;
    while (sym.length > 1) {
      let bestRank = Infinity;
      let bestIdx = -1;
      for (let i = 0; i + 1 < sym.length; i++) {
        const r = ranks.get(sym[i] + " " + sym[i + 1]);
        if (r !== undefined && r < bestRank) {
          bestRank = r;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;
      const a = sym[bestIdx];
      const b = sym[bestIdx + 1];
      const next = [];
      for (let i = 0; i < sym.length; ) {
        if (i + 1 < sym.length && sym[i] === a && sym[i + 1] === b) {
          next.push(a + b);
          i += 2;
        } else {
          next.push(sym[i]);
          i++;
        }
      }
      sym = next;
    }
    return sym;
  }

  _symbols(piece) {
    return this.bpeWord(toByteChars(piece));
  }

  /** Number of tokens for one pre-token piece (memoized). */
  countPiece(piece) {
    const cached = this._countCache.get(piece);
    if (cached !== undefined) {
      this.stats.hits++;
      return cached;
    }
    const n = this._symbols(piece).length;
    this.stats.misses++;
    if (this._countCache.size < CACHE_LIMIT) this._countCache.set(piece, n);
    return n;
  }

  /** Token ids for one pre-token piece (memoized). */
  idsPiece(piece) {
    const cached = this._idCache.get(piece);
    if (cached !== undefined) return cached;
    const map = this.vocabMap;
    const ids = [];
    for (const sym of this._symbols(piece)) {
      const id = map.get(sym);
      if (id === undefined) {
        // Should not happen for well-formed tokenizer.json; fall back per byte.
        for (const ch of sym) ids.push(map.get(ch) ?? 0);
      } else {
        ids.push(id);
      }
    }
    if (this._idCache.size < CACHE_LIMIT) this._idCache.set(piece, ids);
    return ids;
  }

  /** @returns {number} token count of arbitrary text. */
  count(text) {
    if (!text) return 0;
    this.stats.chars += text.length;
    let total = 0;
    for (const piece of pretokenize(text)) {
      this.stats.pieces++;
      total += this.countPiece(piece);
    }
    return total;
  }

  /** @returns {number[]} token ids of arbitrary text. */
  encode(text) {
    if (!text) return [];
    const ids = [];
    for (const piece of pretokenize(text)) ids.push(...this.idsPiece(piece));
    return ids;
  }

  /** Human-readable sanity info. */
  info() {
    return {
      type: "BPE",
      version: this.version,
      vocab: this.vocabSize,
      merges: this.ranks.size,
      specials: this.specials.length,
    };
  }
}

export function loadDefaultTokenizer({ special = false } = {}) {
  const here = new URL("../data/tokenizer.json", import.meta.url);
  return Tokenizer.load(here, { special });
}
