const fs = require("fs");
const os = require("os");
const path = require("path");
const { describe, expect, test } = require("bun:test");
const {
  ChannelType,
  MessageFlags,
  PermissionsBitField,
} = require("discord.js");
const GameStore = require("../db/gameStore.js");
const { WordleStore } = require("../db/wordleStore.js");
const { embedPlainText } = require("../modules/DiscordEmbeds");
const {
  PREVIEW_FOOTER,
  WORDLE_AVG_FOOTNOTE,
  buildWrappedEmbeds,
  computeWrappedStats,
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
      expect(json.dm_permission).toBe(false);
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
});
