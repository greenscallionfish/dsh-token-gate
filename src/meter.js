// Text acquisition + segmentation + per-section token accounting.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const MAX_DEFAULT = 512 * 1024 * 1024; // refuse to load files bigger than this

/** Decode a Buffer into text, reporting what it is and what we guessed. */
export function decodeBuffer(buf) {
  const warnings = [];
  const bytes = buf.length;

  if (bytes >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: buf.subarray(3).toString("utf8"), encoding: "utf-8-bom", bytes, binary: false, warnings };
  }
  if (bytes >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(buf.subarray(2)),
      encoding: "utf-16le",
      bytes,
      binary: false,
      warnings,
    };
  }
  if (bytes >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return {
      text: new TextDecoder("utf-16be").decode(buf.subarray(2)),
      encoding: "utf-16be",
      bytes,
      binary: false,
      warnings,
    };
  }

  // Binary sniff on the head of the file: NUL or heavy control-byte density.
  const head = buf.subarray(0, Math.min(bytes, 8192));
  let nuls = 0;
  let ctrl = 0;
  for (const b of head) {
    if (b === 0) nuls++;
    else if (b < 9 || (b > 13 && b < 32)) ctrl++;
  }
  if (nuls > 0 || (head.length > 0 && ctrl / head.length > 0.3)) {
    const kind = nuls > 0 ? "containing NUL bytes" : "dominated by control bytes";
    return {
      text: "",
      encoding: "binary",
      bytes,
      binary: true,
      warnings: [`文件看起来是二进制（${kind}），token-gate 只处理纯文本`],
    };
  }

  try {
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(buf),
      encoding: "utf-8",
      bytes,
      binary: false,
      warnings,
    };
  } catch {
    /* not valid UTF-8 */
  }

  try {
    const text = new TextDecoder("gb18030", { fatal: true }).decode(buf);
    warnings.push("不是合法 UTF-8，已按 GB18030/GBK 解码");
    return { text, encoding: "gb18030", bytes, binary: false, warnings };
  } catch {
    /* fall through */
  }

  warnings.push("无法确定编码，已按 latin1 兜底，token 数仅供参考");
  return { text: buf.toString("latin1"), encoding: "latin1", bytes, binary: false, warnings };
}

/** Read a file and decode it. */
export function readTextFile(file, { maxBytes = MAX_DEFAULT } = {}) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error(`not a regular file: ${file}`);
  if (st.size > maxBytes) throw new Error(`file larger than ${Math.round(maxBytes / 1048576)}MB: ${file}`);
  const decoded = decodeBuffer(fs.readFileSync(file));
  return { ...decoded, file, size: st.size, mtime: st.mtime };
}

const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

/**
 * Segment text into reportable sections.
 * Strategy: markdown headings when >= 2 exist, otherwise blank-line paragraphs,
 * splitting any over-long block into ~window-sized windows.
 */
export function buildSections(text, tokenizer, { window = 3000, keep = 24 } = {}) {
  const lines = text.split(/\r\n|\n|\r/);
  const headingIdx = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      const m = line.match(HEADING_RE);
      if (m) headingIdx.push({ line: i, level: m[1].length, title: m[2] });
    }
  }

  const raw = [];
  if (headingIdx.length >= 2) {
    if (headingIdx[0].line > 0) {
      raw.push(makeSection("preamble", "(文档开头)", 0, headingIdx[0].line - 1, lines, false));
    }
    for (let k = 0; k < headingIdx.length; k++) {
      const start = headingIdx[k].line;
      const end = k + 1 < headingIdx.length ? headingIdx[k + 1].line - 1 : lines.length - 1;
      const title = `${"#".repeat(headingIdx[k].level)} ${headingIdx[k].title}`;
      raw.push(makeSection("heading", title, start, end, lines, true));
    }
  } else {
    // Paragraph mode: blank-line separated, then windowed.
    let buf = [];
    let startLine = 0;
    const flush = (endLine) => {
      if (!buf.length) return;
      const blockLines = buf;
      const blockText = blockLines.join("\n");
      if (blockText.trim()) {
        const pieces = windowSplit(blockLines, window, startLine);
        for (const p of pieces) raw.push(p);
      }
      buf = [];
      startLine = endLine + 1;
    };
    for (let i = 0; i < lines.length; i++) {
      if (!buf.length) startLine = i;
      if (lines[i].trim() === "") flush(i);
      else buf.push(lines[i]);
    }
    flush(lines.length - 1);
  }

  for (const s of raw) s.tokens = s.chars ? tokenizer.count(s.text) : 0;
  const total = raw.reduce((a, s) => a + s.tokens, 0);

  // Keep the report readable: top N by tokens, everything else aggregated.
  let sections = raw;
  let omitted = 0;
  if (raw.length > keep) {
    const sorted = [...raw].sort((a, b) => b.tokens - a.tokens);
    const keepSet = new Set(sorted.slice(0, keep));
    sections = raw.filter((s) => keepSet.has(s));
    omitted = raw.length - sections.length;
    const restTokens = raw.filter((s) => !keepSet.has(s)).reduce((a, s) => a + s.tokens, 0);
    const restChars = raw.filter((s) => !keepSet.has(s)).reduce((a, s) => a + s.chars, 0);
    sections.push({
      kind: "rest",
      title: `（其余 ${omitted} 段，已折叠）`,
      startLine: null,
      endLine: null,
      chars: restChars,
      tokens: restTokens,
      text: "",
    });
  }

  for (const s of sections) s.share = total ? s.tokens / total : 0;
  return {
    strategy: headingIdx.length >= 2 ? "headings" : "paragraphs",
    total,
    totalChars: text.length,
    sections: sections.map((s, i) => ({
      index: i + 1,
      kind: s.kind,
      title: s.title,
      start_line: s.startLine == null ? null : s.startLine + 1,
      end_line: s.endLine == null ? null : s.endLine + 1,
      chars: s.chars,
      tokens: s.tokens,
      share: s.share,
      has_table: Boolean(s.hasTable),
      // Content fingerprint so the planner can drop repeated sections without the text.
      hash: s.text ? createHash("sha1").update(s.text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 16) : null,
      text: s.text,
    })),
    omitted,
  };
}

function windowSplit(blockLines, window, baseLine = 0) {
  const out = [];
  let chunk = [];
  let chars = 0;
  let start = 0;
  const push = (endLine) => {
    if (!chunk.length) return;
    const text = chunk.join("\n");
    if (text.trim()) {
      out.push({
        kind: "paragraph",
        title: `第 ${baseLine + start + 1}–${baseLine + endLine + 1} 行`,
        startLine: baseLine + start,
        endLine: baseLine + endLine,
        chars: text.length,
        hasTable: chunk.filter((l) => (l.match(/\|/g) || []).length >= 2).length >= 2,
        text,
      });
    }
    chunk = [];
    chars = 0;
  };
  for (let i = 0; i < blockLines.length; i++) {
    chunk.push(blockLines[i]);
    chars += blockLines[i].length + 1;
    if (chars >= window) {
      push(i);
      start = i + 1;
    }
  }
  push(blockLines.length - 1);
  return out;
}

function makeSection(kind, title, startLine, endLine, lines, isHeading) {
  const slice = lines.slice(startLine, endLine + 1);
  const hasFence = slice.some((l) => FENCE_RE.test(l));
  const codeLines = countCodeLines(slice);
  const realKind = isHeading ? (codeLines / Math.max(slice.length, 1) > 0.5 ? "code" : "heading") : kind;
  const pipeLines = slice.filter((l) => (l.match(/\|/g) || []).length >= 2).length;
  return {
    kind: hasFence && realKind === "heading" ? "heading+code" : realKind,
    title,
    startLine,
    endLine,
    chars: slice.join("\n").length,
    hasTable: pipeLines >= 2,
    text: slice.join("\n"),
  };
}

function countCodeLines(lines) {
  let inFence = false;
  let n = 0;
  for (const l of lines) {
    if (FENCE_RE.test(l)) {
      inFence = !inFence;
      n++;
      continue;
    }
    if (inFence) n++;
  }
  return n;
}

export function suggestSlice(sections, budgetTokens) {
  const sorted = [...sections].filter((s) => s.kind !== "rest").sort((a, b) => b.tokens - a.tokens);
  let acc = 0;
  const picked = [];
  for (const s of sorted) {
    if (acc + s.tokens > budgetTokens) break;
    acc += s.tokens;
    picked.push(s);
  }
  return { picked, tokens: acc };
}

export function humanBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

export function basename(p) {
  return path.basename(p);
}

const TEXT_EXT = new Set([
  ".md", ".markdown", ".mdx", ".txt", ".text", ".log", ".json", ".jsonl", ".ndjson", ".csv", ".tsv",
  ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".xml", ".html", ".htm", ".css", ".scss", ".less",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".vue", ".svelte", ".py", ".java", ".kt", ".kts", ".scala",
  ".c", ".h", ".cc", ".cpp", ".hpp", ".cs", ".go", ".rs", ".rb", ".php", ".swift", ".m", ".mm",
  ".sh", ".bash", ".zsh", ".ps1", ".bat", ".cmd", ".sql", ".tex", ".rst", ".adoc", ".srt", ".vtt", ".props", ".gradle", ".luau",
]);

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".hg", ".svn", "dist", "build", "out", "coverage", ".next", ".nuxt", ".svelte-kit",
  "__pycache__", ".venv", "venv", "env", ".idea", ".vscode", "vendor", "target", "bin", "obj", ".cache", ".turbo",
]);

/** Collect text-looking files under a directory, skipping build/vendor noise. */
export function walkTextFiles(root, { maxFiles = 3000, maxBytes = 32 * 1024 * 1024, ignore = [] } = {}) {
  const out = [];
  const stack = [root];
  let visited = 0;
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        stack.push(full);
        continue;
      }
      if (!e.isFile()) continue;
      visited++;
      if (!TEXT_EXT.has(path.extname(e.name).toLowerCase())) continue;
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (ignore.some((pat) => rel.includes(pat))) continue;
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (st.size === 0 || st.size > maxBytes) continue;
      out.push({ path: full, size: st.size });
    }
  }
  return { files: out, visited };
}

export function analyzeDirectory(root, tokenizer, { maxFiles = 3000, maxBytes = 32 * 1024 * 1024, ignore = [] } = {}) {
  const { files: found } = walkTextFiles(root, { maxFiles, maxBytes, ignore });
  const files = [];
  let skipped = 0;
  let unknownExt = 0;
  for (const entry of found) {
    try {
      const d = readTextFile(entry.path, { maxBytes });
      if (d.binary) {
        skipped++;
        continue;
      }
      const tokens = tokenizer.count(d.text);
      files.push({
        path: entry.path,
        rel: path.relative(root, entry.path) || path.basename(entry.path),
        tokens,
        chars: d.text.length,
        bytes: d.bytes,
        encoding: d.encoding,
        size_human: humanBytes(d.bytes),
      });
    } catch {
      skipped++;
      unknownExt++;
    }
  }
  files.sort((a, b) => b.tokens - a.tokens);
  const totalTokens = files.reduce((a, f) => a + f.tokens, 0);
  const totalChars = files.reduce((a, f) => a + f.chars, 0);
  const totalBytes = files.reduce((a, f) => a + f.bytes, 0);
  for (const f of files) f.share = totalTokens ? f.tokens / totalTokens : 0;
  return {
    files,
    skipped,
    totalTokens,
    totalChars,
    totalBytes,
    file_count: files.length,
  };
}
