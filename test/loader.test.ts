import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { optionsFromEnv, PricebookLoader } from "../src/loader.js";
import { FIXTURE_PATH, rawFixture } from "./helpers.js";

const HOUR = 3600_000;

function fakeFetch(responses: Array<unknown | Error>) {
  let calls = 0;
  const impl = (async () => {
    const r = responses[Math.min(calls, responses.length - 1)];
    calls++;
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { impl, calls: () => calls };
}

const tmp = () => mkdtempSync(join(tmpdir(), "pricebook-test-"));
const live = () => ({ ...rawFixture(), generated_at: "2030-01-01T00:00:00Z" });

describe("PricebookLoader", () => {
  it("fetches live data and reuses it within the TTL", async () => {
    let now = 1_000_000;
    const f = fakeFetch([live()]);
    const loader = new PricebookLoader({ fetchImpl: f.impl, cacheDir: tmp(), snapshotPath: FIXTURE_PATH, now: () => now, ttlMs: HOUR });
    const a = await loader.get();
    expect(a.meta.origin).toBe("live");
    expect(a.meta.generated_at).toBe("2030-01-01T00:00:00Z");
    expect(a.meta.warning).toBeUndefined();
    now += HOUR / 2;
    await loader.get();
    expect(f.calls()).toBe(1);
    now += HOUR;
    await loader.get();
    expect(f.calls()).toBe(2);
  });

  it("shares one fetch between concurrent calls", async () => {
    const f = fakeFetch([live()]);
    const loader = new PricebookLoader({ fetchImpl: f.impl, cacheDir: null, snapshotPath: FIXTURE_PATH });
    await Promise.all([loader.get(), loader.get(), loader.get()]);
    expect(f.calls()).toBe(1);
  });

  it("falls back to the bundled snapshot and says how old it is", async () => {
    const f = fakeFetch([new Error("getaddrinfo ENOTFOUND")]);
    const loader = new PricebookLoader({ fetchImpl: f.impl, cacheDir: tmp(), snapshotPath: FIXTURE_PATH });
    const r = await loader.get();
    expect(r.meta.origin).toBe("bundled-snapshot");
    expect(r.meta.warning).toMatch(/snapshot bundled/);
    expect(r.meta.warning).toContain(String(rawFixture().generated_at));
    expect(r.meta.warning).toMatch(/ENOTFOUND/);
    expect(r.data.models.length).toBeGreaterThan(0);
  });

  it("does not retry a failed fetch on every call", async () => {
    let now = 0;
    const f = fakeFetch([new Error("down")]);
    const loader = new PricebookLoader({ fetchImpl: f.impl, cacheDir: null, snapshotPath: FIXTURE_PATH, now: () => now });
    await loader.get();
    await loader.get();
    expect(f.calls()).toBe(1);
    now += 6 * 60_000;
    await loader.get();
    expect(f.calls()).toBe(2);
  });

  it("uses a fresh disk cache across restarts without fetching", async () => {
    const dir = tmp();
    await new PricebookLoader({ fetchImpl: fakeFetch([live()]).impl, cacheDir: dir, snapshotPath: FIXTURE_PATH }).get();
    const f = fakeFetch([new Error("should not be called")]);
    const r = await new PricebookLoader({ fetchImpl: f.impl, cacheDir: dir, snapshotPath: FIXTURE_PATH }).get();
    expect(r.meta.origin).toBe("disk-cache");
    expect(r.meta.generated_at).toBe("2030-01-01T00:00:00Z");
    expect(f.calls()).toBe(0);
  });

  it("prefers a stale disk cache over the snapshot when offline from the network", async () => {
    const dir = tmp();
    await new PricebookLoader({ fetchImpl: fakeFetch([live()]).impl, cacheDir: dir, snapshotPath: FIXTURE_PATH }).get();
    const old = new Date(Date.now() - 5 * HOUR);
    utimesSync(join(dir, "models.json"), old, old);
    const r = await new PricebookLoader({ fetchImpl: fakeFetch([new Error("down")]).impl, cacheDir: dir, snapshotPath: FIXTURE_PATH }).get();
    expect(r.meta.origin).toBe("disk-cache");
    expect(r.meta.warning).toMatch(/cached data from 2030-01-01/);
  });

  it("falls back when the live dataset has a version it does not understand", async () => {
    const f = fakeFetch([{ ...live(), version: 2 }]);
    const r = await new PricebookLoader({ fetchImpl: f.impl, cacheDir: null, snapshotPath: FIXTURE_PATH }).get();
    expect(r.meta.origin).toBe("bundled-snapshot");
    expect(r.meta.warning).toMatch(/version 2 is not supported/);
  });

  it("never fetches in offline mode", async () => {
    const f = fakeFetch([live()]);
    const r = await new PricebookLoader({ fetchImpl: f.impl, cacheDir: null, offline: true, snapshotPath: FIXTURE_PATH }).get();
    expect(f.calls()).toBe(0);
    expect(r.meta.origin).toBe("bundled-snapshot");
    expect(r.meta.warning).toMatch(/offline/);
  });

  it("ignores a corrupt disk cache", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "models.json"), "{not json");
    const r = await new PricebookLoader({ fetchImpl: fakeFetch([live()]).impl, cacheDir: dir, snapshotPath: FIXTURE_PATH }).get();
    expect(r.meta.origin).toBe("live");
  });
});

describe("optionsFromEnv", () => {
  it("reads environment variables and flags", () => {
    const o = optionsFromEnv({ LLM_PRICEBOOK_TTL: "60", LLM_PRICEBOOK_CACHE_DIR: "none", LLM_PRICEBOOK_URL: "https://example.org/m.json" }, []);
    expect(o).toMatchObject({ ttlMs: 60_000, cacheDir: null, url: "https://example.org/m.json", offline: false });
    expect(optionsFromEnv({}, ["--offline"]).offline).toBe(true);
    expect(optionsFromEnv({ LLM_PRICEBOOK_OFFLINE: "1" }, []).offline).toBe(true);
    expect(optionsFromEnv({}, []).ttlMs).toBe(3600_000);
  });
});
