const fs = require("fs");
const os = require("os");
const path = require("path");
const { describe, expect, test } = require("bun:test");
const {
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionsBitField,
} = require("discord.js");
const GameStore = require("../db/gameStore.js");
const { WordleStore } = require("../db/wordleStore.js");
const {
  EMBED_TOTAL_CHAR_LIMIT,
  embedCharCount,
  embedPlainText,
} = require("../modules/DiscordEmbeds");
const {
  PREVIEW_FOOTER,
  WORDLE_AVG_FOOTNOTE,
  buildWrappedEmbeds,
  computeWrappedStats,
  extractGameTimestamps,
  isAbortedDeletedGame,
  parseDiscordSnowflakeMs,
} = require("../modules/wrapped");
const WrappedCommand = require("../slashcommands/util/wrapped.js");
const {
  createActiveGame,
  createCard,
  createDeck,
  createMember,
  createPlayer,
  createUser,
} = require("./helpers/harness");

function makeHistoryEntry({
  timestamp,
  category,
  type,
  actor = { userId: "u1", username: "Alex", displayName: "Alex" },
  summary = "",
  details = {},
}) {
  return {
    timestamp,
    actor,
    action: { category, type },
    summary,
    details,
  };
}

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gamebot-wrapped-test-"));
}

function createMockInteraction({
  subcommand = "preview",
  year = null,
  channelOption = null,
  userId = "admin-1",
  guildId = "guild-1",
  guildName = "Tabletop Guild",
  membersCache = new Map(),
  targetChannel = null,
  botMember = null,
  memberPermissions = new PermissionsBitField([
    PermissionsBitField.Flags.Administrator,
  ]),
} = {}) {
  const replies = [];
  const edits = [];
  const followUps = [];
  const sentMessages = [];

  const defaultChannel = targetChannel || {
    id: "chan-general",
    type: ChannelType.GuildText,
    isThread: () => false,
    permissionsFor: () =>
      new PermissionsBitField([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.EmbedLinks,
      ]),
    send: async (payload) => {
      const msg = {
        id: `msg-${sentMessages.length + 1}`,
        url: `https://discord.com/channels/${guildId}/chan-general/msg-${sentMessages.length + 1}`,
        payload,
      };
      sentMessages.push(msg);
      return msg;
    },
  };

  const interaction = {
    user: createUser({ id: userId, username: "Admin" }),
    member: createMember({ id: userId, username: "Admin" }),
    memberPermissions,
    guildId,
    channelId: defaultChannel.id,
    channel: defaultChannel,
    guild: {
      id: guildId,
      name: guildName,
      members: {
        me: botMember || { id: "bot-1" },
        cache: membersCache,
      },
    },
    deferred: false,
    replied: false,
    options: {
      getSubcommand: () => subcommand,
      getInteger: (name) => (name === "year" ? year : null),
      getChannel: (name) => (name === "channel" ? channelOption : null),
    },
    deferReply: async (opts) => {
      interaction.deferred = true;
      replies.push({ type: "defer", opts });
    },
    reply: async (payload) => {
      interaction.replied = true;
      replies.push({ type: "reply", payload });
    },
    editReply: async (payload) => {
      edits.push(payload);
    },
    followUp: async (payload) => {
      followUps.push(payload);
    },
  };

  return { interaction, replies, edits, followUps, sentMessages };
}

describe("modules/wrapped computeWrappedStats & buildWrappedEmbeds", () => {
  test("filters by year boundary in resolved timezone", () => {
    // 2026-01-01T02:00:00Z is 2025-12-31 21:00 in America/New_York (belongs to 2025)
    // 2026-01-01T06:00:00Z is 2026-01-01 01:00 in America/New_York (belongs to 2026)
    const gameDocs = [
      {
        channelId: "ch-late-2025",
        updatedAt: "2026-01-01 02:30:00",
        data: createActiveGame({
          name: "Old Year Game",
          isCustomGame: true,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-01-01T02:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        channelId: "ch-early-2026",
        updatedAt: "2026-01-01 07:00:00",
        data: createActiveGame({
          name: "New Year Game",
          isCustomGame: true,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-01-01T06:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const stats2026 = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2026.overview.totalGames).toBe(1);
    expect(stats2026.games.topGames[0].displayName).toBe("New Year Game");

    const stats2025 = computeWrappedStats({
      guildId: "g1",
      year: 2025,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2025.overview.totalGames).toBe(1);
    expect(stats2025.games.topGames[0].displayName).toBe("Old Year Game");
  });

  test("falls back to updated_at when history is missing or truncated, and counts deleted games", () => {
    const gameDocs = [
      {
        channelId: "ch-no-history",
        updatedAt: "2026-05-10 18:00:00",
        data: createActiveGame({
          name: "Deleted Without History",
          isCustomGame: true,
          isdeleted: true,
          winner: ["u1"],
          players: [
            createPlayer({ userId: "u1", name: "Alex" }),
            createPlayer({ userId: "u2", name: "Sam" }),
          ],
          history: [],
        }),
      },
      {
        channelId: "ch-truncated-history",
        updatedAt: "2026-05-12 20:00:00",
        data: createActiveGame({
          name: "Long History Game",
          isCustomGame: true,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-05-12T19:00:00.000Z",
              category: "card",
              type: "play",
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    expect(stats.overview.totalGames).toBe(2);
    expect(stats.crowns.totalCrowns).toBe(1);
    expect(stats.games.longestGame).toBeNull();
  });

  test("dates migrated pre-history 2024 game via Discord snowflake channelId and excludes it from 2026 Wrapped", () => {
    // 2024-06-15T12:00:00.000Z encoded as a Discord snowflake
    const ms2024 = Date.parse("2024-06-15T12:00:00.000Z");
    const snowflake2024 = String((BigInt(ms2024) - 1420070400000n) << 22n);

    expect(parseDiscordSnowflakeMs(snowflake2024)).toBe(ms2024);
    expect(parseDiscordSnowflakeMs("ch-non-snowflake")).toBeNull();
    expect(parseDiscordSnowflakeMs("1234567890")).toBeNull();
    expect(parseDiscordSnowflakeMs("00000000000000000")).toBeNull();
    expect(parseDiscordSnowflakeMs("99999999999999999999")).toBeNull();

    const gameDocs = [
      {
        channelId: snowflake2024,
        updatedAt: "2026-02-10 15:00:00", // bumped by 2026 SQLite migration
        data: createActiveGame({
          name: "My City",
          isCustomGame: true,
          players: [
            createPlayer({ userId: "u1", name: "Alex" }),
            createPlayer({ userId: "u2", name: "Sam" }),
          ],
          history: [],
        }),
      },
    ];

    const stats2026 = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2026.overview.totalGames).toBe(0);
    expect(stats2026.hasAnyData).toBe(false);

    const stats2024 = computeWrappedStats({
      guildId: "g1",
      year: 2024,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2024.overview.totalGames).toBe(1);
    expect(stats2024.games.topGames[0].displayName).toBe("My City");
  });

  test("uses earliest remaining history timestamp when game/create rolled off >500-entry history cap", () => {
    // 500 entries starting in late 2025 with no game/create, migrated/touched in 2026
    const baseMs = Date.parse("2025-11-10T18:00:00.000Z");
    const longHistory = [];
    for (let i = 0; i < 500; i += 1) {
      longHistory.push(
        makeHistoryEntry({
          timestamp: new Date(baseMs + i * 60_000).toISOString(),
          category: "card",
          type: "play",
        })
      );
    }

    const gameDocs = [
      {
        channelId: "ch-long-2025",
        updatedAt: "2026-03-01 12:00:00",
        data: createActiveGame({
          name: "Gloomhaven",
          isCustomGame: true,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: longHistory,
        }),
      },
    ];

    const ts = extractGameTimestamps(gameDocs[0].data, gameDocs[0].updatedAt, {
      channelId: gameDocs[0].channelId,
    });
    expect(ts.createMs).toBeNull();
    expect(ts.startMs).toBe(baseMs);
    expect(ts.durationMs).toBeNull();

    const stats2026 = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2026.overview.totalGames).toBe(0);

    const stats2025 = computeWrappedStats({
      guildId: "g1",
      year: 2025,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });
    expect(stats2025.overview.totalGames).toBe(1);
    expect(stats2025.games.topGames[0].displayName).toBe("Gloomhaven");
  });

  test("uses linked gather startedAt (or createdAt) before channelId snowflake or updated_at", () => {
    // Channel snowflake is 2024, updated_at is 2026, linked gather started in 2025
    const ms2024 = Date.parse("2024-03-01T12:00:00.000Z");
    const snowflake2024 = String((BigInt(ms2024) - 1420070400000n) << 22n);

    const ms2024Second = Date.parse("2024-04-01T12:00:00.000Z");
    const snowflake2024Second = String(
      (BigInt(ms2024Second) - 1420070400000n) << 22n
    );

    const gatherDocs = [
      {
        channelId: "gather-started",
        updatedAt: "2026-02-01 12:00:00",
        data: {
          id: "gather-started",
          status: "started",
          createdAt: "2025-07-01T10:00:00.000Z",
          startedAt: "2025-07-02T18:00:00.000Z",
          hostUserId: "u1",
          game: { bggId: "266192", name: "Wingspan" },
          seatedUserIds: ["u1", "u2"],
          startedGameId: snowflake2024,
        },
      },
      {
        channelId: "gather-created-only",
        updatedAt: "2026-02-01 12:00:00",
        data: {
          id: "gather-created-only",
          status: "started",
          createdAt: "2025-08-15T10:00:00.000Z",
          startedAt: null,
          hostUserId: "u1",
          game: { bggId: "155821", name: "Inis" },
          seatedUserIds: ["u1"],
          startedThreadId: snowflake2024Second,
        },
      },
    ];

    const gameDocs = [
      {
        channelId: snowflake2024,
        updatedAt: "2026-03-01 12:00:00",
        data: createActiveGame({
          name: "Wingspan",
          bggGameId: "266192",
          isCustomGame: false,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [],
        }),
      },
      {
        channelId: snowflake2024Second,
        updatedAt: "2026-03-01 12:00:00",
        data: createActiveGame({
          name: "Inis",
          bggGameId: "155821",
          isCustomGame: false,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [],
        }),
      },
    ];

    const stats2026 = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
      gatherDocs,
    });
    expect(stats2026.overview.totalGames).toBe(0);

    const stats2025 = computeWrappedStats({
      guildId: "g1",
      year: 2025,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
      gatherDocs,
    });
    expect(stats2025.overview.totalGames).toBe(2);
    expect(stats2025.games.topGames.map((g) => g.displayName).sort()).toEqual([
      "Inis",
      "Wingspan",
    ]);
  });

  test("excludes aborted/empty deleted games while keeping deleted games with a winner or gameplay history", () => {
    const abortedCreateDeleteOnly = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: true,
      winner: null,
      players: [
        createPlayer({ userId: "u1", name: "Alex" }),
        createPlayer({ userId: "u2", name: "Sam" }),
      ],
      history: [
        makeHistoryEntry({
          timestamp: "2026-05-01T18:00:00.000Z",
          category: "game",
          type: "create",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-01T18:02:00.000Z",
          category: "game",
          type: "delete",
        }),
      ],
    });

    const abortedNoHistory = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: true,
      winner: null,
      players: [createPlayer({ userId: "u1", name: "Alex" })],
      history: [],
    });

    const abortedZeroPlayers = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: true,
      winner: null,
      players: [],
      history: [
        makeHistoryEntry({
          timestamp: "2026-05-02T18:00:00.000Z",
          category: "game",
          type: "create",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-02T18:05:00.000Z",
          category: "card",
          type: "draw",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-02T18:10:00.000Z",
          category: "game",
          type: "delete",
        }),
      ],
    });

    const playedDeletedWithWinner = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: true,
      winner: ["u1"],
      players: [
        createPlayer({ userId: "u1", name: "Alex" }),
        createPlayer({ userId: "u2", name: "Sam" }),
      ],
      history: [
        makeHistoryEntry({
          timestamp: "2026-05-03T18:00:00.000Z",
          category: "game",
          type: "create",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-03T20:00:00.000Z",
          category: "game",
          type: "delete",
        }),
      ],
    });

    const playedDeletedWithMoves = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: true,
      winner: null,
      players: [
        createPlayer({ userId: "u1", name: "Alex" }),
        createPlayer({ userId: "u2", name: "Sam" }),
      ],
      history: [
        makeHistoryEntry({
          timestamp: "2026-05-04T18:00:00.000Z",
          category: "game",
          type: "create",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-04T18:15:00.000Z",
          category: "card",
          type: "play",
        }),
        makeHistoryEntry({
          timestamp: "2026-05-04T19:00:00.000Z",
          category: "game",
          type: "delete",
        }),
      ],
    });

    const activeUnfinished = createActiveGame({
      name: "Pacts",
      isCustomGame: true,
      isdeleted: false,
      winner: null,
      players: [createPlayer({ userId: "u1", name: "Alex" })],
      history: [
        makeHistoryEntry({
          timestamp: "2026-05-05T18:00:00.000Z",
          category: "game",
          type: "create",
        }),
      ],
    });

    expect(isAbortedDeletedGame(abortedCreateDeleteOnly)).toBe(true);
    expect(isAbortedDeletedGame(abortedNoHistory)).toBe(true);
    expect(isAbortedDeletedGame(abortedZeroPlayers)).toBe(true);
    expect(isAbortedDeletedGame(playedDeletedWithWinner)).toBe(false);
    expect(isAbortedDeletedGame(playedDeletedWithMoves)).toBe(false);
    expect(isAbortedDeletedGame(activeUnfinished)).toBe(false);

    const gameDocs = [
      { channelId: "ch-1", updatedAt: "2026-05-01 18:02:00", data: abortedCreateDeleteOnly },
      { channelId: "ch-2", updatedAt: "2026-05-01 19:00:00", data: abortedNoHistory },
      { channelId: "ch-3", updatedAt: "2026-05-02 18:10:00", data: abortedZeroPlayers },
      { channelId: "ch-4", updatedAt: "2026-05-03 20:00:00", data: playedDeletedWithWinner },
      { channelId: "ch-5", updatedAt: "2026-05-04 19:00:00", data: playedDeletedWithMoves },
      { channelId: "ch-6", updatedAt: "2026-05-05 18:00:00", data: activeUnfinished },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    expect(stats.overview.totalGames).toBe(3);
    expect(stats.games.topGames[0]).toEqual({
      key: "custom:pacts",
      displayName: "Pacts",
      count: 3,
    });
    expect(stats.crowns.totalCrowns).toBe(1);
  });

  test("resolves game identity naming for BGG (via gather), custom, and LFG thread fallback", () => {
    const gatherDocs = [
      {
        channelId: "gather-1",
        updatedAt: "2026-03-01 12:00:00",
        data: {
          id: "gather-1",
          status: "started",
          startedAt: "2026-03-01T18:00:00.000Z",
          hostUserId: "u1",
          game: { bggId: "266192", name: "Wingspan" },
          seatedUserIds: ["u1", "u2"],
          startedGameId: "thread-wingspan-1",
          startedThreadId: "thread-wingspan-1",
        },
      },
    ];

    const gameDocs = [
      {
        channelId: "thread-wingspan-1",
        updatedAt: "2026-03-01 20:00:00",
        data: createActiveGame({
          name: "🦅 Wingspan",
          bggGameId: "266192",
          isCustomGame: false,
          players: [
            createPlayer({ userId: "u1", name: "Alex" }),
            createPlayer({ userId: "u2", name: "Sam" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-03-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        // Second Wingspan game started directly without LFG: inherits BGG name from gatherNameByBggId
        channelId: "ch-wingspan-2",
        updatedAt: "2026-03-10 20:00:00",
        data: createActiveGame({
          name: "wingspan-channel",
          bggGameId: "266192",
          isCustomGame: false,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-03-10T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        channelId: "ch-custom",
        updatedAt: "2026-03-12 20:00:00",
        data: createActiveGame({
          name: "Homebrew Dungeon",
          bggGameId: null,
          isCustomGame: true,
          players: [createPlayer({ userId: "u2", name: "Sam" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-03-12T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        // BGG game without any gather: falls back to thread/channel name
        channelId: "ch-inis",
        updatedAt: "2026-03-15 20:00:00",
        data: createActiveGame({
          name: "Inis",
          bggGameId: "155821",
          isCustomGame: false,
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-03-15T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
      gatherDocs,
    });

    expect(stats.overview.totalGames).toBe(4);
    expect(stats.overview.distinctGames).toBe(3);
    expect(stats.overview.gathersStarted).toBe(1);
    expect(stats.overview.playersSeatedInGathers).toBe(2);
    expect(stats.games.topGames.map((g) => `${g.displayName}:${g.count}`)).toEqual([
      "Wingspan:2",
      "Homebrew Dungeon:1",
      "Inis:1",
    ]);
  });

  test("handles co-winners, champion ties, alphabetical winner list, no zero-win shoutouts, and left-server players", () => {
    const gameDocs = [
      {
        channelId: "ch-1",
        updatedAt: "2026-04-01 20:00:00",
        data: createActiveGame({
          name: "Catan",
          isCustomGame: true,
          winner: ["u-zoe", "u-alex"], // co-winners
          players: [
            createPlayer({ userId: "u-zoe", name: "Zoe" }),
            createPlayer({ userId: "u-alex", name: "Alex" }),
            createPlayer({ userId: "u-sam", name: "Sam" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-04-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
            makeHistoryEntry({
              timestamp: "2026-04-01T21:00:00.000Z",
              category: "game",
              type: "note",
              details: {
                winnerUserIds: ["u-zoe", "u-alex"],
                winnerUsernames: ["Zoe", "Alex"],
              },
            }),
          ],
        }),
      },
      {
        // Game with no winner — counted as played, not in crowns/champions
        channelId: "ch-2",
        updatedAt: "2026-04-05 20:00:00",
        data: createActiveGame({
          name: "Catan",
          isCustomGame: true,
          winner: null,
          players: [
            createPlayer({ userId: "u-sam", name: "Sam" }),
            createPlayer({ userId: "u-departed", name: "FormerMember" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-04-05T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    expect(stats.overview.totalGames).toBe(2);
    expect(stats.crowns.totalCrowns).toBe(2);
    expect(stats.crowns.mostCrowns.count).toBe(1);
    expect(stats.crowns.mostCrowns.keys.sort()).toEqual(["u-alex", "u-zoe"]);

    // Simulate u-departed having left the server (not in live members cache)
    const liveMembers = new Map([
      ["u-alex", "Alex"],
      ["u-zoe", "Zoe"],
      ["u-sam", "Sam"],
    ]);
    const embeds = buildWrappedEmbeds(stats, {
      guildName: "Board Gamers",
      resolveName: (id) => liveMembers.get(id) || null,
    });
    const allText = embeds.map(embedPlainText).join("\n");

    const crownsEmbed = embeds.find((e) => e.data.title === "Crowns & Champions");
    const crownsText = embedPlainText(crownsEmbed);
    expect(crownsText).toContain("Alex and Zoe");
    expect(crownsText).toContain("**Catan** champion: Alex and Zoe 👑");
    expect(crownsText).toContain("Everyone Who Won Something\nAlex, Zoe");
    expect(crownsText).not.toContain("Sam");
    expect(crownsText).not.toContain("FormerMember");
    expect(allText).not.toContain("unfinished");
    expect(allText).not.toContain("abandoned");

    // Departed player still shown via stored name in Players card, alphabetically
    const playersEmbed = embeds.find(
      (e) => e.data.title === "Players & Game-Night Regulars"
    );
    const playersText = embedPlainText(playersEmbed);
    expect(playersText).toContain("FormerMember");
    const alexIdx = playersText.indexOf("**Alex**");
    const formerIdx = playersText.indexOf("**FormerMember**");
    const samIdx = playersText.indexOf("**Sam**");
    const zoeIdx = playersText.indexOf("**Zoe**");
    expect(alexIdx).toBeLessThan(formerIdx);
    expect(formerIdx).toBeLessThan(samIdx);
    expect(samIdx).toBeLessThan(zoeIdx);
  });

  test("resolves single-draw card IDs through allCards, piles/hands fallback, and skips pruned cards", () => {
    const queen1 = createCard({
      id: "c-q1",
      name: "Queen",
      type: "Diamonds",
      origin: "Main",
    });
    const queen2 = createCard({
      id: "c-q2",
      name: "Queen",
      type: "Diamonds",
      origin: "Main",
    });
    const kingInHand = createCard({
      id: "c-king",
      name: "King",
      type: "Spades",
      origin: "Main",
    });

    const deck = createDeck({ name: "Main", draw: [queen1, queen2] });
    // Simulate empty allCards on a second game where card is only in player's hand
    const emptyAllCardsDeck = createDeck({ name: "Main", draw: [] });
    emptyAllCardsDeck.allCards = [];

    const gameDocs = [
      {
        channelId: "ch-cards-1",
        updatedAt: "2026-06-01 20:00:00",
        data: createActiveGame({
          name: "Poker",
          isCustomGame: true,
          decks: [deck],
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-06-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
            makeHistoryEntry({
              timestamp: "2026-06-01T18:01:00.000Z",
              category: "card",
              type: "create",
              details: {
                deckName: "Main",
                cardSetType: "standard",
                cardSetDisplay: "Standard 52",
              },
            }),
            // Two draws of duplicate copies of Queen of Diamonds
            makeHistoryEntry({
              timestamp: "2026-06-01T18:02:00.000Z",
              category: "card",
              type: "draw",
              details: { cardId: "c-q1", deckName: "Main" },
            }),
            makeHistoryEntry({
              timestamp: "2026-06-01T18:03:00.000Z",
              category: "card",
              type: "draw",
              details: { cardId: "c-q2", deckName: "Main" },
            }),
            // Pruned card: not in allCards, piles, hands, or later plays
            makeHistoryEntry({
              timestamp: "2026-06-01T18:04:00.000Z",
              category: "card",
              type: "draw",
              details: { cardId: "c-pruned", deckName: "Main" },
            }),
            // Count-only deal (adds 5 to totalCardsDrawn, not to most-drawn)
            makeHistoryEntry({
              timestamp: "2026-06-01T18:05:00.000Z",
              category: "card",
              type: "deal",
              details: { deckName: "Main", cardCount: 5 },
            }),
            // Play
            makeHistoryEntry({
              timestamp: "2026-06-01T18:06:00.000Z",
              category: "card",
              type: "play",
              details: { cardId: "c-q1", cardName: "Queen of Diamonds" },
            }),
            // Dice roll
            makeHistoryEntry({
              timestamp: "2026-06-01T18:07:00.000Z",
              category: "game",
              type: "roll",
              details: { rollType: "standard", expression: "2d6", result: 9 },
            }),
          ],
        }),
      },
      {
        channelId: "ch-cards-2",
        updatedAt: "2026-06-02 20:00:00",
        data: createActiveGame({
          name: "Poker",
          isCustomGame: true,
          decks: [emptyAllCardsDeck],
          players: [
            createPlayer({
              userId: "u1",
              name: "Alex",
              hands: {
                main: [kingInHand],
                played: [],
                passed: [],
                received: [],
                simultaneous: [],
              },
            }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-06-02T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
            makeHistoryEntry({
              timestamp: "2026-06-02T18:01:00.000Z",
              category: "card",
              type: "create",
              details: {
                deckName: "Main",
                cardSetType: "standard",
                cardSetDisplay: "Standard 52",
              },
            }),
            makeHistoryEntry({
              timestamp: "2026-06-02T18:02:00.000Z",
              category: "card",
              type: "draw",
              details: { cardId: "c-king", deckName: "Main" },
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    // Total drawn: 2 queens + 1 pruned + 5 dealt + 1 king = 9
    expect(stats.overview.totalCardsDrawn).toBe(9);
    expect(stats.overview.totalCardsPlayed).toBe(1);
    expect(stats.overview.namedCardDraws).toBe(3); // 2 queens + 1 king (pruned skipped)
    expect(stats.overview.mostDrawnCardCount).toBe(2);
    expect(stats.overview.mostDrawnCards[0].displayName).toBe("Queen of Diamonds");
    expect(stats.overview.mostUsedDeckTemplate.keys).toEqual(["Standard 52"]);
    expect(stats.overview.diceRolls).toBe(1);
  });

  test("Wordle card counts X as 7, computes shared streaks & full-table days, and is strictly group-level", () => {
    const wordleResults = [
      // Previous year (2025) for comparison
      { guildId: "g1", userId: "u1", puzzleDate: "2025-12-30", nytNumber: 1290, score: 4, startWord: "CRANE" },
      // 2026 results:
      // 2026-02-01: u1=3, u2=X (7) -> avg 5.00 (toughest day, full-table)
      { guildId: "g1", userId: "u1", puzzleDate: "2026-02-01", nytNumber: 1323, score: 3, startWord: "CRANE" },
      { guildId: "g1", userId: "u2", puzzleDate: "2026-02-01", nytNumber: 1323, score: "X", startWord: "SLATE" },
      // 2026-02-02: u1=2, u2=4 -> avg 3.00 (full-table)
      { guildId: "g1", userId: "u1", puzzleDate: "2026-02-02", nytNumber: 1324, score: 2, startWord: "AUDIO" },
      { guildId: "g1", userId: "u2", puzzleDate: "2026-02-02", nytNumber: 1324, score: 4, startWord: "AUDIO" },
      // 2026-02-03: u1=4 only (streak continues to 3 days, not full-table)
      { guildId: "g1", userId: "u1", puzzleDate: "2026-02-03", nytNumber: 1325, score: 4, startWord: "ADIEU" },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      wordleResults,
    });

    expect(stats.hasAnyData).toBe(true);
    expect(stats.wordle).not.toBeNull();
    expect(stats.wordle.puzzlesPlayed).toBe(3);
    expect(stats.wordle.totalSubmissions).toBe(5);
    // (3 + 7 + 2 + 4 + 4) / 5 = 20 / 5 = 4.00
    expect(stats.wordle.groupAverage).toBeCloseTo(4.0, 5);
    expect(stats.wordle.prevYearAverage).toBeCloseTo(4.0, 5);
    expect(stats.wordle.toughestDay.puzzleDate).toBe("2026-02-01");
    expect(stats.wordle.toughestDay.nytNumber).toBe(1323);
    expect(stats.wordle.toughestDay.avg).toBeCloseTo(5.0, 5);
    expect(stats.wordle.longestSharedStreak).toBe(3);
    expect(stats.wordle.fullTableDays).toBe(2);

    const embeds = buildWrappedEmbeds(stats, {
      guildName: "Wordle Club",
      resolveName: (id) => (id === "u1" ? "Alex" : "Sam"),
    });
    // Only Wordle card emitted (empty game cards omitted!)
    expect(embeds.length).toBe(1);
    const wordleText = embedPlainText(embeds[0]);

    expect(wordleText).toContain("Wordle Club Game Wrapped 2026");
    expect(wordleText).toContain("4.00");
    expect(wordleText).toContain("#1,323");
    expect(wordleText).toContain("3** days");
    expect(wordleText).toContain("2** full-table days");
    expect(wordleText).toContain(WORDLE_AVG_FOOTNOTE);

    // Strictly group-level: no player names, no per-person ranking, crown, champion, fail count, or starting-word grade
    expect(wordleText).not.toContain("Alex");
    expect(wordleText).not.toContain("Sam");
    expect(wordleText).not.toContain("u1");
    expect(wordleText).not.toContain("u2");
    expect(wordleText).not.toContain("👑");
    expect(wordleText).not.toContain("champion");
    expect(wordleText).not.toContain("CRANE");
    expect(wordleText).not.toContain("SLATE");
    expect(wordleText).not.toContain("AUDIO");
    expect(wordleText).not.toContain("fail");
  });

  test("respects opted-out players in shout-outs, champions, player lines, and tablemates while keeping group totals", () => {
    const gameDocs = [
      {
        channelId: "ch-1",
        updatedAt: "2026-07-01 20:00:00",
        data: createActiveGame({
          name: "Root",
          isCustomGame: true,
          winner: ["u-private"],
          players: [
            createPlayer({ userId: "u-private", name: "PrivatePerson" }),
            createPlayer({ userId: "u-open", name: "OpenPerson" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-07-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
      optedOutIds: new Set(["u-private"]),
    });

    expect(stats.overview.totalGames).toBe(1);
    expect(stats.overview.distinctPlayers).toBe(2);
    expect(stats.crowns.totalCrowns).toBe(1);

    const embeds = buildWrappedEmbeds(stats, { guildName: "Guild" });
    const allText = embeds.map(embedPlainText).join("\n");
    expect(allText).not.toContain("PrivatePerson");
    expect(allText).toContain("OpenPerson");
  });

  test("opt-out does not promote runner-up to champion or most crowns", () => {
    const gameDocs = [
      {
        channelId: "ch-1",
        updatedAt: "2026-07-01 20:00:00",
        data: createActiveGame({
          name: "Root",
          isCustomGame: true,
          winner: ["u-private"],
          players: [
            createPlayer({ userId: "u-private", name: "PrivateChamp" }),
            createPlayer({ userId: "u-open", name: "RunnerUp" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-07-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        channelId: "ch-2",
        updatedAt: "2026-07-02 20:00:00",
        data: createActiveGame({
          name: "Root",
          isCustomGame: true,
          winner: ["u-private"],
          players: [
            createPlayer({ userId: "u-private", name: "PrivateChamp" }),
            createPlayer({ userId: "u-open", name: "RunnerUp" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-07-02T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        channelId: "ch-3",
        updatedAt: "2026-07-03 20:00:00",
        data: createActiveGame({
          name: "Root",
          isCustomGame: true,
          winner: ["u-open"],
          players: [
            createPlayer({ userId: "u-private", name: "PrivateChamp" }),
            createPlayer({ userId: "u-open", name: "RunnerUp" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-07-03T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
      optedOutIds: new Set(["u-private"]),
    });

    expect(stats.crowns.totalCrowns).toBe(3);
    expect(stats.crowns.mostCrowns.keys).toEqual([]);
    expect(stats.crowns.championsByGame).toEqual([]);
    expect(stats.crowns.allWinnerIds).toEqual(["u-open"]);

    const embeds = buildWrappedEmbeds(stats, { guildName: "Guild" });
    const crownsEmbed = embeds.find((e) => e.data.title === "Crowns & Champions");
    const crownsText = embedPlainText(crownsEmbed);
    expect(crownsText).not.toContain("PrivateChamp");
    expect(crownsText).not.toContain("collected the most crowns");
    expect(crownsText).not.toContain("champion:");
    expect(crownsText).toContain("Everyone Who Won Something\nRunnerUp");
  });

  test("counts totalCardsDealt for draft deals, hides secret pile draw names, and ignores null winner entries", () => {
    const secretCard = createCard({
      id: "c-secret",
      name: "Hidden Trap",
      origin: "Main",
    });
    const deck = createDeck({ name: "Main", draw: [secretCard] });
    const gameDocs = [
      {
        channelId: "ch-draft",
        updatedAt: "2026-08-01 20:00:00",
        data: createActiveGame({
          name: "7 Wonders",
          isCustomGame: true,
          winner: [null],
          decks: [deck],
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-08-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
            makeHistoryEntry({
              timestamp: "2026-08-01T18:01:00.000Z",
              category: "card",
              type: "deal",
              details: { deckName: "Main", totalCardsDealt: 14 },
            }),
            makeHistoryEntry({
              timestamp: "2026-08-01T18:02:00.000Z",
              category: "card",
              type: "draw",
              details: { cardId: "c-secret", isSecret: true, pileName: "Secret" },
            }),
          ],
        }),
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    expect(stats.overview.totalCardsDrawn).toBe(15);
    expect(stats.overview.mostDrawnCards).toEqual([]);
    expect(stats.crowns.totalCrowns).toBe(0);
  });

  test("treats a year with only started gathers (no games, no Wordle) as empty", () => {
    const gatherDocs = [
      {
        channelId: "gather-only",
        updatedAt: "2026-05-01 12:00:00",
        data: {
          id: "gather-only",
          status: "started",
          startedAt: "2026-05-01T18:00:00.000Z",
          hostUserId: "u1",
          game: { bggId: "266192", name: "Wingspan" },
          seatedUserIds: ["u1", "u2"],
        },
      },
    ];

    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gatherDocs,
    });

    expect(stats.hasAnyData).toBe(false);
  });

  function assertDiscordEmbedLimits(embeds) {
    for (const embed of embeds) {
      const json = typeof embed.toJSON === "function" ? embed.toJSON() : embed.data;
      const fields = json.fields || [];
      expect(fields.length).toBeLessThanOrEqual(25);
      for (const field of fields) {
        expect(field.name.length).toBeLessThanOrEqual(256);
        expect(field.value.length).toBeLessThanOrEqual(1024);
      }
      expect(embedCharCount(embed)).toBeLessThanOrEqual(EMBED_TOTAL_CHAR_LIMIT);
    }
  }

  function buildManyPlayerGameDocs(playerCount, { allWin = false } = {}) {
    const players = [];
    const names = [];
    for (let i = 0; i < playerCount; i += 1) {
      const letter = String.fromCharCode(65 + (i % 26));
      const num = String(i + 1).padStart(3, "0");
      const name = `${letter}-Player-${num} LongDisplayName`;
      names.push(name);
      players.push(createPlayer({ userId: `u-${num}`, name }));
    }
    names.sort((a, b) => a.localeCompare(b));

    const gameDocs = [
      {
        channelId: "ch-mega-1",
        updatedAt: "2026-06-15 20:00:00",
        data: createActiveGame({
          name: "Twilight Imperium Fourth Edition",
          isCustomGame: true,
          winner: allWin ? players.map((p) => p.userId) : [players[0].userId],
          players,
          history: [
            makeHistoryEntry({
              timestamp: "2026-06-15T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
      {
        channelId: "ch-mega-2",
        updatedAt: "2026-07-15 20:00:00",
        data: createActiveGame({
          name: "Twilight Imperium Fourth Edition",
          isCustomGame: true,
          winner: [players[0].userId],
          players: [players[0], players[1]],
          history: [
            makeHistoryEntry({
              timestamp: "2026-07-15T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    return { gameDocs, names };
  }

  test("chunks Each Player's Year across multiple fields for 45 players (A-Z) without truncation", () => {
    const { gameDocs, names } = buildManyPlayerGameDocs(45);
    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    const embeds = buildWrappedEmbeds(stats, { guildName: "Big Guild" });
    assertDiscordEmbedLimits(embeds);

    const playerEmbeds = embeds.filter((e) =>
      e.data.title?.startsWith("Players & Game-Night Regulars")
    );
    expect(playerEmbeds.length).toBeGreaterThanOrEqual(1);

    const allPlayerFields = playerEmbeds.flatMap((e) => e.data.fields || []);
    const yearFields = allPlayerFields.filter((f) =>
      f.name.startsWith("Each Player's Year")
    );
    expect(yearFields.length).toBeGreaterThan(1);
    expect(yearFields[0].name).toBe("Each Player's Year");
    for (let i = 1; i < yearFields.length; i += 1) {
      expect(yearFields[i].name).toBe("Each Player's Year (cont.)");
    }

    const combinedLines = yearFields.flatMap((f) => f.value.split("\n"));
    expect(combinedLines.length).toBe(45);
    for (let i = 0; i < names.length; i += 1) {
      expect(combinedLines[i]).toStartWith(`**${names[i]}**: `);
      expect(combinedLines[i]).not.toContain("more");
    }

    // Most Frequent Tablemates stays on the final Players embed after player lines
    const lastPlayersEmbedFields =
      playerEmbeds[playerEmbeds.length - 1].data.fields || [];
    expect(
      lastPlayersEmbedFields[lastPlayersEmbedFields.length - 1].name
    ).toBe("Most Frequent Tablemates");
  });

  test("spills Each Player's Year into continuation embeds over 6,000 chars and respects preview footer budget", () => {
    const { gameDocs, names } = buildManyPlayerGameDocs(100);
    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    const embeds = buildWrappedEmbeds(stats, {
      guildName: "Mega Guild",
      isPreview: true,
    });
    assertDiscordEmbedLimits(embeds);

    const playerEmbeds = embeds.filter((e) =>
      e.data.title?.startsWith("Players & Game-Night Regulars")
    );
    expect(playerEmbeds.length).toBeGreaterThan(1);
    expect(playerEmbeds[0].data.title).toBe("Players & Game-Night Regulars");
    for (let i = 1; i < playerEmbeds.length; i += 1) {
      expect(playerEmbeds[i].data.title).toBe(
        "Players & Game-Night Regulars (cont.)"
      );
    }

    const yearLines = playerEmbeds
      .flatMap((e) => e.data.fields || [])
      .filter((f) => f.name.startsWith("Each Player's Year"))
      .flatMap((f) => f.value.split("\n"));
    expect(yearLines.length).toBe(100);
    for (let i = 0; i < names.length; i += 1) {
      expect(yearLines[i]).toStartWith(`**${names[i]}**: `);
    }

    // Preview footer is on the final embed and still stays within 6,000 chars
    const lastEmbed = embeds[embeds.length - 1];
    expect(lastEmbed.data.footer?.text).toContain(PREVIEW_FOOTER);
    expect(embedCharCount(lastEmbed)).toBeLessThanOrEqual(EMBED_TOTAL_CHAR_LIMIT);

    // Most Frequent Tablemates is on the final Players embed after the player list
    const lastPlayersFields =
      playerEmbeds[playerEmbeds.length - 1].data.fields || [];
    expect(lastPlayersFields[lastPlayersFields.length - 1].name).toBe(
      "Most Frequent Tablemates"
    );
  });

  test("chunks Everyone Who Won Something across fields and continuation embeds without dropping winners", () => {
    const { gameDocs, names } = buildManyPlayerGameDocs(250, { allWin: true });
    const stats = computeWrappedStats({
      guildId: "g1",
      year: 2026,
      timezone: "America/New_York",
      nowMs: Date.parse("2026-12-31T20:00:00.000Z"),
      gameDocs,
    });

    const embeds = buildWrappedEmbeds(stats, { guildName: "Winners Guild" });
    assertDiscordEmbedLimits(embeds);

    const crownEmbeds = embeds.filter((e) =>
      e.data.title?.startsWith("Crowns & Champions")
    );
    expect(crownEmbeds.length).toBeGreaterThan(1);
    expect(crownEmbeds[0].data.title).toBe("Crowns & Champions");
    for (let i = 1; i < crownEmbeds.length; i += 1) {
      expect(crownEmbeds[i].data.title).toBe("Crowns & Champions (cont.)");
    }

    const winnerFields = crownEmbeds
      .flatMap((e) => e.data.fields || [])
      .filter((f) => f.name.startsWith("Everyone Who Won Something"));
    expect(winnerFields.length).toBeGreaterThan(5);
    expect(winnerFields[0].name).toBe("Everyone Who Won Something");
    for (let i = 1; i < winnerFields.length; i += 1) {
      expect(winnerFields[i].name).toBe("Everyone Who Won Something (cont.)");
    }

    const listedWinners = winnerFields.flatMap((f) => f.value.split(", "));
    expect(listedWinners).toEqual(names);
    for (const field of winnerFields) {
      expect(field.value).not.toMatch(/\+\d+ more/);
    }
  });
});

describe("/wrapped slash command", () => {
  test("configures Administrator permLevel, default member permissions, no DM, and server description", () => {
    const prevUnlock = process.env.QA_UNLOCK_ADMIN_COMMANDS;
    delete process.env.QA_UNLOCK_ADMIN_COMMANDS;
    try {
      const cmd = new WrappedCommand({});
      const json = cmd.data.toJSON();
      expect(cmd.conf.permLevel).toBe("Administrator");
      expect(cmd.help.description).not.toContain("Bot Owner");
      expect(json.description).not.toContain("Bot Owner");
      expect(json.contexts).toEqual([InteractionContextType.Guild]);
      expect(json.default_member_permissions).toBe(
        String(PermissionsBitField.Flags.Administrator)
      );
    } finally {
      if (prevUnlock === undefined) delete process.env.QA_UNLOCK_ADMIN_COMMANDS;
      else process.env.QA_UNLOCK_ADMIN_COMMANDS = prevUnlock;
    }
  });

  test("rejects non-admin server member ephemerally (even if Bot Owner)", async () => {
    const prevUnlock = process.env.QA_UNLOCK_ADMIN_COMMANDS;
    delete process.env.QA_UNLOCK_ADMIN_COMMANDS;
    try {
      const cmd = new WrappedCommand({
        config: { botOwnerId: "owner-1" },
      });
      const { interaction, replies } = createMockInteraction({
        subcommand: "preview",
        userId: "owner-1",
        memberPermissions: new PermissionsBitField(),
      });

      await cmd.execute(interaction);
      expect(replies.length).toBe(1);
      expect(replies[0].type).toBe("reply");
      expect(replies[0].payload.flags).toBe(MessageFlags.Ephemeral);
      expect(replies[0].payload.content.toLowerCase()).toContain(
        "administrator"
      );
    } finally {
      if (prevUnlock === undefined) delete process.env.QA_UNLOCK_ADMIN_COMMANDS;
      else process.env.QA_UNLOCK_ADMIN_COMMANDS = prevUnlock;
    }
  });

  test("rejects DM invocation without guildId ephemerally", async () => {
    const cmd = new WrappedCommand({});
    const { interaction, replies } = createMockInteraction({
      subcommand: "preview",
      guildId: null,
    });

    await cmd.execute(interaction);
    expect(replies.length).toBe(1);
    expect(replies[0].type).toBe("reply");
    expect(replies[0].payload.flags).toBe(MessageFlags.Ephemeral);
    expect(replies[0].payload.content).toContain("only be used in a server");
  });

  test("preview is ephemeral with preview footer for a non-owner server admin, enforces guild isolation, and writes nothing", async () => {
    const tmpDir = createTempDir();
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    let store = null;
    let wordleStore = null;
    try {
      store = new GameStore();
      wordleStore = new WordleStore({ dataDir: tmpDir });

      // Guild 1 game
      store.upsertGameData(
        "guild-1",
        "game",
        "chan-1",
        createActiveGame({
          name: "Wingspan",
          isCustomGame: true,
          winner: ["u1"],
          players: [
            createPlayer({ userId: "u1", name: "Alex" }),
            createPlayer({ userId: "u2", name: "Sam" }),
          ],
          history: [
            makeHistoryEntry({
              timestamp: "2026-08-10T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        })
      );
      // Guild 2 game (must NOT leak into guild-1!)
      store.upsertGameData(
        "guild-2",
        "game",
        "chan-other",
        createActiveGame({
          name: "Secret Other Guild Game",
          isCustomGame: true,
          winner: ["u-other"],
          players: [createPlayer({ userId: "u-other", name: "OtherPlayer" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-08-10T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        })
      );

      const upsertSpy = store.upsertGameData.bind(store);
      let writeCount = 0;
      store.upsertGameData = (...args) => {
        writeCount += 1;
        return upsertSpy(...args);
      };

      const cmd = new WrappedCommand({
        config: { botOwnerId: "owner-1" },
        db: store,
        wordleStore,
        deckCatalog: {
          listTemplates: () => [
            {
              id: "catan-dev",
              name: "Catan Dev Cards",
              created_by: "u1",
              created_at: "2026-04-01 12:00:00",
            },
          ],
          listApprovedPublishRequests: () => [
            {
              requesterId: "u1",
              guildId: "guild-1",
              status: "approved",
              reviewedAt: "2026-04-01 12:00:00",
            },
          ],
        },
      });

      const { interaction, replies, edits, sentMessages } =
        createMockInteraction({
          subcommand: "preview",
          year: 2026,
          userId: "admin-1",
          guildId: "guild-1",
          guildName: "Friday Night Board Games",
        });

      await cmd.execute(interaction);

      expect(writeCount).toBe(0);
      expect(sentMessages.length).toBe(0);
      expect(replies[0]).toEqual({
        type: "defer",
        opts: { flags: MessageFlags.Ephemeral },
      });
      expect(edits.length).toBe(1);
      const embeds = edits[0].embeds;
      expect(embeds.length).toBe(4); // Overview, Games, Crowns, Players (Wordle omitted)
      const combined = embeds.map(embedPlainText).join("\n");
      expect(combined).toContain("Friday Night Board Games Game Wrapped 2026");
      expect(combined).toContain("Wingspan");
      expect(combined).toContain("Catan Dev Cards");
      expect(combined).toContain(PREVIEW_FOOTER);
      expect(combined).not.toContain("Secret Other Guild Game");
      expect(combined).not.toContain("OtherPlayer");
    } finally {
      wordleStore?.close();
      store?.db?.close();
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("post publishes publicly for a non-owner server admin and confirms ephemerally with jump link", async () => {
    const tmpDir = createTempDir();
    const prevDataDir = process.env.DATA_DIR;
    process.env.DATA_DIR = tmpDir;
    let store = null;
    try {
      store = new GameStore();
      store.upsertGameData(
        "guild-1",
        "game",
        "chan-1",
        createActiveGame({
          name: "Terraforming Mars",
          isCustomGame: true,
          winner: ["u1"],
          players: [createPlayer({ userId: "u1", name: "Alex" })],
          history: [
            makeHistoryEntry({
              timestamp: "2026-09-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        })
      );

      const cmd = new WrappedCommand({
        config: { botOwnerId: "owner-1" },
        db: store,
        deckCatalog: { listTemplates: () => [] },
      });

      const { interaction, edits, sentMessages } = createMockInteraction({
        subcommand: "post",
        year: 2026,
        userId: "admin-1",
        guildId: "guild-1",
      });

      await cmd.execute(interaction);

      expect(sentMessages.length).toBe(1);
      expect(sentMessages[0].payload.allowedMentions).toEqual({ parse: [] });
      const postedText = sentMessages[0].payload.embeds
        .map(embedPlainText)
        .join("\n");
      expect(postedText).toContain("Terraforming Mars");
      expect(postedText).not.toContain(PREVIEW_FOOTER);

      expect(edits.length).toBe(1);
      expect(edits[0].content).toContain("https://discord.com/channels/guild-1/chan-general/msg-1");
    } finally {
      store?.db?.close();
      if (prevDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = prevDataDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("empty year replies ephemerally and does not publish on post", async () => {
    const cmd = new WrappedCommand({
      config: { botOwnerId: "owner-1" },
      db: { listGameDocuments: () => [] },
      wordleStore: { getConfig: () => null, getResultsSince: () => [] },
      deckCatalog: { listTemplates: () => [] },
    });

    const { interaction, edits, sentMessages } = createMockInteraction({
      subcommand: "post",
      year: 2024,
      userId: "owner-1",
    });

    await cmd.execute(interaction);
    expect(sentMessages.length).toBe(0);
    expect(edits[0].content).toContain("No games or Wordle results found for **2024**");
  });

  test("post replies ephemerally with missing permission when bot cannot post in target channel", async () => {
    const restrictedChannel = {
      id: "chan-locked",
      type: ChannelType.GuildText,
      isThread: () => false,
      permissionsFor: () =>
        new PermissionsBitField([PermissionsBitField.Flags.ViewChannel]),
      send: async () => {
        throw new Error("should not be called");
      },
    };

    const cmd = new WrappedCommand({
      config: { botOwnerId: "owner-1" },
      db: {
        listGameDocuments: (_gid, col) =>
          col === "game"
            ? [
                {
                  channelId: "ch-1",
                  updatedAt: "2026-09-01 18:00:00",
                  data: createActiveGame({
                    name: "Dune",
                    isCustomGame: true,
                    players: [createPlayer({ userId: "u1", name: "Alex" })],
                    history: [],
                  }),
                },
              ]
            : [],
      },
      deckCatalog: { listTemplates: () => [] },
    });

    const { interaction, edits } = createMockInteraction({
      subcommand: "post",
      year: 2026,
      userId: "owner-1",
      channelOption: restrictedChannel,
    });

    await cmd.execute(interaction);
    expect(edits[0].content).toContain("missing permission(s)");
    expect(edits[0].content).toContain("Send Messages");
    expect(edits[0].content).toContain("Embed Links");
  });

  test("collects userPreferences opt-out for history-only winners and catalog requesters", async () => {
    const prefs = new Map([
      ["u-hist-win", { wrappedOptOut: true }],
      ["u-req", { wrappedOptOut: true }],
    ]);

    const cmd = new WrappedCommand({
      config: { botOwnerId: "owner-1" },
      userPreferences: prefs,
      db: {
        listGameDocuments: (_gid, col) =>
          col === "game"
            ? [
                {
                  channelId: "ch-1",
                  updatedAt: "2026-09-01 18:00:00",
                  data: createActiveGame({
                    name: "Arcs",
                    isCustomGame: true,
                    winner: null,
                    players: [createPlayer({ userId: "u-open", name: "OpenPlayer" })],
                    history: [
                      makeHistoryEntry({
                        timestamp: "2026-09-01T18:00:00.000Z",
                        category: "game",
                        type: "create",
                      }),
                      makeHistoryEntry({
                        timestamp: "2026-09-01T19:00:00.000Z",
                        category: "game",
                        type: "note",
                        details: {
                          winnerUserIds: ["u-hist-win"],
                          winnerUsernames: ["HiddenWinner"],
                        },
                      }),
                    ],
                  }),
                },
              ]
            : [],
      },
      deckCatalog: {
        listTemplates: () => [
          {
            id: "arcs-court",
            name: "Arcs Court",
            created_by: "u-req",
            created_at: "2026-04-01 12:00:00",
          },
        ],
        listApprovedPublishRequests: () => [
          {
            requesterId: "u-req",
            guildId: "guild-1",
            status: "approved",
            reviewedAt: "2026-04-01 12:00:00",
          },
        ],
      },
    });

    const membersCache = new Map([
      ["u-hist-win", createMember({ id: "u-hist-win", displayName: "HiddenWinner" })],
      ["u-req", createMember({ id: "u-req", displayName: "HiddenRequester" })],
      ["u-open", createMember({ id: "u-open", displayName: "OpenPlayer" })],
    ]);

    const { interaction, edits } = createMockInteraction({
      subcommand: "preview",
      year: 2026,
      userId: "owner-1",
      guildId: "guild-1",
      membersCache,
    });

    await cmd.execute(interaction);
    const combined = edits[0].embeds.map(embedPlainText).join("\n");
    expect(combined).toContain("Arcs Court");
    expect(combined).toContain("OpenPlayer");
    expect(combined).not.toContain("HiddenWinner");
    expect(combined).not.toContain("HiddenRequester");
  });

  test("preview and post deliver all continuation embeds cleanly via batchEmbeds for 100-player guild", async () => {
    const players = [];
    const expectedNames = [];
    for (let i = 0; i < 100; i += 1) {
      const letter = String.fromCharCode(65 + (i % 26));
      const num = String(i + 1).padStart(3, "0");
      const name = `${letter}-Regular-${num} MemberName`;
      expectedNames.push(name);
      players.push(createPlayer({ userId: `u-${num}`, name }));
    }
    expectedNames.sort((a, b) => a.localeCompare(b));

    const gameDocs = [
      {
        channelId: "ch-mega",
        updatedAt: "2026-08-01 20:00:00",
        data: createActiveGame({
          name: "Eclipse Second Dawn for the Galaxy",
          isCustomGame: true,
          winner: [players[0].userId],
          players,
          history: [
            makeHistoryEntry({
              timestamp: "2026-08-01T18:00:00.000Z",
              category: "game",
              type: "create",
            }),
          ],
        }),
      },
    ];

    const cmd = new WrappedCommand({
      config: { botOwnerId: "owner-1" },
      db: {
        listGameDocuments: (_gid, col) => (col === "game" ? gameDocs : []),
      },
      deckCatalog: { listTemplates: () => [] },
    });

    // /wrapped preview
    const previewCtx = createMockInteraction({
      subcommand: "preview",
      year: 2026,
      userId: "admin-1",
    });
    await cmd.execute(previewCtx.interaction);
    expect(previewCtx.edits.length).toBe(1);
    expect(previewCtx.followUps.length).toBeGreaterThanOrEqual(1);
    for (const fu of previewCtx.followUps) {
      expect(fu.flags).toBe(MessageFlags.Ephemeral);
    }

    const previewBatches = [
      previewCtx.edits[0].embeds,
      ...previewCtx.followUps.map((f) => f.embeds),
    ];
    for (const batch of previewBatches) {
      const batchChars = batch.reduce((sum, e) => sum + embedCharCount(e), 0);
      expect(batchChars).toBeLessThanOrEqual(EMBED_TOTAL_CHAR_LIMIT);
    }
    const previewText = previewBatches
      .flat()
      .map(embedPlainText)
      .join("\n");
    for (const name of expectedNames) {
      expect(previewText).toContain(`**${name}**:`);
    }

    // /wrapped post
    const postCtx = createMockInteraction({
      subcommand: "post",
      year: 2026,
      userId: "admin-1",
    });
    await cmd.execute(postCtx.interaction);
    expect(postCtx.sentMessages.length).toBeGreaterThanOrEqual(2);
    for (const msg of postCtx.sentMessages) {
      const batchChars = msg.payload.embeds.reduce(
        (sum, e) => sum + embedCharCount(e),
        0
      );
      expect(batchChars).toBeLessThanOrEqual(EMBED_TOTAL_CHAR_LIMIT);
    }
    const postText = postCtx.sentMessages
      .flatMap((m) => m.payload.embeds)
      .map(embedPlainText)
      .join("\n");
    for (const name of expectedNames) {
      expect(postText).toContain(`**${name}**:`);
    }
  });
});
