const { afterEach, describe, expect, test } = require("bun:test");
const GoogleSearch = require("../modules/GoogleSearch");

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("GoogleSearch", () => {
  test("returns empty results and logs a friendly warning without calling fetch when key or cx is missing", async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error("fetch should not be called");
    };

    const warnings = [];
    const logger = { warn: (msg) => warnings.push(msg) };

    for (const options of [
      undefined,
      {},
      { key: "", cx: "" },
      { key: "   ", cx: "engine-id" },
      { key: "api-key", cx: "" },
    ]) {
      const client = new GoogleSearch(
        options ? { ...options, logger } : { logger }
      );
      expect(await client.getGoogleImgs("number 7", false)).toEqual([]);
      expect(await client.getRandomGoogleImg("number 7", false)).toBeNull();
    }

    expect(fetchCalls).toBe(0);
    expect(warnings.length).toBe(10);
    expect(warnings[0]).toContain("not configured");
  });

  test("falls back to logger.log(..., 'warn') when logger.warn is unavailable", async () => {
    const logged = [];
    const client = new GoogleSearch({
      key: "",
      cx: "",
      logger: { log: (msg, level) => logged.push({ msg, level }) },
    });

    const result = await client.getRandomGoogleImg("number 4", false);
    expect(result).toBeNull();
    expect(logged).toHaveLength(1);
    expect(logged[0].level).toBe("warn");
    expect(logged[0].msg).toContain("not configured");
  });

  test("returns null and warns gracefully when Google CSE returns a non-OK response", async () => {
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: { code: 400, message: "API key not valid." },
      }),
    });

    const warnings = [];
    const client = new GoogleSearch({
      key: "bad-key",
      cx: "engine-id",
      logger: { warn: (msg) => warnings.push(msg) },
    });

    const result = await client.getRandomGoogleImg("number 12", false);
    expect(result).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("API key not valid.");
  });

  test("returns null without throwing when Google CSE returns no items", async () => {
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    });

    const client = new GoogleSearch({
      key: "valid-key",
      cx: "engine-id",
      logger: { warn: () => {} },
    });

    expect(await client.getRandomGoogleImg("obscure query", false)).toBeNull();
  });

  test("returns a result item and sends a valid 1-indexed start param when configured", async () => {
    let requestedUrl = null;
    globalThis.fetch = async (url) => {
      requestedUrl = new URL(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ link: "https://example.test/number-7.png" }],
        }),
      };
    };

    const client = new GoogleSearch({
      key: "valid-key",
      cx: "engine-id",
      logger: { warn: () => {} },
    });

    const result = await client.getRandomGoogleImg("number 7", false, true);
    expect(result).toEqual({ link: "https://example.test/number-7.png" });
    expect(requestedUrl).not.toBeNull();
    expect(requestedUrl.searchParams.get("key")).toBe("valid-key");
    expect(requestedUrl.searchParams.get("cx")).toBe("engine-id");
    expect(requestedUrl.searchParams.get("q")).toBe("number 7");
    const start = Number(requestedUrl.searchParams.get("start"));
    expect(start).toBeGreaterThanOrEqual(1);
    expect(start).toBeLessThanOrEqual(25);
  });
});
