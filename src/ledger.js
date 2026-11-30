// Append-only JSONL ledger + aggregation. Every gate decision is recorded so
// "how much did I burn this week" is answerable without re-running anything.
//
// The ledger lives in the user data directory: a published package must stay read-only.

import fs from "node:fs";
import path from "node:path";
import { ensureDir, userPaths } from "./paths.js";

export function ledgerPath() {
  return userPaths().ledger;
}

export function appendLedger(entry, file = ledgerPath()) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, line + "\n", "utf8");
}

export function readLedger(file = ledgerPath()) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      /* tolerate a torn last line */
    }
  }
  return out;
}

const beijingDay = (iso) => {
  const d = new Date(iso);
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
};

export function summarize(entries, { since = null, until = null, model = null } = {}) {
  const filtered = entries.filter((e) => {
    const day = beijingDay(e.ts);
    if (since && day < since) return false;
    if (until && day > until) return false;
    if (model && e.model !== model) return false;
    return true;
  });

  const byDay = new Map();
  const byModel = new Map();
  const byFile = new Map();
  const verdicts = { allow: 0, warn: 0, block: 0 };
  let tokens = 0;
  let cost = 0;

  for (const e of filtered) {
    const day = beijingDay(e.ts);
    tokens += e.tokens ?? 0;
    cost += e.cost ?? 0;
    const d = byDay.get(day) ?? { day, count: 0, tokens: 0, cost: 0 };
    d.count++;
    d.tokens += e.tokens ?? 0;
    d.cost += e.cost ?? 0;
    byDay.set(day, d);

    const m = byModel.get(e.model ?? "?") ?? { model: e.model ?? "?", count: 0, tokens: 0, cost: 0 };
    m.count++;
    m.tokens += e.tokens ?? 0;
    m.cost += e.cost ?? 0;
    byModel.set(m.model, m);

    const name = e.path ?? "(stdin)";
    const f = byFile.get(name) ?? { path: name, count: 0, tokens: 0, cost: 0 };
    f.count++;
    f.tokens += e.tokens ?? 0;
    f.cost += e.cost ?? 0;
    byFile.set(name, f);

    if (e.verdict && verdicts[e.verdict] !== undefined) verdicts[e.verdict]++;
  }

  return {
    events: filtered.length,
    tokens,
    cost,
    verdicts,
    byDay: [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    byFile: [...byFile.values()].sort((a, b) => b.cost - a.cost).slice(0, 10),
    since,
    until,
  };
}

export function todayBeijing() {
  return beijingDay(new Date().toISOString());
}
