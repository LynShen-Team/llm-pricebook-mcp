import { describe, expect, it } from "vitest";
import { compareModels, describeWhen, estimateCost, findModels, fxRate, listProviders, modelDetail, resolveModel, ToolError } from "../src/core.js";
import { fixture } from "./helpers.js";

const data = fixture();
const m = (q: string) => resolveModel(data, q);
const est = (q: string, o: Parameters<typeof estimateCost>[2]) => estimateCost(data, m(q), o);

describe("resolveModel", () => {
  it("finds by id, key, alias, dated snapshot, display name and case", () => {
    expect(m("claude-haiku-5-5").key).toBe("anthropic/claude-haiku-5-5");
    expect(m("anthropic/claude-haiku-5-5").key).toBe("anthropic/claude-haiku-5-5");
    expect(m("claude-sonnet-4-5").key).toBe("anthropic/claude-sonnet-4-5-20250929");
    expect(m("gpt-5.5-2026-04-23").key).toBe("openai/gpt-5.5");
    expect(m("openai/gpt-5.5-2026-04-23").key).toBe("openai/gpt-5.5");
    expect(m("GPT-5.5").key).toBe("openai/gpt-5.5");
    expect(m("Claude Haiku 5.5").key).toBe("anthropic/claude-haiku-5-5");
    expect(m("models/gemini-4-carbon").key).toBe("google/gemini-4-carbon");
  });

  it("suggests close names when nothing matches", () => {
    try {
      m("claude-haiku");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ToolError);
      expect((err as ToolError).details.suggestions).toContain("anthropic/claude-haiku-5-5");
    }
  });

  it("rejects an unknown provider and respects a known one", () => {
    expect(() => resolveModel(data, "gpt-5.5", "nope")).toThrow(/Unknown provider/);
    expect(() => resolveModel(data, "gpt-5.5", "anthropic")).toThrow(/No model/);
    expect(resolveModel(data, "gpt-5.5", "openai").key).toBe("openai/gpt-5.5");
  });
});

describe("currency", () => {
  it("converts through per_usd", () => {
    expect(fxRate(data.fx, "USD", "USD")).toBe(1);
    expect(fxRate(data.fx, "USD", "CNY")).toBeCloseTo(6.654376, 6);
    expect(fxRate(data.fx, "CNY", "EUR")).toBeCloseTo(0.912659 / 6.654376, 9);
    expect(fxRate(data.fx, "USD", "JPY")).toBeNull();
  });

  it("marks converted prices as approximate with the rate date", () => {
    const d = modelDetail(m("claude-haiku-5-5"), data.fx, { currency: "CNY" });
    const first = d.prices[0]!;
    expect(first.currency).toBe("USD");
    expect(first.input).toBe(0.1);
    expect(first.converted).toMatchObject({ approx: true, currency: "CNY", fx_date: "2026-11-27" });
    expect(first.converted!.input).toBeCloseTo(0.6654376, 6);
    expect(modelDetail(m("claude-haiku-5-5"), data.fx).prices[0]!.converted).toBeUndefined();
  });
});

describe("modelDetail", () => {
  it("returns rows, tiers, upcoming prices, source and verified date", () => {
    const d = modelDetail(m("gemini-4-carbon"), data.fx);
    expect(d.tiers).toEqual(["standard", "batch", "flex", "priority"]);
    expect(d.upcoming[0]).toMatchObject({ from: "2026-12-01", input: 4 });
    expect(d.prices[0]!.source).toMatch(/^https:\/\//);
    expect(d.verified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(modelDetail(m("gpt-5.5"), data.fx, { tier: "batch" }).prices.every((p) => p.tier === "batch")).toBe(true);
  });

  it("describes bands", () => {
    expect(describeWhen({ input_tokens_gt: 128000, input_tokens_lte: 256000, output_tokens_gt: null, output_tokens_lte: null, mode: "thinking", time: null })).toBe(
      "input 128K–256K tokens, thinking mode",
    );
  });
});

describe("estimateCost", () => {
  it("prices uncached input, cache hits and output", () => {
    const e = est("claude-haiku-5-5", { input_tokens: 50_000, cached_input_tokens: 20_000, output_tokens: 1_000 });
    expect(e.currency).toBe("USD");
    expect(e.total).toBeCloseTo(0.003 + 0.0002 + 0.0005, 9);
    expect(e.variants[0]!.lines.map((l) => l.component)).toEqual(["input", "cached_input", "output"]);
    expect(e.source).toMatch(/^https:\/\//);
  });

  it("switches to the long-context band", () => {
    expect(est("claude-haiku-5-5", { input_tokens: 200_000, output_tokens: 0 }).total).toBeCloseTo(0.1, 9);
    expect(est("claude-haiku-5-5", { input_tokens: 100_000, output_tokens: 0 }).total).toBeCloseTo(0.01, 9);
  });

  it("uses batch prices and charges missing cache-read prices at the input price with a note", () => {
    const e = est("claude-haiku-5-5", { input_tokens: 200_000, cached_input_tokens: 50_000, output_tokens: 0, tier: "batch" });
    expect(e.total).toBeCloseTo(0.05, 9);
    expect(e.variants[0]!.notes.join(" ")).toMatch(/upper bound/);
  });

  it("uses the long cache-write price when asked", () => {
    expect(est("claude-haiku-5-5", { input_tokens: 10_000, cache_write_tokens: 10_000, cache_write_ttl: "long", output_tokens: 0 }).total).toBeCloseTo(0.002, 9);
    expect(est("claude-haiku-5-5", { input_tokens: 10_000, cache_write_tokens: 10_000, output_tokens: 0 }).total).toBeCloseTo(0.00125, 9);
  });

  it("multiplies by requests", () => {
    expect(est("claude-haiku-5-5", { input_tokens: 1_000, output_tokens: 0, requests: 1_000 }).total).toBeCloseTo(0.1, 9);
  });

  it("applies output-token bands", () => {
    expect(est("glm-4.7", { input_tokens: 1_000, output_tokens: 100 }).total).toBeCloseTo(0.0028, 9);
    expect(est("glm-4.7", { input_tokens: 1_000, output_tokens: 500 }).total).toBeCloseTo(0.01, 9);
  });

  it("returns all variants with a range when mode or time is not given", () => {
    const e = est("deepseek-flash", { input_tokens: 1_000_000, output_tokens: 1_000_000 });
    expect(e.total).toBeNull();
    expect(e.variants).toHaveLength(2);
    expect(e.range).toEqual({ min: 5, max: 10 });
    const peak = est("deepseek-flash", { input_tokens: 1_000_000, output_tokens: 1_000_000, time: "peak", currency: "USD" });
    expect(peak.total).toBe(10);
    expect(peak.currency).toBe("CNY");
    expect(peak.variants[0]!.converted).toMatchObject({ approx: true, currency: "USD", fx_date: "2026-11-27" });
    expect(peak.variants[0]!.converted!.total).toBeCloseTo(10 / 6.654376, 5);
    expect(est("deepseek-flash", { input_tokens: 1_000_000, output_tokens: 1_000_000, time: "off-peak" }).total).toBe(5);
  });

  it("picks mode and region", () => {
    expect(est("qwen-plus", { input_tokens: 100_000, output_tokens: 10_000, mode: "thinking" }).total).toBeCloseTo(0.16, 9);
    const intl = est("qwen-plus", { input_tokens: 100_000, output_tokens: 10_000, mode: "thinking", region: "intl" });
    expect(intl.currency).toBe("USD");
    expect(intl.total).toBeCloseTo(0.08, 9);
  });

  it("explains impossible requests", () => {
    expect(() => est("gpt-5.5", { input_tokens: 300_000, output_tokens: 0, tier: "fast" })).toThrow(/No fast price/);
    expect(() => est("claude-haiku-5-5", { input_tokens: 10, output_tokens: 0, tier: "flex" })).toThrow(/no "flex" tier/);
    expect(() => est("claude-haiku-5-5", { input_tokens: 10, cached_input_tokens: 20, output_tokens: 0 })).toThrow(/cannot exceed/);
    expect(() => est("qwen-plus", { input_tokens: 2_000_000, output_tokens: 0 })).toThrow(/Listed bands/);
  });

  it("mentions announced price changes", () => {
    expect(est("gemini-4-carbon", { input_tokens: 1, output_tokens: 1 }).notes.join(" ")).toMatch(/from 2026-12-01/);
  });
});

describe("findModels", () => {
  it("filters by capabilities and converted price, sorted by output price", () => {
    const r = findModels(data, { requires: ["vision", "tools"], max_input_price: 1, currency: "USD", sort_by: "output_price" });
    expect(r.models.map((x) => x.key)).toEqual(["anthropic/claude-haiku-5-5", "deepseek/deepseek-flash"]);
    expect(r.models[1]!.compare).toMatchObject({ currency: "USD", approx: true });
  });

  it("hides legacy and deprecated models unless asked", () => {
    expect(findModels(data, {}).models.some((x) => x.key === "openai/gpt-5.5")).toBe(false);
    expect(findModels(data, { status: ["legacy"] }).models.map((x) => x.key)).toEqual(expect.arrayContaining(["openai/gpt-5.5", "alibaba/qwen-plus"]));
  });

  it("treats unknown capabilities as not matching", () => {
    expect(findModels(data, { requires: ["vision"], status: ["legacy"] }).models.some((x) => x.key === "alibaba/qwen-plus")).toBe(false);
  });

  it("sorts by context window descending and limits", () => {
    const r = findModels(data, { sort_by: "context_window", limit: 1, status: ["active", "legacy", "deprecated"] });
    expect(r.total_matches).toBeGreaterThan(1);
    expect(r.models).toHaveLength(1);
    expect(r.models[0]!.key).toBe("openai/gpt-5.5");
  });

  it("filters by provider and text", () => {
    expect(findModels(data, { provider: "anthropic" }).models.map((x) => x.provider)).toEqual(["anthropic"]);
    expect(findModels(data, { query: "flash" }).models.map((x) => x.key)).toEqual(["deepseek/deepseek-flash"]);
  });
});

describe("compareModels", () => {
  it("keeps a shared original currency", () => {
    const r = compareModels(data, [m("claude-haiku-5-5"), m("gpt-5.5")], {});
    expect(r.currency).toBe("USD");
    expect(r.fx).toBeUndefined();
    expect(r.cheapest_input).toBe("anthropic/claude-haiku-5-5");
  });

  it("converts mixed currencies to USD and compares workloads", () => {
    const r = compareModels(data, [m("claude-haiku-5-5"), m("deepseek-flash")], { usage: { input_tokens: 1_000_000, output_tokens: 0 } });
    expect(r.currency).toBe("USD");
    expect(r.fx).toMatchObject({ approx: true, date: "2026-11-27" });
    const ds = r.models.find((x) => x.key === "deepseek/deepseek-flash")!;
    expect(ds.approx).toBe(true);
    expect(ds.estimate!.range).not.toBeNull();
    expect(r.cheapest_workload).toBe("deepseek/deepseek-flash");
  });
});

describe("listProviders", () => {
  it("lists providers with counts and fx", () => {
    const r = listProviders(data);
    expect(r.total_models).toBe(data.models.length);
    expect(r.providers.find((p) => p.id === "anthropic")!.model_count).toBe(2);
    expect(listProviders(data, "cn").providers.every((p) => p.region === "cn")).toBe(true);
    expect(r.fx.date).toBe("2026-11-27");
  });
});
