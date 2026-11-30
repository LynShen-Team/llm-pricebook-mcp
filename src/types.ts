/** Shapes of the llm-pricebook dataset (v1), after normalization. */

export type Currency = "USD" | "CNY" | "EUR";
export const CURRENCIES: readonly Currency[] = ["USD", "CNY", "EUR"];

export type Tier = "standard" | "batch" | "flex" | "priority" | "fast";
export const TIERS: readonly Tier[] = ["standard", "batch", "flex", "priority", "fast"];

export type Status = "active" | "preview" | "legacy" | "deprecated";
export const STATUSES: readonly Status[] = ["active", "preview", "legacy", "deprecated"];

export type Capability = "tools" | "vision" | "reasoning" | "prompt_caching";
export const CAPABILITIES: readonly Capability[] = ["tools", "vision", "reasoning", "prompt_caching"];

export interface When {
  input_tokens_gt: number | null;
  input_tokens_lte: number | null;
  output_tokens_gt: number | null;
  output_tokens_lte: number | null;
  mode: string | null;
  time: string | null;
}

export interface Price {
  tier: Tier | string;
  region: string | null;
  currency: Currency | string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  cache_write_ttl: string | null;
  cache_write_long: number | null;
  cache_write_long_ttl: string | null;
  cache_storage_per_hour: number | null;
  when: When | null;
  from: string | null;
  until: string | null;
  note: string | null;
  source: string | null;
}

export interface Model {
  key: string;
  provider: string;
  id: string;
  aliases: string[];
  name: string;
  status: Status | string;
  context_window: number | null;
  max_output: number | null;
  capabilities: Record<Capability, boolean | null>;
  prices: Price[];
  upcoming: Price[];
  sources: { pricing: string | null; specs: string | null };
  verified: string | null;
  unverified: string[];
  notes: string | null;
}

export interface Provider {
  id: string;
  name: string;
  name_zh: string | null;
  region: string | null;
  website: string | null;
  pricing_pages: string[];
  model_count: number;
}

export interface Fx {
  date: string | null;
  source: string | null;
  source_url: string | null;
  per_usd: Record<string, number>;
}

export interface Dataset {
  version: number;
  generated_at: string | null;
  unit: string;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  fx: Fx;
  providers: Provider[];
  models: Model[];
}

/** Where the data in a response came from. */
export type Origin = "live" | "disk-cache" | "bundled-snapshot";

export interface DataMeta {
  origin: Origin;
  url: string;
  generated_at: string | null;
  fetched_at: string | null;
  version: number;
  license: string | null;
  homepage: string | null;
  warning?: string;
}

export interface LoadedData {
  data: Dataset;
  meta: DataMeta;
}
