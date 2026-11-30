import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeDataset } from "./normalize.js";
import type { Dataset, LoadedData, Origin } from "./types.js";

export const DEFAULT_URL = "https://lynshen-team.github.io/ai-almanac/prices/v1/models.json";
export const DEFAULT_TTL_SECONDS = 3600;
const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export const SNAPSHOT_PATH = fileURLToPath(new URL("../data/snapshot.json", import.meta.url));

export interface LoaderOptions {
  url?: string;
  /** How long fetched data is reused before fetching again. */
  ttlMs?: number;
  /** Never touch the network; use the disk cache or the bundled snapshot. */
  offline?: boolean;
  /** Directory for the on-disk cache; null disables it. */
  cacheDir?: string | null;
  snapshotPath?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface Entry {
  data: Dataset;
  origin: Origin;
  fetchedAt: number | null;
  /** When to try the network again. */
  refreshAt: number;
  warning?: string;
}

export function defaultCacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "llm-pricebook-mcp");
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env, argv: string[] = []): LoaderOptions {
  const ttl = Number(env.LLM_PRICEBOOK_TTL);
  const cacheDir = env.LLM_PRICEBOOK_CACHE_DIR;
  return {
    url: env.LLM_PRICEBOOK_URL || DEFAULT_URL,
    ttlMs: (Number.isFinite(ttl) && ttl >= 0 ? ttl : DEFAULT_TTL_SECONDS) * 1000,
    offline: argv.includes("--offline") || /^(1|true|yes)$/i.test(env.LLM_PRICEBOOK_OFFLINE ?? ""),
    cacheDir: cacheDir === "none" ? null : cacheDir || defaultCacheDir(),
  };
}

export class PricebookLoader {
  private readonly url: string;
  private readonly ttlMs: number;
  private readonly offline: boolean;
  private readonly cacheFile: string | null;
  private readonly snapshotPath: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private entry: Entry | null = null;
  private inflight: Promise<Entry> | null = null;

  constructor(opts: LoaderOptions = {}) {
    this.url = opts.url ?? DEFAULT_URL;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_SECONDS * 1000;
    this.offline = opts.offline ?? false;
    const dir = opts.cacheDir === undefined ? defaultCacheDir() : opts.cacheDir;
    this.cacheFile = dir ? join(dir, "models.json") : null;
    this.snapshotPath = opts.snapshotPath ?? SNAPSHOT_PATH;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  async get(): Promise<LoadedData> {
    if (!this.entry || this.now() >= this.entry.refreshAt) {
      this.inflight ??= this.load().finally(() => {
        this.inflight = null;
      });
      this.entry = await this.inflight;
    }
    const e = this.entry;
    return {
      data: e.data,
      meta: {
        origin: e.origin,
        url: this.url,
        generated_at: e.data.generated_at,
        fetched_at: e.fetchedAt === null ? null : new Date(e.fetchedAt).toISOString(),
        version: e.data.version,
        license: e.data.license,
        homepage: e.data.homepage,
        ...(e.warning ? { warning: e.warning } : {}),
      },
    };
  }

  private async load(): Promise<Entry> {
    const now = this.now();
    const disk = await this.readDisk();
    if (disk && now - disk.fetchedAt < this.ttlMs) {
      return { data: disk.data, origin: "disk-cache", fetchedAt: disk.fetchedAt, refreshAt: disk.fetchedAt + this.ttlMs };
    }

    let failure: string;
    if (this.offline) {
      failure = "offline mode is on";
    } else {
      try {
        const data = await this.fetchLive();
        await this.writeDisk(data);
        return { data, origin: "live", fetchedAt: now, refreshAt: now + this.ttlMs };
      } catch (err) {
        failure = `could not fetch ${this.url}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    const retry = this.offline ? Number.POSITIVE_INFINITY : now + Math.min(this.ttlMs, RETRY_AFTER_FAILURE_MS);
    const previous = this.entry && this.entry.origin !== "bundled-snapshot" ? this.entry : null;
    const stale = previous ?? (disk ? { data: disk.data, origin: "disk-cache" as const, fetchedAt: disk.fetchedAt } : null);
    if (stale) {
      return {
        ...stale,
        refreshAt: retry,
        warning: `Using cached data from ${stale.data.generated_at ?? "an unknown date"} (${failure}).`,
      };
    }
    const data = await this.readSnapshot();
    return {
      data,
      origin: "bundled-snapshot",
      fetchedAt: null,
      refreshAt: retry,
      warning: `Using the snapshot bundled with this package, generated ${data.generated_at ?? "on an unknown date"}; prices may have changed since (${failure}).`,
    };
  }

  private async fetchLive(): Promise<Dataset> {
    const res = await this.fetchImpl(this.url, {
      headers: { accept: "application/json", "user-agent": "llm-pricebook-mcp" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return normalizeDataset(await res.json());
  }

  private async readDisk(): Promise<{ data: Dataset; fetchedAt: number } | null> {
    if (!this.cacheFile) return null;
    try {
      const [text, info] = await Promise.all([readFile(this.cacheFile, "utf8"), stat(this.cacheFile)]);
      return { data: normalizeDataset(JSON.parse(text)), fetchedAt: info.mtimeMs };
    } catch {
      return null;
    }
  }

  private async writeDisk(data: Dataset): Promise<void> {
    if (!this.cacheFile) return;
    try {
      await mkdir(dirname(this.cacheFile), { recursive: true });
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data));
      await rename(tmp, this.cacheFile);
    } catch {
      // A read-only home directory must not break the server.
    }
  }

  private async readSnapshot(): Promise<Dataset> {
    return normalizeDataset(JSON.parse(await readFile(this.snapshotPath, "utf8")));
  }
}
