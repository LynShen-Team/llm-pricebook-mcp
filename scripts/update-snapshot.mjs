// Refresh data/snapshot.json from the live dataset. The display-only `converted` blocks are dropped to keep the
// package small; the server converts currencies itself from `fx`.
import { writeFile } from "node:fs/promises";

const url = process.env.LLM_PRICEBOOK_URL || "https://lynshen-team.github.io/ai-almanac/prices/v1/models.json";
const res = await fetch(url, { headers: { "user-agent": "llm-pricebook-mcp" } });
if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
const data = await res.json();
if (data.version !== 1 || !Array.isArray(data.models) || data.models.length === 0) {
  throw new Error(`Unexpected dataset (version ${data.version}, ${data.models?.length} models)`);
}
for (const m of data.models) {
  for (const p of [...(m.prices ?? []), ...(m.upcoming ?? [])]) delete p.converted;
}
await writeFile(new URL("../data/snapshot.json", import.meta.url), JSON.stringify(data) + "\n");
console.log(`snapshot: ${data.models.length} models, generated ${data.generated_at}`);
