// Terminal + single-file HTML rendering. No dependencies, no ANSI library.

const WIDE = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x20000, 0x3fffd],
];

function charWidth(cp) {
  for (const [lo, hi] of WIDE) if (cp >= lo && cp <= hi) return 2;
  return 1;
}

export function displayWidth(str) {
  let w = 0;
  for (const ch of str) w += charWidth(ch.codePointAt(0));
  return w;
}

export function padEnd(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? str + " ".repeat(gap) : str;
}

export function padStart(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? " ".repeat(gap) + str : str;
}

export function table(headers, rows, aligns = []) {
  const widths = headers.map((h) => displayWidth(h));
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, displayWidth(String(cell)));
    });
  }
  const fmt = (cell, i) => {
    const s = String(cell);
    return aligns[i] === "right" ? padStart(s, widths[i]) : padEnd(s, widths[i]);
  };
  const head = headers.map((h, i) => (aligns[i] === "right" ? padStart(h, widths[i]) : padEnd(h, widths[i]))).join("  ");
  const sep = widths.map((w) => "-".repeat(w)).join("  ");
  const body = rows.map((r) => r.map((c, i) => fmt(c, i)).join("  "));
  return [head, sep, ...body].join("\n");
}

import { formatMoney } from "./pricing.js";

export const num = (n) => (Number.isFinite(n) ? n.toLocaleString("en-US") : String(n));
export const pct = (x) => `${(x * 100).toFixed(1)}%`;

const money = (v, c = "CNY") => formatMoney(v, c);

export function renderHeadline(payload) {
  const { file, totals, cost, verdict } = payload;
  const lines = [];
  const push = (k, v) => lines.push(`${padEnd(k, 6)}: ${v}`);
  push("文件", file.path);
  push("大小", `${file.size_human} · ${num(totals.chars)} 字符 · ${file.encoding} · ${num(totals.lines)} 行`);
  push("token", `${num(totals.tokens)}  （本地 BPE 实测，tok/char ${totals.tok_per_char.toFixed(2)}）`);
  push("模型", `${cost.label} · ${cost.window === "peak" ? "高峰时段" : "空闲时段"}`);
  push(
    "成本",
    `首次读取 ${money(cost.costs.read_cache_miss, cost.currency)} + 携带 ${cost.turns} 轮 ${money(cost.costs.resident_context, cost.currency)} = 约 ${money(cost.costs.realistic_total, cost.currency)}`,
  );
  const badge = verdict.level === "block" ? "[BLOCK]" : verdict.level === "warn" ? "[WARN] " : "[ALLOW]";
  push("裁定", `${badge} ${verdict.reasons.join("；") || "未触发任何阈值"}`);
  if (payload.warnings.length) for (const w of payload.warnings) lines.push(`${padEnd(" ", 6)}! ${w}`);
  return lines.join("\n");
}

export function renderSections(payload, { max = 18 } = {}) {
  const sections = payload.sections.slice(0, max);
  const rows = sections.map((s) => {
    const range = s.start_line == null ? "-" : `${s.start_line}–${s.end_line}`;
    return [String(s.index), pct(s.share), num(s.tokens), num(s.chars), range, s.title];
  });
  const text = table(["#", "占比", "token", "字数", "行号", "标题/位置"], rows, ["right", "right", "right", "right", "right"]);
  const hidden = payload.sections.length - sections.length;
  return hidden > 0 ? `${text}\n  … 还有 ${hidden} 段未显示（--top 调整）` : text;
}

export function renderCostTable(cost) {
  const rows = [
    ["首次读取（缓存未命中）", num(cost.tokens), money(cost.unit.miss, cost.currency), money(cost.costs.read_cache_miss, cost.currency)],
    ["首次读取（缓存已命中）", num(cost.tokens), money(cost.unit.hit, cost.currency), money(cost.costs.read_cache_hit, cost.currency)],
    [`常驻上下文（${cost.turns} 轮 × 命中价）`, num(cost.tokens * cost.turns), money(cost.unit.hit, cost.currency), money(cost.costs.resident_context, cost.currency)],
    ["以上合计（现实场景）", "", "", money(cost.costs.realistic_total, cost.currency)],
    ["最坏情况（高峰 + 全程未命中）", "", "", money(cost.costs.worst_case, cost.currency)],
  ];
  return table(["项目", "tokens", "单价/百万", "费用"], rows, ["left", "right", "right", "right"]);
}

export function renderSliceHint(payload, budget = 8000) {
  const total = payload.totals.tokens;
  const target = Math.min(budget, total * 0.4);
  const cands = payload.sections.filter((s) => s.kind !== "rest").sort((a, b) => b.tokens - a.tokens);
  let acc = 0;
  const picked = [];
  for (const s of cands) {
    if (acc + s.tokens > target) break;
    acc += s.tokens;
    picked.push(s.index);
  }
  if (!picked.length || picked.length === cands.length) return "";
  return `提示: 只读 token 最多的 ${picked.length} 段（第 ${picked.slice(0, 8).join("、")}${picked.length > 8 ? "…" : ""} 段）约 ${num(acc)} token，占全文 ${pct(acc / total)}，可省 ${num(total - acc)} token`;
}

export function renderPlan(payload, plan, costs) {
  const lines = [];
  lines.push(`读取计划 · ${payload.file.name}`);
  lines.push(`文件  : ${payload.file.path} · ${payload.file.size_human} · ${num(payload.totals.tokens)} token`);
  lines.push(`预算  : ${plan.unlimited ? "不限（读全部非重复内容）" : `${num(plan.budget)} token`}（${plan.mode} 模式）`);
  lines.push(
    `选中  : ${plan.picked.length} 段 · ${num(plan.picked_tokens)} token（覆盖 ${pct(plan.coverage)}）`,
  );
  lines.push(
    `省下  : ${num(plan.saved_tokens)} token（${pct(plan.saved_ratio)}）` +
      (costs
        ? ` · 首次读取 ${money(costs.full)} → ${money(costs.picked)}，省 ${money(costs.saved)}`
        : ""),
  );
  if (payload.duplicates && payload.duplicates.duplicateGroups) {
    const d = payload.duplicates;
    lines.push(`重复  : ${d.duplicateGroups} 组 / ${num(d.duplicateParagraphs)} 段，冗余 ${num(d.redundantTokens)} token（${pct(d.redundantRatio)}），已排除`);
  }
  if (plan.ranges.length) {
    const shown = plan.ranges.slice(0, 8).map(([a, b]) => `${a}–${b}`).join("、");
    const more = plan.ranges.length > 8 ? ` …（共 ${plan.ranges.length} 个区间）` : "";
    lines.push(`范围  : ${shown}${more}`);
  }
  if (plan.picked.length) {
    lines.push("");
    const maxRows = 15;
    const rows = plan.picked.slice(0, maxRows).map((s, i) => [
      String(i + 1),
      `${s.start_line}–${s.end_line}`,
      num(s.tokens),
      s.reasons.join("/") || "-",
      s.title.length > 42 ? `${s.title.slice(0, 41)}…` : s.title,
    ]);
    lines.push(table(["#", "行号", "token", "理由", "标题"], rows, ["right", "right", "right", "left", "left"]));
    if (plan.picked.length > maxRows) {
      lines.push(`  … 还有 ${plan.picked.length - maxRows} 段未列出（用 --json 拿完整计划）`);
    }
  }
  return lines.join("\n");
}

export function renderReadHeader(file, plan) {
  return `[token-gate] ${file.name} · ${plan.picked.length} 段 / ${plan.ranges.length} 个区间 · ${num(plan.picked_tokens)}/${num(plan.source_tokens)} token（${pct(plan.coverage)}）`;
}

export function renderReadFooter(plan) {
  if (!plan.skipped_sections) return "";
  const dup = plan.excluded_duplicate_sections ? `，其中 ${plan.excluded_duplicate_sections} 段为重复内容` : "";
  return `[token-gate] 已省略 ${plan.skipped_sections} 段（${num(plan.skipped_tokens)} token）${dup}；用 tokengate plan 可看完整分段`;
}

export function renderDirectory(payload, { top = 25 } = {}) {
  const head = [
    `目录  : ${payload.root}`,
    `扫描  : ${num(payload.file_count)} 个文本文件${payload.skipped ? `（跳过 ${num(payload.skipped)} 个非文本/超限）` : ""}`,
    `合计  : ${num(payload.totals.tokens)} token · ${num(payload.totals.chars)} 字符 · ${payload.totals.size_human}`,
    `成本  : 全量读入一次 ${money(payload.cost.costs.read_cache_miss, payload.cost.currency)} · ${payload.cost.turns} 轮合计 ${money(payload.cost.costs.realistic_total, payload.cost.currency)}`,
    `裁定  : [${payload.verdict.level.toUpperCase()}] ${payload.verdict.reasons.join("；") || "未触发任何阈值"}`,
  ];
  const rows = payload.files.slice(0, top).map((f, i) => [String(i + 1), pct(f.share), num(f.tokens), num(f.chars), f.size_human, f.rel]);
  const text = table(["#", "占比", "token", "字符", "大小", "文件"], rows, ["right", "right", "right", "right", "right", "left"]);
  const hidden = payload.files.length - Math.min(top, payload.files.length);
  return [head.join("\n"), "", `最贵的文件（共 ${payload.files.length} 个）`, text, hidden > 0 ? `  … 还有 ${hidden} 个文件未显示（--top 调整）` : ""]
    .filter(Boolean)
    .join("\n");
}

export function renderText(payload, { top = 18 } = {}) {
  const parts = [renderHeadline(payload), ""];
  parts.push(`分段（策略：${payload.totals.strategy === "headings" ? "Markdown 标题" : "段落/窗口"}，共 ${payload.totals.sections} 段）`);
  parts.push(renderSections(payload, { max: top }));
  const hint = renderSliceHint(payload);
  if (hint) parts.push(hint);
  parts.push("");
  parts.push(renderCostTable(payload.cost));
  return parts.join("\n");
}

export function renderHTML(payload) {
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const badgeColor = { block: "#e5484d", warn: "#f2a900", allow: "#30a46c" }[payload.verdict.level];
  const rows = payload.sections
    .map(
      (s) => `<tr>
        <td class="num">${s.index}</td>
        <td>${pct(s.share)}<div class="bar"><i style="width:${Math.min(100, s.share * 100).toFixed(1)}%"></i></div></td>
        <td class="num">${num(s.tokens)}</td>
        <td class="num">${num(s.chars)}</td>
        <td class="num">${s.start_line == null ? "-" : `${s.start_line}–${s.end_line}`}</td>
        <td>${esc(s.title)}</td>
      </tr>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>token-gate · ${esc(payload.file.name)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.6 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; max-width: 980px; margin: 32px auto; padding: 0 20px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #888; font-size: 12px; margin-bottom: 20px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin: 18px 0; }
  .card { border: 1px solid #8884; border-radius: 10px; padding: 12px 14px; }
  .card .k { font-size: 12px; color: #888; }
  .card .v { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .badge { display: inline-block; padding: 2px 10px; border-radius: 999px; color: #fff; background: ${badgeColor}; font-size: 12px; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #8883; }
  th { font-size: 12px; color: #888; font-weight: 600; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  .bar { height: 4px; background: #8883; border-radius: 2px; margin-top: 4px; overflow: hidden; }
  .bar i { display: block; height: 100%; background: #4a7cf7; }
  .warn { color: #f2a900; }
  code { background: #8882; padding: 1px 5px; border-radius: 4px; }
</style></head>
<body>
  <h1>${esc(payload.file.name)} <span class="badge">${payload.verdict.level.toUpperCase()}</span></h1>
  <div class="sub">${esc(payload.file.path)} · ${payload.file.size_human} · ${esc(payload.file.encoding)} · 生成于 ${esc(payload.generated_at)}</div>
  <div class="cards">
    <div class="card"><div class="k">token 数</div><div class="v">${num(payload.totals.tokens)}</div></div>
    <div class="card"><div class="k">字符数</div><div class="v">${num(payload.totals.chars)}</div></div>
    <div class="card"><div class="k">首次读取</div><div class="v">${money(payload.cost.costs.read_cache_miss)}</div></div>
    <div class="card"><div class="k">携带 ${payload.cost.turns} 轮合计</div><div class="v">${money(payload.cost.costs.realistic_total)}</div></div>
  </div>
  <p>${payload.verdict.reasons.map((r) => `<span class="warn">• ${esc(r)}</span>`).join("<br>") || "未触发任何阈值"}</p>
  <table>
    <thead><tr><th class="num">#</th><th>占比</th><th class="num">token</th><th class="num">字数</th><th class="num">行号</th><th>标题 / 位置</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <p class="sub">tokenizer: DeepSeek 官方 tokenizer.json（byte-level BPE，vocab ${num(payload.tokenizer.vocab)}）· 价格更新于 ${esc(payload.cost.price_updated_at ?? "?")}</p>
</body></html>`;
}
