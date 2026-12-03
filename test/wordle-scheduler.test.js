const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const moment = require("moment-timezone");
const { PermissionsBitField } = require("discord.js");
const { WordleStore } = require("../db/wordleStore");
const { checkWordleSchedules } = require("../modules/wordle/scheduler");

function withTempDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-sched-test-"));
  const dbPath = path.join(dir, "wordle.sqlite");
  return Promise.resolve()
    .then(() => fn({ dbPath }))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function makeFakeClient(store, sentMessages, members = {}) {
  const memberCache = new Map(
    Object.entries(members).map(([id, displayName]) => [
      id,
      { id, displayName, user: { username: displayName } },
    ])
  );
  const fakeGuild = { members: { cache: memberCache } };
  const fakeChannel = {
    id: "wordle-ch",
    guild: fakeGuild,
    permissionsFor: () =>
      new PermissionsBitField([PermissionsBitField.Flags.SendMessages]),
    send: async (payload) => {
      sentMessages.push(payload);
    },
  };

  return {
    user: { id: "bot-1" },
    wordleStore: store,
    logger: { log: () => {}, error: () => {} },
    guilds: { cache: new Map([["g1", fakeGuild]]) },
    channels: {
      fetch: async (id) => (id === "wordle-ch" ? fakeChannel : null),
    },
  };
}

describe("Wordle daily 8pm scheduler (FUR-324)", () => {
  test("fires once per day across restarts, skips before 8pm, excludes yesterday's picker and inactive >14d users", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      let store = new WordleStore({ dbPath });
      store.upsertConfig({
        guildId: "g1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      // Seed: u1 & u2 active in last 14 days; u3 played 20 days ago (inactive)
      store.upsertResult({
        guildId: "g1",
        userId: "u1",
        puzzleDate: "2026-12-03",
        score: 4,
        hardMode: false,
        startWord: "DEVIL",
        remaining: [14855, 200, 20, 2],
        messageId: "m1",
        source: "scoredle",
        createdAt: 1000,
      });
      store.upsertResult({
        guildId: "g1",
        userId: "u2",
        puzzleDate: "2026-12-02",
        score: 3,
        hardMode: false,
        messageId: "m2",
        source: "nyt",
        createdAt: 900,
      });
      store.upsertResult({
        guildId: "g1",
        userId: "u3",
        puzzleDate: "2026-11-10",
        score: 2,
        hardMode: false,
        messageId: "m3",
        source: "nyt",
        createdAt: 100,
      });
      // Pretend u1 was yesterday's picker
      store.recordPromptSent("g1", {
        lastPromptDate: "2026-12-02",
        lastPickerId: "u1",
      });

      let client = makeFakeClient(store, sent, {
        u1: "Alice",
        u2: "Bob",
        u3: "Carol",
      });

      // 19:59 EST -> should NOT fire
      const before8pm = moment.tz("2026-12-03 19:59", "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
      expect(await checkWordleSchedules(client, { nowMs: before8pm })).toBe(0);
      expect(sent).toHaveLength(0);

      // 20:00 EST -> fires once, MUST pick u2 (u1 was yesterday's picker, u3 is >14d old)
      const at8pm = moment.tz("2026-12-03 20:00", "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
      expect(await checkWordleSchedules(client, { nowMs: at8pm, rng: () => 0 })).toBe(1);
      expect(sent).toHaveLength(1);
      expect(sent[0].content).toContain("Starting word: **DEVIL**");
      expect(sent[0].content).toContain("🎲 <@u2>, you're up to pick tomorrow's starting word!");
      expect(sent[0].allowedMentions).toEqual({ users: ["u2"] });

      // Simulate restart: close and reopen SQLite store at 20:05 EST -> MUST NOT duplicate
      store.close();
      store = new WordleStore({ dbPath });
      client = makeFakeClient(store, sent, { u1: "Alice", u2: "Bob", u3: "Carol" });

      const afterRestart = moment.tz("2026-12-03 20:05", "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
      expect(await checkWordleSchedules(client, { nowMs: afterRestart })).toBe(0);
      expect(sent).toHaveLength(1);

      store.close();
    });
  });

  test("fires if bot returns after 8pm the same evening, but NOT after local midnight", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      const store = new WordleStore({ dbPath });
      try {
        store.upsertConfig({
          guildId: "g1",
          channelId: "wordle-ch",
          time: "20:00",
          timezone: "America/New_York",
          enabled: true,
        });
        const client = makeFakeClient(store, sent);

        // Bot was down at 20:00 and came back at 00:05 the next day (Dec 4) -> should NOT fire for Dec 3
        const afterMidnight = moment.tz("2026-12-04 00:05", "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
        expect(await checkWordleSchedules(client, { nowMs: afterMidnight })).toBe(0);
        expect(sent).toHaveLength(0);

        // Bot comes online at 22:30 on Dec 4 -> SHOULD still fire for Dec 4
        const lateEvening = moment.tz("2026-12-04 22:30", "YYYY-MM-DD HH:mm", "America/New_York").valueOf();
        expect(await checkWordleSchedules(client, { nowMs: lateEvening })).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0].content).toContain("No one posted a Wordle result today.");
        expect(sent[0].allowedMentions).toEqual({ parse: [] });
      } finally {
        store.close();
      }
    });
  });

  test("checks SendMessagesInThreads for thread channels and throttles repeated permission errors", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      const errors = [];
      const store = new WordleStore({ dbPath });
      try {
        store.upsertConfig({
          guildId: "g-thread",
          channelId: "thread-ch",
          time: "20:00",
          timezone: "America/New_York",
          enabled: true,
        });

        let hasThreadSendPerm = false;
        const fakeThread = {
          id: "thread-ch",
          isThread: () => true,
          permissionsFor: () =>
            new PermissionsBitField(
              hasThreadSendPerm
                ? [PermissionsBitField.Flags.SendMessagesInThreads]
                : [PermissionsBitField.Flags.SendMessages]
            ),
          send: async (payload) => sent.push(payload),
        };

        const client = {
          user: { id: "bot-1" },
          wordleStore: store,
          logger: { log: () => {}, error: (e) => errors.push(e) },
          guilds: { cache: new Map() },
          channels: { fetch: async () => fakeThread },
        };

        const at8pm = moment
          .tz("2026-12-03 20:00", "YYYY-MM-DD HH:mm", "America/New_York")
          .valueOf();

        // Missing SendMessagesInThreads -> does not send; logs error once across repeated ticks
        expect(await checkWordleSchedules(client, { nowMs: at8pm })).toBe(0);
        expect(await checkWordleSchedules(client, { nowMs: at8pm + 60_000 })).toBe(0);
        expect(sent).toHaveLength(0);
        expect(errors).toHaveLength(1);

        // Once SendMessagesInThreads is granted -> sends cleanly
        hasThreadSendPerm = true;
        expect(await checkWordleSchedules(client, { nowMs: at8pm + 120_000 })).toBe(1);
        expect(sent).toHaveLength(1);
      } finally {
        store.close();
      }
    });
  });
});
