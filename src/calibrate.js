// Ground-truth calibration against the real DeepSeek API.
//
// Differential method: the chat template + system prompt add a constant overhead,
// so we send the same shape of request twice — once with a 1-char marker, once with
// the sample — and subtract. usage.prompt_tokens is exact and deterministic, so the
// difference isolates the tokens of our text. Cost of a run: a few hundred tokens.

import fs from "node:fs";
import { getTokenizer } from "./api.js";

const KEY_FILE = new URL("../.local/key.txt", import.meta.url);
const BASE_URL = "https://api.deepseek.com";

export function loadKey() {
  const env = process.env.DEEPSEEK_API_KEY;
  if (env && env.trim()) return env.trim();
  try {
    const raw = fs.readFileSync(KEY_FILE, "utf8").trim();
    const first = raw.split(/\r?\n/)[0].trim();
    if (first) return first;
  } catch {
    /* no key file */
  }
  return null;
}

const SAMPLES = [
  {
    label: "中文散文",
    text: "今天下午一直在整理旧项目里的笔记，发现大部分所谓的设计决定其实都是当时的临时妥协，只不过后来被写进了文档，就慢慢变成了不可质疑的规则。",
  },
  {
    label: "英文技术",
    text: "The tokenizer splits text into subword units using a byte-level BPE vocabulary of 128000 entries; merges are applied greedily by rank until no pair can be merged.",
  },
  {
    label: "中英混排",
    text: "把 config.json 里的 max_tokens 改成 4096 之后，stream=true 的响应仍然会偶发截断，怀疑是 reverse proxy 的 read timeout 太小。",
  },
  {
    label: "代码片段",
    text: "function quote(tokens, price) {\n  return (tokens / 1e6) * price;\n}\nconst total = [1, 2, 3].reduce((a, b) => a + b, 0);\n",
  },
  {
    label: "Markdown 表格",
    text: "| 模型 | 输入(命中) | 输入(未命中) | 输出 |\n| --- | --- | --- | --- |\n| flash | 0.02 | 1.00 | 4.00 |\n| pro | 0.15 | 4.50 | 13.50 |\n",
  },
  {
    label: "数字与日期",
    text: "2026-11-30 17:20:41 订单号 88213749 金额 1,299.00 元，折扣 15%，实付 1,104.15 元。",
  },
  {
    label: "长段落(重复结构)",
    text: "第一章 需求。第二章 设计。第三章 实现。第四章 测试。第五章 上线。第六章 复盘。".repeat(4),
  },
  {
    label: "标点密集",
    text: '等等……真的吗？！（他愣住了）——"不是吧"，她小声说：「我早就知道了」。',
  },
];

/**
 * Adversarial cases on top of the normal samples: emoji, ZWJ sequences, base64 blobs,
 * a newline-free megabyte-scale line, CJK extension B, combining marks, RTL text,
 * zero-width characters, special-token look-alikes. These are the inputs most likely
 * to diverge between a hand-written BPE and the server.
 */
const EXTENDED_SAMPLES = [
  { label: "纯 emoji", text: "😀😁😂🤣😃😄😅😆😉😊" },
  { label: "ZWJ 家庭 emoji", text: "👨‍👩‍👧‍👦👩‍💻🧑‍🚀" },
  { label: "旗帜 + 肤色", text: "🇨🇳🇯🇵👍🏽👩🏽‍🚀" },
  { label: "base64 块", text: "aGVsbG8gd29ybGQhIFRoaXMgaXMgYSBiYXNlNjQgYmxvYg==".repeat(3) },
  { label: "超长单行", text: "x".repeat(2000) },
  { label: "CJK 扩展 B", text: "𠀀𠀁𠀂𠀃𪚥" },
  { label: "组合变音符号", text: "e\u0301a\u0300o\u0308 n\u0303" },
  { label: "阿拉伯文 RTL", text: "مرحبا بالعالم هذا اختبار" },
  { label: "全角半角混排", text: "ＡＢＣ１２３ａｂｃ！＃＄" },
  { label: "压缩 JSON", text: '{"a":1,"b":[1,2,3],"c":{"d":"中文"}}'.repeat(4) },
  { label: "HTML 标签", text: "<div class='x'><p>文本</p></div>".repeat(4) },
  { label: "CRLF 换行", text: "第一行\r\n第二行\r\n第三行" },
  { label: "制表符缩进", text: "\t\t代码缩进\n\t\t\t更深" },
  { label: "特殊 token 字样", text: "<｜begin▁of▁sentence｜>hello" },
  { label: "零宽字符", text: "a\u200bb\u200cc\u200dd" },
  { label: "罕见符号区", text: "𝕬𝖓𝖙𝖎𝖖𝖚𝖆 Ⓐⓑⓒ ① ² ½" },
  { label: "纯空白换行", text: "\n\n\n\n\n\n\n\n\n\n" },
];

async function promptTokens({ key, model, content }) {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content }],
      max_tokens: 1,
      stream: false,
    }),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`API 返回非 JSON (${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`API ${res.status}: ${body?.error?.message ?? text.slice(0, 200)}`);
  if (!body.usage) throw new Error("响应里没有 usage 字段");
  return body.usage;
}

export async function calibrate({ model = "deepseek-flash", file = null, json = false, extended = false } = {}) {
  const key = loadKey();
  if (!key) {
    console.error("没找到 API key。二选一：");
    console.error(`  1) 设置环境变量 DEEPSEEK_API_KEY`);
    console.error(`  2) 把 key 写进 ${KEY_FILE}（这个文件不会被打印）`);
    return 3;
  }

  const tk = getTokenizer();
  let samples = extended ? [...SAMPLES, ...EXTENDED_SAMPLES] : SAMPLES;
  if (file) {
    const text = fs.readFileSync(file, "utf8");
    samples = text
      .split(/\n{2,}/)
      .map((t) => t.trim())
      .filter((t) => t.length > 20)
      .slice(0, 12)
      .map((t, i) => ({ label: `片段 ${i + 1}`, text: t }));
    if (!samples.length) throw new Error("自定义样本文件里没有足够长的片段");
  }

  const results = [];
  const baseContent = "a";
  const base = await promptTokens({ key, model, content: baseContent });
  const localBase = tk.count(baseContent);

  for (const s of samples) {
    const usage = await promptTokens({ key, model, content: s.text });
    const apiTokens = usage.prompt_tokens - base.prompt_tokens;
    const localTokens = tk.count(s.text) - localBase;
    const diff = localTokens - apiTokens;
    results.push({
      label: s.label,
      chars: s.text.length,
      local: localTokens,
      api: apiTokens,
      diff,
      err_pct: apiTokens ? (diff / apiTokens) * 100 : 0,
    });
  }

  const meanAbsErr = results.reduce((a, r) => a + Math.abs(r.err_pct), 0) / results.length;
  const worst = results.reduce((a, r) => (Math.abs(r.err_pct) > Math.abs(a.err_pct) ? r : a), results[0]);

  if (json) {
    process.stdout.write(JSON.stringify({ schema: 1, model, baseline_prompt_tokens: base.prompt_tokens, mean_abs_err_pct: meanAbsErr, samples: results }, null, 2) + "\n");
  } else {
    console.log(`模型 ${model} · 基线 prompt_tokens=${base.prompt_tokens}（已扣除模板开销）`);
    console.log("");
    const rows = results.map((r) => [r.label, String(r.chars), String(r.local), String(r.api), `${r.diff >= 0 ? "+" : ""}${r.diff}`, `${r.err_pct.toFixed(2)}%`]);
    const headers = ["样本", "字符", "本地", "API", "差值", "误差"];
    const widths = headers.map((h, i) => Math.max(...rows.map((r) => r[i].length), h.length));
    console.log(headers.map((h, i) => h.padEnd(widths[i])).join("  "));
    console.log(widths.map((w) => "-".repeat(w)).join("  "));
    for (const r of rows) console.log(r.map((c, i) => c.padEnd(widths[i])).join("  "));
    console.log("");
    console.log(`平均绝对误差: ${meanAbsErr.toFixed(2)}% · 最差样本「${worst.label}」${worst.err_pct.toFixed(2)}%`);
    console.log(meanAbsErr < 2 ? "结论: 本地计数与 API 一致，可以当计价依据。" : "结论: 误差偏大，检查 tokenizer.json 是否与线上模型版本匹配。");
  }
  return meanAbsErr < 2 ? 0 : 1;
}
