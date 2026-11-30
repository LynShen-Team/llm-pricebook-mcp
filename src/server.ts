import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { compareModels, estimateCost, findModels, listProviders, modelDetail, resolveModel, ToolError } from "./core.js";
import type { PricebookLoader } from "./loader.js";
import { CAPABILITIES, CURRENCIES, STATUSES, TIERS } from "./types.js";
import type { LoadedData } from "./types.js";
import { readFileSync } from "node:fs";

export const SERVER_NAME = "llm-pricebook";
export const SERVER_VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const INSTRUCTIONS = `Official API prices of about 290 large language models from 29 makers (OpenAI, Anthropic, Google, xAI, Mistral, DeepSeek, Alibaba Qwen, ByteDance Doubao, Zhipu GLM, Moonshot Kimi, MiniMax, StepFun, Tencent, Baidu, Xiaomi, Cohere, Amazon Nova, Meta and more), from the open LLM API Prices dataset (ai-almanac).
All prices are per 1M tokens in the provider's own currency unless a conversion is requested; converted values are approximate (≈) and carry the exchange-rate date.
Every result names the official source page and the date the price was last verified. Use estimate_cost for request costs: it applies long-context bands, cache pricing and the batch/flex/priority tiers.`;

const currency = z.enum(CURRENCIES as [string, ...string[]]);
const tier = z.enum(TIERS as [string, ...string[]]);
const tokenCount = z.number().int().min(0);

function ok(payload: Record<string, unknown>, loaded: LoadedData): CallToolResult {
  const body = { ...payload, data: loaded.meta };
  return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }], structuredContent: body };
}

function fail(err: unknown, loaded?: LoadedData): CallToolResult {
  const body: Record<string, unknown> = {
    error: err instanceof Error ? err.message : String(err),
    ...(err instanceof ToolError ? err.details : {}),
    ...(loaded ? { data: loaded.meta } : {}),
  };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(body, null, 2) }], structuredContent: body };
}

async function run(loader: PricebookLoader, fn: (d: LoadedData) => Record<string, unknown>): Promise<CallToolResult> {
  let loaded: LoadedData | undefined;
  try {
    loaded = await loader.get();
    return ok(fn(loaded), loaded);
  } catch (err) {
    return fail(err, loaded);
  }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export function createServer(loader: PricebookLoader): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "get_model_price",
    {
      title: "Get model price",
      description:
        "Official API price of one model: every price row (tiers, long-context bands, regions, cache prices), announced future prices, context window, capabilities, source URL and verification date. " +
        'Accepts the API id ("gpt-5.5"), a dated snapshot or alias ("claude-sonnet-4-5-20250929"), a display name, or "provider/id".',
      inputSchema: {
        model: z.string().min(1).describe('Model id, alias, display name or "provider/id".'),
        provider: z.string().optional().describe('Provider id to disambiguate, e.g. "openai", "anthropic", "deepseek". See list_providers.'),
        tier: tier.optional().describe("Only return rows of this tier."),
        currency: currency.optional().describe("Also show prices converted to this currency (approximate, at the dataset's exchange rate). Default: original currency only."),
      },
      annotations: { title: "Get model price", ...readOnly },
    },
    ({ model, provider, tier, currency }) =>
      run(loader, ({ data }) => ({ model: modelDetail(resolveModel(data, model, provider), data.fx, { tier, currency }), unit: data.unit })),
  );

  server.registerTool(
    "find_models",
    {
      title: "Find models",
      description:
        "Search models by capability, price, context window, provider or name, sorted by price or size. " +
        'Example: requires ["vision","tools"], max_input_price 1, currency "USD", sort_by "output_price". ' +
        "Prices compared are each model's main price (standard tier, default region, lowest context band) per 1M tokens, converted to `currency` when needed.",
      inputSchema: {
        query: z.string().optional().describe("Text that must appear in the model key, name or an alias."),
        provider: z.string().optional().describe("Provider id, e.g. \"google\"."),
        requires: z.array(z.enum(CAPABILITIES as [string, ...string[]])).optional().describe("Capabilities the model must have: tools, vision, reasoning, prompt_caching."),
        max_input_price: z.number().min(0).optional().describe("Highest input price per 1M tokens, in `currency`."),
        max_output_price: z.number().min(0).optional().describe("Highest output price per 1M tokens, in `currency`."),
        currency: currency.optional().describe("Currency for price filters, sorting and the extra price columns. Default USD."),
        min_context_window: z.number().int().min(0).optional().describe("Smallest acceptable context window in tokens."),
        min_max_output: z.number().int().min(0).optional().describe("Smallest acceptable maximum output in tokens."),
        status: z.array(z.enum(STATUSES as [string, ...string[]])).optional().describe("Model statuses to include. Default active and preview."),
        sort_by: z.enum(["input_price", "output_price", "context_window", "max_output", "name"]).optional().describe("Default input_price."),
        order: z.enum(["asc", "desc"]).optional().describe("Default asc for prices and name, desc for sizes."),
        limit: z.number().int().min(1).max(100).optional().describe("Default 20."),
      },
      annotations: { title: "Find models", ...readOnly },
    },
    (args) => run(loader, ({ data }) => findModels(data, args as Parameters<typeof findModels>[1])),
  );

  server.registerTool(
    "compare_models",
    {
      title: "Compare models",
      description:
        "Side-by-side main prices, context windows and capabilities of 2–10 models in one currency. " +
        "Pass input_tokens/output_tokens (and optionally cached_input_tokens, tier) to also compare the cost of that workload.",
      inputSchema: {
        models: z.array(z.string().min(1)).min(2).max(10).describe('Model ids, aliases or "provider/id" keys.'),
        currency: currency.optional().describe("Currency to compare in. Default: the shared original currency, else USD (converted values are marked approx)."),
        input_tokens: tokenCount.optional().describe("Prompt tokens per request for a workload comparison (cached part included)."),
        output_tokens: tokenCount.optional().describe("Output tokens per request for a workload comparison."),
        cached_input_tokens: tokenCount.optional().describe("Part of input_tokens served from the prompt cache."),
        requests: z.number().int().min(1).optional().describe("Number of requests. Default 1."),
        tier: tier.optional().describe("Price tier for the workload. Default standard."),
      },
      annotations: { title: "Compare models", ...readOnly },
    },
    ({ models, currency, input_tokens, output_tokens, cached_input_tokens, requests, tier }) =>
      run(loader, ({ data }) => {
        const resolved = models.map((q) => resolveModel(data, q));
        const usage =
          input_tokens !== undefined || output_tokens !== undefined
            ? { input_tokens: input_tokens ?? 0, output_tokens: output_tokens ?? 0, cached_input_tokens, requests, tier }
            : undefined;
        return compareModels(data, resolved, { currency: currency as never, usage });
      }),
  );

  server.registerTool(
    "estimate_cost",
    {
      title: "Estimate cost",
      description:
        "Cost of a workload on one model from official prices. input_tokens is the whole prompt per request; cached_input_tokens and cache_write_tokens are the parts of it read from / written to the prompt cache. " +
        "The long-context band is chosen from the per-request token counts. Use tier for batch/flex/priority prices. " +
        "When a model has several prices for the same request (thinking vs non-thinking, peak vs off-peak) every variant is returned with a range unless mode/time pins one down.",
      inputSchema: {
        model: z.string().min(1).describe('Model id, alias, display name or "provider/id".'),
        provider: z.string().optional(),
        input_tokens: tokenCount.describe("Prompt tokens per request, cached part included."),
        output_tokens: tokenCount.describe("Output tokens per request (reasoning tokens included)."),
        cached_input_tokens: tokenCount.optional().describe("Prompt tokens per request read from the cache (cache hits)."),
        cache_write_tokens: tokenCount.optional().describe("Prompt tokens per request written to the cache."),
        cache_write_ttl: z.enum(["short", "long"]).optional().describe("Which cache-write price to use: short (default, e.g. 5 min) or long (e.g. 1 h)."),
        requests: z.number().int().min(1).optional().describe("Number of identical requests. Default 1."),
        tier: tier.optional().describe("standard (default), batch, flex, priority or fast."),
        region: z.string().optional().describe('Price region when the provider lists several, e.g. "intl". Default: the main region.'),
        mode: z.string().optional().describe('"thinking" or "non-thinking", for models priced by mode.'),
        time: z.enum(["peak", "off-peak"]).optional().describe("For models with time-of-day prices."),
        currency: currency.optional().describe("Also give the total converted to this currency (≈)."),
      },
      annotations: { title: "Estimate cost", ...readOnly },
    },
    ({ model, provider, ...usage }) =>
      run(loader, ({ data }) => estimateCost(data, resolveModel(data, model, provider), usage as Parameters<typeof estimateCost>[2])),
  );

  server.registerTool(
    "list_providers",
    {
      title: "List providers",
      description: "Providers in the dataset with model counts, official pricing pages and the exchange rates used for conversions.",
      inputSchema: {
        region: z.enum(["intl", "cn"]).optional().describe("Only international or only Chinese providers."),
      },
      annotations: { title: "List providers", ...readOnly },
    },
    ({ region }) => run(loader, ({ data }) => listProviders(data, region)),
  );

  return server;
}
