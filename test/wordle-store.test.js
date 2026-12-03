const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { WordleStore } = require("../db/wordleStore");

function withTempStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-store-test-"));
  const dbPath = path.join(dir, "wordle.sqlite");
  try {
    return fn({ dir, dbPath });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("WordleStore SQLite persistence (FUR-324)", () => {
  test("initializes cleanly on a fresh SQLite file and reopens idempotently", () => {
    withTempStore(({ dbPath }) => {
      const store1 = new WordleStore({ dbPath });
      const saved = store1.upsertConfig({
        guildId: "g1",
        channelId: "c1",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });
      expect(saved).toMatchObject({
        guildId: "g1",
        channelId: "c1",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
        lastPromptDate: null,
        lastPickerId: null,
      });
      store1.close();

      // Reopen on existing DB (migration idempotency)
      const store2 = new WordleStore({ dbPath });
      expect(store2.getConfig("g1")).toMatchObject({
        guildId: "g1",
        channelId: "c1",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });
      store2.close();
    });
  });

  test("dedupes per (guildId, userId, puzzleDate), replaces on live upsert, and deletes by messageId", () => {
    withTempStore(({ dbPath }) => {
      const store = new WordleStore({ dbPath });
      try {
        store.upsertResult({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-03",
          nytNumber: null,
          score: 5,
          hardMode: false,
          startWord: "DEVIL",
          remaining: [14855, 233, 21, 9, 2],
          messageId: "m1",
          source: "scoredle",
          createdAt: 1000,
        });

        // Re-paste replaces existing entry for same user/day
        store.upsertResult({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-03",
          nytNumber: 1234,
          score: 4,
          hardMode: true,
          startWord: null,
          remaining: null,
          messageId: "m2",
          source: "nyt",
          createdAt: 2000,
        });

        const rows = store.getResultsForUser("g1", "u1");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          score: 4,
          hardMode: true,
          nytNumber: 1234,
          messageId: "m2",
          source: "nyt",
        });

        // Backfill insertIfAbsent does NOT overwrite existing live entry
        const inserted = store.insertResultIfAbsent({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-03",
          nytNumber: null,
          score: 6,
          hardMode: false,
          startWord: "CRANE",
          remaining: [14855, 500],
          messageId: "m-old",
          source: "scoredle",
          createdAt: 500,
        });
        expect(inserted).toBe(false);
        expect(store.getResultsForUser("g1", "u1")[0].messageId).toBe("m2");

        // Deleting original message removes the entry
        expect(store.deleteResultByMessageId("g1", "m2")).toBe(1);
        expect(store.getResultsForUser("g1", "u1")).toHaveLength(0);
      } finally {
        store.close();
      }
    });
  });

  test("returns active users only within the cutoff date window", () => {
    withTempStore(({ dbPath }) => {
      const store = new WordleStore({ dbPath });
      try {
        store.upsertResult({
          guildId: "g1",
          userId: "old-user",
          puzzleDate: "2026-11-10",
          score: 4,
          hardMode: false,
          messageId: "m-old",
          source: "nyt",
          createdAt: 100,
        });
        store.upsertResult({
          guildId: "g1",
          userId: "active-user",
          puzzleDate: "2026-12-01",
          score: 3,
          hardMode: false,
          messageId: "m-new",
          source: "nyt",
          createdAt: 200,
        });

        expect(store.getActiveUserIds("g1", "2026-11-20")).toEqual(["active-user"]);
      } finally {
        store.close();
      }
    });
  });
});
