import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { PricebookLoader } from "../src/loader.js";
import { createServer } from "../src/server.js";
import { FIXTURE_PATH } from "./helpers.js";

let client: Client;

beforeAll(async () => {
  const loader = new PricebookLoader({ offline: true, cacheDir: null, snapshotPath: FIXTURE_PATH });
  const server = createServer(loader);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
});

type Body = Record<string, any>;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: r.isError === true, body: r.structuredContent as Body, text: (r.content as Array<{ text: string }>)[0]!.text };
};

describe("MCP server", () => {
  it("lists the five read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["compare_models", "estimate_cost", "find_models", "get_model_price", "list_providers"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("answers get_model_price with data provenance", async () => {
    const r = await call("get_model_price", { model: "claude-sonnet-4-5" });
    expect(r.isError).toBe(false);
    expect(r.body.model.key).toBe("anthropic/claude-sonnet-4-5-20250929");
    expect(r.body.data).toMatchObject({ origin: "bundled-snapshot", version: 1 });
    expect(JSON.parse(r.text)).toEqual(r.body);
  });

  it("answers estimate_cost, find_models, compare_models and list_providers", async () => {
    expect((await call("estimate_cost", { model: "claude-haiku-5-5", input_tokens: 1000, output_tokens: 1000 })).body.total).toBeCloseTo(0.0006, 9);
    expect((await call("find_models", { requires: ["vision"], sort_by: "output_price" })).body.models.length).toBeGreaterThan(0);
    expect((await call("compare_models", { models: ["gpt-5.5", "claude-haiku-5-5"] })).body.models).toHaveLength(2);
    expect((await call("list_providers")).body.providers.length).toBeGreaterThan(0);
  });

  it("returns errors as tool errors with suggestions", async () => {
    const r = await call("get_model_price", { model: "claude-haiku" });
    expect(r.isError).toBe(true);
    expect(r.body.suggestions).toContain("anthropic/claude-haiku-5-5");
  });
});
