// Quick smoke check: does the pure-JS encoder produce sane pieces and counts?
import { prepareTokenizer, getTokenizer } from "../src/api.js";
import { pretokenize } from "../src/pretokenize.js";

await prepareTokenizer({ onStatus: (m) => console.error(m) });
const t0 = performance.now();
const tk = getTokenizer();
const loadMs = performance.now() - t0;
console.log("info:", tk.info(), `load=${loadMs.toFixed(0)}ms`);

const samples = [
  "Hello!",
  "Hello! 毕老师！",
  "今天天气不错，我们去公园散步吧。",
  "function add(a, b) { return a + b; }",
  "2026年11月30日 17:20:00",
  "The quick brown fox jumps over the lazy dog.",
  "这是一个测试句子，用来检查中文分词是否正常。",
  "",
];

for (const s of samples) {
  const pieces = pretokenize(s);
  const ids = s ? tk.encode(s) : [];
  const n = tk.count(s);
  const ratio = s.length ? (n / s.length).toFixed(3) : "-";
  console.log(
    `\n${JSON.stringify(s)}\n  pieces=${pieces.length} tokens=${n} chars=${s.length} tok/char=${ratio}` +
      `\n  pieces: ${JSON.stringify(pieces.slice(0, 14))}${pieces.length > 14 ? " …" : ""}` +
      `\n  ids: ${JSON.stringify(ids.slice(0, 16))}${ids.length > 16 ? " …" : ""}`,
  );
}

// Throughput probe on a synthetic 1MB mixed document.
const block =
  "## 第三章 成本模型\n\n每个大模型调用都会把上下文重新计费一次，而缓存命中价只有未命中的五十分之一。\n" +
  "```js\nconst cost = tokens * price;\n```\n" +
  "DeepSeek 的 tokenizer 使用 byte-level BPE，词表 128000。  \n";
let big = "";
while (big.length < 1_000_000) big += block;
const t1 = performance.now();
const nBig = tk.count(big);
const ms = performance.now() - t1;
console.log(
  `\n1MB doc: tokens=${nBig} chars=${big.length} tok/char=${(nBig / big.length).toFixed(3)} ` +
    `time=${ms.toFixed(0)}ms speed=${(big.length / 1024 / (ms / 1000)).toFixed(0)}KB/s`,
);
console.log("cache:", { hits: tk.stats.hits, misses: tk.stats.misses, pieces: tk.stats.pieces });
