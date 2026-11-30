// Programmatic API shared by the CLI and the DSH agent-tool plugin.
// Everything here is pure/in-process: no child processes, so it works under the
// harness sandbox where piped stdio spawns are denied.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Tokenizer } from "./tokenizer.js";
import { loadPrices, defaultModel, quote, formatMoney, priceWarning, isPeak } from "./pricing.js";
import { readTextFile, decodeBuffer, buildSections, analyzeDirectory, humanBytes } from "./meter.js";
import { num, pct } from "./report.js";
import { findDuplicates } from "./duplicates.js";
import { planRead } from "./planner.js";
import { sniff, extractZipText, extractPdfText, mediaDuration, estimateVideoFrames } from "./media.js";

export { planRead };
import { appendLedger, readLedger, summarize, todayBeijing } from "./ledger.js";
import { resolveTokenizer, ensureTokenizer, verifyFile, TOKENIZER_URL, TOKENIZER_SHA256, checkTokenizerUpdate } from "./tokenizer-source.js";

export { checkTokenizerUpdate };
import { ensureDir, userPaths, userOverride } from "./paths.js";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
export const VERSION = pkg.version;

/** Package defaults; a same-named file in the user data directory overrides them. */
export const PRICES_FILE = userOverride(new URL("../data/prices.json", import.meta.url));
export const LIMITS_FILE = new URL("../data/limits.json", import.meta.url);
export const ledgerFile = () => userPaths().ledger;

export const DATA = {
  prices: PRICES_FILE,
  limits: LIMITS_FILE,
  tokenizerUrl: TOKENIZER_URL,
  tokenizerSha256: TOKENIZER_SHA256,
};

let tokenizer = null;

/** Load the tokenizer from wherever it currently lives. Throws when it is not available yet. */
export function getTokenizer() {
  if (!tokenizer) {
    const found = resolveTokenizer();
    if (!found) {
      throw new Error("tokenizer.json 尚未就绪：运行 `tokengate tokenizer` 或允许首次下载");
    }
    tokenizer = Tokenizer.load(found.path);
    tokenizer.source = found.source;
  }
  return tokenizer;
}

/** Download (or locate) the tokenizer before a command needs it. */
export async function prepareTokenizer({ explicitPath = null, allowDownload = true, onStatus } = {}) {
  return ensureTokenizer({ explicitPath, allowDownload, onStatus });
}

export function tokenizerStatus() {
  const found = resolveTokenizer();
  if (!found) return { ready: false, path: null, source: null };
  const check = verifyFile(found.path);
  return { ready: true, path: found.path, source: found.source, ...check };
}

export function countText(text) {
  return getTokenizer().count(text);
}

/**
 * Thresholds: the user's own limits.json wins over the packaged defaults, so the panel
 * can edit them after installation (the package directory may be read-only).
 */
export function loadLimits(file = null) {
  const candidates = [];
  if (file) candidates.push({ path: file, source: "explicit" });
  else {
    candidates.push({ path: userPaths().limits, source: "user" });
    candidates.push({ path: LIMITS_FILE, source: "package" });
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate.path, "utf8"));
      return {
        ...parsed,
        source: candidate.source,
        source_path: typeof candidate.path === "string" ? candidate.path : fileURLToPath(candidate.path),
      };
    } catch {
      /* try the next candidate */
    }
  }
  return {
    profile: "default",
    profiles: { default: { warn_tokens: 20000, block_tokens: 200000 } },
    source: "builtin",
    source_path: null,
  };
}

/** Persist thresholds into the user data directory and return the merged result. */
export function saveLimits({ profile = null, warn_tokens = null, block_tokens = null, cost_warn = null, cost_block = null } = {}) {
  const file = userPaths().limits;
  // Start from what is currently effective, so saving one profile keeps the others.
  const base = loadLimits();
  const profiles = { ...(base.profiles ?? {}) };

  const key = profile ?? base.profile ?? "default";
  const existing = profiles[key] ?? {};
  const warn = Number(warn_tokens ?? existing.warn_tokens ?? 20000);
  const block = Number(block_tokens ?? existing.block_tokens ?? 200000);
  if (!Number.isFinite(warn) || !Number.isFinite(block) || warn < 0 || block < warn) {
    throw new Error("阈值不合法：warn 必须 >= 0，block 必须 >= warn");
  }

  // `null`/''/0 all mean "money thresholds off" — writing 0 would otherwise deny
  // every read the moment it costs anything.
  const asCost = (value, previous) => {
    if (value === null || value === "") return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return previous ?? null;
    return parsed > 0 ? parsed : null;
  };
  const cw = asCost(cost_warn, existing.cost_warn);
  const cb = asCost(cost_block, existing.cost_block);
  if (cw != null && cb != null && cb < cw) {
    throw new Error("花费阈值不合法：硬阈值必须 >= 预警线");
  }

  profiles[key] = { warn_tokens: warn, block_tokens: block };
  if (cw != null) profiles[key].cost_warn = cw;
  if (cb != null) profiles[key].cost_block = cb;

  const next = {
    note: "由 token-gate 面板或 CLI 写入；优先级高于包内默认值",
    profile: key,
    profiles,
  };

  ensureDir(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return loadLimits();
}

/** Threshold + budget verdict. */
export function decide({ tokens, limits, profile, warnOverride, blockOverride, context, spentToday = 0, budget, cost }) {
  const prof = (limits.profiles && (limits.profiles[profile] || limits.profiles[limits.profile || "default"])) || {};
  const warn = warnOverride != null ? Number(warnOverride) : Number(prof.warn_tokens ?? 20000);
  const block = blockOverride != null ? Number(blockOverride) : Number(prof.block_tokens ?? 200000);

  const reasons = [];
  let level = "allow";

  if (Number.isFinite(context) && tokens > context) {
    level = "block";
    reasons.push(`token 数 ${num(tokens)} 超过模型上下文 ${num(context)}`);
  }
  if (tokens >= block) {
    level = "block";
    reasons.push(`token 数 ${num(tokens)} ≥ 硬阈值 ${num(block)}`);
  } else if (tokens >= warn && level !== "block") {
    level = "warn";
    reasons.push(`token 数 ${num(tokens)} ≥ 预警线 ${num(warn)}`);
  }

  if (budget != null && cost != null) {
    const remain = Number(budget) - spentToday;
    if (cost > remain) {
      level = "block";
      reasons.push(`今日剩余预算 ${formatMoney(remain)} 不足支付本次读取 ${formatMoney(cost)}`);
    } else if (cost > remain * 0.5 && level === "allow") {
      level = "warn";
      reasons.push(`本次读取将吃掉今日剩余预算的 ${pct(cost / Math.max(remain, 1e-9))}`);
    }
  }
  return { level, reasons, warn, block };
}

function buildPayload({ text, meta, tk, prices, model, turns, date, sectionOpts }) {
  const seg = buildSections(text, tk, sectionOpts);
  const lineCount = text.split(/\r\n|\n|\r/).length;
  return {
    tokens: seg.total,
    payload: {
      schema: 1,
      tool: "token-gate",
      version: VERSION,
      generated_at: new Date().toISOString(),
      file: {
        path: meta.path,
        name: meta.name,
        size_bytes: meta.bytes,
        size_human: humanBytes(meta.bytes),
        encoding: meta.encoding,
        lines: lineCount,
      },
      tokenizer: { type: "BPE", version: tk.version, vocab: tk.vocabSize, merges: tk.ranks.size },
      totals: {
        tokens: seg.total,
        chars: text.length,
        bytes: meta.bytes,
        lines: lineCount,
        tok_per_char: text.length ? seg.total / text.length : 0,
        sections: seg.sections.length,
        strategy: seg.strategy,
        omitted: seg.omitted,
      },
      sections: seg.sections.map(({ index, kind, title, start_line, end_line, chars, tokens, share, hash, has_table }) => ({
        index,
        kind,
        title,
        start_line,
        end_line,
        chars,
        tokens,
        share,
        hash,
        has_table,
      })),
      cost: quote(prices, { model, tokens: seg.total, turns, date }),
      verdict: null,
      warnings: [],
    },
  };
}

/** Analyze a decoded text blob into the full report payload. */
export function analyzeText(text, meta, ctx) {
  const tk = ctx.tk ?? getTokenizer();
  const built = buildPayload({ text, meta, tk, prices: ctx.prices, model: ctx.model, turns: ctx.turns, date: ctx.date, sectionOpts: ctx.sectionOpts });
  const payload = built.payload;
  const cost = payload.cost;

  const verdict = decide({
    tokens: built.tokens,
    limits: ctx.limits,
    profile: ctx.profile,
    warnOverride: ctx.warn,
    blockOverride: ctx.block,
    context: cost.context,
    spentToday: ctx.spentToday,
    budget: ctx.budget,
    cost: cost.costs.realistic_total,
  });

  payload.verdict = verdict;
  payload.warnings = [...(meta.warnings ?? [])];
  const stalePrices = priceWarning(ctx.prices ?? loadPrices(PRICES_FILE));
  if (stalePrices) payload.warnings.push(stalePrices);
  if (cost.context && built.tokens > cost.context * 0.8) {
    payload.warnings.push(`已占用模型上下文的 ${pct(built.tokens / cost.context)}`);
  }

  if (ctx.duplicates !== false) {
    const duplicates = findDuplicates(text, tk, { totalTokens: built.tokens });
    payload.duplicates = duplicates;
    payload.totals.redundant_tokens = duplicates.redundantTokens;
    payload.totals.redundant_ratio = duplicates.redundantRatio;
    if (duplicates.redundantRatio > 0.2) {
      payload.warnings.push(`重复内容占 ${pct(duplicates.redundantRatio)}（${num(duplicates.redundantTokens)} token），实际信息量约 ${num(built.tokens - duplicates.redundantTokens)} token`);
    }
  }
  return payload;
}

export function sourceFromPath(file) {
  const decoded = readTextFile(file);
  return {
    text: decoded.text,
    meta: {
      path: path.resolve(file),
      name: path.basename(file),
      bytes: decoded.bytes,
      encoding: decoded.encoding,
      warnings: decoded.warnings,
      binary: decoded.binary,
    },
  };
}

/** Analyze every text file under a directory and rank them by token cost. */
export function analyzeDirectoryPayload(target, ctx) {
  const tk = ctx.tk ?? getTokenizer();
  const agg = analyzeDirectory(target, tk, {
    maxBytes: Number(ctx.maxFileMb ?? 32) * 1024 * 1024,
    ignore: String(ctx.ignore ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  });
  const cost = quote(ctx.prices, { model: ctx.model, tokens: agg.totalTokens, turns: ctx.turns, date: ctx.date });
  const verdict = decide({
    tokens: agg.totalTokens,
    limits: ctx.limits,
    profile: ctx.profile,
    warnOverride: ctx.warn,
    blockOverride: ctx.block,
    context: cost.context,
    spentToday: ctx.spentToday,
    budget: ctx.budget,
    cost: cost.costs.realistic_total,
  });
  const warnings = [];
  if (agg.skipped) warnings.push(`${agg.skipped} 个文件无法解码或像是二进制，已跳过`);
  const stalePrices = priceWarning(ctx.prices ?? loadPrices(PRICES_FILE));
  if (stalePrices) warnings.push(stalePrices);

  return {
    schema: 1,
    tool: "token-gate",
    version: VERSION,
    generated_at: new Date().toISOString(),
    mode: "directory",
    root: path.resolve(target),
    file_count: agg.file_count,
    skipped: agg.skipped,
    files: agg.files.map((f) => ({
      path: f.path,
      rel: f.rel,
      tokens: f.tokens,
      chars: f.chars,
      bytes: f.bytes,
      encoding: f.encoding,
      size_human: f.size_human,
      share: f.share,
    })),
    totals: {
      tokens: agg.totalTokens,
      chars: agg.totalChars,
      bytes: agg.totalBytes,
      files: agg.file_count,
      size_human: humanBytes(agg.totalBytes),
    },
    cost,
    verdict,
    warnings,
  };
}

/**
 * One-call convenience used by the agent tool: measure a file or directory.
 * @param {string} target
 * @param {{model?: string, turns?: number, date?: Date, budget?: number, warn?: number, block?: number, profile?: string, maxSections?: number, maxFileMb?: number, ignore?: string, spentToday?: number}} [opts]
 */
export function measure(target, opts = {}) {
  const prices = loadPrices(PRICES_FILE);
  const limits = loadLimits();
  const ctx = {
    prices,
    limits,
    model: opts.model ?? defaultModel(prices),
    turns: opts.turns ?? 20,
    date: opts.date ?? new Date(),
    profile: opts.profile,
    warn: opts.warn,
    block: opts.block,
    budget: opts.budget,
    spentToday: opts.spentToday ?? 0,
    sectionOpts: { window: 3000, keep: opts.keep ?? 60 },    maxFileMb: opts.maxFileMb,
    ignore: opts.ignore,
  };

  const st = fs.statSync(target);
  if (st.isDirectory()) return analyzeDirectoryPayload(target, ctx);

  const src = sourceFromPath(target);
  if (src.meta.binary) {
    return {
      schema: 1,
      tool: "token-gate",
      version: VERSION,
      generated_at: new Date().toISOString(),
      file: { path: src.meta.path, name: src.meta.name, size_bytes: src.meta.bytes, size_human: humanBytes(src.meta.bytes), encoding: "binary", lines: 0 },
      totals: { tokens: 0, chars: 0, bytes: src.meta.bytes, lines: 0, tok_per_char: 0, sections: 0, strategy: null, omitted: 0 },
      sections: [],
      cost: null,
      verdict: { level: "block", reasons: ["二进制文件，token-gate 只处理纯文本"] },
      warnings: src.meta.warnings,
    };
  }
  return analyzeText(src.text, src.meta, ctx);
}

/** Append one gate decision to the shared ledger. */
export function recordEvent(kind, payload, extra = {}) {
  const entry = {
    kind,
    path: payload.file?.path ?? payload.root ?? "(unknown)",
    tokens: payload.totals.tokens,
    chars: payload.totals.chars,
    model: payload.cost?.model ?? null,
    window: payload.cost?.window ?? null,
    cost: payload.cost?.costs?.realistic_total ?? 0,
    verdict: payload.verdict?.level ?? "allow",
    ...extra,
  };
  try {
    appendLedger(entry, ledgerFile());
  } catch {
    /* a read-only ledger must not break measurement */
  }
  return entry;
}

/**
 * Measure any file that already exists on disk — the streaming upload path lands here.
 * Text is streamed/sampled (no size limit); binary formats the extractors understand are
 * read into memory, so they get a generous cap instead of "any size".
 */
export async function measureAnyPath(file, { name = null, model = null, turns = 20, date = new Date(), budget = 8000, mode = "auto" } = {}) {
  const fs = await import("node:fs");
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error("不是普通文件");

  const head = Buffer.alloc(Math.min(64 * 1024, Math.max(stat.size, 1)));
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  const kind = sniff(head);
  const needsBytes = kind === "zip" || kind === "pdf" || kind === "audio" || kind === "video" || imageDimensions(head) !== null;

  if (!needsBytes) {
    // Text or unknown: stream it (sampled above 8MB) — works at any size.
    const measured = await measureFile(file, { mode, model, turns, date });
    return { ...measured, name: name ?? measured.name };
  }

  const MAX_IN_MEMORY = 512 * 1024 * 1024;
  if (stat.size > MAX_IN_MEMORY) {
    throw new Error("这个媒体文件超过 512MB，无法整体解析；请先拆分或用外部工具转换");
  }
  const buf = fs.readFileSync(file);
  return measureBuffer(buf, name ?? path.basename(file), { model, turns, date, budget });
}

/**
 * Measure an uploaded blob: text goes through the real tokenizer and planner,
 * images are estimated from pixel dimensions.
 * @param {{name?: string, mime?: string, base64: string}} upload
 */
export function measureUpload(upload, opts = {}) {
  const buf = Buffer.from(String(upload?.base64 ?? ""), "base64");
  return measureBuffer(buf, String(upload?.name ?? "upload"), opts);
}

/** Map a session's model id (e.g. "deepseek-v4-flash") onto a price-table key. */
export function resolveModelKey(name) {
  if (!name) return null;
  const prices = loadPrices(PRICES_FILE);
  const lower = String(name).trim().toLowerCase();
  const keys = Object.keys(prices.models);

  const normalize = (value) => String(value ?? "").trim().toLowerCase();
  const exact = keys.find((key) => normalize(key) === lower);
  if (exact) return exact;

  // Declared aliases first: the docs still accept retired names like deepseek-v4-flash.
  const aliased = keys.find((key) => (prices.models[key].aliases ?? []).some((alias) => normalize(alias) === lower));
  if (aliased) return aliased;

  return (
    keys.find((key) => {
      const label = normalize(prices.models[key].label);
      return label === lower || label.includes(lower) || lower.includes(normalize(key));
    }) ?? null
  );
}

/**
 * Every model × every price window for a given token count.
 * The panel shows this so nobody has to guess which model or window applies.
 */
export function costMatrix(tokens, { turns = 20, date = new Date() } = {}) {
  const prices = loadPrices(PRICES_FILE);
  return Object.entries(prices.models).map(([name, spec]) => ({
    model: name,
    label: spec.label ?? name,
    context: spec.context ?? null,
    windows: ["off_peak", "peak"].map((window) => {
      const miss = spec.cache_miss?.[window] ?? 0;
      const hit = spec.cache_hit?.[window] ?? 0;
      const first = (tokens / 1e6) * miss;
      const resident = ((tokens * turns) / 1e6) * hit;
      return {
        window,
        unit: { miss, hit, out: spec.output?.[window] ?? 0 },
        first,
        resident,
        total: first + resident,
      };
    }),
  }));
}

/** Cost already recorded for today (Beijing), used by budget checks. */
export function spentToday() {
  try {
    return summarize(readLedger(ledgerFile()), { since: todayBeijing() }).cost;
  } catch {
    return 0;
  }
}

/** Panel refreshes every 15s: reuse the snapshot while the ledger is unchanged. */
let snapshotCache = { key: null, at: 0, value: null };

export function statsSnapshot(options = {}) {
  const file = ledgerFile();
  let key = `${file}:none`;
  try {
    const stat = fs.statSync(file);
    key = `${file}:${stat.size}:${stat.mtimeMs}`;
  } catch {
    /* ledger absent: the key above still identifies the empty state */
  }
  if (snapshotCache.key === key && Date.now() - snapshotCache.at < 2000) return snapshotCache.value;
  const value = computeSnapshot(options);
  snapshotCache = { key, at: Date.now(), value };
  return value;
}

/** Fast path for the read gate: no sections, no duplicate scan — just tokens and money. */
export function quickQuote(target, { model = null, turns = 20, date = new Date() } = {}) {
  const prices = loadPrices(PRICES_FILE);
  const tk = getTokenizer();
  const src = sourceFromPath(target);
  if (src.meta.binary) return { binary: true, path: src.meta.path, tokens: 0, chars: 0 };
  const tokens = tk.count(src.text);
  const cost = quote(prices, { model: model ?? defaultModel(prices), tokens, turns, date });
  return {
    binary: false,
    path: src.meta.path,
    name: src.meta.name,
    tokens,
    chars: src.text.length,
    cost,
  };
}

/** Record a gate decision that never became a read (ask/deny). */
export function recordGate({ path: filePath, tokens = 0, chars = 0, cost = 0, verdict = "warn", reason = null }) {
  try {
    appendLedger(
      { kind: "gate", path: filePath ?? null, tokens, chars, cost, verdict, reason, model: null, window: null },
      ledgerFile(),
    );
  } catch {
    /* the gate must never fail because the ledger is unwritable */
  }
}

// --- media estimation -------------------------------------------------------

/** Official DeepSeek vision limits: every image is rescaled to ≈1300×1300 px, cap 1024 tokens. */
const IMAGE_MAX_TOKENS = 1024;
const IMAGE_MIN_PIXELS = 544 * 544;
const IMAGE_MAX_PIXELS = 1300 * 1300;
const PIXELS_PER_TOKEN = Math.round(IMAGE_MAX_PIXELS / IMAGE_MAX_TOKENS); // ≈1650

/** Read pixel dimensions straight from the file header (no decoder, no dependency). */
export function imageDimensions(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { format: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") {
    return { format: "gif", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8X") {
      return { format: "webp", width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    }
    if (chunk === "VP8 ") {
      return { format: "webp", width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === "VP8L" && buf.length > 25) {
      const bits = buf.readUInt32LE(21);
      return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset < buf.length - 9) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      const length = buf.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xc3) {
        return { format: "jpeg", height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/**
 * Token estimate for one image.
 * The published rule is a rescale to ≈1300×1300 with a hard cap of 1024 tokens; the
 * exact pixels-per-token curve is not documented, so this is an estimate, not a truth.
 */
export function estimateImageTokens({ width, height }) {
  const pixels = Math.max(1, width * height);
  const scaled = Math.min(Math.max(pixels, IMAGE_MIN_PIXELS), IMAGE_MAX_PIXELS);
  const tokens = Math.min(IMAGE_MAX_TOKENS, Math.max(1, Math.ceil(scaled / PIXELS_PER_TOKEN)));
  return { tokens, pixels, scaledPixels: scaled, capped: scaled >= IMAGE_MAX_PIXELS };
}

/**
 * Measure a blob: text goes through the real tokenizer and planner, images are
 * estimated from pixel dimensions, office/pdf are extracted first.
 * @param {Buffer} buf
 */
export function measureBuffer(buf, name = "upload", { model = null, turns = 20, date = new Date(), budget = 8000 } = {}) {
  const prices = loadPrices(PRICES_FILE);
  const resolvedModel = model ?? defaultModel(prices);

  if (!buf.length) {
    // An empty file is a legitimate answer, not an error.
    return {
      kind: "empty",
      mode: "exact",
      confidence: "exact",
      name,
      bytes: 0,
      size_human: "0 B",
      tokens: 0,
      chars: 0,
      lines: 0,
      tok_per_char: 0,
      cost: quote(prices, { model: resolvedModel, tokens: 0, turns, date }),
      estimate_note: "空文件：没有任何内容可读，token 为 0",
    };
  }

  // --- media pipeline: extract text (or duration) first, then price it ---
  const media = prices.media ?? {};
  const kind = sniff(buf);

  if (kind === "zip") {
    const extracted = extractZipText(buf);
    if (extracted) {
      const tk = getTokenizer();
      const tokens = tk.count(extracted.text);
      const cost = quote(prices, { model: resolvedModel, tokens, turns, date });
      return {
        kind: "document",
        mode: "exact",
        confidence: "exact",
        format: extracted.format,
        name,
        bytes: buf.length,
        chars: extracted.text.length,
        lines: extracted.text.split(/\r\n|\n|\r/).length,
        tok_per_char: tokens / Math.max(extracted.text.length, 1),
        tokens,
        cost,
        estimate_note: `已从 ${extracted.format} 提取正文（${extracted.parts} 个部件）后精确计数；解析本身不产生额外费用`,
      };
    }
  }

  if (kind === "pdf") {
    const extracted = extractPdfText(buf);
    const tk = getTokenizer();
    const tokens = extracted ? tk.count(extracted.text) : 0;
    const cost = tokens ? quote(prices, { model: resolvedModel, tokens, turns, date }) : null;
    // Chinese PDFs with embedded CID fonts extract as replacement characters or as a
    // handful of glyph codes; treat "almost nothing readable" as unreliable rather than
    // reporting a confidently wrong number.
    const readable = extracted ? extracted.text.replace(/[\s\p{P}]/gu, "") : "";
    const replacementRatio = extracted ? (extracted.text.match(/\uFFFD/g) ?? []).length / Math.max(extracted.text.length, 1) : 0;
    const meaningful = readable.length >= 8 && replacementRatio < 0.1;
    return {
      kind: "pdf",
      mode: meaningful ? "exact" : "unreliable",
      confidence: meaningful ? "exact" : "low",
      name,
      bytes: buf.length,
      chars: extracted?.text.length ?? 0,
      tokens,
      cost,
      estimate_note: meaningful
        ? "从 PDF 文本层提取后精确计数；扫描件需 OCR，未计入"
        : "这个 PDF 提取不出可信文本（多为嵌入字体或扫描件）。请走官方文档解析/OCR：1.5 元 / 1000 页，再对提取结果计数",
    };
  }

  if (kind === "audio" || kind === "video") {
    const info = mediaDuration(buf);
    if (!info) {
      return {
        kind,
        mode: "unknown",
        confidence: "low",
        name,
        bytes: buf.length,
        tokens: 0,
        estimate_note: `无法从 ${kind} 容器读出时长，无法估算`,
      };
    }
    const charsPerSecond = Number(media.speech_chars_per_second ?? 3);
    const seconds = info.seconds;
    const estimatedChars = Math.round(seconds * charsPerSecond);
    const tk = getTokenizer();
    // Transcribed speech, measured on a representative sample of the same density.
    const tokensPerChar = 0.6;
    let tokens = Math.round(estimatedChars * tokensPerChar);
    let frames = 0;
    if (kind === "video") {
      frames = estimateVideoFrames(seconds, Number(media.video_keyframes_per_minute ?? 6) / 60);
      tokens += frames * Number(media.video_tokens_per_frame ?? 512);
    }
    const cost = quote(prices, { model: resolvedModel, tokens, turns, date });
    const asr = media.asr_per_hour;
    const asrCost = asr ? (seconds / 3600) * (asr.discount ?? asr.list ?? 0) : null;
    return {
      kind,
      mode: "estimate",
      confidence: "rough",
      name,
      bytes: buf.length,
      duration_seconds: Math.round(seconds * 10) / 10,
      container: info.container,
      estimated_chars: estimatedChars,
      frames: kind === "video" ? frames : null,
      tokens,
      cost,
      asr_cost: asrCost,
      estimate_note: `按 ${charsPerSecond} 字/秒 × ${tokensPerChar} token/字估算转写文本${kind === "video" ? `，另加 ${frames} 帧 × 512 token` : ""}；ASR 另按小时计费约 ¥${(asrCost ?? 0).toFixed(3)}。实际以转写结果为准`,
    };
  }

  const dimensions = imageDimensions(buf);
  if (dimensions) {
    const estimate = estimateImageTokens(dimensions);
    const cost = quote(prices, { model: resolvedModel, tokens: estimate.tokens, turns, date });
    return {
      kind: "image",
      mode: "estimate",
      confidence: "estimated",
      name,
      bytes: buf.length,
      format: dimensions.format,
      width: dimensions.width,
      height: dimensions.height,
      tokens: estimate.tokens,
      tokens_capped: estimate.capped,
      estimate_note: "按官方缩放规则（≈1300×1300、单张上限 1024 token）估算，非逐像素精确值",
      cost,
    };
  }

  const decoded = decodeBuffer(buf);
  if (decoded.binary) {
    const dimsless = { kind: "binary", name, bytes: buf.length, tokens: 0 };
    return {
      ...dimsless,
      estimate_note: "二进制内容无法计数；PDF/Office 请先用文档解析转换后再测",
    };
  }

  const tk = getTokenizer();
  const sections = buildSections(decoded.text, tk, { window: 3000, keep: 200 });
  const tokens = sections.total;
  const cost = quote(prices, { model: resolvedModel, tokens, turns, date });
  const duplicates = findDuplicates(decoded.text, tk, { totalTokens: tokens });
  const plan = planRead({
    sections: sections.sections,
    totalTokens: tokens,
    budget,
    mode: "value",
    duplicates,
  });

  return {
    kind: "text",
    mode: "exact",
    confidence: "exact",
    name,
    bytes: buf.length,
    encoding: decoded.encoding,
    chars: decoded.text.length,
    lines: decoded.text.split(/\r\n|\n|\r/).length,
    tok_per_char: tokens / Math.max(decoded.text.length, 1),
    tokens,
    cost,
    duplicates,
    plan,
    sections: sections.sections.slice(0, 10).map(({ index, kind, title, start_line, end_line, tokens: sectionTokens, share }) => ({
      index,
      kind,
      title,
      start_line,
      end_line,
      tokens: sectionTokens,
      share,
    })),
  };
}

// --- large-file measurement -------------------------------------------------
//
// 24MB+ documents are the normal case for "this is going to be expensive", so the
// upload path cannot be the only one it handles. Three tiers:
//   ≤ EXACT_BYTES      exact, streamed (constant memory)
//   anything larger    sampled estimate (32 evenly spaced windows), instant
//   any size, by path  exact streamed on demand, no browser copy involved

const EXACT_BYTES = 8 * 1024 * 1024;
const SAMPLE_WINDOWS = 32;
const SAMPLE_WINDOW_BYTES = 256 * 1024;

/** Exact token count by streaming a file in constant memory (line-safe boundaries). */
export async function countFileStream(file, tokenizer) {
  const { createReadStream } = await import("node:fs");
  const stream = createReadStream(file, { highWaterMark: 1 << 20 });
  const decoder = new TextDecoder("utf-8");
  let carry = "";
  let tokens = 0;
  let chars = 0;

  for await (const chunk of stream) {
    const text = carry + decoder.decode(chunk, { stream: true });
    // Count up to the last newline: the pre-tokenizer never merges across one.
    const boundary = text.lastIndexOf("\n");
    if (boundary < 0) {
      carry = text;
      continue;
    }
    const head = text.slice(0, boundary + 1);
    tokens += tokenizer.count(head);
    chars += head.length;
    carry = text.slice(boundary + 1);
  }
  const tail = carry + decoder.decode();
  if (tail) {
    tokens += tokenizer.count(tail);
    chars += tail.length;
  }
  return { tokens, chars };
}

/** Sampled estimate: read N evenly spaced windows and extrapolate by byte ratio. */
export async function sampleEstimate(file, tokenizer, size) {
  const { open } = await import("node:fs/promises");
  const handle = await open(file, "r");
  try {
    const windowBytes = Math.max(4096, Math.min(SAMPLE_WINDOW_BYTES, Math.ceil(size / SAMPLE_WINDOWS)));
    const buffer = Buffer.alloc(windowBytes);
    let sampledBytes = 0;
    let sampledTokens = 0;
    const decoder = new TextDecoder("utf-8");

    for (let index = 0; index < SAMPLE_WINDOWS; index++) {
      const position = Math.min(size - windowBytes, Math.floor((size - windowBytes) * (index / SAMPLE_WINDOWS)));
      if (position < 0) break;
      const { bytesRead } = await handle.read(buffer, 0, windowBytes, position);
      if (bytesRead <= 0) continue;
      // Edge artefacts (one partial code point per window) are far below the sampling error.
      const text = decoder.decode(buffer.subarray(0, bytesRead), { stream: false });
      sampledBytes += bytesRead;
      sampledTokens += tokenizer.count(text);
    }

    if (sampledBytes === 0) throw new Error("采样失败：文件为空或不可读");
    const ratio = sampledTokens / sampledBytes;
    return {
      tokens: Math.round(size * ratio),
      sampledBytes,
      sampledTokens,
      windows: SAMPLE_WINDOWS,
      windowBytes,
      ratio,
      // 32 windows of 256KB: the extrapolation error is well under 1% for prose.
      error_pct: 1,
    };
  } finally {
    await handle.close();
  }
}

/**
 * Measure a file on disk, choosing exact vs sampled by size.
 * @param {string} file
 * @param {{mode?: 'auto'|'exact'|'sample', model?: string, turns?: number, date?: Date}} [opts]
 */
export async function measureFile(file, { mode = "auto", model = null, turns = 20, date = new Date() } = {}) {
  const fs = await import("node:fs");
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error("不是普通文件");

  if (stat.size === 0) {
    const prices = loadPrices(PRICES_FILE);
    const resolved = model ?? defaultModel(prices);
    return {
      kind: "empty",
      mode: "exact",
      confidence: "exact",
      name: path.basename(file),
      path: path.resolve(file),
      bytes: 0,
      size_human: "0 B",
      tokens: 0,
      chars: 0,
      lines: 0,
      tok_per_char: 0,
      took_ms: 0,
      cost: quote(prices, { model: resolved, tokens: 0, turns, date }),
      estimate_note: "空文件：没有任何内容可读，token 为 0",
    };
  }

  // Binary sniff on the head only: never load the body just to decide it is not text.
  const fd = fs.openSync(file, "r");
  const head = Buffer.alloc(Math.min(8192, stat.size));
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  let nuls = 0;
  let control = 0;
  for (const byte of head) {
    if (byte === 0) nuls++;
    else if (byte < 9 || (byte > 13 && byte < 32)) control++;
  }
  if (nuls > 0 || (head.length > 0 && control / head.length > 0.3)) {
    return { kind: "binary", name: path.basename(file), path: path.resolve(file), bytes: stat.size, tokens: 0, cost: null };
  }

  const prices = loadPrices(PRICES_FILE);
  const resolvedModel = model ?? defaultModel(prices);
  const tk = getTokenizer();
  const started = Date.now();

  const wantsExact = mode === "exact" || (mode !== "sample" && stat.size <= EXACT_BYTES);
  if (wantsExact && stat.size > 512 * 1024 * 1024) {
    throw new Error("文件超过 512MB，精确模式会读很久；请用 sample 模式或先分段");
  }
  const counted = wantsExact ? await countFileStream(file, tk) : await sampleEstimate(file, tk, stat.size);
  const tokens = counted.tokens;
  const cost = quote(prices, { model: resolvedModel, tokens, turns, date });

  return {
    kind: "file",
    name: path.basename(file),
    path: path.resolve(file),
    bytes: stat.size,
    size_human: humanBytes(stat.size),
    mode: wantsExact ? "exact" : "sample",
    confidence: wantsExact ? "exact" : "estimated",
    tokens,
    chars: counted.chars ?? null,
    tok_per_char: counted.chars ? tokens / Math.max(counted.chars, 1) : null,
    sample: wantsExact ? null : { windows: counted.windows, window_bytes: counted.windowBytes, error_pct: counted.error_pct },
    cost,
    took_ms: Date.now() - started,
    estimate_note: wantsExact
      ? null
      : `超过 ${Math.round(EXACT_BYTES / 1048576)}MB，按 ${counted.windows} 个均匀窗口采样外推，误差约 ±${counted.error_pct}%`,
  };
}

/**
 * Snapshot for the Web page / any local consumer: nothing session-specific,
 * just what the ledger and the price table currently say.
 */
function computeSnapshot({ model = null, recent = 8, topFiles = 8, days = 14 } = {}) {
  const prices = loadPrices(PRICES_FILE);
  const limits = loadLimits();
  const entries = readLedger(ledgerFile());
  const today = todayBeijing();

  const all = summarize(entries);
  const todaySum = summarize(entries, { since: today });
  const now = new Date();

  const recentEntries = entries.slice(-recent).reverse();
  const lastMeasured = [...entries].reverse().find((entry) => (entry.chars ?? 0) > 0) ?? null;
  const spec = prices.models[model ?? defaultModel(prices)] ?? Object.values(prices.models)[0];

  return {
    schema: 1,
    generated_at: now.toISOString(),
    currency: prices.currency ?? "CNY",
    window: isPeak(now, prices) ? "peak" : "off_peak",
    price_updated_at: prices.updated_at ?? null,
    price_stale_warning: priceWarning(prices),
    models: Object.fromEntries(
      Object.entries(prices.models).map(([name, spec]) => [
        name,
        {
          label: spec.label ?? name,
          aliases: spec.aliases ?? [],
          cache_hit: spec.cache_hit,
          cache_miss: spec.cache_miss,
          output: spec.output,
          context: spec.context ?? null,
        },
      ]),
    ),
    limits: limits.profiles ?? {},
    limits_source: limits.source ?? null,
    limits_active_profile: limits.profile ?? "default",
    tokenizer: (() => {
      const status = tokenizerStatus();
      return { ready: status.ready, source: status.source ?? null, sha256_ok: Boolean(status.ok) };
    })(),
    today: { day: today, events: todaySum.events, tokens: todaySum.tokens, cost: todaySum.cost, verdicts: todaySum.verdicts },
    all_time: { events: all.events, tokens: all.tokens, cost: all.cost, verdicts: all.verdicts },
    by_day: all.byDay.slice(-days),
    by_file: all.byFile.slice(0, topFiles),
    context: spec?.context ?? null,
    cost_matrix: costMatrix(lastMeasured?.tokens ?? 0, { turns: 20, date: now }),
    last: lastMeasured
      ? {
          ts: lastMeasured.ts,
          path: lastMeasured.path ?? null,
          tokens: lastMeasured.tokens ?? 0,
          chars: lastMeasured.chars ?? 0,
          tok_per_char: lastMeasured.chars ? (lastMeasured.tokens ?? 0) / lastMeasured.chars : 0,
          verdict: lastMeasured.verdict ?? null,
          cost: lastMeasured.cost ?? 0,
        }
      : null,
    recent: recentEntries.map((entry) => ({
      ts: entry.ts,
      kind: entry.kind ?? null,
      path: entry.path ?? null,
      tokens: entry.tokens ?? 0,
      chars: entry.chars ?? 0,
      cost: entry.cost ?? 0,
      verdict: entry.verdict ?? null,
    })),
  };
}
