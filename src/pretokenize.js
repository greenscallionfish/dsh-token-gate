// Faithful port of DeepSeek tokenizer.json's pre_tokenizer:
//   Sequence[ Split("\\p{N}{1,3}"), Split("[一-龥぀-ゟ゠-ヿ]+"), Split(<main GPT pattern>) ]
// every stage with behavior = "Isolated" and invert = false.
//
// "Isolated" in HuggingFace means: keep the matched run as its own piece AND keep
// the text between matches as separate pieces. So each stage just re-splits every
// piece produced by the previous stage.
//
// NOTE: the main pattern is hand-copied from tokenizer.json on purpose. Do not
// "simplify" it — alternative order and the optional leading space decide how
// words, punctuation and newlines get chunked, and a loose pattern shifts counts
// by 10-20%.

const RE_DIGITS = /\p{N}{1,3}/gu;
const RE_CJK = /[\u4e00-\u9fa5\u3040-\u309f\u30a0-\u30ff]+/gu;
const RE_MAIN =
  /[!"#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~][A-Za-z]+|[^\r\n\p{L}\p{P}\p{S}]?[\p{L}\p{M}]+| ?[\p{P}\p{S}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;

function splitIsolated(text, re) {
  re.lastIndex = 0;
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index;
    const end = start + m[0].length;
    if (end === start) continue;
    if (start > last) out.push(text.slice(last, start));
    out.push(m[0]);
    last = end;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function applyStage(pieces, re) {
  const out = [];
  for (const p of pieces) {
    for (const q of splitIsolated(p, re)) if (q.length) out.push(q);
  }
  return out;
}

/**
 * Split raw text into BPE pre-tokens.
 * @param {string} text
 * @returns {string[]}
 */
export function pretokenize(text) {
  if (!text) return [];
  let pieces = [text];
  pieces = applyStage(pieces, RE_DIGITS);
  pieces = applyStage(pieces, RE_CJK);
  pieces = applyStage(pieces, RE_MAIN);
  return pieces;
}

export const PATTERNS = { RE_DIGITS, RE_CJK, RE_MAIN };
