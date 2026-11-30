// Reading plan: choose which sections to read within a token budget.
//
// Two modes:
//   value (default) — greedy on "information per token": structure, code, tables and
//                     the opening section score high; repeated paragraphs score zero.
//   head            — document order, first sections that fit. Predictable, useful when
//                     the beginning is the part that matters.

import { redundantLines } from "./duplicates.js";

function scoreSection(section, position, total, redundant) {
  const lineCount = Math.max(1, (section.end_line ?? 0) - (section.start_line ?? 0) + 1);
  let hit = 0;
  if (section.start_line != null) {
    for (let line = section.start_line; line <= section.end_line; line++) {
      if (redundant.has(line)) hit++;
    }
  }
  const isRedundant = hit / lineCount > 0.6;

  const reasons = [];
  // Base value: every section carries some content, so never let a prose section
  // score zero — otherwise "value" mode degenerates into picking the smallest ones.
  let score = 1;
  if (String(section.kind).includes("heading")) {
    score += 2;
    reasons.push("结构");
  }
  if (String(section.kind).includes("code")) {
    score += 1;
    reasons.push("代码");
  }
  if (section.has_table) {
    score += 2;
    reasons.push("表格");
  }
  if (position === 0 || section.kind === "preamble") {
    score += 2;
    reasons.push("开头");
  } else if (total > 0 && position / total <= 0.2) {
    score += 1;
    reasons.push("前20%");
  }
  if (isRedundant) {
    score -= 10;
    reasons.push("重复");
  }
  if (!reasons.length) reasons.push("正文");
  return { score, reasons, isRedundant };
}

function mergeRanges(picked) {
  const ranges = [];
  for (const section of picked) {
    const last = ranges[ranges.length - 1];
    if (last && section.start_line <= last[1] + 1) {
      last[1] = Math.max(last[1], section.end_line);
    } else {
      ranges.push([section.start_line, section.end_line]);
    }
  }
  return ranges;
}

export function planRead({ sections, totalTokens, budget, mode = "value", duplicates = null, maxPicked = 40 }) {
  const redundant = redundantLines(duplicates);
  const usable = sections.filter((section) => section.start_line != null && section.kind !== "rest");

  // Section-level repeats add nothing: keep the first occurrence, skip the rest.
  const seen = new Set();
  const deduped = [];
  for (const section of usable) {
    if (section.hash) {
      if (seen.has(section.hash)) continue;
      seen.add(section.hash);
    }
    deduped.push(section);
  }

  const scored = deduped.map((section, position) => ({ ...section, ...scoreSection(section, position, deduped.length, redundant) }));

  const limit = Math.max(0, Number(budget) || 0);
  const unlimited = limit <= 0;
  let picked = [];

  if (unlimited || limit >= totalTokens) {
    picked = scored.filter((section) => !section.isRedundant);
    if (!picked.length) picked = scored;
  } else if (mode === "head") {
    let acc = 0;
    for (const section of scored) {
      if (acc + section.tokens > limit && picked.length) break;
      picked.push(section);
      acc += section.tokens;
      if (acc >= limit) break;
    }
  } else {
    const order = [...scored].sort((a, b) => b.score - a.score || b.tokens - a.tokens);
    let acc = 0;
    for (const section of order) {
      if (section.isRedundant) continue;
      if (acc + section.tokens > limit) continue;
      if (picked.length >= Math.max(1, maxPicked)) break;
      picked.push(section);
      acc += section.tokens;
      if (acc >= limit) break;
    }
    if (!picked.length) {
      const fallback = order.find((section) => !section.isRedundant) ?? order[0];
      if (fallback) picked = [fallback];
    }
    picked.sort((a, b) => a.start_line - b.start_line);
  }

  const pickedTokens = picked.reduce((sum, section) => sum + section.tokens, 0);
  const pickedSet = new Set(picked.map((section) => section.index));
  const skipped = scored.filter((section) => !pickedSet.has(section.index));
  const excludedDuplicates = scored.filter((section) => section.isRedundant);
  const redundantTokens = duplicates?.redundantTokens ?? 0;

  return {
    mode,
    budget: limit,
    unlimited,
    source_tokens: totalTokens,
    redundant_tokens: redundantTokens,
    effective_tokens: Math.max(0, totalTokens - redundantTokens),
    picked: picked.map((section) => ({
      index: section.index,
      start_line: section.start_line,
      end_line: section.end_line,
      title: section.title,
      kind: section.kind,
      tokens: section.tokens,
      reasons: section.reasons,
    })),
    ranges: mergeRanges(picked),
    picked_tokens: pickedTokens,
    coverage: totalTokens ? pickedTokens / totalTokens : 0,
    saved_tokens: Math.max(0, totalTokens - pickedTokens),
    saved_ratio: totalTokens ? Math.max(0, totalTokens - pickedTokens) / totalTokens : 0,
    skipped_sections: skipped.length,
    skipped_tokens: skipped.reduce((sum, section) => sum + section.tokens, 0),
    excluded_duplicate_sections: excludedDuplicates.length,
  };
}
