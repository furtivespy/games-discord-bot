const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { MessageFlags, PermissionsBitField } = require("discord.js");
const Wordle = require("../slashcommands/games/wordle");
const { WordleStore } = require("../db/wordleStore");
const WordleListener = require("../modules/wordle/listener");
const { resolveReactionEmoji } = require("../modules/wordle/reactions");
const { formatPuzzleDate } = require("../modules/wordle/stats");
const { collectedReplyText, withHarness } = require("./helpers/harness");

const REAL_SCOREDLE = `Scoredle 5/6

14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
⬜🟨⬜⬜⬜ ||\`CRUMB\`|| (21)
🟩🟩⬜⬜🟨 ||\`DONOR\`|| (9)
🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
🟩🟩🟩🟩🟩 ||\`DORKY\`||`;

async function withTempStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-cmd-test-"));
  const dbPath = path.join(dir, "wordle.sqlite");
  const store = new WordleStore({ dbPath });
  try {
    return await fn(store);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runWordle(harness) {
  await new Wordle(harness.client).execute(harness.interaction);
}

describe("/wordle command & passive listener (FUR-324)", () => {
  test("/wordle setup saves config, suggests /wordle backfill, and /wordle status reflects it", async () => {
    await withTempStore(async (wordleStore) => {
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "setup",
            channels: { channel: { id: "wordle-ch", name: "wordle" } },
            strings: { time: "20:00", timezone: "America/New_York" },
            booleans: { enabled: true },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("<#wordle-ch>");
          expect(text).toContain("20:00");
          expect(text).toContain("America/New_York");
          expect(text).toContain("/wordle backfill");
        }
      );

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "status" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("<#wordle-ch>");
          expect(text).toContain("20:00");
          expect(text).toContain("America/New_York");
        }
      );
    });
  });

  test("/wordle setup rejects members without Manage Channels permission", async () => {
    await withTempStore(async (wordleStore) => {
      await withHarness(
        {
          clientExtras: { wordleStore },
          memberPermissions: new PermissionsBitField(),
          options: {
            subcommand: "setup",
            channels: { channel: { id: "wordle-ch", name: "wordle" } },
          },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("Manage Channels");
        }
      );
    });
  });

  test("passive listener parses, reacts by score, dedupes re-pastes, ignores other channels, and deletes on messageDelete", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      const debugLogs = [];
      const fakeClient = {
        wordleStore,
        logger: {
          log: (msg, level) => {
            if (level === "debug") debugLogs.push(msg);
          },
        },
      };

      const reactions = [];
      const msg1 = {
        id: "msg-1",
        guildId: "guild-1",
        channelId: "wordle-ch",
        author: { id: "user-1", bot: false },
        content: REAL_SCOREDLE,
        createdTimestamp: Date.now(),
        react: async (emoji) => reactions.push(emoji),
      };

      expect(await WordleListener.handleMessageCreate(fakeClient, msg1)).toBe(true);
      expect(reactions).toEqual(["🪿"]);
      expect(wordleStore.getResultsForUser("guild-1", "user-1")).toHaveLength(1);

      // Re-paste on the same day replaces the existing entry rather than double-counting
      const msg1Repaste = {
        ...msg1,
        id: "msg-1b",
        content: "Wordle 1,234 3/6*\n\n⬜🟨⬜⬜⬜\n🟩🟩⬜🟨⬜\n🟩🟩🟩🟩🟩",
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, msg1Repaste)).toBe(true);
      expect(reactions).toEqual(["🪿", "🐦"]);
      const afterRepaste = wordleStore.getResultsForUser("guild-1", "user-1");
      expect(afterRepaste).toHaveLength(1);
      expect(afterRepaste[0]).toMatchObject({
        score: 3,
        hardMode: true,
        messageId: "msg-1b",
        source: "nyt",
      });

      // Message in another channel is ignored
      const otherChannelMsg = { ...msg1, id: "msg-other", channelId: "other-ch" };
      expect(
        await WordleListener.handleMessageCreate(fakeClient, otherChannelMsg)
      ).toBe(false);

      // Parse failure logs at debug level and does not store
      const badMsg = {
        ...msg1,
        id: "msg-bad",
        content: "Scoredle 4/6\nnot a valid grid",
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, badMsg)).toBe(
        false
      );
      expect(debugLogs.length).toBeGreaterThan(0);

      // Raw MESSAGE_DELETE removes even uncached entries
      expect(
        WordleListener.handleRawPacket(fakeClient, {
          t: "MESSAGE_DELETE",
          d: { guild_id: "guild-1", id: "msg-1b" },
        })
      ).toBe(1);
      expect(wordleStore.getResultsForUser("guild-1", "user-1")).toHaveLength(0);

      // Raw MESSAGE_DELETE_BULK removes multiple entries
      await WordleListener.handleMessageCreate(fakeClient, { ...msg1, id: "bulk-1" });
      expect(
        WordleListener.handleRawPacket(fakeClient, {
          t: "MESSAGE_DELETE_BULK",
          d: { guild_id: "guild-1", ids: ["bulk-1", "nonexistent"] },
        })
      ).toBe(1);
      expect(wordleStore.getResultsForUser("guild-1", "user-1")).toHaveLength(0);
    });
  });

  test("passive listener reacts with the score-specific emoji for 1-6 and X (FUR-326)", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      const fakeClient = { wordleStore };
      const buildGrid = (rows) =>
        Array.from({ length: rows }, (_, i) =>
          i === rows - 1 ? "🟩🟩🟩🟩🟩" : "⬜🟨⬜⬜⬜"
        ).join("\n");

      const cases = [
        { score: "1", rows: 1, expected: "⛳" },
        { score: "2", rows: 2, expected: "🦅" },
        { score: "3", rows: 3, expected: "🐦" },
        { score: "4", rows: 4, expected: "✅" },
        { score: "5", rows: 5, expected: "🪿" },
        { score: "6", rows: 6, expected: "🍗" },
        { score: "X", rows: 6, expected: "🪦" },
        { score: "x", rows: 6, expected: "🪦" },
      ];

      for (const [idx, { score, rows, expected }] of cases.entries()) {
        const reactions = [];
        const grid =
          score.toUpperCase() === "X"
            ? Array.from({ length: 6 }, () => "⬜🟨⬜⬜⬜").join("\n")
            : buildGrid(rows);
        const msg = {
          id: `score-msg-${idx}`,
          guildId: "guild-1",
          channelId: "wordle-ch",
          author: { id: `user-${idx}`, bot: false },
          content: `Wordle 1,234 ${score}/6\n\n${grid}`,
          createdTimestamp: Date.now(),
          react: async (emoji) => reactions.push(emoji),
        };

        expect(await WordleListener.handleMessageCreate(fakeClient, msg)).toBe(true);
        expect(reactions).toEqual([expected]);
      }

      expect(WordleListener.getReactionForScore("unexpected")).toBe("✅");
    });
  });

  test("/wordle stats and /wordle leaderboard reply ephemerally by default and support public leaderboard", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        timezone: "America/New_York",
      });

      // Seed 3 games in the last week in America/New_York so user-1 qualifies for week leaderboard
      const nowMs = Date.now();
      for (let i = 0; i < 3; i += 1) {
        const ts = nowMs - i * 86_400_000;
        const d = formatPuzzleDate(ts, "America/New_York");
        wordleStore.upsertResult({
          guildId: "guild-1",
          userId: "user-1",
          puzzleDate: d,
          score: 3 + i,
          hardMode: i === 0,
          startWord: "DEVIL",
          remaining: [14855, 100 + i * 50, 10 + i * 5, 2, 1].slice(0, 3 + i),
          afterGuess1: 100 + i * 50,
          afterGuess2: 10 + i * 5,
          messageId: `m-${i}`,
          source: "scoredle",
          createdAt: ts,
        });
      }

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "stats" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("Wordle Stats");
          expect(text).toContain("4.00");
          expect(text).toContain("Avg Words Left After Guess 1");
          expect(text).toContain("150.0 (3 Scoredle)");
          expect(text).toContain("Avg Words Left After Guess 2");
          expect(text).toContain("15.0 (3 Scoredle)");
        }
      );

      // Default leaderboard is ephemeral
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "leaderboard", strings: { period: "week" } },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("Wordle Leaderboard");
        }
      );

      // Public leaderboard has no ephemeral flag
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "leaderboard",
            strings: { period: "week" },
            booleans: { public: true },
          },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBeUndefined();
          expect(collectedReplyText(harness)).toContain("Wordle Leaderboard");
        }
      );
    });
  });

  test("/wordle pick can be run by anyone, includes today's daily recap, and restricts allowedMentions to the picker", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "channel-1",
        timezone: "America/New_York",
      });
      wordleStore.upsertResult({
        guildId: "guild-1",
        userId: "user-2",
        puzzleDate: formatPuzzleDate(Date.now(), "America/New_York"),
        score: 4,
        hardMode: false,
        startWord: "DEVIL",
        messageId: "m-pick",
        source: "scoredle",
        createdAt: Date.now(),
      });

      await withHarness(
        {
          clientExtras: { wordleStore },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "pick" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBeUndefined();
          const content = harness.calls.editReply[0].content;
          expect(content).toContain("**Today's Wordle Recap:** 1 player");
          expect(content).toContain("Avg: **4.00**");
          expect(content).toContain("Starting word: **DEVIL**");
          expect(content).toContain("Best: **4/6** (<@user-2>)");
          expect(content).toContain(
            "🎲 <@user-2>, you're up to pick tomorrow's starting word!"
          );
          expect(harness.calls.editReply[0].allowedMentions).toEqual({
            users: ["user-2"],
          });
          expect(wordleStore.getConfig("guild-1").lastPickerId).toBe("user-2");
        }
      );
    });
  });

  test("cross-channel /wordle pick posts daily recap + picker line to configured channel", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "other-wordle-ch",
        timezone: "America/New_York",
      });
      wordleStore.upsertResult({
        guildId: "guild-1",
        userId: "user-2",
        puzzleDate: formatPuzzleDate(Date.now(), "America/New_York"),
        score: 3,
        hardMode: false,
        startWord: "CRANE",
        messageId: "m-pick-cross",
        source: "scoredle",
        createdAt: Date.now(),
      });

      const sentPayloads = [];
      const targetChannel = {
        id: "other-wordle-ch",
        send: async (payload) => sentPayloads.push(payload),
      };

      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => targetChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "pick" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(sentPayloads).toHaveLength(1);
          expect(sentPayloads[0].content).toContain("**Today's Wordle Recap:**");
          expect(sentPayloads[0].content).toContain("Starting word: **CRANE**");
          expect(sentPayloads[0].content).toContain(
            "🎲 <@user-2>, you're up to pick tomorrow's starting word!"
          );
          expect(sentPayloads[0].allowedMentions).toEqual({ users: ["user-2"] });
          expect(wordleStore.getConfig("guild-1").lastPickerId).toBe("user-2");
        }
      );
    });
  });

  test("cross-channel /wordle pick failure returns ephemeral error without mutating lastPickerId", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "other-wordle-ch",
        timezone: "America/New_York",
      });
      wordleStore.upsertResult({
        guildId: "guild-1",
        userId: "user-2",
        puzzleDate: formatPuzzleDate(Date.now(), "America/New_York"),
        score: 4,
        hardMode: false,
        messageId: "m-pick-fail",
        source: "nyt",
        createdAt: Date.now(),
      });

      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => null },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "pick" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("Could not reach");
          expect(wordleStore.getConfig("guild-1").lastPickerId).toBeNull();
        }
      );
    });
  });

  test("/wordle backfill can be run by anyone, allows days before all-time, and blocks repeat runs after all-time completes", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        timezone: "America/New_York",
      });

      let fetchCalls = 0;
      const fakeChannel = {
        id: "wordle-ch",
        messages: {
          fetch: async () => {
            fetchCalls += 1;
            return [
              {
                id: "bf-1",
                author: { id: "user-1", bot: false },
                content: REAL_SCOREDLE,
                createdTimestamp: Date.now(),
              },
            ];
          },
        },
      };

      // 1. Non-admin runs partial backfill (days: 30) -> succeeds, does NOT lock out all-time backfill
      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => fakeChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill", integers: { days: 30 } },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("Wordle backfill complete");
          expect(text).toContain("Results imported: **1**");
          expect(wordleStore.getConfig("guild-1").allTimeBackfillAt).toBeNull();
        }
      );

      // 2. Non-admin runs all-time backfill (days omitted) -> succeeds and records allTimeBackfillAt
      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => fakeChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("Wordle backfill complete");
          expect(wordleStore.getConfig("guild-1").allTimeBackfillAt).not.toBeNull();
        }
      );

      const callsAfterAllTime = fetchCalls;

      // 3. Subsequent all-time backfill is blocked without fetching messages
      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => fakeChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("already been completed");
          expect(fetchCalls).toBe(callsAfterAllTime);
        }
      );

      // 4. Subsequent days backfill is also blocked once all-time has been completed
      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => fakeChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill", integers: { days: 7 } },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("already been completed");
          expect(fetchCalls).toBe(callsAfterAllTime);
        }
      );
    });
  });

  test("/wordle backfill failure leaves allTimeBackfillAt null, and channel switch mid-backfill does not lock the new channel", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch-1",
        timezone: "America/New_York",
      });

      const failingChannel = {
        id: "wordle-ch-1",
        messages: {
          fetch: async () => {
            throw new Error("Discord API 500");
          },
        },
      };

      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => failingChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(wordleStore.getConfig("guild-1").allTimeBackfillAt).toBeNull();
        }
      );

      // Channel switches during backfill -> finishing old backfill must NOT lock wordle-ch-2
      const switchingChannel = {
        id: "wordle-ch-1",
        messages: {
          fetch: async () => {
            wordleStore.upsertConfig({
              guildId: "guild-1",
              channelId: "wordle-ch-2",
              timezone: "America/New_York",
            });
            return [];
          },
        },
      };

      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => switchingChannel },
          },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "backfill" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(wordleStore.getConfig("guild-1").channelId).toBe("wordle-ch-2");
          expect(wordleStore.getConfig("guild-1").allTimeBackfillAt).toBeNull();
        }
      );
    });
  });

  test("/wordle stats reads legacy rows without afterGuess2 and shows N/A for 1/6-2/6-only players", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        timezone: "America/New_York",
      });

      // Legacy row: afterGuess2 is null, but remaining has [14855, 233, 21, 9, 2]
      wordleStore.upsertResult({
        guildId: "guild-1",
        userId: "user-1",
        puzzleDate: formatPuzzleDate(Date.now(), "America/New_York"),
        score: 5,
        hardMode: false,
        startWord: "DEVIL",
        remaining: [14855, 233, 21, 9, 2],
        afterGuess1: 233,
        afterGuess2: null,
        messageId: "m-legacy",
        source: "scoredle",
        createdAt: Date.now(),
      });

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "stats" },
        },
        async (harness) => {
          await runWordle(harness);
          const text = collectedReplyText(harness);
          expect(text).toContain("233.0 (1 Scoredle)");
          expect(text).toContain("21.0 (1 Scoredle)");
        }
      );

      // Player with only a 2/6 solve -> Guess 1 has value, Guess 2 is N/A
      wordleStore.upsertResult({
        guildId: "guild-1",
        userId: "user-2",
        puzzleDate: formatPuzzleDate(Date.now(), "America/New_York"),
        score: 2,
        hardMode: false,
        startWord: "DEVIL",
        remaining: [14855, 233],
        afterGuess1: 233,
        afterGuess2: null,
        messageId: "m-solve2",
        source: "scoredle",
        createdAt: Date.now(),
      });

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "stats",
            users: { user: { id: "user-2", username: "Bob" } },
          },
        },
        async (harness) => {
          await runWordle(harness);
          const embedFields = harness.calls.editReply[0].embeds[0].data.fields;
          const g1 = embedFields.find(
            (f) => f.name === "Avg Words Left After Guess 1"
          );
          const g2 = embedFields.find(
            (f) => f.name === "Avg Words Left After Guess 2"
          );
          expect(g1.value).toBe("233.0 (1 Scoredle)");
          expect(g2.value).toBe("N/A");
        }
      );
    });
  });

  test("/wordle reactions lets anyone view, restricts edits to admins, supports standard and server emojis, and resets (FUR-345)", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      const guildEmojis = new Map([
        [
          "123456789012345678",
          { id: "123456789012345678", name: "party_parrot", animated: false },
        ],
        [
          "223456789012345678",
          { id: "223456789012345678", name: "bonk", animated: true },
        ],
      ]);
      const mockGuildEmojis = {
        cache: guildEmojis,
        fetch: async (id) => (id ? guildEmojis.get(id) ?? null : guildEmojis),
      };

      // 1. Non-admin can view current reactions
      await withHarness(
        {
          clientExtras: { wordleStore },
          memberPermissions: new PermissionsBitField(),
          options: { subcommand: "reactions" },
        },
        async (harness) => {
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("Wordle Score Reactions");
          expect(text).toContain("`1/6` ⛳ *(default)*");
          expect(text).toContain("`X/6` 🪦 *(default)*");
        }
      );

      // 2. Non-admin cannot customize reactions
      await withHarness(
        {
          clientExtras: { wordleStore },
          memberPermissions: new PermissionsBitField(),
          options: {
            subcommand: "reactions",
            strings: { score: "1", emoji: "🔥" },
          },
        },
        async (harness) => {
          await runWordle(harness);
          expect(collectedReplyText(harness)).toContain("Manage Channels");
          expect(wordleStore.getConfig("guild-1").reactions).toEqual({});
        }
      );

      // 3. Admin sets a standard Unicode emoji
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: { score: "1", emoji: "🔥" },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          harness.interaction.guild.emojis = mockGuildEmojis;
          await runWordle(harness);
          const text = collectedReplyText(harness);
          expect(text).toContain("Updated `1/6` reaction to 🔥");
          expect(text).toContain("`1/6` 🔥 *(custom)*");
          expect(wordleStore.getConfig("guild-1").reactions).toEqual({ 1: "🔥" });
        }
      );

      // 4. Admin sets a server custom emoji by <:name:id> markup
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: {
              score: "3",
              emoji: "<:party_parrot:123456789012345678>",
            },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          harness.interaction.guild.emojis = mockGuildEmojis;
          await runWordle(harness);
          expect(wordleStore.getConfig("guild-1").reactions["3"]).toBe(
            "<:party_parrot:123456789012345678>"
          );
        }
      );

      // 5. Admin sets an animated server custom emoji by :name: shortcode
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: { score: "X", emoji: ":bonk:" },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageGuild,
          ]);
          harness.interaction.guild.emojis = mockGuildEmojis;
          await runWordle(harness);
          expect(wordleStore.getConfig("guild-1").reactions.X).toBe(
            "<a:bonk:223456789012345678>"
          );
        }
      );

      // 6. Admin rejects inaccessible custom emoji from another server and invalid text
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: {
              score: "2",
              emoji: "<:foreign:999999999999999999>",
            },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          harness.interaction.guild.emojis = mockGuildEmojis;
          await runWordle(harness);
          expect(collectedReplyText(harness)).toContain("can't access");
          expect(wordleStore.getConfig("guild-1").reactions["2"]).toBeUndefined();
        }
      );

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: { score: "2", emoji: "🔥🎉" },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          harness.interaction.guild.emojis = mockGuildEmojis;
          await runWordle(harness);
          expect(collectedReplyText(harness)).toContain("Invalid emoji");
          expect(wordleStore.getConfig("guild-1").reactions["2"]).toBeUndefined();
        }
      );

      // 7. /wordle status displays customized reactions
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "status" },
        },
        async (harness) => {
          await runWordle(harness);
          const text = collectedReplyText(harness);
          expect(text).toContain("Score Reactions");
          expect(text).toContain("1: 🔥");
          expect(text).toContain("3: <:party_parrot:123456789012345678>");
          expect(text).toContain("X: <a:bonk:223456789012345678>");
        }
      );

      // 8. Admin resets a single score, then resets all
      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            strings: { score: "3" },
            booleans: { reset: true },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          await runWordle(harness);
          expect(collectedReplyText(harness)).toContain("Reset `3/6` reaction");
          expect(wordleStore.getConfig("guild-1").reactions).toEqual({
            1: "🔥",
            X: "<a:bonk:223456789012345678>",
          });
        }
      );

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: {
            subcommand: "reactions",
            booleans: { reset: true },
          },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageChannels,
          ]);
          await runWordle(harness);
          expect(collectedReplyText(harness)).toContain(
            "Reset all Wordle reactions"
          );
          expect(wordleStore.getConfig("guild-1").reactions).toEqual({});
        }
      );
    });
  });

  test("passive listener uses guild custom reactions and falls back to default if custom emoji react fails (FUR-345)", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });
      wordleStore.setReaction("guild-1", "3", "<:party_parrot:123456789012345678>");
      wordleStore.setReaction("guild-1", "X", "<:deleted_emoji:999999999999999999>");

      const fakeClient = { wordleStore };

      // Custom emoji succeeds for 3/6
      const reactions3 = [];
      const msg3 = {
        id: "custom-msg-3",
        guildId: "guild-1",
        channelId: "wordle-ch",
        author: { id: "user-1", bot: false },
        content: "Wordle 1,234 3/6\n\n⬜🟨⬜⬜⬜\n🟩🟩⬜🟨⬜\n🟩🟩🟩🟩🟩",
        createdTimestamp: Date.now(),
        react: async (emoji) => reactions3.push(emoji),
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, msg3)).toBe(true);
      expect(reactions3).toEqual(["<:party_parrot:123456789012345678>"]);

      // Uncustomized 4/6 still uses default ✅
      const reactions4 = [];
      const msg4 = {
        ...msg3,
        id: "custom-msg-4",
        author: { id: "user-2", bot: false },
        content:
          "Wordle 1,234 4/6\n\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜\n🟩🟩⬜🟨⬜\n🟩🟩🟩🟩🟩",
        react: async (emoji) => reactions4.push(emoji),
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, msg4)).toBe(true);
      expect(reactions4).toEqual(["✅"]);

      // Deleted custom emoji for X/6 fails once, then falls back to default 🪦
      const reactionsX = [];
      const msgX = {
        ...msg3,
        id: "custom-msg-x",
        author: { id: "user-3", bot: false },
        content:
          "Wordle 1,234 X/6\n\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜\n⬜🟨⬜⬜⬜",
        react: async (emoji) => {
          if (emoji === "<:deleted_emoji:999999999999999999>") {
            throw new Error("Unknown Emoji");
          }
          reactionsX.push(emoji);
        },
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, msgX)).toBe(true);
      expect(reactionsX).toEqual(["🪦"]);
    });
  });

  test("resolveReactionEmoji handles Unicode variants, regional indicators, stale/unavailable/cross-guild emojis, and length caps (FUR-345)", async () => {
    const liveEmojis = new Map([
      [
        "123456789012345678",
        {
          id: "123456789012345678",
          name: "party_parrot",
          animated: false,
          available: true,
        },
      ],
      [
        "323456789012345678",
        {
          id: "323456789012345678",
          name: "locked_boost",
          animated: false,
          available: false,
        },
      ],
    ]);
    // Stale cache includes a deleted emoji that live fetch no longer returns
    const staleCache = new Map([
      ...liveEmojis,
      [
        "423456789012345678",
        {
          id: "423456789012345678",
          name: "deleted_cached",
          animated: false,
          available: true,
        },
      ],
    ]);
    const guild = {
      emojis: {
        cache: staleCache,
        fetch: async (id, opts) => {
          if (!id) return liveEmojis;
          if (!opts?.force && staleCache.has(id)) {
            return staleCache.get(id);
          }
          return liveEmojis.get(id) ?? null;
        },
      },
    };
    const otherGuildEmoji = {
      id: "523456789012345678",
      name: "foreign_emoji",
      animated: false,
      available: true,
    };
    const client = {
      emojis: {
        cache: new Map([["523456789012345678", otherGuildEmoji]]),
      },
    };

    for (const validUnicode of ["🔥", "1️⃣", "🇺🇸", "🇱", "🇼", "🇫", "👍🏽", "👨‍👩‍👧‍👦"]) {
      const res = await resolveReactionEmoji(validUnicode, { guild });
      expect(res).toEqual({ ok: true, emoji: validUnicode, isCustom: false });
    }

    expect(await resolveReactionEmoji("123456789012345678", { guild })).toEqual({
      ok: true,
      emoji: "<:party_parrot:123456789012345678>",
      isCustom: true,
    });
    expect(await resolveReactionEmoji("PARTY_PARROT", { guild })).toEqual({
      ok: true,
      emoji: "<:party_parrot:123456789012345678>",
      isCustom: true,
    });

    // Deleted emoji present only in stale cache is rejected via live fetch
    expect(
      (
        await resolveReactionEmoji("<:deleted_cached:423456789012345678>", {
          guild,
        })
      ).ok
    ).toBe(false);
    expect((await resolveReactionEmoji(":deleted_cached:", { guild })).ok).toBe(
      false
    );

    // Unavailable guild emoji (e.g. lost boost tier) is rejected
    expect(
      (
        await resolveReactionEmoji("<:locked_boost:323456789012345678>", {
          guild,
        })
      ).ok
    ).toBe(false);
    expect((await resolveReactionEmoji(":locked_boost:", { guild })).ok).toBe(
      false
    );

    // Cross-guild emoji present in client cache is rejected
    expect(
      (
        await resolveReactionEmoji("<:foreign_emoji:523456789012345678>", {
          guild,
          client,
        })
      ).ok
    ).toBe(false);

    // Fail-closed when guild.emojis manager is unavailable
    expect(
      (
        await resolveReactionEmoji("<:party_parrot:123456789012345678>", {
          guild: {},
        })
      ).ok
    ).toBe(false);

    // Oversized single-grapheme combining-mark bomb is rejected
    const combiningBomb = `🔥${"\u0301".repeat(100)}`;
    expect((await resolveReactionEmoji(combiningBomb, { guild })).ok).toBe(
      false
    );

    // Long invalid input produces a safely truncated error message
    const longInvalid = "x".repeat(2500);
    const longRes = await resolveReactionEmoji(longInvalid, { guild });
    expect(longRes.ok).toBe(false);
    expect(longRes.error.length).toBeLessThan(300);

    for (const invalid of ["", "   ", "hello world", "123", "🔥🎉", ":missing:"]) {
      const res = await resolveReactionEmoji(invalid, { guild });
      expect(res.ok).toBe(false);
    }
  });
});
