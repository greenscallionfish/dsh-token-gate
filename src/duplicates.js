// Redundancy detection: identical (after normalization) paragraphs that burn tokens
// without adding information. Deliberately conservative — anything that would merge
// genuinely different text is a false positive that makes the tool lie, so we only
// compare whole paragraphs normalized for whitespace, list markers and case.

import { createHash } from "node:crypto";

function normalize(lines) {
  return lines
    .map((line) => line.normalize("NFKC"))
    .map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+)/, ""))
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** Split text into blank-line separated paragraphs with 1-based line ranges. */
export function paragraphs(text) {
  const lines = text.split(/\r\n|\n|\r/);
  const out = [];
  let buffer = [];
  let start = 0;

  const flush = (endLine) => {
    if (!buffer.length) return;
    const raw = buffer.join("\n");
    const norm = normalize(buffer);
    if (norm) out.push({ start: start + 1, end: endLine + 1, raw, norm });
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    if (!buffer.length) start = i;
    if (lines[i].trim() === "") flush(i - 1);
    else buffer.push(lines[i]);
  }
  flush(lines.length - 1);
  return out;
}

/**
 * @returns {{groups: Array, duplicateParagraphs: number, redundantTokens: number,
 *            redundantRatio: number, paragraphCount: number}}
 */
export function findDuplicates(text, tokenizer, { minChars = 30, minCount = 2, totalTokens = null } = {}) {
  const paras = paragraphs(text);
  const buckets = new Map();

  for (const para of paras) {
    if (para.norm.length < minChars) continue; // short lines repeat legitimately (headers, numbered items)
    const hash = createHash("sha1").update(para.norm).digest("hex");
    const record = buckets.get(hash) ?? { hash, count: 0, chars: 0, ranges: [], raw: para.raw };
    record.count++;
    record.chars += para.raw.length;
    record.ranges.push({ start: para.start, end: para.end });
    buckets.set(hash, record);
  }

  const groups = [...buckets.values()]
    .filter((record) => record.count >= minCount)
    .map((record) => {
      const tokens = tokenizer.count(record.raw);
      return {
        count: record.count,
        tokens,
        redundantTokens: tokens * (record.count - 1),
        chars: record.chars,
        ranges: record.ranges,
        preview: record.raw.replace(/\s+/g, " ").slice(0, 90),
      };
    })
    .sort((a, b) => b.redundantTokens - a.redundantTokens);

  const redundantTokens = groups.reduce((sum, group) => sum + group.redundantTokens, 0);
  const total = totalTokens ?? tokenizer.count(text);
  const duplicateParagraphs = groups.reduce((sum, group) => sum + (group.count - 1), 0);

  return {
    paragraphCount: paras.length,
    duplicateGroups: groups.length,
    duplicateParagraphs,
    redundantTokens,
    redundantRatio: total ? redundantTokens / total : 0,
    // Display cap, but keep the full list: the planner must exclude *every* duplicate,
    // not just the ten we happen to print.
    groups: groups.slice(0, 10),
    allGroups: groups,
  };
}

/** Line numbers that are redundant repeats (every occurrence after the first). */
export function redundantLines(duplicates) {
  const lines = new Set();
  for (const group of duplicates?.allGroups ?? duplicates?.groups ?? []) {
    for (const range of group.ranges.slice(1)) {
      for (let line = range.start; line <= range.end; line++) lines.add(line);
    }
  }
  return lines;
}
