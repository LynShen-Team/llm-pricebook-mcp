import { describe, expect, it } from "vitest";
import { normalizeDataset, UnsupportedVersionError } from "../src/normalize.js";
import { rawFixture } from "./helpers.js";

describe("normalizeDataset", () => {
  it("reads the v1 fixture", () => {
    const d = normalizeDataset(rawFixture());
    expect(d.version).toBe(1);
    expect(d.models.length).toBe(7);
    expect(d.fx.per_usd.CNY).toBeGreaterThan(1);
  });

  it("fills missing optional fields and ignores unknown ones", () => {
    const d = normalizeDataset({
      version: 1,
      future_field: { x: 1 },
      models: [{ provider: "acme", id: "m1", prices: [{ currency: "USD", input: 1, output: 2, new_thing: true }] }],
    });
    const m = d.models[0]!;
    expect(m.key).toBe("acme/m1");
    expect(m.aliases).toEqual([]);
    expect(m.capabilities.vision).toBeNull();
    expect(m.prices[0]).toMatchObject({ tier: "standard", region: null, cache_read: null, when: null });
    expect(d.providers.map((p) => p.id)).toEqual(["acme"]);
    expect(d.fx.per_usd).toEqual({ USD: 1 });
  });

  it("treats a missing version as v1", () => {
    expect(normalizeDataset({ models: [{ provider: "a", id: "b", prices: [] }] }).version).toBe(1);
  });

  it("rejects unknown versions and empty data", () => {
    expect(() => normalizeDataset({ version: 2, models: [] })).toThrow(UnsupportedVersionError);
    expect(() => normalizeDataset({ version: 1, models: [] })).toThrow(/no models/);
    expect(() => normalizeDataset("x")).toThrow();
  });
});
