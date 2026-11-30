import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeDataset } from "../src/normalize.js";

export const FIXTURE_PATH = fileURLToPath(new URL("./fixtures/models.json", import.meta.url));
export const rawFixture = () => JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as Record<string, unknown>;
export const fixture = () => normalizeDataset(rawFixture());
