// Smoke test against the real, live models.json: start the built server over stdio and call every tool.
// Usage: npm run build && node scripts/smoke.mjs
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = new URL("../dist/index.js", import.meta.url).pathname;
let failed = 0;
const check = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) failed++;
};

async function connect(env) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...process.env, LLM_PRICEBOOK_CACHE_DIR: mkdtempSync(join(tmpdir(), "pricebook-smoke-")), ...env },
    stderr: "inherit",
  });
  const client = new Client({ name: "smoke", version: "0" });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, body: r.structuredContent };
  };
  return { client, call };
}

// 1. Live data
{
  const { client, call } = await connect({});
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  check(tools.join() === "compare_models,estimate_cost,find_models,get_model_price,list_providers", `tools: ${tools.join(", ")}`);

  const prov = await call("list_providers");
  check(!prov.isError && prov.body.data.origin === "live", `list_providers from live data (${prov.body.data.origin}, generated ${prov.body.data.generated_at})`);
  check(prov.body.total_providers >= 10 && prov.body.total_models >= 100, `${prov.body.total_providers} providers, ${prov.body.total_models} models`);

  const found = await call("find_models", { requires: ["tools"], sort_by: "input_price", limit: 50 });
  check(!found.isError && found.body.models.length > 0, `find_models: ${found.body.total_matches} with tools`);
  const prices = found.body.models.map((m) => m.compare.input).filter((x) => x !== null);
  check(prices.every((p, i) => i === 0 || prices[i - 1] <= p), "find_models sorted by input price");

  const pick = found.body.models.slice(0, 3).map((m) => m.key);
  for (const key of pick) {
    const d = await call("get_model_price", { model: key, currency: "EUR" });
    check(!d.isError && d.body.model.key === key && d.body.model.prices.length > 0, `get_model_price ${key}`);
    check(typeof d.body.model.verified === "string" && /^https?:\/\//.test(d.body.model.prices[0].source ?? ""), `  source + verified date present`);
    const e = await call("estimate_cost", { model: key, input_tokens: 10000, output_tokens: 1000, currency: "USD" });
    check(!e.isError && (e.body.total !== null || e.body.range !== null), `estimate_cost ${key}: ${e.body.total ?? JSON.stringify(e.body.range)} ${e.body.currency}`);
  }

  // Alias lookup: a model with an alias must resolve through it.
  const all = await call("find_models", { status: ["active", "preview", "legacy", "deprecated"], limit: 100 });
  let aliasChecked = false;
  for (const m of all.body.models) {
    const d = await call("get_model_price", { model: m.key });
    const alias = d.body.model?.aliases?.[0];
    if (!alias) continue;
    const viaAlias = await call("get_model_price", { model: alias, provider: m.provider });
    check(!viaAlias.isError && viaAlias.body.model.key === m.key, `alias ${alias} -> ${m.key}`);
    aliasChecked = true;
    break;
  }
  check(aliasChecked, "found a model with an alias");

  const cmp = await call("compare_models", { models: pick.slice(0, 2), input_tokens: 100000, output_tokens: 2000 });
  check(!cmp.isError && cmp.body.models.length === 2, `compare_models ${pick.slice(0, 2).join(" vs ")} -> cheapest workload ${cmp.body.cheapest_workload}`);

  const bad = await call("get_model_price", { model: "definitely-not-a-model-xyz" });
  check(bad.isError, "unknown model is a tool error");
  await client.close();
}

// 2. Network failure -> bundled snapshot
{
  const { client, call } = await connect({ LLM_PRICEBOOK_URL: "http://127.0.0.1:9/models.json" });
  const r = await call("list_providers");
  check(!r.isError && r.body.data.origin === "bundled-snapshot" && /snapshot/.test(r.body.data.warning ?? ""), `fallback to bundled snapshot (generated ${r.body.data.generated_at})`);
  await client.close();
}

if (failed) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("smoke test passed");
