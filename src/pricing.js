// Cost model: price table + Beijing peak/off-peak clock + cache hit/miss split.
// Prices are data, not code: edit data/prices.json when DeepSeek changes them.

import fs from "node:fs";

export const PRICES_URL = new URL("../data/prices.json", import.meta.url);

export function loadPrices(file = PRICES_URL) {
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!cfg.models || !Object.keys(cfg.models).length) throw new Error("prices.json has no models");
  return cfg;
}

export function defaultModel(prices) {
  return Object.keys(prices.models)[0];
}

/** Beijing has no DST: shift the instant by +8h and read UTC fields. */
export function beijingClock(date = new Date()) {
  const bj = new Date(date.getTime() + 8 * 3600 * 1000);
  return {
    ymd: bj.toISOString().slice(0, 10),
    weekday: bj.getUTCDay(), // 0 = Sunday
    minutes: bj.getUTCHours() * 60 + bj.getUTCMinutes(),
  };
}

const toMinutes = (hhmm) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export function isPeak(date = new Date(), cfg) {
  const ph = cfg.peak_hours;
  if (!ph) return false;
  const { ymd, weekday, minutes } = beijingClock(date);
  if (!ph.weekdays.includes(weekday)) return false;
  if ((ph.holidays || []).includes(ymd)) return false;
  return (ph.windows || []).some(([a, b]) => minutes >= toMinutes(a) && minutes < toMinutes(b));
}

export function modelSpec(prices, model) {
  const spec = prices.models[model];
  if (!spec) {
    throw new Error(`unknown model "${model}"; known: ${Object.keys(prices.models).join(", ")}`);
  }
  return spec;
}

const perMillion = (tokens, price) => (tokens / 1_000_000) * price;

/**
 * Quote the cost of reading `tokens` into one context.
 * @returns {object} everything the report needs, including the worst case.
 */
export function quote(
  prices,
  { model, tokens, turns = 20, date = new Date(), outputTokens = 0, level = null },
) {
  const spec = modelSpec(prices, model);
  const wide = !!date; // placeholder, keep signature stable
  const peakNow = level ? level === "peak" : isPeak(date, prices);

  const pick = (bucket, peak) => (peak ? bucket.peak : bucket.off_peak ?? bucket.offPeak);

  const unit = {
    hit: pick(spec.cache_hit, peakNow),
    miss: pick(spec.cache_miss, peakNow),
    out: pick(spec.output, peakNow),
  };

  const readMiss = perMillion(tokens, unit.miss);
  const resident = perMillion(tokens * Math.max(turns, 0), unit.hit);
  const output = perMillion(outputTokens, unit.out);

  const peakUnit = {
    hit: pick(spec.cache_hit, true),
    miss: pick(spec.cache_miss, true),
    out: pick(spec.output, true),
  };
  // Worst case = peak window AND the prefix never caches, so every one of the
  // (1 + turns) calls pays the miss price for this content.
  const worstCase =
    perMillion(tokens * (1 + Math.max(turns, 0)), peakUnit.miss) + perMillion(outputTokens, peakUnit.out);

  return {
    model,
    label: spec.label ?? model,
    window: peakNow ? "peak" : "off_peak",
    context: spec.context ?? null,
    tokens,
    turns,
    unit: { ...unit, unitScale: "CNY per 1M tokens" },
    costs: {
      read_cache_miss: readMiss,
      read_cache_hit: perMillion(tokens, unit.hit),
      resident_context: resident,
      output,
      first_read_total: readMiss + output,
      realistic_total: readMiss + resident + output,
      worst_case: worstCase,
    },
    currency: prices.currency ?? "CNY",
    price_updated_at: prices.updated_at ?? null,
  };
}

export function formatMoney(v, currency = "CNY") {
  if (!Number.isFinite(v)) return "-";
  const sym = currency === "CNY" ? "¥" : "";
  if (v === 0) return `${sym}0`;
  if (v < 0.0001) return `<${sym}0.0001`;
  if (v < 0.01) return `${sym}${Number(v.toPrecision(2))}`;
  if (v < 1) return `${sym}${v.toFixed(3)}`;
  return `${sym}${v.toFixed(2)}`;
}

/** Days since the price table was captured; null when unknown. */
export function priceAgeDays(prices, now = new Date()) {
  if (!prices?.updated_at) return null;
  const then = Date.parse(`${prices.updated_at}T00:00:00+08:00`);
  if (!Number.isFinite(then)) return null;
  return Math.floor((now.getTime() - then) / 86_400_000);
}

/** A stale price table silently under- or over-states every quote, so say it out loud. */
export function priceWarning(prices, maxDays = 30, now = new Date()) {
  const age = priceAgeDays(prices, now);
  if (age == null || age <= maxDays) return null;
  return `价格表已 ${age} 天未更新（${prices.updated_at}），实际账单可能有偏差；改 data/prices.json 或用户目录下的同名文件即可`;
}
