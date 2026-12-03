const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { MessageFlags, PermissionsBitField } = require("discord.js");
const Wordle = require("../slashcommands/games/wordle");
const { WordleStore } = require("../db/wordleStore");
const WordleListener = require("../modules/wordle/listener");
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
            PermissionsBitField.Flags.ManageGuild,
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

  test("admin subcommands reject members without Manage Server or Administrator", async () => {
    await withTempStore(async (wordleStore) => {
      for (const subcommand of ["setup", "pick", "backfill"]) {
        await withHarness(
          {
            clientExtras: { wordleStore },
            memberPermissions: new PermissionsBitField(),
            options: {
              subcommand,
              channels:
                subcommand === "setup"
                  ? { channel: { id: "wordle-ch", name: "wordle" } }
                  : {},
            },
          },
          async (harness) => {
            await runWordle(harness);
            expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
            expect(collectedReplyText(harness)).toContain("Manage Server");
          }
        );
      }
    });
  });

  test("passive listener parses, reacts ✅, dedupes re-pastes, ignores other channels, and deletes on messageDelete", async () => {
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
      expect(reactions).toEqual(["✅"]);
      expect(wordleStore.getResultsForUser("guild-1", "user-1")).toHaveLength(1);

      // Re-paste on the same day replaces the existing entry rather than double-counting
      const msg1Repaste = {
        ...msg1,
        id: "msg-1b",
        content: "Wordle 1,234 3/6*\n\n⬜🟨⬜⬜⬜\n🟩🟩⬜🟨⬜\n🟩🟩🟩🟩🟩",
      };
      expect(await WordleListener.handleMessageCreate(fakeClient, msg1Repaste)).toBe(true);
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
          remaining: [14855, 100 + i * 50, 10, 2, 1].slice(0, 3 + i),
          afterGuess1: 100 + i * 50,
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

  test("/wordle pick posts the picker line and restricts allowedMentions to the picker", async () => {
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
        messageId: "m-pick",
        source: "nyt",
        createdAt: Date.now(),
      });

      await withHarness(
        {
          clientExtras: { wordleStore },
          options: { subcommand: "pick" },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageGuild,
          ]);
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBeUndefined();
          expect(harness.calls.editReply[0].content).toContain(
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
          options: { subcommand: "pick" },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageGuild,
          ]);
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          expect(collectedReplyText(harness)).toContain("Could not reach");
          expect(wordleStore.getConfig("guild-1").lastPickerId).toBeNull();
        }
      );
    });
  });

  test("/wordle backfill imports channel history and replies ephemerally with summary", async () => {
    await withTempStore(async (wordleStore) => {
      wordleStore.upsertConfig({
        guildId: "guild-1",
        channelId: "wordle-ch",
        timezone: "America/New_York",
      });

      const fakeChannel = {
        id: "wordle-ch",
        messages: {
          fetch: async () => [
            {
              id: "bf-1",
              author: { id: "user-1", bot: false },
              content: REAL_SCOREDLE,
              createdTimestamp: Date.now(),
            },
          ],
        },
      };

      await withHarness(
        {
          clientExtras: {
            wordleStore,
            channels: { fetch: async () => fakeChannel },
          },
          options: { subcommand: "backfill", integers: { days: 30 } },
        },
        async (harness) => {
          harness.interaction.memberPermissions = new PermissionsBitField([
            PermissionsBitField.Flags.ManageGuild,
          ]);
          await runWordle(harness);
          expect(harness.calls.deferReply[0].flags).toBe(MessageFlags.Ephemeral);
          const text = collectedReplyText(harness);
          expect(text).toContain("Wordle backfill complete");
          expect(text).toContain("Results imported: **1**");
        }
      );
    });
  });
});
