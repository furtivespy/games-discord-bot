const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const moment = require("moment-timezone");
const { WordleStore } = require("../db/wordleStore");
const { runBackfill } = require("../modules/wordle/backfill");
const {
  computeLeaderboard,
  computePlayerStats,
  getActivePoolCutoffDate,
} = require("../modules/wordle/stats");

const REAL_SCOREDLE = `Scoredle 5/6

14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
⬜🟨⬜⬜⬜ ||\`CRUMB\`|| (21)
🟩🟩⬜⬜🟨 ||\`DONOR\`|| (9)
🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
🟩🟩🟩🟩🟩 ||\`DORKY\`||`;

const NYT_3 = `Wordle 1,234 3/6*

⬜🟨⬜⬜⬜
🟩🟩⬜🟨⬜
🟩🟩🟩🟩🟩`;

const NYT_4 = `Wordle 1,235 4/6

⬜⬜⬜⬜⬜
⬜🟨⬜⬜⬜
🟩🟩🟩⬜⬜
🟩🟩🟩🟩🟩`;

function ts(dateTimeStr) {
  return moment.tz(dateTimeStr, "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
}

function makeFakeHistoryChannel(allMessages) {
  // Sort newest first, matching Discord's channel.messages.fetch order
  const sorted = [...allMessages].sort(
    (a, b) => b.createdTimestamp - a.createdTimestamp
  );
  const reacted = [];

  const decorated = sorted.map((m) => ({
    ...m,
    react: async (emoji) => {
      reacted.push({ id: m.id, emoji });
    },
  }));

  return {
    reacted,
    messages: {
      fetch: async ({ limit = 100, before } = {}) => {
        let start = 0;
        if (before) {
          const idx = decorated.findIndex((m) => m.id === before);
          start = idx >= 0 ? idx + 1 : decorated.length;
        }
        return decorated.slice(start, start + limit);
      },
    },
  };
}

describe("Wordle channel history backfill (FUR-324)", () => {
  test("imports results across multiple days, rerun imports zero, live entries win, no reactions, and stats/leaderboard/active pool match", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-backfill-test-"));
    const dbPath = path.join(dir, "wordle.sqlite");
    const store = new WordleStore({ dbPath });
    try {
      const config = store.upsertConfig({
        guildId: "g1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      // Existing live entry for Alice on Dec 3 (score 2) should win over backfilled Dec 3 paste (score 5)
      store.upsertResult({
        guildId: "g1",
        userId: "alice",
        puzzleDate: "2026-12-03",
        nytNumber: 1236,
        score: 2,
        hardMode: true,
        startWord: null,
        remaining: null,
        messageId: "live-alice-dec3",
        source: "nyt",
        createdAt: ts("2026-12-03 10:00"),
      });

      const history = [
        {
          id: "m1",
          author: { id: "alice", bot: false },
          content: REAL_SCOREDLE,
          createdTimestamp: ts("2026-12-03 09:00"),
        },
        {
          id: "m2",
          author: { id: "alice", bot: false },
          content: NYT_3,
          createdTimestamp: ts("2026-12-02 09:00"),
        },
        {
          id: "m3",
          author: { id: "alice", bot: false },
          content: NYT_4,
          createdTimestamp: ts("2026-12-01 09:00"),
        },
        {
          id: "m4",
          author: { id: "bob", bot: false },
          content: REAL_SCOREDLE,
          createdTimestamp: ts("2026-12-03 11:00"),
        },
        {
          id: "m5",
          author: { id: "bob", bot: false },
          content: NYT_4,
          createdTimestamp: ts("2026-12-02 11:00"),
        },
        {
          id: "m6",
          author: { id: "bob", bot: false },
          content: NYT_4,
          createdTimestamp: ts("2026-12-01 11:00"),
        },
        // Bot message should be skipped
        {
          id: "m-bot",
          author: { id: "bot-1", bot: true },
          content: REAL_SCOREDLE,
          createdTimestamp: ts("2026-12-02 12:00"),
        },
        // Non-Wordle chatter should be ignored (not a parse failure)
        {
          id: "m-chat",
          author: { id: "bob", bot: false },
          content: "Nice solve everyone!",
          createdTimestamp: ts("2026-12-02 12:05"),
        },
        // Malformed attempted paste counts as parse failure
        {
          id: "m-bad",
          author: { id: "carol", bot: false },
          content: "Scoredle 4/6\nbroken",
          createdTimestamp: ts("2026-12-02 12:10"),
        },
      ];

      const channel = makeFakeHistoryChannel(history);
      const nowMs = ts("2026-12-03 18:00");

      const firstRun = await runBackfill({
        store,
        guildId: "g1",
        channel,
        config,
        delayMs: 0,
        nowMs,
      });

      expect(firstRun).toEqual({
        alreadyRunning: false,
        scanned: 9,
        imported: 5, // alice Dec 2, Dec 1 + bob Dec 3, Dec 2, Dec 1
        duplicatesSkipped: 1, // alice Dec 3 live entry won
        parseFailures: 1, // m-bad
        earliestDate: "2026-12-01",
        latestDate: "2026-12-03",
      });
      // Must NOT react to old messages
      expect(channel.reacted).toHaveLength(0);

      // Existing live entry won over backfilled one
      const aliceDec3 = store
        .getResultsForDate("g1", "2026-12-03")
        .find((r) => r.userId === "alice");
      expect(aliceDec3.score).toBe(2);
      expect(aliceDec3.messageId).toBe("live-alice-dec3");

      // Rerun imports zero
      const secondRun = await runBackfill({
        store,
        guildId: "g1",
        channel,
        config,
        delayMs: 0,
        nowMs,
      });
      expect(secondRun.imported).toBe(0);
      expect(secondRun.duplicatesSkipped).toBe(6);

      // Active pool includes backfilled posters from last 14 days
      const cutoff = getActivePoolCutoffDate(nowMs, config.timezone);
      expect(store.getActiveUserIds("g1", cutoff)).toEqual(["alice", "bob"]);

      // Streaks and leaderboard match hand-computed values
      const aliceStats = computePlayerStats(store.getResultsForUser("g1", "alice"), {
        today: "2026-12-03",
      });
      expect(aliceStats.played).toBe(3);
      expect(aliceStats.currentStreak).toBe(3);
      expect(aliceStats.bestStreak).toBe(3);
      expect(aliceStats.avgGuesses).toBeCloseTo((2 + 3 + 4) / 3, 4);

      const weekBoard = computeLeaderboard(store.getResultsSince("g1"), {
        period: "week",
        today: "2026-12-03",
      });
      expect(weekBoard.entries.map((e) => e.userId)).toEqual(["alice", "bob"]);
      expect(weekBoard.entries[0].avgGuesses).toBeCloseTo(3.0, 4);
      expect(weekBoard.entries[1].avgGuesses).toBeCloseTo((5 + 4 + 4) / 3, 4);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects concurrent backfill for the same guild", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-backfill-lock-"));
    const dbPath = path.join(dir, "wordle.sqlite");
    const store = new WordleStore({ dbPath });
    try {
      const config = store.upsertConfig({
        guildId: "g-lock",
        channelId: "ch-1",
      });

      let releaseFetch;
      const slowChannel = {
        messages: {
          fetch: () =>
            new Promise((resolve) => {
              releaseFetch = () => resolve([]);
            }),
        },
      };

      const firstPromise = runBackfill({
        store,
        guildId: "g-lock",
        channel: slowChannel,
        config,
        delayMs: 0,
      });

      const secondResult = await runBackfill({
        store,
        guildId: "g-lock",
        channel: slowChannel,
        config,
        delayMs: 0,
      });
      expect(secondResult.alreadyRunning).toBe(true);

      releaseFetch();
      const firstResult = await firstPromise;
      expect(firstResult.alreadyRunning).toBe(false);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pages past 100 messages using before cursor and honors days cutoff", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-backfill-page-"));
    const dbPath = path.join(dir, "wordle.sqlite");
    const store = new WordleStore({ dbPath });
    try {
      const config = store.upsertConfig({
        guildId: "g-page",
        channelId: "ch-page",
        timezone: "America/New_York",
      });

      const nowMs = ts("2026-12-03 18:00");
      const history = [];
      // 105 chatter messages within last 2 days (forces page 2 via `before`)
      for (let i = 0; i < 105; i += 1) {
        history.push({
          id: `chat-${i}`,
          author: { id: "alice", bot: false },
          content: `chatter ${i}`,
          createdTimestamp: nowMs - (i + 1) * 60_000,
        });
      }
      // Valid Wordle paste on page 2, 3 days ago (inside days:5)
      history.push({
        id: "valid-page2",
        author: { id: "alice", bot: false },
        content: NYT_3,
        createdTimestamp: ts("2026-11-30 12:00"),
      });
      // Older Wordle paste 10 days ago (outside days:5)
      history.push({
        id: "too-old",
        author: { id: "bob", bot: false },
        content: NYT_4,
        createdTimestamp: ts("2026-11-23 12:00"),
      });

      const channel = makeFakeHistoryChannel(history);
      const summary = await runBackfill({
        store,
        guildId: "g-page",
        channel,
        config,
        days: 5,
        delayMs: 0,
        nowMs,
      });

      expect(summary.imported).toBe(1);
      expect(store.getResultsForUser("g-page", "alice")).toHaveLength(1);
      expect(store.getResultsForUser("g-page", "bob")).toHaveLength(0);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
