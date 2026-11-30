#!/usr/bin/env node
// token-gate CLI: count / meter / guard / stats / price / calibrate / selftest
// Exit codes: 0 = allow, 1 = warn, 2 = block, 3 = error.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPrices, defaultModel, quote, isPeak, beijingClock, formatMoney } from "./pricing.js";
import { readTextFile, decodeBuffer, buildSections, humanBytes, analyzeDirectory } from "./meter.js";
import { renderText, renderHTML, renderDirectory, renderPlan, renderReadHeader, renderReadFooter, table, num, pct } from "./report.js";
import { planRead } from "./planner.js";
import { appendLedger, readLedger, summarize, todayBeijing, ledgerPath } from "./ledger.js";
import { VERSION, decide, analyzeText, sourceFromPath, analyzeDirectoryPayload, loadLimits, prepareTokenizer, tokenizerStatus, getTokenizer, measureFile, PRICES_FILE } from "./api.js";
import { userPaths } from "./paths.js";
import { downloadTokenizer } from "./tokenizer-source.js";

const LIMITS_URL = new URL("../data/limits.json", import.meta.url);

const HELP = `token-gate ${VERSION} — 读之前先知道要花多少钱

用法:
  tokengate count   <文件|->            只算 token（适合脚本/管道）
  tokengate meter   <文件...>           完整报告：分段 + 成本 + 裁定
  tokengate plan    <文件>              读之前规划：预算内该读哪几段（含行号）
  tokengate read    <文件>              受控读取：只输出预算内的片段（带行号）
  tokengate guard   <文件|->            闸门：超阈值非 0 退出，可接进 agent 流程
  tokengate stats                       账本汇总（今天/某段时间/某文件）
  tokengate price                       当前价格表与峰谷状态
  tokengate info                        tokenizer 与配置自检信息
  tokengate tokenizer                   查看 tokenizer 状态（--force 重新下载并校验）
  tokengate check-update                检查官方词表与价格表是否已更新
  tokengate limits                      查看/修改阈值（--warn 8000 --block 200000）
  tokengate calibrate                   用 DeepSeek API 校准本地计数（需 key；--extended 加对抗样本）
  tokengate selftest                    内置金标准自检

常用选项:
  --json                输出机器可读 JSON（schema:1）
  --out <file>          JSON 写到文件（UTF-8），避免 PowerShell 重定向成 UTF-16
  --quiet               配合 --out 时不打印提示
  --model <name>        价格模型，默认 deepseek-flash
  --turns <n>           假设这份内容会留在上下文里多少轮，默认 20
  --date <ISO>          以某个时刻的价格窗口来算（默认现在）
  --profile <name>      阈值档位：chat | agent | batch | default
  --warn <n>            覆盖预警线（token）
  --block <n>           覆盖硬阈值（token）
  --budget <cny>        今日预算上限，超出直接拦
  --top <n>             文本报告里最多显示多少段，默认 18
  --budget <n>          读取计划/受控读取的 token 预算，默认取预警线（8000）
  --mode <head|value>   规划模式：head 从开头顺读；value 按信息密度挑（默认）
  --html <file>         额外写出一份单文件 HTML 报告
  --max-file-mb <n>     目录模式下超过 n MB 的文件跳过，默认 32
  --ignore <a,b>        目录模式下按路径子串忽略，例如 node_modules,data
  --force               已判定 block 时仍然放行（会记录 forced:true）
  --ledger <file>       自定义账本路径
  --tokenizer <file>    指定本地 tokenizer.json（离线/自备词表时用）

退出码: 0 放行 / 1 预警 / 2 拦截 / 3 出错
`;

function parseArgs(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a === "-") {
      positionals.push(a);
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function die(msg, code = 3) {
  console.error(`tokengate: ${msg}`);
  process.exit(code);
}

const showPath = (p) => (typeof p === "string" ? p : fileURLToPath(p));

let ledgerWarningShown = false;

/** A read-only or sandboxed data directory must never fail a measurement. */
function safeLedger(entry, file) {
  try {
    appendLedger(entry, file);
  } catch (error) {
    if (!ledgerWarningShown) {
      ledgerWarningShown = true;
      console.error(
        `tokengate: 账本写入失败（${error.code ?? error.message}），本次继续但不记账；可用 --ledger 指定可写路径，或设置 TOKENGATE_HOME`,
      );
    }
  }
}

/** Emit machine-readable output: to --out (UTF-8, no BOM) when given, else stdout. */
function emitJSON(value, flags) {
  const text = JSON.stringify(value, null, 2) + "\n";
  if (flags && flags.out) {
    const target = path.resolve(String(flags.out));
    fs.writeFileSync(target, text, "utf8");
    if (!flags.quiet) console.log(`JSON: ${target}`);
    return;
  }
  process.stdout.write(text);
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
  });
}

function limitsFrom(flags) {
  return loadLimits(flags.limits ? path.resolve(String(flags.limits)) : undefined);
}

function ledgerEvent(kind, payload, extra = {}) {
  return {
    kind,
    path: payload.file?.path ?? payload.root ?? "(stdin)",
    tokens: payload.totals.tokens,
    chars: payload.totals.chars,
    model: payload.cost.model,
    window: payload.cost.window,
    cost: payload.cost.costs.realistic_total,
    verdict: payload.verdict.level,
    ...extra,
  };
}

async function cmdCount({ positionals, flags }) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const limits = limitsFrom(flags);
  const model = String(flags.model ?? defaultModel(prices));
  const turns = Number(flags.turns ?? 20);
  const date = flags.date ? new Date(String(flags.date)) : new Date();
  const tk = getTokenizer();
  const target = positionals[0];
  if (!target) die("count 需要一个文件路径或 - 表示 stdin");

  let meta = null;
  let tokens;
  let chars;
  let mode = "exact";
  let cost;
  if (target === "-") {
    const text = await readStdin();
    tokens = getTokenizer().count(text);
    chars = text.length;
    meta = { path: "(stdin)", name: "(stdin)", bytes: Buffer.byteLength(text), encoding: "utf-8", warnings: [] };
    cost = quote(prices, { model, tokens, turns, date });
  } else {
    // Never load the file: streams exactly, or samples above 8MB. Works at any size.
    const measured = await measureFile(target, {
      mode: String(flags.mode ?? "auto"),
      model,
      turns,
      date,
    });
    if (measured.kind === "binary") die(`${target} 看起来是二进制文件，token-gate 只处理纯文本`);
    tokens = measured.tokens;
    chars = measured.chars ?? 0;
    mode = measured.mode;
    cost = measured.cost;
    meta = { path: measured.path, name: measured.name, bytes: measured.bytes, encoding: "utf-8", warnings: [] };
  }

  const verdict = decide({ tokens, limits, profile: flags.profile, warnOverride: flags.warn, blockOverride: flags.block, context: cost.context });

  if (flags.json) {
    emitJSON(
      {
        schema: 1,
        tool: "token-gate",
        version: VERSION,
        file: { path: meta.path, name: meta.name, size_bytes: meta.bytes, encoding: meta.encoding },
        tokens,
        chars,
        mode,
        tok_per_char: chars ? tokens / chars : 0,
        cost,
        verdict,
        warnings: meta.warnings,
      },
      flags,
    );
  } else {
    console.log(`${num(tokens)} tokens · ${num(chars)} 字符 · ${mode === "exact" ? "精确" : "采样估算 ±1%"} · ${meta.name}`);
    console.log(
      `首次读取 ${formatMoney(cost.costs.read_cache_miss)} · 携带 ${turns} 轮合计 ${formatMoney(cost.costs.realistic_total)} (${cost.label}, ${cost.window === "peak" ? "高峰" : "空闲"})`,
    );
  }

  safeLedger(ledgerEvent("count", { file: { path: meta.path }, totals: { tokens, chars }, cost, verdict }), flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath());
  return verdict.level === "block" ? 2 : verdict.level === "warn" ? 1 : 0;
}

async function cmdMeter({ positionals, flags }) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const limits = limitsFrom(flags);
  const model = String(flags.model ?? defaultModel(prices));
  const turns = Number(flags.turns ?? 20);
  const date = flags.date ? new Date(String(flags.date)) : new Date();
  const tk = getTokenizer();
  const sectionOpts = { window: Number(flags.window ?? 3000), keep: Number(flags.keep ?? 24) };

  if (!positionals.length) die("meter 需要至少一个文件路径");
  const targets = positionals;

  // Budget accounting needs today's spend before judging.
  const ledgerFile = flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath();
  const spentToday = summarize(readLedger(ledgerFile), { since: todayBeijing() }).cost;

  const payloads = [];
  for (const target of targets) {
    let text;
    let meta;
    const isDir = target !== "-" && fs.statSync(target).isDirectory();
    if (isDir) {
      payloads.push(
        analyzeDirectoryPayload(target, {
          tk,
          prices,
          limits,
          model,
          turns,
          date,
          profile: flags.profile,
          warn: flags.warn,
          block: flags.block,
          budget: flags.budget,
          spentToday,
          maxFileMb: flags["max-file-mb"],
          ignore: flags.ignore,
        }),
      );
      continue;
    }
    if (target === "-") {
      text = await readStdin();
      meta = { path: "(stdin)", name: "(stdin)", bytes: Buffer.byteLength(text), encoding: "utf-8", warnings: [] };
    } else {
      const src = sourceFromPath(target);
      if (src.meta.binary) {
        console.error(`tokengate: 跳过二进制文件 ${target}`);
        continue;
      }
      text = src.text;
      meta = src.meta;
    }
    payloads.push(
      analyzeText(text, meta, {
        tk,
        prices,
        limits,
        model,
        turns,
        date,
        profile: flags.profile,
        warn: flags.warn,
        block: flags.block,
        budget: flags.budget,
        spentToday,
        sectionOpts,
      }),
    );
  }

  if (!payloads.length) die("没有可分析的纯文本文件");

  if (flags.json) {
    const out = payloads.length === 1 ? payloads[0] : { schema: 1, tool: "token-gate", version: VERSION, generated_at: new Date().toISOString(), files: payloads };
    emitJSON(out, flags);
  } else {
    for (const p of payloads) {
      console.log(p.mode === "directory" ? renderDirectory(p, { top: Number(flags.top ?? 25) }) : renderText(p, { top: Number(flags.top ?? 18) }));
      console.log("");
    }
  }

  if (flags.html) {
    const filePayloads = payloads.filter((p) => p.mode !== "directory");
    if (!filePayloads.length) {
      console.error("tokengate: HTML 报告只支持单文件结果，目录结果请用 --json");
    } else {
      const outFile = path.resolve(String(flags.html));
      const html = filePayloads.length === 1 ? renderHTML(filePayloads[0]) : renderHTML({ ...filePayloads[0], sections: filePayloads.flatMap((p) => p.sections) });
      fs.writeFileSync(outFile, html, "utf8");
      if (!flags.json) console.log(`HTML 报告: ${outFile}`);
    }
  }

  for (const p of payloads) safeLedger(ledgerEvent("meter", p), ledgerFile);

  const worst = payloads.reduce((a, p) => Math.max(a, p.verdict.level === "block" ? 2 : p.verdict.level === "warn" ? 1 : 0), 0);
  return worst;
}

async function cmdGuard({ positionals, flags }) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const limits = limitsFrom(flags);
  const model = String(flags.model ?? defaultModel(prices));
  const turns = Number(flags.turns ?? 20);
  const date = flags.date ? new Date(String(flags.date)) : new Date();
  const tk = getTokenizer();
  const target = positionals[0];
  if (!target) die("guard 需要一个文件路径或 - 表示 stdin");
  if (target !== "-" && fs.statSync(target).isDirectory()) die("guard 只接受单个文件；要看整个目录请用 meter");

  const ledgerFile = flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath();
  const spentToday = summarize(readLedger(ledgerFile), { since: todayBeijing() }).cost;

  let text;
  let meta;
  if (target === "-") {
    text = await readStdin();
    meta = { path: "(stdin)", name: "(stdin)", bytes: Buffer.byteLength(text), encoding: "utf-8", warnings: [] };
  } else {
    const stat = fs.statSync(target);
    // Streaming path for big files: measuring must never load the whole document.
    if (stat.size > 32 * 1024 * 1024) {
      const measured = await measureFile(target, { mode: String(flags.mode ?? "auto"), model, turns, date });
      if (measured.kind === "binary") {
        console.error(`tokengate: BLOCK 二进制文件，不读：${target}`);
        safeLedger({ kind: "guard", path: path.resolve(target), tokens: 0, chars: 0, model, verdict: "block", reason: "binary" }, ledgerFile);
        return 2;
      }
      const verdict = decide({
        tokens: measured.tokens,
        limits,
        profile: flags.profile,
        warnOverride: flags.warn,
        blockOverride: flags.block,
        context: measured.cost?.context,
        spentToday,
        budget: flags.budget,
        cost: measured.cost?.costs?.realistic_total,
      });
      const level = flags.force && verdict.level === "block" ? "warn" : verdict.level;
      if (flags.json) {
        emitJSON({ schema: 1, tool: "token-gate", version: VERSION, mode: measured.mode, ...measured, verdict: { ...verdict, level } }, flags);
      } else {
        const badge = level === "block" ? "BLOCK" : level === "warn" ? "WARN" : "ALLOW";
        console.log(
          `[${badge}] ${measured.path} · ${num(measured.tokens)} tokens（${measured.mode === "exact" ? "精确" : "采样 ±1%"}）· 首次 ${formatMoney(measured.cost.costs.read_cache_miss)}`,
        );
        for (const reason of verdict.reasons) console.log(`  - ${reason}`);
        console.error(`tokengate: 文件超过 32MB，只做整体判定；分段请用 meter（或先用 plan 在小文件上试验）`);
      }
      safeLedger(ledgerEvent("guard", { file: { path: measured.path }, totals: { tokens: measured.tokens, chars: measured.chars ?? 0 }, cost: measured.cost, verdict: { level } }), ledgerFile);
      return level === "block" ? 2 : level === "warn" ? 1 : 0;
    }
    const src = sourceFromPath(target);
    if (src.meta.binary) {
      console.error(`tokengate: BLOCK 二进制文件，不读：${target}`);
      safeLedger({ kind: "guard", path: path.resolve(target), tokens: 0, chars: 0, model, verdict: "block", reason: "binary" }, ledgerFile);
      return 2;
    }
    text = src.text;
    meta = src.meta;
  }

  const payload = analyzeText(text, meta, {
    tk,
    prices,
    limits,
    model,
    turns,
    date,
    profile: flags.profile,
    warn: flags.warn,
    block: flags.block,
    budget: flags.budget,
    spentToday,
    sectionOpts: { window: Number(flags.window ?? 3000), keep: Number(flags.keep ?? 24) },
  });

  const forced = Boolean(flags.force) && payload.verdict.level === "block";
  if (forced) {
    payload.warnings.push("--force 已覆盖硬拦截，本次放行");
    payload.verdict.level = "warn";
  }

  if (flags.json) {
    emitJSON({ ...payload, forced }, flags);
  } else {
    const badge = payload.verdict.level === "block" ? "BLOCK" : payload.verdict.level === "warn" ? "WARN" : "ALLOW";
    console.log(`[${badge}] ${payload.file.path} · ${num(payload.totals.tokens)} tokens · 首次 ${formatMoney(payload.cost.costs.read_cache_miss)} · ${payload.cost.turns} 轮合计 ${formatMoney(payload.cost.costs.realistic_total)}`);
    for (const r of payload.verdict.reasons) console.log(`  - ${r}`);
    for (const w of payload.warnings) console.log(`  ! ${w}`);
  }

  safeLedger(ledgerEvent("guard", payload, { forced }), ledgerFile);
  return payload.verdict.level === "block" ? 2 : payload.verdict.level === "warn" ? 1 : 0;
}

function planBudget(flags, limits) {
  if (flags.budget != null) return Number(flags.budget);
  const profile = limits.profiles?.[flags.profile] ?? limits.profiles?.[limits.profile ?? "default"];
  return Number(profile?.warn_tokens ?? 8000);
}

/** Shared setup for plan/read: full segmentation, duplicates, budget decision, costs. */
function buildPlan(target, flags) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const limits = limitsFrom(flags);
  const model = String(flags.model ?? defaultModel(prices));
  const turns = Number(flags.turns ?? 20);
  const date = flags.date ? new Date(String(flags.date)) : new Date();

  if (fs.statSync(target).isDirectory()) {
    die(`${target} 是目录；plan/read 只接受单文件，目录请先用 meter 看哪个文件最贵`);
  }

  const src = sourceFromPath(target);
  if (src.meta.binary) die(`${target} 看起来是二进制文件，token-gate 只处理纯文本`);

  const tk = getTokenizer();
  const payload = analyzeText(src.text, src.meta, {
    tk,
    prices,
    limits,
    model,
    turns,
    date,
    profile: flags.profile,
    sectionOpts: { window: Number(flags.window ?? 3000), keep: 100000 },
  });

  const plan = planRead({
    sections: payload.sections,
    totalTokens: payload.totals.tokens,
    budget: planBudget(flags, limits),
    mode: String(flags.mode ?? "value"),
    duplicates: payload.duplicates,
  });

  const full = quote(prices, { model, tokens: payload.totals.tokens, turns, date });
  const picked = quote(prices, { model, tokens: plan.picked_tokens, turns, date });
  const costs = {
    full: full.costs.read_cache_miss,
    picked: picked.costs.read_cache_miss,
    saved: full.costs.read_cache_miss - picked.costs.read_cache_miss,
    full_turns: full.costs.realistic_total,
    picked_turns: picked.costs.realistic_total,
  };

  return { src, payload, plan, costs, picked };
}

async function cmdPlan({ positionals, flags }) {
  const target = positionals[0];
  if (!target) die("plan 需要一个文件路径");
  const { payload, plan, costs, picked } = buildPlan(target, flags);

  const out = {
    schema: 1,
    tool: "token-gate",
    version: VERSION,
    generated_at: new Date().toISOString(),
    file: payload.file,
    totals: payload.totals,
    duplicates: payload.duplicates,
    plan,
    costs,
  };
  if (flags.json) emitJSON(out, flags);
  else console.log(renderPlan(payload, plan, costs));

  const ledgerFile = flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath();
  safeLedger(
    ledgerEvent("plan", payload, {
      tokens: plan.picked_tokens,
      cost: picked.costs.realistic_total,
      saved_tokens: plan.saved_tokens,
    }),
    ledgerFile,
  );
  return 0;
}

async function cmdRead({ positionals, flags }) {
  const target = positionals[0];
  if (!target) die("read 需要一个文件路径");
  const { src, payload, plan, costs, picked } = buildPlan(target, flags);

  const lines = src.text.split(/\r\n|\n|\r/);
  const slices = [];
  for (const [start, end] of plan.ranges) {
    for (let line = start; line <= end; line++) {
      slices.push(`${String(line).padStart(5)}| ${lines[line - 1] ?? ""}`);
    }
  }
  const body = slices.join("\n");

  if (flags.json) {
    emitJSON(
      {
        schema: 1,
        tool: "token-gate",
        version: VERSION,
        generated_at: new Date().toISOString(),
        file: payload.file,
        totals: payload.totals,
        plan,
        costs,
        text: body,
      },
      flags,
    );
  } else {
    console.log(renderReadHeader(payload.file, plan));
    console.log(body);
    const footer = renderReadFooter(plan);
    if (footer) console.log(footer);
  }

  const ledgerFile = flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath();
  safeLedger(
    ledgerEvent("read", payload, {
      tokens: plan.picked_tokens,
      cost: picked.costs.realistic_total,
      saved_tokens: plan.saved_tokens,
    }),
    ledgerFile,
  );
  return 0;
}

async function cmdCheckUpdate({ flags }) {
  const { checkTokenizerUpdate } = await import("./tokenizer-source.js");
  const { priceAgeDays, loadPrices } = await import("./pricing.js");
  const status = tokenizerStatus();
  const update = await checkTokenizerUpdate();
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const age = priceAgeDays(prices);

  const report = {
    schema: 1,
    local: { path: status.path, source: status.source, verified: Boolean(status.ok) },
    upstream: update,
    prices: { updated_at: prices.updated_at ?? null, age_days: age, stale: age != null && age > 30 },
  };

  if (flags.json) {
    emitJSON(report, flags);
    return 0;
  }

  console.log(`本地词表 : ${status.path ?? "(未就绪)"} · 来源 ${status.source ?? "-"} · 校验 ${status.ok ? "通过" : "失败"}`);
  if (update.ok) {
    console.log(
      `上游归档 : ${update.remote_archive_bytes.toLocaleString()} 字节${update.last_modified ? ` · ${update.last_modified}` : ""}`,
    );
    console.log(
      update.changed
        ? `状态     : ⚠ 官方词表已变化（本地基线 ${update.local_archive_bytes.toLocaleString()} 字节）—— 需要升级本插件，或自行核对后用 --tokenizer 指向新文件`
        : `状态     : 与官方一致（基线 ${update.local_archive_bytes.toLocaleString()} 字节）`,
    );
  } else {
    console.log(`上游归档 : 检查失败（${update.error}）—— 离线或 CDN 不可达时属正常`);
  }
  console.log(
    `价格表   : ${prices.updated_at ?? "?"}${age != null ? `（${age} 天前）` : ""}${report.prices.stale ? " · ⚠ 已过期" : ""}`,
  );
  return update.ok && !update.changed ? 0 : update.ok ? 1 : 2;
}

async function cmdLimits({ flags }) {
  const { loadLimits, saveLimits } = await import("./api.js");

  const hasWrite =
    flags.warn != null || flags.block != null || flags["cost-warn"] != null || flags["cost-block"] != null;
  if (hasWrite) {
    const saved = saveLimits({
      profile: flags.profile ? String(flags.profile) : null,
      warn_tokens: flags.warn != null ? Number(flags.warn) : null,
      block_tokens: flags.block != null ? Number(flags.block) : null,
      cost_warn: flags["cost-warn"] != null ? Number(flags["cost-warn"]) : null,
      cost_block: flags["cost-block"] != null ? Number(flags["cost-block"]) : null,
    });
    const key = saved.profile ?? "default";
    const active = saved.profiles[key];
    const cost = (value) => (value == null ? "不启用" : `¥${value}`);
    if (flags.json) {
      emitJSON({ schema: 1, saved: true, ...saved }, flags);
    } else {
      console.log(
        `已保存到用户目录：预警 ${num(active.warn_tokens)} token / ${cost(active.cost_warn)} · 硬阈值 ${num(active.block_tokens)} token / ${cost(active.cost_block)}`,
      );
    }
    return 0;
  }

  const limits = loadLimits(flags.limits ? path.resolve(String(flags.limits)) : null);
  if (flags.json) {
    emitJSON({ schema: 1, ...limits }, flags);
    return 0;
  }

  const cost = (value) => (value == null ? "—" : `¥${value}`);
  console.log(`来源: ${limits.source}${limits.source_path ? ` (${showPath(limits.source_path)})` : ""}`);
  console.log("");
  console.log(
    table(
      ["档位", "预警线", "硬阈值", "花费预警", "花费硬阈"],
      Object.entries(limits.profiles ?? {}).map(([name, profile]) => [
        name,
        num(profile.warn_tokens ?? 0),
        num(profile.block_tokens ?? 0),
        cost(profile.cost_warn),
        cost(profile.cost_block),
      ]),
      ["left", "right", "right", "right", "right"],
    ),
  );
  console.log("");
  console.log(`当前档位: ${limits.profile ?? "default"}`);
  console.log("改阈值: tokengate limits --warn 8000 --block 200000 --cost-warn 0.05 --cost-block 0.5");
  console.log("（也可以在上面板「阈值设置」里改；花费留空表示只看 token）");
  return 0;
}

async function cmdStats({ flags }) {
  const ledgerFile = flags.ledger ? path.resolve(String(flags.ledger)) : ledgerPath();
  const entries = readLedger(ledgerFile);
  if (!entries.length) {
    console.log("账本还是空的。先跑一次 tokengate meter <文件> 吧。");
    return 0;
  }
  const sum = summarize(entries, {
    since: flags.today ? todayBeijing() : flags.since ? String(flags.since) : null,
    until: flags.until ? String(flags.until) : null,
    model: flags.model ? String(flags.model) : null,
  });

  if (flags.json) {
    emitJSON({ schema: 1, ledger: showPath(ledgerFile), ...sum }, flags);
    return 0;
  }

  console.log(`账本: ${showPath(ledgerFile)}`);
  console.log(`区间: ${sum.since ?? "全部"} → ${sum.until ?? "现在"} · ${num(sum.events)} 次记录`);
  console.log(`合计: ${num(sum.tokens)} tokens · ${formatMoney(sum.cost)} · 裁定 allow/warn/block = ${sum.verdicts.allow}/${sum.verdicts.warn}/${sum.verdicts.block}`);
  console.log("");
  console.log(
    table(
      ["日期", "次数", "tokens", "费用"],
      sum.byDay.map((d) => [d.day, num(d.count), num(d.tokens), formatMoney(d.cost)]),
      ["left", "right", "right", "right"],
    ),
  );
  if (sum.byFile.length) {
    console.log("\n最贵的文件:");
    console.log(
      table(
        ["文件", "次数", "tokens", "费用"],
        sum.byFile.map((f) => [f.path.length > 60 ? "…" + f.path.slice(-59) : f.path, num(f.count), num(f.tokens), formatMoney(f.cost)]),
        ["left", "right", "right", "right"],
      ),
    );
  }
  return 0;
}

function cmdPrice({ flags }) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const now = flags.date ? new Date(String(flags.date)) : new Date();
  const peak = isPeak(now, prices);
  const clock = beijingClock(now);
  if (flags.json) {
    emitJSON({ ...prices, now: { ...clock, window: peak ? "peak" : "off_peak" } }, flags);
    return 0;
  }
  console.log(`价格表更新于 ${prices.updated_at}（${prices.unit}）· 现在北京时间 ${String(Math.floor(clock.minutes / 60)).padStart(2, "0")}:${String(clock.minutes % 60).padStart(2, "0")} → ${peak ? "高峰时段" : "空闲时段（半价）"}`);
  console.log("");
  for (const [name, spec] of Object.entries(prices.models)) {
    const off = (b) => (b.off_peak ?? b.offPeak).toFixed(2);
    const pk = (b) => b.peak.toFixed(2);
    console.log(
      table(
        [`${name}（${spec.label}）`, "空闲价", "高峰价", "上下文"],
        [
          ["输入 · 缓存未命中", off(spec.cache_miss), pk(spec.cache_miss), num(spec.context)],
          ["输入 · 缓存命中", off(spec.cache_hit), pk(spec.cache_hit), ""],
          ["输出", off(spec.output), pk(spec.output), ""],
        ],
        ["left", "right", "right", "right"],
      ),
    );
    console.log("");
  }
  return 0;
}

async function cmdTokenizer({ flags }) {
  const status = tokenizerStatus();
  if (flags.force || !status.ready) {
    const result = await downloadTokenizer(undefined, { onStatus: (message) => console.error(`tokengate: ${message}`) });
    if (flags.json) {
      emitJSON({ schema: 1, downloaded: true, ...result }, flags);
    } else {
      console.log(`tokenizer: ${result.path}（已下载并校验 sha256）`);
    }
    return 0;
  }
  const info = { schema: 1, ...status, source: status.source };
  if (flags.json) {
    emitJSON(info, flags);
    return 0;
  }
  console.log(`tokenizer: ${status.path}`);
  console.log(`来源     : ${status.source}${status.source === "packaged" ? "（随包附带的开发副本）" : ""}`);
  console.log(`校验     : ${status.ok ? "通过" : `失败 — ${status.reason}`}`);
  console.log(`缓存目录 : ${userPaths().dir}`);
  return status.ok ? 0 : 1;
}

function cmdInfo({ flags }) {
  const prices = loadPrices(flags.prices ? path.resolve(String(flags.prices)) : PRICES_FILE);
  const tk = getTokenizer();
  const now = new Date();
  const status = tokenizerStatus();
  console.log(`token-gate ${VERSION} · node ${process.version}`);
  console.log(`tokenizer: ${JSON.stringify(tk.info())}`);
  console.log(`来源     : ${status.path ?? "(未就绪)"} · ${status.source ?? "-"}`);
  console.log(`models   : ${Object.keys(prices.models).join(", ")}`);
  console.log(`windows  : ${isPeak(now, prices) ? "peak（高峰）" : "off_peak（空闲）"}`);
  console.log(`ledger   : ${ledgerPath()}`);
  console.log(`data dir : ${userPaths().dir}`);
  console.log(`key file : ${new URL("../.local/key.txt", import.meta.url)}`);
  return 0;
}

async function cmdCalibrate({ flags }) {
  const { calibrate } = await import("./calibrate.js");
  return calibrate({
    model: flags.model ? String(flags.model) : undefined,
    file: flags.file ? path.resolve(String(flags.file)) : null,
    json: Boolean(flags.json),
    extended: Boolean(flags.extended),
  });
}

async function cmdSelftest() {
  const { selftest } = await import("./selftest.js");
  return await selftest();
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const { positionals, flags } = parseArgs(argv.slice(1));

  if (!cmd || cmd === "help" || cmd === "-h" || cmd === "--help" || flags.help) {
    console.log(HELP);
    return 0;
  }
  if (cmd === "version" || cmd === "--version" || cmd === "-v") {
    console.log(VERSION);
    return 0;
  }

  const needsTokenizer = ["count", "meter", "guard", "plan", "read", "calibrate", "selftest", "info"].includes(cmd);
  if (needsTokenizer) {
    try {
      await prepareTokenizer({ explicitPath: flags.tokenizer ? path.resolve(String(flags.tokenizer)) : null, onStatus: (m) => console.error(`tokengate: ${m}`) });
    } catch (error) {
      die(error.message);
    }
  }

  switch (cmd) {
    case "count":
      return cmdCount({ positionals, flags });
    case "meter":
      return cmdMeter({ positionals, flags });
    case "plan":
      return cmdPlan({ positionals, flags });
    case "read":
      return cmdRead({ positionals, flags });
    case "guard":
      return cmdGuard({ positionals, flags });
    case "stats":
      return cmdStats({ flags });
    case "price":
      return cmdPrice({ flags });
    case "info":
      return cmdInfo({ flags });
    case "tokenizer":
      return cmdTokenizer({ flags });
    case "check-update":
      return cmdCheckUpdate({ flags });
    case "limits":
      return cmdLimits({ flags });
    case "calibrate":
      return cmdCalibrate({ flags });
    case "selftest":
      return cmdSelftest();
    default:
      die(`未知命令 "${cmd}"，试试 tokengate help`);
  }
}

main()
  .then((code) => process.exit(typeof code === "number" ? code : 0))
  .catch((err) => {
    console.error(`tokengate: ${err.message}`);
    if (process.env.TOKENGATE_DEBUG) console.error(err.stack);
    process.exit(3);
  });
