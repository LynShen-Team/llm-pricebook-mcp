import type { Capability, Currency, Dataset, Fx, Model, Price, Status, When } from "./types.js";

// ---------- small helpers ----------

export function round(n: number, digits = 6): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

const lower = (s: string) => s.trim().toLowerCase();
const compact = (s: string) => lower(s).replace(/[^a-z0-9]/g, "");

export class ToolError extends Error {
  constructor(
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ToolError";
  }
}

// ---------- model lookup ----------

/** Prefixes that callers often keep from other APIs ("models/gemini-…" from Google, "openai/gpt-…" from routers). */
function stripPrefixes(q: string): string {
  return q.replace(/^models\//, "");
}

export function resolveModel(data: Dataset, query: string, provider?: string): Model {
  const q = lower(stripPrefixes(query));
  if (!q) throw new ToolError("Model name is empty.");
  const prov = provider ? lower(provider) : null;
  if (prov && !data.providers.some((p) => p.id === prov)) {
    throw new ToolError(`Unknown provider "${provider}".`, { providers: data.providers.map((p) => p.id) });
  }
  const pool = prov ? data.models.filter((m) => m.provider === prov) : data.models;

  // "provider/id" or "provider/alias"
  const slash = q.indexOf("/");
  if (slash > 0) {
    const p = q.slice(0, slash);
    const rest = q.slice(slash + 1);
    const inProv = data.models.filter((m) => m.provider === p);
    const hit = inProv.find((m) => lower(m.id) === rest) ?? inProv.find((m) => m.aliases.some((a) => lower(a) === rest));
    if (hit) return hit;
  }

  const tiers: Array<(m: Model) => boolean> = [
    (m) => lower(m.key) === q,
    (m) => lower(m.id) === q,
    (m) => m.aliases.some((a) => lower(a) === q),
    (m) => compact(m.id) === compact(q) || m.aliases.some((a) => compact(a) === compact(q)) || compact(m.name) === compact(q),
  ];
  for (const test of tiers) {
    const hits = pool.filter(test);
    if (hits.length === 1) return hits[0]!;
    if (hits.length > 1) {
      throw new ToolError(`"${query}" matches several models; pass provider or a full "provider/id" key.`, {
        candidates: hits.map((m) => m.key),
      });
    }
  }
  throw new ToolError(`No model matches "${query}".`, { suggestions: suggestModels(pool.length ? pool : data.models, q) });
}

export function suggestModels(models: Model[], query: string, limit = 5): string[] {
  const cq = compact(query);
  if (!cq) return [];
  const scored: Array<[number, string]> = [];
  for (const m of models) {
    const names = [m.id, m.name, ...m.aliases].map(compact);
    let best = Number.POSITIVE_INFINITY;
    for (const n of names) {
      if (n.includes(cq) || cq.includes(n)) best = Math.min(best, Math.abs(n.length - cq.length));
      else {
        const shared = commonPrefix(n, cq);
        if (shared >= Math.min(4, cq.length)) best = Math.min(best, 100 - shared);
      }
    }
    if (Number.isFinite(best)) scored.push([best, m.key]);
  }
  return scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, limit).map((s) => s[1]);
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

// ---------- currency ----------

export function fxRate(fx: Fx, from: string, to: string): number | null {
  if (from === to) return 1;
  const f = fx.per_usd[from];
  const t = fx.per_usd[to];
  if (!f || !t) return null;
  return t / f;
}

const PRICE_FIELDS = ["input", "output", "cache_read", "cache_write", "cache_write_long", "cache_storage_per_hour"] as const;
type PriceField = (typeof PRICE_FIELDS)[number];

export interface Converted {
  approx: true;
  currency: string;
  /** 1 unit of the original currency = rate units of `currency`. */
  rate: number;
  fx_date: string | null;
  fx_source: string | null;
}

// ---------- price rows ----------

export function describeWhen(w: When | null): string | null {
  if (!w) return null;
  const parts: string[] = [];
  const k = (n: number) => (n % 1000 === 0 ? `${n / 1000}K` : String(n));
  if (w.input_tokens_gt !== null || w.input_tokens_lte !== null) {
    if (w.input_tokens_gt !== null && w.input_tokens_lte !== null) parts.push(`input ${k(w.input_tokens_gt)}–${k(w.input_tokens_lte)} tokens`);
    else if (w.input_tokens_gt !== null) parts.push(`input > ${k(w.input_tokens_gt)} tokens`);
    else parts.push(`input ≤ ${k(w.input_tokens_lte!)} tokens`);
  }
  if (w.output_tokens_gt !== null) parts.push(`output > ${k(w.output_tokens_gt)} tokens`);
  if (w.output_tokens_lte !== null) parts.push(`output ≤ ${k(w.output_tokens_lte)} tokens`);
  if (w.mode) parts.push(`${w.mode} mode`);
  if (w.time) parts.push(w.time);
  return parts.join(", ");
}

export interface PriceView {
  tier: string;
  region: string | null;
  condition: string | null;
  when: When | null;
  currency: string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cache_write_ttl: string | null;
  cache_write_long: number | null;
  cache_write_long_ttl: string | null;
  cache_storage_per_hour: number | null;
  from: string | null;
  until: string | null;
  note: string | null;
  source: string | null;
  converted?: Converted & Partial<Record<PriceField, number | null>>;
}

export function priceView(p: Price, fx: Fx, currency?: string): PriceView {
  const v: PriceView = {
    tier: p.tier,
    region: p.region,
    condition: describeWhen(p.when),
    when: p.when,
    currency: p.currency,
    input: p.input,
    output: p.output,
    cache_read: p.cache_read,
    cache_write: p.cache_write,
    cache_write_ttl: p.cache_write_ttl,
    cache_write_long: p.cache_write_long,
    cache_write_long_ttl: p.cache_write_long_ttl,
    cache_storage_per_hour: p.cache_storage_per_hour,
    from: p.from,
    until: p.until,
    note: p.note,
    source: p.source,
  };
  if (currency && currency !== p.currency) {
    const rate = fxRate(fx, p.currency, currency);
    if (rate !== null) {
      const c: PriceView["converted"] = { approx: true, currency, rate: round(rate, 6), fx_date: fx.date, fx_source: fx.source };
      for (const f of PRICE_FIELDS) c[f] = p[f] === null ? null : round(p[f]! * rate, 6);
      v.converted = c;
    }
  }
  return v;
}

/** Main price of a model: prices[0] (standard tier, default region, lowest band). */
export function mainPrice(m: Model): Price | null {
  return m.prices[0] ?? null;
}

export function mainPriceIn(m: Model, fx: Fx, currency: string): { input: number | null; output: number | null; approx: boolean } | null {
  const p = mainPrice(m);
  if (!p) return null;
  const rate = fxRate(fx, p.currency, currency);
  if (rate === null) return null;
  return {
    input: p.input === null ? null : round(p.input * rate, 6),
    output: p.output === null ? null : round(p.output * rate, 6),
    approx: p.currency !== currency,
  };
}

// ---------- model views ----------

export function modelSummary(m: Model, fx: Fx, currency?: string) {
  const p = mainPrice(m);
  return {
    key: m.key,
    provider: m.provider,
    id: m.id,
    name: m.name,
    status: m.status,
    context_window: m.context_window,
    max_output: m.max_output,
    capabilities: m.capabilities,
    main_price: p ? priceView(p, fx, currency) : null,
    source: p?.source ?? m.sources.pricing,
    verified: m.verified,
  };
}

export function modelDetail(m: Model, fx: Fx, opts: { currency?: string; tier?: string } = {}) {
  const rows = opts.tier ? m.prices.filter((p) => p.tier === opts.tier) : m.prices;
  return {
    key: m.key,
    provider: m.provider,
    id: m.id,
    aliases: m.aliases,
    name: m.name,
    status: m.status,
    context_window: m.context_window,
    max_output: m.max_output,
    capabilities: m.capabilities,
    tiers: [...new Set(m.prices.map((p) => p.tier))],
    regions: [...new Set(m.prices.map((p) => p.region ?? "default"))],
    prices: rows.map((p) => priceView(p, fx, opts.currency)),
    upcoming: m.upcoming.map((p) => priceView(p, fx, opts.currency)),
    sources: m.sources,
    verified: m.verified,
    unverified: m.unverified,
    notes: m.notes,
  };
}

// ---------- find ----------

export type SortKey = "input_price" | "output_price" | "context_window" | "max_output" | "name";

export interface FindOptions {
  query?: string;
  provider?: string;
  requires?: Capability[];
  max_input_price?: number;
  max_output_price?: number;
  currency?: Currency;
  min_context_window?: number;
  min_max_output?: number;
  status?: Status[];
  sort_by?: SortKey;
  order?: "asc" | "desc";
  limit?: number;
}

export function findModels(data: Dataset, o: FindOptions) {
  const currency = o.currency ?? "USD";
  const statuses = o.status?.length ? o.status : (["active", "preview"] as Status[]);
  const q = o.query ? compact(o.query) : null;
  const prov = o.provider ? lower(o.provider) : null;
  if (prov && !data.providers.some((p) => p.id === prov)) {
    throw new ToolError(`Unknown provider "${o.provider}".`, { providers: data.providers.map((p) => p.id) });
  }

  const matched = data.models.filter((m) => {
    if (prov && m.provider !== prov) return false;
    if (!statuses.includes(m.status as Status)) return false;
    if (q && ![m.key, m.name, ...m.aliases].some((s) => compact(s).includes(q))) return false;
    for (const c of o.requires ?? []) if (m.capabilities[c] !== true) return false;
    if (o.min_context_window !== undefined && !(m.context_window !== null && m.context_window >= o.min_context_window)) return false;
    if (o.min_max_output !== undefined && !(m.max_output !== null && m.max_output >= o.min_max_output)) return false;
    if (o.max_input_price !== undefined || o.max_output_price !== undefined) {
      const mp = mainPriceIn(m, data.fx, currency);
      if (!mp) return false;
      if (o.max_input_price !== undefined && !(mp.input !== null && mp.input <= o.max_input_price)) return false;
      if (o.max_output_price !== undefined && !(mp.output !== null && mp.output <= o.max_output_price)) return false;
    }
    return true;
  });

  const sortBy = o.sort_by ?? "input_price";
  const order = o.order ?? (sortBy === "context_window" || sortBy === "max_output" ? "desc" : "asc");
  const keyOf = (m: Model): number | string | null => {
    switch (sortBy) {
      case "input_price":
        return mainPriceIn(m, data.fx, currency)?.input ?? null;
      case "output_price":
        return mainPriceIn(m, data.fx, currency)?.output ?? null;
      case "context_window":
        return m.context_window;
      case "max_output":
        return m.max_output;
      case "name":
        return m.name.toLowerCase();
    }
  };
  const sorted = [...matched].sort((a, b) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka === null && kb === null) return a.key.localeCompare(b.key);
    if (ka === null) return 1; // unknown values always last
    if (kb === null) return -1;
    const cmp = typeof ka === "string" ? ka.localeCompare(kb as string) : ka - (kb as number);
    return (order === "asc" ? cmp : -cmp) || a.key.localeCompare(b.key);
  });

  const limit = Math.min(Math.max(o.limit ?? 20, 1), 100);
  return {
    total_matches: sorted.length,
    returned: Math.min(limit, sorted.length),
    filters: { ...o, currency, status: statuses, sort_by: sortBy, order },
    price_basis:
      `Main price (standard tier, default region, lowest context band) per 1M tokens. Filters and sorting compare prices in ${currency}; ` +
      `prices in other currencies are converted at the dataset's exchange rate (≈, rate date ${data.fx.date ?? "unknown"}). ` +
      "Models whose capability or price is unknown do not match a filter on it.",
    models: sorted.slice(0, limit).map((m) => {
      const s = modelSummary(m, data.fx, currency);
      const mp = mainPriceIn(m, data.fx, currency);
      return { ...s, compare: { currency, input: mp?.input ?? null, output: mp?.output ?? null, approx: mp?.approx ?? false } };
    }),
  };
}

// ---------- estimate ----------

export interface EstimateOptions {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens?: number;
  cache_write_tokens?: number;
  cache_write_ttl?: "short" | "long";
  tier?: string;
  region?: string;
  mode?: string;
  time?: "peak" | "off-peak";
  requests?: number;
  currency?: Currency;
}

const inBand = (n: number, gt: number | null, lte: number | null) => (gt === null || n > gt) && (lte === null || n <= lte);

/** Price rows that apply to one request; more than one when variants (mode, time of day) are not pinned down. */
export function selectRows(m: Model, o: EstimateOptions): { rows: Price[]; why?: string } {
  const tier = o.tier ?? "standard";
  let rows = m.prices.filter((p) => p.tier === tier);
  if (!rows.length) {
    return { rows, why: `${m.key} has no "${tier}" tier. Available tiers: ${[...new Set(m.prices.map((p) => p.tier))].join(", ")}.` };
  }
  if (o.region) {
    const r = lower(o.region);
    const want = r === "default" ? null : r;
    rows = rows.filter((p) => (p.region === null ? null : lower(p.region)) === want);
    if (!rows.length) return { rows, why: `${m.key} has no "${o.region}" region for the ${tier} tier.` };
  } else if (rows.some((p) => p.region === null)) {
    rows = rows.filter((p) => p.region === null);
  } else {
    const first = rows[0]!.region;
    rows = rows.filter((p) => p.region === first);
  }
  const bandRows = rows.filter(
    (p) =>
      !p.when ||
      (inBand(o.input_tokens, p.when.input_tokens_gt, p.when.input_tokens_lte) &&
        inBand(o.output_tokens, p.when.output_tokens_gt, p.when.output_tokens_lte)),
  );
  if (!bandRows.length) {
    const bands = [...new Set(rows.map((p) => describeWhen(p.when)).filter(Boolean))];
    return { rows: bandRows, why: `No ${tier} price for ${o.input_tokens} input / ${o.output_tokens} output tokens per request. Listed bands: ${bands.join("; ")}.` };
  }
  rows = bandRows;
  if (o.mode) {
    const mode = lower(o.mode);
    const hit = rows.filter((p) => !p.when?.mode || lower(p.when.mode) === mode);
    if (!hit.length) return { rows: hit, why: `No "${o.mode}" mode price. Modes: ${[...new Set(rows.map((p) => p.when?.mode))].join(", ")}.` };
    rows = hit;
  }
  if (o.time) {
    const t = o.time;
    const hit = rows.filter((p) => !p.when?.time || lower(p.when.time).startsWith(t));
    if (hit.length) rows = hit;
  }
  return { rows };
}

interface Line {
  component: "input" | "cached_input" | "cache_write" | "output";
  tokens: number;
  price_per_1m: number | null;
  cost: number | null;
  note?: string;
}

export function costForRow(p: Price, o: EstimateOptions) {
  const cached = o.cached_input_tokens ?? 0;
  const written = o.cache_write_tokens ?? 0;
  const uncached = o.input_tokens - cached - written;
  const long = o.cache_write_ttl === "long";
  const notes: string[] = [];
  const lines: Line[] = [];

  lines.push({ component: "input", tokens: uncached, price_per_1m: p.input, cost: null });
  if (cached > 0) {
    if (p.cache_read !== null) lines.push({ component: "cached_input", tokens: cached, price_per_1m: p.cache_read, cost: null });
    else {
      lines.push({ component: "cached_input", tokens: cached, price_per_1m: p.input, cost: null, note: "no cache-read price listed for this row; charged at the input price (upper bound)" });
      notes.push("No cache-read price is listed for this tier, so cached tokens were charged at its full input price: treat the total as an upper bound (the provider may still apply a cache discount here).");
    }
  }
  if (written > 0) {
    const price = long ? p.cache_write_long : p.cache_write;
    const ttl = long ? p.cache_write_long_ttl : p.cache_write_ttl;
    if (price !== null) lines.push({ component: "cache_write", tokens: written, price_per_1m: price, cost: null, ...(ttl ? { note: `cache TTL ${ttl}` } : {}) });
    else {
      lines.push({ component: "cache_write", tokens: written, price_per_1m: p.input, cost: null, note: "no cache-write price listed; charged at the input price" });
      notes.push("Cache-write tokens were charged at the input price because no cache-write price is listed (the provider may bill writes differently, or not at all).");
    }
  }
  lines.push({ component: "output", tokens: o.output_tokens, price_per_1m: p.output, cost: null });

  const n = o.requests ?? 1;
  let total: number | null = 0;
  for (const l of lines) {
    l.tokens *= n;
    l.cost = l.price_per_1m === null ? null : round((l.tokens * l.price_per_1m) / 1e6, 8);
    total = l.cost === null || total === null ? null : total + l.cost;
  }
  if (total === null) notes.push("A needed price is not listed in the dataset, so the total is unknown (it is not treated as zero).");
  return { total: total === null ? null : round(total, 6), lines, notes };
}

export function estimateCost(data: Dataset, m: Model, o: EstimateOptions) {
  const cached = o.cached_input_tokens ?? 0;
  const written = o.cache_write_tokens ?? 0;
  if (cached + written > o.input_tokens) {
    throw new ToolError("cached_input_tokens + cache_write_tokens cannot exceed input_tokens (input_tokens is the whole prompt, cached part included).");
  }
  const { rows, why } = selectRows(m, o);
  if (!rows.length) throw new ToolError(why ?? "No matching price.", { tiers: [...new Set(m.prices.map((p) => p.tier))] });

  const currency = o.currency;
  const variants = rows.map((p) => {
    const c = costForRow(p, o);
    const rate = currency ? fxRate(data.fx, p.currency, currency) : null;
    return {
      condition: describeWhen(p.when),
      tier: p.tier,
      region: p.region,
      currency: p.currency,
      total: c.total,
      lines: c.lines,
      ...(currency && currency !== p.currency && rate !== null
        ? { converted: { approx: true as const, currency, rate: round(rate, 6), fx_date: data.fx.date, total: c.total === null ? null : round(c.total * rate, 6) } }
        : {}),
      notes: c.notes,
      source: p.source,
    };
  });

  const notes: string[] = [];
  if (variants.length > 1) {
    notes.push("Several prices apply (for example thinking vs non-thinking mode, or peak vs off-peak hours); pass mode or time to pick one. The range covers all of them.");
  }
  const upcoming = m.upcoming.filter((p) => p.tier === (o.tier ?? "standard"));
  if (upcoming.length) notes.push(`Announced price changes: ${upcoming.map((p) => `from ${p.from}: input ${p.input} / output ${p.output} ${p.currency}`).join("; ")}.`);
  if (m.unverified.length) notes.push(`Fields not verified on the official page: ${m.unverified.join(", ")}.`);

  const totals = variants.map((v) => v.total).filter((t): t is number => t !== null);
  return {
    model: { key: m.key, name: m.name },
    usage: {
      input_tokens: o.input_tokens,
      cached_input_tokens: cached,
      cache_write_tokens: written,
      output_tokens: o.output_tokens,
      requests: o.requests ?? 1,
      tier: o.tier ?? "standard",
    },
    currency: variants[0]!.currency,
    total: variants.length === 1 ? variants[0]!.total : null,
    range: variants.length > 1 && totals.length ? { min: Math.min(...totals), max: Math.max(...totals) } : null,
    variants,
    notes,
    verified: m.verified,
    source: rows[0]!.source ?? m.sources.pricing,
  };
}

// ---------- compare ----------

export function compareModels(data: Dataset, models: Model[], o: { currency?: Currency; usage?: EstimateOptions }) {
  const currencies = new Set(models.map((m) => mainPrice(m)?.currency).filter(Boolean));
  const currency = o.currency ?? (currencies.size === 1 ? ([...currencies][0] as string) : "USD");
  const rows = models.map((m) => {
    const p = mainPrice(m);
    const mp = mainPriceIn(m, data.fx, currency);
    let estimate: { total: number | null; range: { min: number; max: number } | null; approx: boolean; error?: string } | undefined;
    if (o.usage) {
      try {
        const e = estimateCost(data, m, { ...o.usage, currency: currency as Currency });
        const conv = (v: (typeof e.variants)[number]) => (v.currency === currency ? v.total : (v.converted?.total ?? null));
        const totals = e.variants.map(conv).filter((t): t is number => t !== null);
        estimate = {
          total: e.variants.length === 1 ? conv(e.variants[0]!) : null,
          range: e.variants.length > 1 && totals.length ? { min: Math.min(...totals), max: Math.max(...totals) } : null,
          approx: e.currency !== currency,
        };
      } catch (err) {
        estimate = { total: null, range: null, approx: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return {
      key: m.key,
      name: m.name,
      status: m.status,
      context_window: m.context_window,
      max_output: m.max_output,
      capabilities: m.capabilities,
      tiers: [...new Set(m.prices.map((x) => x.tier))],
      original: p ? { currency: p.currency, input: p.input, output: p.output, cache_read: p.cache_read, condition: describeWhen(p.when) } : null,
      input: mp?.input ?? null,
      output: mp?.output ?? null,
      approx: mp?.approx ?? false,
      ...(estimate ? { estimate } : {}),
      source: p?.source ?? m.sources.pricing,
      verified: m.verified,
    };
  });
  const cheapest = (get: (r: (typeof rows)[number]) => number | null | undefined) => {
    const withVal = rows.filter((r) => typeof get(r) === "number");
    if (!withVal.length) return null;
    return withVal.reduce((a, b) => (get(b)! < get(a)! ? b : a)).key;
  };
  const anyApprox = rows.some((r) => r.approx);
  return {
    currency,
    price_basis: `input/output: main price per 1M tokens (standard tier, default region, lowest context band) in ${currency}; original: the same price in the provider's currency.`,
    ...(anyApprox ? { fx: { approx: true, date: data.fx.date, source: data.fx.source, note: "Rows marked approx were converted (≈) from their original currency." } } : {}),
    cheapest_input: cheapest((r) => r.input),
    cheapest_output: cheapest((r) => r.output),
    ...(o.usage ? { cheapest_workload: cheapest((r) => r.estimate?.total ?? r.estimate?.range?.min) } : {}),
    models: rows,
  };
}

// ---------- providers ----------

export function listProviders(data: Dataset, region?: string) {
  const list = region ? data.providers.filter((p) => p.region === region) : data.providers;
  return {
    total_providers: list.length,
    total_models: list.reduce((s, p) => s + p.model_count, 0),
    providers: list.map((p) => ({
      id: p.id,
      name: p.name,
      name_zh: p.name_zh,
      region: p.region,
      model_count: p.model_count,
      website: p.website,
      pricing_pages: p.pricing_pages,
    })),
    fx: { date: data.fx.date, source: data.fx.source, per_usd: data.fx.per_usd },
  };
}
