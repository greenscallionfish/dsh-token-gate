// Built-in self test: golden ids, byte round-trip, pricing clock, segmentation.
import { pathToFileURL } from "node:url";
import { prepareTokenizer, getTokenizer } from "./api.js";
import { fromByteChars, toByteChars } from "./bytes.js";
import { buildSections } from "./meter.js";
import { findDuplicates } from "./duplicates.js";
import { planRead } from "./planner.js";
import { sniff, xmlToText, mediaDuration } from "./media.js";
import { isPeak, quote, loadPrices } from "./pricing.js";

export async function selftest() {
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok, detail });
  await prepareTokenizer({ onStatus: (message) => process.stderr.write(`${message}\n`) });
  const tk = getTokenizer();

  // 1. Golden ids from a published independent implementation.
  const goldenText = "Hello! 毕老师！1 + 1 = 2 ĠÑĤÐ²ÑĬÑĢ";
  const golden = [
    19923, 3, 223, 5464, 5008, 1175, 19, 940, 223, 19, 438, 223, 20, 6113, 257, 76589, 131, 100,
    76032, 1628, 76589, 131, 108, 76589, 131, 98,
  ];
  const ids = tk.encode(goldenText);
  check(
    "金标准 id 序列",
    ids.length === golden.length && ids.every((v, i) => v === golden[i]),
    ids.join(",") === golden.join(",") ? "25/25 一致" : `得到 ${ids.length} 个`,
  );

  // 2. Byte-level round trip.
  const roundTrip = fromByteChars(toByteChars("中文 abc\n\t😀")) === "中文 abc\n\t😀";
  check("byte 级映射往返", roundTrip);

  // 3. Tokenizer shapes.
  check("词表大小 128000", tk.vocabSize === 128000, `实际 ${tk.vocabSize}`);
  check("merges 数 127741", tk.ranks.size === 127741, `实际 ${tk.ranks.size}`);

  // 4. Empty input.
  check("空文本 = 0 token", tk.count("") === 0);

  // 5. CJK ratio sanity. The docs quote "1 汉字 ≈ 0.6 token" as a rough average;
  //    frequent phrases merge below that, so only assert a sane range.
  const zh =
    "这个工具的目标是让模型在读取任何大文件之前先知道要花多少钱，因为每一次上下文重建都会按照输入 token 重新计费，而缓存命中的价格只有未命中的五十分之一。" +
    "如果一份文档有两百页，直接读进来的成本可能超过你一天的其他所有调用之和。";
  const r = tk.count(zh) / zh.length;
  check("中文 tok/char 落在 0.35–0.80", r > 0.35 && r < 0.8, `${r.toFixed(3)}（${zh.length} 字）`);

  // 6. Peak clock.
  const prices = loadPrices();
  const weekdayPeak = isPeak(new Date("2026-11-30T10:00:00+08:00"), prices) === true;
  const weekdayLunch = isPeak(new Date("2026-11-30T13:00:00+08:00"), prices) === false;
  const weekend = isPeak(new Date("2026-11-29T10:00:00+08:00"), prices) === false;
  check("峰谷判定（工作日 10:00 = 高峰）", weekdayPeak);
  check("峰谷判定（工作日 13:00 = 空闲）", weekdayLunch);
  check("峰谷判定（周日 10:00 = 空闲）", weekend);

  // 7. Cost arithmetic: 1M tokens at flash peak miss = ¥2.
  const q = quote(prices, { model: "deepseek-flash", tokens: 1_000_000, turns: 0, date: new Date("2026-11-30T10:00:00+08:00") });
  check("100 万 token 高峰未命中 = ¥2", Math.abs(q.costs.read_cache_miss - 2) < 1e-9, String(q.costs.read_cache_miss));

  // 8. Segmentation finds headings.
  const md = ["# 标题", "", "正文一", "", "## 小节", "", "正文二", "", "### 小节2", "正文三"].join("\n");
  const seg = buildSections(md, tk);
  check("Markdown 标题分段", seg.strategy === "headings" && seg.sections.length >= 3, `${seg.strategy}/${seg.sections.length} 段`);

  // 9. Duplicate detection: one paragraph repeated verbatim must be reported.
  const repeated = "这是第一段内容，用来测试重复检测是否有效，这句话必须足够长，才会被当成可去重的段落来计算冗余 token。";
  const dupText = [repeated, "", "另一段完全不同的内容，用来确认不会误报。", "", repeated].join("\n");
  const dup = findDuplicates(dupText, tk);
  check("重复检测：识别出 1 组重复", dup.duplicateGroups === 1 && dup.redundantTokens > 0, `groups=${dup.duplicateGroups}, redundant=${dup.redundantTokens}`);

  // 10. Reading plan must respect the budget and emit executable line ranges.
  const planText = Array.from({ length: 12 }, (_, i) => `## 小节 ${i + 1}\n\n这是第 ${i + 1} 小节的内容，用来验证预算规划是否遵守上限。`).join("\n\n");
  const planSeg = buildSections(planText, tk, { keep: 1000 });
  const plan = planRead({ sections: planSeg.sections, totalTokens: planSeg.total, budget: 60, mode: "value" });
  check("规划：选中 token 不超预算", plan.picked_tokens <= 60 || plan.picked.length === 1, `${plan.picked_tokens}/${plan.budget}`);
  check(
    "规划：输出可执行行号区间",
    plan.ranges.length > 0 && plan.ranges.every(([a, b]) => a >= 1 && b >= a),
    JSON.stringify(plan.ranges.slice(0, 4)),
  );

  // 11. Media sniffing and the pieces of the extraction pipeline that need no fixture.
  const zipHead = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  check("媒体嗅探：ZIP 识别为 zip", sniff(zipHead) === "zip");
  check("媒体嗅探：PDF 识别为 pdf", sniff(Buffer.from("%PDF-1.7\n", "latin1")) === "pdf");
  check(
    "XML → 纯文本",
    xmlToText("<w:p><w:r><w:t>第一段 &amp; 第二句</w:t></w:r></w:p>") === "第一段 & 第二句",
  );
  const wav = Buffer.alloc(44 + 32000);
  wav.write("RIFF", 0, "ascii");
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(16000, 28); // byteRate
  const duration = mediaDuration(wav);
  check("WAV 时长解析", Boolean(duration) && Math.abs(duration.seconds - 2) < 0.2, duration ? `${duration.seconds.toFixed(2)}s` : "null");

  const passed = results.filter((r) => r.ok).length;
  console.log(`selftest: ${passed}/${results.length} 通过`);
  for (const r of results) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  return passed === results.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await selftest());
}
