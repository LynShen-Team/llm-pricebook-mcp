#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_TTL_SECONDS, DEFAULT_URL, optionsFromEnv, PricebookLoader } from "./loader.js";
import { createServer, SERVER_VERSION } from "./server.js";

const argv = process.argv.slice(2);

if (argv.includes("--help") || argv.includes("-h")) {
  process.stdout.write(`llm-pricebook-mcp ${SERVER_VERSION}
MCP server (stdio) for official LLM API prices from the llm-pricebook dataset.

Usage: npx -y llm-pricebook-mcp [--offline]

  --offline                 Never fetch; use the cached copy or the bundled snapshot.

Environment:
  LLM_PRICEBOOK_URL         Dataset URL (default ${DEFAULT_URL})
  LLM_PRICEBOOK_TTL         Seconds to reuse fetched data (default ${DEFAULT_TTL_SECONDS})
  LLM_PRICEBOOK_OFFLINE=1   Same as --offline
  LLM_PRICEBOOK_CACHE_DIR   Disk cache directory, or "none" (default ~/.cache/llm-pricebook-mcp)
`);
  process.exit(0);
}
if (argv.includes("--version") || argv.includes("-v")) {
  process.stdout.write(`${SERVER_VERSION}\n`);
  process.exit(0);
}

const server = createServer(new PricebookLoader(optionsFromEnv(process.env, argv)));
await server.connect(new StdioServerTransport());
