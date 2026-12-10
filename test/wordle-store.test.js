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

  test("tracks allTimeBackfillAt across reopens, preserves on same channel, and resets on channel change", () => {
    withTempStore(({ dbPath }) => {
      const store1 = new WordleStore({ dbPath });
      store1.upsertConfig({
        guildId: "g1",
        channelId: "c1",
        time: "20:00",
        timezone: "America/New_York",
      });
      expect(store1.getConfig("g1").allTimeBackfillAt).toBeNull();

      store1.recordAllTimeBackfill("g1", "2026-12-03T12:00:00.000Z");
      expect(store1.getConfig("g1").allTimeBackfillAt).toBe(
        "2026-12-03T12:00:00.000Z"
      );

      // Updating schedule on the same channel preserves allTimeBackfillAt
      store1.upsertConfig({
        guildId: "g1",
        channelId: "c1",
        time: "21:00",
        timezone: "America/New_York",
      });
      expect(store1.getConfig("g1").allTimeBackfillAt).toBe(
        "2026-12-03T12:00:00.000Z"
      );
      store1.close();

      // Persists across DB reopen
      const store2 = new WordleStore({ dbPath });
      expect(store2.getConfig("g1").allTimeBackfillAt).toBe(
        "2026-12-03T12:00:00.000Z"
      );

      // Switching to a different channel resets allTimeBackfillAt
      store2.upsertConfig({
        guildId: "g1",
        channelId: "c2",
        time: "21:00",
        timezone: "America/New_York",
      });
      expect(store2.getConfig("g1").allTimeBackfillAt).toBeNull();

      // Recording backfill for the old channel ID does NOT lock the new channel
      store2.recordAllTimeBackfill("g1", "2026-12-03T13:00:00.000Z", "c1");
      expect(store2.getConfig("g1").allTimeBackfillAt).toBeNull();

      // Recording backfill for the current channel ID succeeds
      store2.recordAllTimeBackfill("g1", "2026-12-03T13:05:00.000Z", "c2");
      expect(store2.getConfig("g1").allTimeBackfillAt).toBe(
        "2026-12-03T13:05:00.000Z"
      );
      store2.close();
    });
  });

  test("persists afterGuess2 and migrates legacy DBs without new columns", () => {
    withTempStore(({ dbPath }) => {
      const { Database } = require("bun:sqlite");
      const legacy = new Database(dbPath, { create: true });
      legacy.exec(`
        CREATE TABLE wordle_config (
          guild_id TEXT NOT NULL PRIMARY KEY,
          channel_id TEXT NOT NULL,
          prompt_time TEXT NOT NULL DEFAULT '20:00',
          timezone TEXT NOT NULL DEFAULT 'America/New_York',
          enabled INTEGER NOT NULL DEFAULT 1,
          last_prompt_date TEXT,
          last_picker_id TEXT,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE wordle_results (
          guild_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          puzzle_date TEXT NOT NULL,
          nyt_number INTEGER,
          score TEXT NOT NULL,
          hard_mode INTEGER NOT NULL DEFAULT 0,
          start_word TEXT,
          remaining_counts TEXT,
          after_guess_1 INTEGER,
          message_id TEXT NOT NULL,
          source TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (guild_id, user_id, puzzle_date)
        );
        INSERT INTO wordle_config (guild_id, channel_id) VALUES ('g1', 'c1');
        INSERT INTO wordle_results (guild_id, user_id, puzzle_date, score, remaining_counts, after_guess_1, message_id, source, created_at)
        VALUES ('g1', 'u1', '2026-12-01', '5', '[14855,233,21,9,2]', 233, 'm-legacy', 'scoredle', 1000);
      `);
      legacy.close();

      const store = new WordleStore({ dbPath });
      try {
        expect(store.getConfig("g1").allTimeBackfillAt).toBeNull();
        expect(store.getConfig("g1").reactions).toEqual({});
        const existing = store.getResultsForUser("g1", "u1");
        expect(existing).toHaveLength(1);
        expect(existing[0].afterGuess1).toBe(233);
        expect(existing[0].afterGuess2).toBeNull();

        store.upsertResult({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-02",
          score: 5,
          hardMode: false,
          startWord: "DEVIL",
          remaining: [14855, 233, 21, 9, 2],
          afterGuess1: 233,
          afterGuess2: 21,
          messageId: "m-new",
          source: "scoredle",
          createdAt: 2000,
        });

        const rows = store.getResultsForUser("g1", "u1");
        expect(rows).toHaveLength(2);
        expect(rows[1].afterGuess2).toBe(21);
      } finally {
        store.close();
      }
    });
  });

  test("persists custom reactions across reopens, preserves on upsertConfig, and resets individually or all (FUR-345)", () => {
    withTempStore(({ dbPath }) => {
      const store1 = new WordleStore({ dbPath });
      store1.upsertConfig({
        guildId: "g1",
        channelId: "c1",
        time: "20:00",
        timezone: "America/New_York",
      });
      expect(store1.getConfig("g1").reactions).toEqual({});

      const afterSet1 = store1.setReaction("g1", "1", "🎉");
      expect(afterSet1.reactions).toEqual({ 1: "🎉" });

      const afterSet3 = store1.setReaction("g1", "3", "<:party:123456789012345678>");
      expect(afterSet3.reactions).toEqual({
        1: "🎉",
        3: "<:party:123456789012345678>",
      });

      const afterSetX = store1.setReaction("g1", "x", "<a:skull:987654321098765432>");
      expect(afterSetX.reactions).toEqual({
        1: "🎉",
        3: "<:party:123456789012345678>",
        X: "<a:skull:987654321098765432>",
      });

      // Running /wordle setup (upsertConfig) preserves custom reactions
      store1.upsertConfig({
        guildId: "g1",
        channelId: "c2",
        time: "21:30",
        timezone: "America/New_York",
      });
      expect(store1.getConfig("g1").reactions).toEqual({
        1: "🎉",
        3: "<:party:123456789012345678>",
        X: "<a:skull:987654321098765432>",
      });
      store1.close();

      // Reopen persists custom reactions
      const store2 = new WordleStore({ dbPath });
      try {
        expect(store2.getConfig("g1").reactions).toEqual({
          1: "🎉",
          3: "<:party:123456789012345678>",
          X: "<a:skull:987654321098765432>",
        });

        // Reset a single score
        const afterReset3 = store2.resetReactions("g1", "3");
        expect(afterReset3.reactions).toEqual({
          1: "🎉",
          X: "<a:skull:987654321098765432>",
        });

        // Reset all scores
        const afterResetAll = store2.resetReactions("g1");
        expect(afterResetAll.reactions).toEqual({});

        // Unconfigured guild returns null
        expect(store2.setReaction("missing-guild", "1", "🔥")).toBeNull();
        expect(store2.resetReactions("missing-guild")).toBeNull();

        // Invalid score throws
        expect(() => store2.setReaction("g1", "7", "🔥")).toThrow();
      } finally {
        store2.close();
      }
    });
  });
});
