import type { Dataset, Fx, Model, Price, Provider, When } from "./types.js";

/** Dataset versions this server understands. A newer major version needs a new adapter. */
export const SUPPORTED_VERSIONS = [1] as const;

export class UnsupportedVersionError extends Error {
  constructor(public readonly version: unknown) {
    super(
      `Dataset version ${String(version)} is not supported by this server (supports ${SUPPORTED_VERSIONS.join(", ")}). ` +
        "Update llm-pricebook-mcp to read it.",
    );
    this.name = "UnsupportedVersionError";
  }
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function normWhen(v: unknown): When | null {
  if (!isObj(v)) return null;
  const w: When = {
    input_tokens_gt: num(v.input_tokens_gt),
    input_tokens_lte: num(v.input_tokens_lte),
    output_tokens_gt: num(v.output_tokens_gt),
    output_tokens_lte: num(v.output_tokens_lte),
    mode: str(v.mode),
    time: str(v.time),
  };
  return Object.values(w).some((x) => x !== null) ? w : null;
}

function normPrice(v: unknown): Price | null {
  if (!isObj(v)) return null;
  const currency = str(v.currency);
  if (!currency) return null;
  return {
    tier: str(v.tier) ?? "standard",
    region: str(v.region),
    currency,
    input: num(v.input),
    output: num(v.output),
    cache_read: num(v.cache_read),
    cache_write: num(v.cache_write),
    cache_write_ttl: str(v.cache_write_ttl),
    cache_write_long: num(v.cache_write_long),
    cache_write_long_ttl: str(v.cache_write_long_ttl),
    cache_storage_per_hour: num(v.cache_storage_per_hour),
    when: normWhen(v.when),
    from: str(v.from),
    until: str(v.until),
    note: str(v.note),
    source: str(v.source),
  };
}

function normModel(v: unknown): Model | null {
  if (!isObj(v)) return null;
  const provider = str(v.provider);
  const id = str(v.id);
  if (!provider || !id) return null;
  const caps = isObj(v.capabilities) ? v.capabilities : {};
  const sources = isObj(v.sources) ? v.sources : {};
  const prices = (Array.isArray(v.prices) ? v.prices : []).map(normPrice).filter((p): p is Price => p !== null);
  return {
    key: str(v.key) ?? `${provider}/${id}`,
    provider,
    id,
    aliases: strArr(v.aliases),
    name: str(v.name) ?? id,
    status: str(v.status) ?? "active",
    context_window: num(v.context_window),
    max_output: num(v.max_output),
    capabilities: {
      tools: bool(caps.tools),
      vision: bool(caps.vision),
      reasoning: bool(caps.reasoning),
      prompt_caching: bool(caps.prompt_caching),
    },
    prices,
    upcoming: (Array.isArray(v.upcoming) ? v.upcoming : []).map(normPrice).filter((p): p is Price => p !== null),
    sources: { pricing: str(sources.pricing), specs: str(sources.specs) },
    verified: str(v.verified),
    unverified: strArr(v.unverified),
    notes: str(v.notes),
  };
}

function normProvider(v: unknown, models: Model[]): Provider | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  if (!id) return null;
  return {
    id,
    name: str(v.name) ?? id,
    name_zh: str(v.name_zh),
    region: str(v.region),
    website: str(v.website),
    pricing_pages: strArr(v.pricing_pages),
    model_count: models.filter((m) => m.provider === id).length,
  };
}

function normFx(v: unknown): Fx {
  const fx = isObj(v) ? v : {};
  const per: Record<string, number> = { USD: 1 };
  if (isObj(fx.per_usd)) {
    for (const [k, rate] of Object.entries(fx.per_usd)) {
      const n = num(rate);
      if (n !== null && n > 0) per[k] = n;
    }
  }
  return { date: str(fx.date), source: str(fx.source), source_url: str(fx.source_url), per_usd: per };
}

function fromV1(raw: Obj): Dataset {
  const models = (Array.isArray(raw.models) ? raw.models : []).map(normModel).filter((m): m is Model => m !== null);
  if (models.length === 0) throw new Error("Dataset has no models");
  const listed = (Array.isArray(raw.providers) ? raw.providers : [])
    .map((p) => normProvider(p, models))
    .filter((p): p is Provider => p !== null);
  // Providers that only appear on models still get an entry.
  for (const pid of new Set(models.map((m) => m.provider))) {
    if (!listed.some((p) => p.id === pid)) {
      listed.push({ id: pid, name: pid, name_zh: null, region: null, website: null, pricing_pages: [], model_count: models.filter((m) => m.provider === pid).length });
    }
  }
  return {
    version: 1,
    generated_at: str(raw.generated_at),
    unit: str(raw.unit) ?? "per 1M tokens",
    license: str(raw.license),
    homepage: str(raw.homepage),
    repository: str(raw.repository),
    fx: normFx(raw.fx),
    providers: listed,
    models,
  };
}

/**
 * Turn a raw models.json document into the shape the tools use, choosing the adapter by its `version` field.
 * Unknown extra fields are ignored and missing optional ones become null, so additive v1 changes keep working.
 */
export function normalizeDataset(raw: unknown): Dataset {
  if (!isObj(raw)) throw new Error("Dataset is not a JSON object");
  const version = raw.version ?? 1;
  switch (version) {
    case 1:
      return fromV1(raw);
    default:
      throw new UnsupportedVersionError(version);
  }
}
