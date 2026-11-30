#!/bin/sh
# Build an MCP Bundle (.mcpb) for one-click install in Claude Desktop and for directories that take bundles.
set -eu
cd "$(dirname "$0")/.."
npm run build
rm -rf build/mcpb && mkdir -p build/mcpb
cp -R dist data manifest.json package.json package-lock.json README.md LICENSE build/mcpb/
(cd build/mcpb && npm ci --omit=dev --ignore-scripts --silent)
npx -y @anthropic-ai/mcpb@2.1.2 pack build/mcpb "build/llm-pricebook-mcp-$(node -p 'require("./package.json").version').mcpb"
