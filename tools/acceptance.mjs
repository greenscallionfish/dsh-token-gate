// Pre-release acceptance suite: accuracy, behaviour, and edge cases that the unit
// self-test does not cover. Run offline: `node tools/acceptance.mjs`.
//
// It states plainly what it can and cannot prove: absolute token counts need the
// real API (tokengate calibrate); everything here is internal consistency.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { measureFile, measureUpload, getTokenizer, countText, quickQuote } from "../src/api.js";
import { planRead } from "../src/planner.js";
import { buildSections } from "../src/meter.js";
import { quote, loadPrices, isPeak } from "../src/pricing.js";
import { sniff, extractZipText, mediaDuration } from "../src/media.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tokengate-acc-"));
const results = [];
const check = (name, ok, detail = "") => results.push({ name, ok, detail });

/** Minimal stored (uncompressed) ZIP writer, enough to build a docx fixture. */
function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, "utf8");
    const data = Buffer.from(content, "utf8");
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(0, 14); // crc left zero: our reader does not verify it
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const fixture = fs.readFileSync(path.join(root, "test/fixtures/sample-doc.md"), "utf8");

// --- 1. sampling accuracy vs exact on a large file -------------------------
const bigPath = path.join(tmp, "big.md");
fs.writeFileSync(bigPath, fixture.repeat(1000), "utf8");
const bigSize = fs.statSync(bigPath).size;
check("大文件样本超过 8MB 阈值", bigSize > 8 * 1024 * 1024, `${(bigSize / 1048576).toFixed(1)}MB`);
const sampled = await measureFile(bigPath, { mode: "sample" });
const exact = await measureFile(bigPath, { mode: "exact" });
const deltaPct = Math.abs(sampled.tokens - exact.tokens) / exact.tokens * 100;
check(
  `采样 vs 精确（${(bigSize / 1048576).toFixed(1)}MB）`,
  deltaPct < 1,
  `采样 ${sampled.tokens.toLocaleString()} / 精确 ${exact.tokens.toLocaleString()}，差 ${deltaPct.toFixed(3)}%`,
);
check("大文件自动模式走采样", (await measureFile(bigPath)).mode === "sample");
check("采样耗时与大小无关", sampled.took_ms < 5000, `${sampled.took_ms}ms`);

// --- 2. cost arithmetic ---------------------------------------------------
const prices = loadPrices();
const q = quote(prices, { model: "deepseek-flash", tokens: 1_000_000, turns: 20, date: new Date("2026-11-30T10:00:00+08:00") });
check("峰值时段 100 万 token 未命中 = ¥2", Math.abs(q.costs.read_cache_miss - 2) < 1e-9, String(q.costs.read_cache_miss));
check("20 轮常驻 = 命中价 × 20", Math.abs(q.costs.resident_context - 20 * 0.04) < 1e-9);
check("最坏情况 ≥ 现实合计", q.costs.worst_case >= q.costs.realistic_total);
check("峰谷时钟：周末 10:00 = 空闲", isPeak(new Date("2026-11-29T10:00:00+08:00"), prices) === false);

// --- 3. media pipeline ----------------------------------------------------
const docxText = "第一段正文，用于验证 docx 抽取。\n第二段正文，也在这里。";
const docx = buildZip({
  "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${docxText.split("\n")[0]}</w:t></w:r></w:p><w:p><w:r><w:t>${docxText.split("\n")[1]}</w:t></w:r></w:p></w:body></w:document>`,
});
const docxResult = measureUpload({ name: "t.docx", base64: docx.toString("base64") });
const expectedDocxTokens = getTokenizer().count(docxText);
check(
  "docx 抽取：token 数与同文本一致",
  docxResult.kind === "document" && Math.abs(docxResult.tokens - expectedDocxTokens) <= 4,
  `抽取 ${docxResult.tokens} vs 期望 ${expectedDocxTokens}（XML 空格会带来极少差异）`,
);
check("docx 标记为精确", docxResult.confidence === "exact");

const pdfText = "PDF text layer marker 令牌";
const stream = `BT /F1 12 Tf 72 720 Td (${pdfText}) Tj ET`;
const pdf = Buffer.from(`%PDF-1.4\n1 0 obj<</Length ${stream.length}>>stream\n${stream}\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF`, "latin1");
const pdfResult = measureUpload({ name: "t.pdf", base64: pdf.toString("base64") });
check("PDF 文本层抽取成功", pdfResult.kind === "pdf" && pdfResult.tokens > 0, `${pdfResult.tokens} tok`);
check("PDF 标记为可精确", pdfResult.confidence === "exact");

const wav = Buffer.alloc(44 + 16000 * 2 * 4);
wav.write("RIFF", 0, "ascii");
wav.write("WAVE", 8, "ascii");
wav.write("fmt ", 12, "ascii");
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(16000, 24);
wav.writeUInt32LE(32000, 28);
const wavResult = measureUpload({ name: "t.wav", base64: wav.toString("base64") });
check("音频时长解析 ≈4 秒", Math.abs(wavResult.duration_seconds - 4) < 0.3, `${wavResult.duration_seconds}s`);
check("音频标记为粗估", wavResult.confidence === "rough");

const png = Buffer.alloc(33);
[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((byte, index) => (png[index] = byte));
png.writeUInt32BE(13, 8);
png.write("IHDR", 12, "ascii");
png.writeUInt32BE(544, 16);
png.writeUInt32BE(544, 20);
const imageResult = measureUpload({ name: "t.png", base64: png.toString("base64") });
check("图片 544×544 触及放大下限", imageResult.tokens > 0 && imageResult.tokens <= 1024, `${imageResult.tokens} tok`);
const huge = Buffer.from(png);
huge.writeUInt32BE(8000, 16);
huge.writeUInt32BE(8000, 20);
check("超大图片封顶 1024", measureUpload({ name: "h.png", base64: huge.toString("base64") }).tokens === 1024);

// --- 4. encodings and edge cases ------------------------------------------
const gbk = Buffer.from([0xb2, 0xe2, 0xca, 0xd4]); // "测试" in GBK
fs.writeFileSync(path.join(tmp, "gbk.txt"), gbk);
const gbkResult = await measureFile(path.join(tmp, "gbk.txt"));
check("GBK 文件可测", gbkResult.tokens > 0, `${gbkResult.tokens} tok`);

fs.writeFileSync(path.join(tmp, "empty.txt"), "");
check("空文件 = 0 token", (await measureFile(path.join(tmp, "empty.txt"))).tokens === 0);

const binPath = path.join(tmp, "blob.bin");
fs.writeFileSync(binPath, Buffer.from([0, 1, 2, 3, 0, 0, 255]));
check("二进制被识别并拒绝", (await measureFile(binPath)).kind === "binary");

// --- 5. planner behaviour --------------------------------------------------
const sections = buildSections(fixture.repeat(4), getTokenizer(), { keep: 1000 });
const plan = planRead({ sections: sections.sections, totalTokens: sections.total, budget: 2000, mode: "value", duplicates: null });
check("规划不超预算", plan.picked_tokens <= 2000 || plan.picked.length === 1, `${plan.picked_tokens}/2000`);
check("规划区间合法", plan.ranges.every(([a, b]) => a >= 1 && b >= a));
const head = planRead({ sections: sections.sections, totalTokens: sections.total, budget: 2000, mode: "head" });
check("head 模式从第一段开始", head.picked[0].index === sections.sections[0].index);

// --- 6. determinism --------------------------------------------------------
const a = countText(fixture);
const b = countText(fixture);
check("同一文本两次计数一致", a === b, `${a}/${b}`);

fs.rmSync(tmp, { recursive: true, force: true });

const passed = results.filter((r) => r.ok).length;
console.log(`\n验收：${passed}/${results.length} 通过\n`);
for (const r of results) console.log(`  ${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
console.log("\n说明：以上全部为本地一致性验证。绝对准确性（本地计数 vs API usage.prompt_tokens）");
console.log("      需要真实 key 跑 `node src/cli.js calibrate`，本套件无法证明。");
process.exitCode = passed === results.length ? 0 : 1;
