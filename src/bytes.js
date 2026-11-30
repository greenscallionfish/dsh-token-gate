// GPT-2 / HuggingFace ByteLevel byte <-> unicode mapping.
// DeepSeek's tokenizer.json is a byte-level BPE: every raw UTF-8 byte is first
// mapped to a printable unicode char (space -> "\u0120" i.e. "Ġ"), then merges apply.
// Keeping this table identical to HuggingFace is what makes our counts match.

const START = [33, 126]; // '!' .. '~'
const RANGES = [
  [161, 172],
  [174, 255],
];

export const byteToChar = new Array(256);
export const charToByte = new Map();

(function init() {
  const bs = [];
  for (let b = START[0]; b <= START[1]; b++) bs.push(b);
  for (const [lo, hi] of RANGES) for (let b = lo; b <= hi; b++) bs.push(b);

  const cs = bs.slice();
  let extra = 0;
  const isDirect = new Uint8Array(256);
  for (const b of bs) isDirect[b] = 1;
  for (let b = 0; b < 256; b++) {
    if (!isDirect[b]) {
      bs.push(b);
      cs.push(256 + extra);
      extra++;
    }
  }
  for (let i = 0; i < bs.length; i++) {
    const ch = String.fromCharCode(cs[i]);
    byteToChar[bs[i]] = ch;
    charToByte.set(ch, bs[i]);
  }
})();

const encoder = new TextEncoder();

/** Raw JS string -> string of byte-level chars (each char == one UTF-8 byte). */
export function toByteChars(text) {
  const bytes = encoder.encode(text);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += byteToChar[bytes[i]];
  return out;
}

/** Byte-level chars -> raw JS string (used by the selftest round-trip). */
export function fromByteChars(word) {
  const bytes = new Uint8Array(word.length);
  for (let i = 0; i < word.length; i++) {
    const b = charToByte.get(word[i]);
    if (b === undefined) throw new Error(`not a byte-level char: ${JSON.stringify(word[i])}`);
    bytes[i] = b;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}
