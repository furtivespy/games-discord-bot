const { describe, expect, test, beforeEach, afterEach, spyOn } = require("bun:test");
const {
  AttachmentBuilder,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  TextDisplayBuilder,
} = require("discord.js");
const DiscordV2 = require("../modules/DiscordV2");
const Formatter = require("../modules/GameFormatter");
const GameStatusHelper = require("../modules/GameStatusHelper");
const GatherStartGame = require("../modules/GatherStartGame");
const VisualLaunch = require("../modules/visualLaunch");
const DraftTake = require("../subcommands/cards/drafttake");
const DeckPrune = require("../subcommands/cards/deckprune");
const {
  createActiveGame,
  createCard,
  createDeck,
  createHarness,
  createPlayer,
  replyContent,
} = require("./helpers/harness");

const openHarnesses = [];

afterEach(() => {
  while (openHarnesses.length) {
    openHarnesses.pop().cleanup();
  }
});

function makeGuild(players = []) {
  const map = new Map();
  for (const p of players) {
    map.set(p.userId, {
      id: p.userId,
      displayName: p.name || p.userId,
      user: {
        id: p.userId,
        username: p.name || p.userId,
        displayAvatarURL: () => `https://cdn.example.test/${p.userId}.png`,
      },
    });
  }
  return {
    id: "guild-1",
    members: {
      cache: {
        get: (id) => map.get(id) || null,
      },
    },
  };
}

function findContainerJson(payload) {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.content).toBeUndefined();
  expect(payload.embeds).toBeUndefined();
  const containers = payload.components
    .map((c) => c.toJSON())
    .filter((c) => c.type === ComponentType.Container);
  expect(containers).toHaveLength(1);
  return containers[0];
}

describe("DiscordV2 shared helpers", () => {
  test("truncateLines preserves whole lines and never slices Discord timestamps or markdown links", () => {
    const lines = [
      "🃏 <t:1700000001:R> Alice played [Ace of Spades](https://example.test/ace.png)",
      "🃏 <t:1700000002:R> Bob played [King of Hearts](https://example.test/king.png)",
      "🃏 <t:1700000003:R> Cara played [Queen of Clubs](https://example.test/queen.png)",
    ];
    const limit = lines[0].length + 25;
    const out = DiscordV2.truncateLines(lines, limit);

    expect(out.length).toBeLessThanOrEqual(limit);
    expect(out).toBe(`${lines[0]}\n… and 2 more`);
    expect(out).not.toMatch(/<t:\d+$/);
    expect(out).not.toContain("[King");
  });

  test("allocateTextBudgets uses line-boundary truncation when lineBoundary is set", () => {
    const sections = [
      {
        label: "Short",
        text: "short line",
        lineBoundary: true,
      },
      {
        label: "Long",
        text: Array.from(
          { length: 20 },
          (_, i) => `🎲 <t:17000000${String(i).padStart(2, "0")}:R> Action ${i}`
        ).join("\n"),
        lineBoundary: true,
      },
    ];
    const allocated = DiscordV2.allocateTextBudgets(sections, 200);
    expect(allocated).toHaveLength(2);
    expect(allocated[0].text).toBe("short line");
    expect(allocated[1].text).toContain("… and ");
    expect(allocated[0].text.length + allocated[1].text.length).toBeLessThanOrEqual(200);
    for (const line of allocated[1].text.split("\n")) {
      if (line.includes("<t:")) {
        expect(line).toMatch(/<t:\d+:R>/);
      }
    }
  });
});

describe("GameFormatter.createGameStatusReplyV2", () => {
  let fetchCardImageSpy;

  beforeEach(() => {
    fetchCardImageSpy = spyOn(
      Formatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("fake-png"));
  });

  afterEach(() => {
    fetchCardImageSpy?.mockRestore();
  });

  test("renders a single Container with header, always-visible status table, and omits Collapsible when no secondary zones exist", async () => {
    const game = createActiveGame({
      name: "Wingspan",
      activePlayerId: "user-1",
      reverseOrder: true,
      round: 3,
    });
    const guild = makeGuild(game.players);
    const openTableRows = [VisualLaunch.buildOpenTableRow("channel-1")];

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      content: "📊",
      statusComponents: openTableRows,
    });

    // Bare "📊" is omitted as a top-level action banner
    expect(payload.components).toHaveLength(1);
    const container = findContainerJson(payload);

    // Header TextDisplay with turn/reverse/round/timestamp subtitle
    const header = container.components[0];
    expect(header.type).toBe(ComponentType.TextDisplay);
    expect(header.content).toContain("## 📊 Wingspan");
    expect(header.content).toContain("Turn: **Alice**");
    expect(header.content).toContain("Reversed");
    expect(header.content).toContain("Round 3");
    expect(header.content).toMatch(/<t:\d+:R>/);

    // Status Table PNG via MediaGallery
    const galleries = container.components.filter((c) => c.type === ComponentType.MediaGallery);
    expect(galleries).toHaveLength(1);
    expect(galleries[0].items[0].media.url).toBe("attachment://status-table.png");
    expect(payload.files.map((f) => f.name)).toEqual(["status-table.png"]);

    // No secondary zones -> no Collapsible
    expect(container.components.some((c) => c.type === ComponentType.Collapsible)).toBe(false);

    // Open Table ActionRow inside Container
    const actionRow = container.components.find((c) => c.type === ComponentType.ActionRow);
    expect(actionRow).toBeDefined();
    expect(actionRow.components[0].label).toBe(VisualLaunch.OPEN_TABLE_LABEL);
  });

  test("renders meaningful action text and <@userId> pings above the Status Container as a top-level TextDisplay", async () => {
    const game = createActiveGame({ name: "Catan" });
    const guild = makeGuild(game.players);

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      content: "<@user-2>, it's your turn! Alice played Ace of Spades.",
    });

    expect(payload.components).toHaveLength(2);
    const banner = payload.components[0].toJSON();
    expect(banner.type).toBe(ComponentType.TextDisplay);
    expect(banner.content).toBe("<@user-2>, it's your turn! Alice played Ace of Spades.");
    expect(payload.components[1].toJSON().type).toBe(ComponentType.Container);
  });

  test("renders all 6 secondary zones collapsed by default with informative 1-line previews and nested images", async () => {
    const p1 = createPlayer({
      userId: "user-1",
      name: "Alice",
      order: 0,
      tokens: { gold: 8, vp: 5 },
      playArea: [
        createCard({ id: "pa1", name: "Knight", url: "https://example.test/knight.png" }),
        createCard({ id: "pa2", name: "Castle" }),
      ],
    });
    const p2 = createPlayer({
      userId: "user-2",
      name: "Bob",
      order: 1,
      tokens: { gold: 0, vp: 3 },
      playArea: [createCard({ id: "pa3", name: "Dragon" })],
    });
    const standardDeck = createDeck({
      name: "Standard",
      draw: [createCard({ id: "d1", name: "One" }), createCard({ id: "d2", name: "Two" })],
      discard: [createCard({ id: "d3", name: "Three" })],
    });
    const hiddenDeck = createDeck({
      name: "Hidden",
      draw: [createCard({ id: "h1", name: "Secret1" }), createCard({ id: "h2", name: "Secret2" })],
      discard: [createCard({ id: "h3", name: "Secret3" })],
    });
    hiddenDeck.hiddenInfo = "deck";

    const game = createActiveGame({
      name: "Dominion",
      players: [p1, p2],
      decks: [standardDeck, hiddenDeck],
      gameBoard: [
        createCard({ id: "b1", name: "Market", url: "https://example.test/market.png" }),
        createCard({ id: "b2", name: "Village" }),
      ],
      globalPiles: [
        { name: "Supply", cards: [createCard({ id: "gp1", name: "Gold" })], isSecret: false, showTopCard: true },
        { name: "Trash", cards: [createCard({ id: "gp2", name: "Curse" })], isSecret: true, showTopCard: false },
      ],
      tokens: [
        { id: "gold", name: "Gold", cap: 20, isSecret: false },
        { id: "vp", name: "VP", cap: null, isSecret: false },
      ],
      history: [
        {
          timestamp: "2026-12-25T10:00:00.000Z",
          action: { category: "card", type: "play" },
          summary: "Alice played Knight",
        },
        {
          timestamp: "2026-12-25T10:05:00.000Z",
          action: { category: "token", type: "gain" },
          summary: "Bob gained 3 VP",
        },
      ],
    });
    const guild = makeGuild(game.players);

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      isPinned: true,
    });

    const container = findContainerJson(payload);
    expect(container.components[0].content).toContain("## 📌 Dominion — Live Status");

    const collapsible = container.components.find((c) => c.type === ComponentType.Collapsible);
    expect(collapsible).toBeDefined();
    expect(collapsible.items).toHaveLength(6);

    for (const item of collapsible.items) {
      expect(item.expanded).toBe(false);
    }

    const [board, playAreas, decks, piles, tokens, history] = collapsible.items;

    expect(board.label).toBe("Game Board (2 cards)");
    expect(board.description).toContain("Market");
    expect(board.components.some((c) => c.type === ComponentType.MediaGallery)).toBe(true);

    expect(playAreas.label).toBe("Play Areas (3 cards · 2 players)");
    expect(playAreas.description).toBe("Alice (2), Bob (1)");
    expect(playAreas.components.some((c) => c.type === ComponentType.MediaGallery)).toBe(true);

    expect(decks.label).toBe("Decks (2)");
    expect(decks.description).toContain("Standard (2 draw · 1 discard)");
    expect(decks.description).toContain("Hidden (? draw · 1 discard)");

    expect(piles.label).toBe("Card Piles (2)");
    expect(piles.description).toContain("Supply (1)");
    expect(piles.description).toContain("🔒 Trash (1)");

    expect(tokens.label).toBe("Token Supply (2 types)");
    expect(tokens.description).toBe("Gold: 12/20 avail · VP: ♾️");

    expect(history.label).toBe("Recent Actions (2)");
    expect(history.description).toBe("Bob gained 3 VP");

    // Compact pinned footer present
    const lastComponent = container.components[container.components.length - 1];
    expect(lastComponent.type).toBe(ComponentType.TextDisplay);
    expect(lastComponent.content).toContain("Live status updates automatically");

    // 3 files: status-table.png + gameboard PNG + playAreas PNG
    expect(payload.files).toHaveLength(3);
    expect(payload.files[0].name).toBe("status-table.png");
  });

  test("renders additionalEmbeds and additionalFiles inside the Container and enforces 10-file priority", async () => {
    const game = createActiveGame({
      name: "Inis",
      gameBoard: [createCard({ id: "b1", name: "Sanctuary", url: "https://example.test/s.png" })],
    });
    const guild = makeGuild(game.players);
    const cardEmbed = new EmbedBuilder()
      .setTitle("Ace of Spades")
      .setDescription("A mighty card")
      .setImage("attachment://played-card-1.png");
    const extraFiles = Array.from({ length: 9 }, (_, i) =>
      new AttachmentBuilder(Buffer.from(`img-${i + 1}`), { name: `played-card-${i + 1}.png` })
    );

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      content: "Alice played Ace of Spades",
      additionalEmbeds: [cardEmbed],
      additionalFiles: extraFiles,
    });

    // status-table.png (1) + 9 additionalFiles (9) = 10 max; board image omitted cleanly
    expect(payload.files).toHaveLength(DiscordV2.MAX_MESSAGE_FILES);
    expect(payload.files[0].name).toBe("status-table.png");
    expect(payload.files[1].name).toBe("played-card-1.png");

    const container = findContainerJson(payload);
    const textContents = container.components
      .filter((c) => c.type === ComponentType.TextDisplay)
      .map((c) => c.content);
    expect(textContents.some((t) => t.includes("**Ace of Spades**"))).toBe(true);

    const galleries = container.components.filter((c) => c.type === ComponentType.MediaGallery);
    expect(galleries.some((g) => g.items[0].media.url === "attachment://played-card-1.png")).toBe(true);

    const collapsible = container.components.find((c) => c.type === ComponentType.Collapsible);
    const boardItem = collapsible.items.find((i) => i.label.startsWith("Game Board"));
    // No orphan board MediaGallery since file cap was reached
    expect(boardItem.components.some((c) => c.type === ComponentType.MediaGallery)).toBe(false);
  });

  test("keeps heavy games safely under 4,000 chars, 40 components, and 10 files without slicing timestamps", async () => {
    const players = Array.from({ length: 6 }, (_, i) =>
      createPlayer({
        userId: `u-${i + 1}`,
        name: `Player_${i + 1}`,
        order: i,
        playArea: Array.from({ length: 18 }, (_, c) =>
          createCard({
            id: `p${i}-c${c}`,
            name: `Very Long Play Area Card Name Number ${c + 1} for Player ${i + 1}`,
          })
        ),
      })
    );
    const decks = Array.from({ length: 8 }, (_, i) =>
      createDeck({
        name: `Expansion Deck Number ${i + 1} With A Descriptive Title`,
        draw: Array.from({ length: 20 }, (_, c) => createCard({ id: `d${i}-${c}`, name: `C${c}` })),
      })
    );
    const gameBoard = Array.from({ length: 40 }, (_, i) =>
      createCard({
        id: `b-${i}`,
        name: `Board Card With A Fairly Long Descriptive Name #${i + 1}`,
        url: "https://example.test/board.png",
      })
    );
    const globalPiles = Array.from({ length: 15 }, (_, i) => ({
      name: `Global Card Pile #${i + 1}`,
      cards: [createCard({ id: `gp-${i}`, name: `Top Card #${i + 1}` })],
      isSecret: i % 2 === 0,
      showTopCard: true,
    }));
    const tokens = Array.from({ length: 15 }, (_, i) => ({
      id: `tok-${i}`,
      name: `Resource Token #${i + 1}`,
      description: "A long description of this resource token",
      cap: 50,
      isSecret: false,
    }));
    const history = Array.from({ length: 15 }, (_, i) => ({
      timestamp: new Date(1700000000000 + i * 60000).toISOString(),
      action: { category: "card", type: "play" },
      summary: `Player_${(i % 6) + 1} played a very long named card with [link](https://example.test/${i}) and triggered an elaborate effect #${i + 1}`,
    }));

    const game = createActiveGame({
      name: "Heavy Euro Game",
      players,
      decks,
      gameBoard,
      globalPiles,
      tokens,
      history,
    });
    const guild = makeGuild(players);

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      content: "A".repeat(700),
      statusComponents: [VisualLaunch.buildOpenTableRow("channel-1")],
    });

    const totalChars = DiscordV2.countV2TextDisplayChars(payload.components);
    const totalComponents = DiscordV2.countV2Components(payload.components);

    expect(totalChars).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
    expect(totalComponents).toBeLessThanOrEqual(DiscordV2.MAX_V2_COMPONENTS);
    expect(payload.files.length).toBeLessThanOrEqual(DiscordV2.MAX_MESSAGE_FILES);

    // Banner capped at 600 chars
    expect(payload.components[0].toJSON().content.length).toBeLessThanOrEqual(600);

    // Verify no timestamp or markdown link was sliced mid-tag in any TextDisplay
    DiscordV2.walkV2Components(payload.components, (comp) => {
      if (comp.type === ComponentType.TextDisplay) {
        for (const line of comp.content.split("\n")) {
          if (line.includes("<t:")) {
            expect(line).toMatch(/<t:\d+:R>/);
          }
          if (line.includes("[link](")) {
            expect(line).toMatch(/\[link\]\(https:\/\/example\.test\/\d+\)/);
          }
        }
      }
    });
  });
});

describe("GameStatusHelper V2 lifecycle & legacy coexistence", () => {
  test("edits pre-rollout legacy pin with legacy embeds while editing V2 pin with Components V2", async () => {
    const legacyHarness = createHarness({
      gameData: createActiveGame({
        pinnedStatusEnabled: true,
        pinnedStatusMode: "on",
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
      stubFormatter: true,
    });
    openHarnesses.push(legacyHarness);
    // Legacy pin has NO IsComponentsV2 flag
    legacyHarness.pinMessage.pinned = true;
    legacyHarness.pinMessage.flags = { has: () => false };

    await GameStatusHelper.upsertPinnedStatus(
      legacyHarness.channel,
      legacyHarness.client,
      legacyHarness.interaction,
      legacyHarness.gameData
    );

    expect(legacyHarness.editCalls).toHaveLength(1);
    expect(legacyHarness.editCalls[0].content).toContain(GameStatusHelper.PINNED_STATUS_HEADER);
    expect(legacyHarness.editCalls[0].embeds).toEqual([{ title: "Game Status" }]);
    expect(legacyHarness.editCalls[0].flags).toBeUndefined();

    // Now test an existing V2 pin
    const v2Harness = createHarness({
      gameData: createActiveGame({
        pinnedStatusEnabled: true,
        pinnedStatusMode: "on",
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
      stubFormatter: true,
    });
    openHarnesses.push(v2Harness);
    v2Harness.pinMessage.pinned = true;
    v2Harness.pinMessage.flags = { has: (flag) => flag === MessageFlags.IsComponentsV2 };

    await GameStatusHelper.upsertPinnedStatus(
      v2Harness.channel,
      v2Harness.client,
      v2Harness.interaction,
      v2Harness.gameData
    );

    expect(v2Harness.editCalls).toHaveLength(1);
    expect(v2Harness.editCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(v2Harness.editCalls[0].content).toBeUndefined();
    expect(v2Harness.editCalls[0].embeds).toBeUndefined();
    expect(v2Harness.gameData.pinnedStatusVersion).toBe(GameStatusHelper.PINNED_STATUS_VERSION_V2);
  });

  test("cleanUpPreviousMessage handles V2 messages without content/embeds and preserves action banner", async () => {
    const harness = createHarness({
      gameData: createActiveGame({
        lastStatusMessageId: "chat-v2",
        lastStatusMessageTimestamp: Date.now(),
      }),
      fetchImpl: async (id) => ({
        id,
        flags: { has: (flag) => flag === MessageFlags.IsComponentsV2 },
        components: [
          new TextDisplayBuilder().setContent("Alice played Ace of Spades"),
        ],
        edit: async (payload) => {
          harness.editCalls.push({ id, ...payload });
        },
      }),
    });
    openHarnesses.push(harness);

    await GameStatusHelper.cleanUpPreviousMessage(harness.channel, harness.gameData);

    expect(harness.editCalls).toHaveLength(1);
    const edit = harness.editCalls[0];
    expect(edit.flags).toBe(MessageFlags.IsComponentsV2);
    expect(edit.content).toBeUndefined();
    expect(edit.embeds).toBeUndefined();
    expect(edit.attachments).toEqual([]);
    expect(edit.files).toEqual([]);
    expect(edit.components).toHaveLength(1);
    expect(edit.components[0].toJSON().content).toBe("Alice played Ace of Spades");
  });

  test("clearPinnedStatus edits V2 pins with TextDisplayBuilder and omits content/embeds", async () => {
    const harness = createHarness({
      gameData: createActiveGame({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
        pinnedStatusVersion: 2,
      }),
    });
    openHarnesses.push(harness);
    harness.pinMessage.pinned = true;
    harness.pinMessage.flags = { has: (flag) => flag === MessageFlags.IsComponentsV2 };

    await GameStatusHelper.clearPinnedStatus(harness.channel, harness.client, harness.gameData, {
      ended: true,
    });

    expect(harness.editCalls).toHaveLength(1);
    const edit = harness.editCalls[0];
    expect(edit.flags).toBe(MessageFlags.IsComponentsV2);
    expect(edit.content).toBeUndefined();
    expect(edit.embeds).toBeUndefined();
    expect(edit.components).toHaveLength(1);
    expect(edit.components[0].toJSON().content).toBe(
      `${GameStatusHelper.PINNED_STATUS_HEADER} — this game has ended.`
    );
    expect(harness.unpinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusVersion).toBeNull();
  });

  test("GatherStartGame seeds forum starter pins and fallback thread.send with IsComponentsV2", async () => {
    const gather = { game: { name: "Wingspan" } };
    const threadOpts = GatherStartGame.buildThreadCreateOptions(
      gather,
      { type: ChannelType.GuildForum },
      "Wingspan"
    );
    expect(threadOpts.message.flags).toBe(MessageFlags.IsComponentsV2);
    expect(threadOpts.message.content).toBeUndefined();
    expect(threadOpts.message.components).toHaveLength(1);
    expect(threadOpts.message.components[0].toJSON().content).toContain(
      GameStatusHelper.PINNED_STATUS_HEADER
    );

    // Fallback thread.send when upsertPinnedStatus fails
    const sentPayloads = [];
    const thread = {
      id: "thread-99",
      send: async (payload) => {
        sentPayloads.push(payload);
        return { id: "fallback-pin-1", pin: async () => {} };
      },
    };
    const gameData = createActiveGame({ pinnedStatusMode: "full", pinnedStatusEnabled: true });
    await GatherStartGame.postFirstStatusMessage(
      thread,
      { logger: { log() {} } },
      gameData,
      "guild-1",
      GameStatusHelper,
      {
        upsertPinnedStatus: async () => {
          throw new Error("simulated upsert failure");
        },
      }
    );

    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(sentPayloads[0].content).toBeUndefined();
    expect(replyContent(sentPayloads[0])).toContain(GameStatusHelper.PINNED_STATUS_HEADER);
    expect(gameData.pinnedStatusMessageId).toBe("fallback-pin-1");
    expect(gameData.pinnedStatusVersion).toBe(GameStatusHelper.PINNED_STATUS_VERSION_V2);
  });

  test("skips malformed external imageUrl in additionalEmbeds without degrading the status reply", async () => {
    const game = createActiveGame({ name: "Inis" });
    const guild = makeGuild(game.players);
    const badCardEmbed = {
      title: "Custom Card",
      description: "Has a malformed URL",
      image: { url: "not-a-valid-url" },
    };

    const payload = await Formatter.createGameStatusReplyV2(game, guild, "bot-1", {
      content: "Alice played Custom Card",
      additionalEmbeds: [badCardEmbed],
    });

    const container = findContainerJson(payload);
    // Only the status-table MediaGallery should be present (bad URL skipped cleanly)
    const galleries = container.components.filter((c) => c.type === ComponentType.MediaGallery);
    expect(galleries).toHaveLength(1);
    expect(galleries[0].items[0].media.url).toBe("attachment://status-table.png");
    expect(replyContent(payload)).toContain("**Custom Card**");
  });

  test("buildStatusReplyOptions error fallback truncates >4000-char content cleanly for V2", async () => {
    const originalV2 = Formatter.createGameStatusReplyV2;
    const originalError = console.error;
    console.error = () => {};
    Formatter.createGameStatusReplyV2 = async () => {
      throw new Error("render boom");
    };

    try {
      const payload = await GameStatusHelper.buildStatusReplyOptions(
        createActiveGame(),
        makeGuild([]),
        "bot-1",
        { content: "X".repeat(4500) }
      );
      expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
      expect(payload.components).toHaveLength(1);
      const text = payload.components[0].toJSON().content;
      expect(text.length).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
    } finally {
      Formatter.createGameStatusReplyV2 = originalV2;
      console.error = originalError;
    }
  });

  test("draft take does not convert an already-edited legacy reply into V2 when shouldPass is true", async () => {
    const cardA = createCard({ id: "c1", name: "Ace" });
    const cardB = createCard({ id: "c2", name: "King" });
    const cardC = createCard({ id: "c3", name: "Queen" });
    const p1 = createPlayer({ userId: "user-1", name: "Alice", order: 0 });
    p1.hands.draft = [cardA, cardB];
    const p2 = createPlayer({ userId: "user-2", name: "Bob", order: 1 });
    p2.hands.draft = [cardC];

    const harness = createHarness({
      gameData: createActiveGame({ players: [p1, p2] }),
      options: { strings: { card: "c1" } },
      stubFormatter: true,
    });
    openHarnesses.push(harness);

    await DraftTake.execute(harness.interaction, harness.client);

    // Initial editReply is legacy content; no editReply should carry IsComponentsV2
    expect(harness.calls.editReply).toHaveLength(1);
    expect(harness.calls.editReply[0].content).toContain("has drafted a card!");
    expect(harness.calls.editReply[0].flags).toBeUndefined();

    // Public V2 status update is sent to the channel instead of mutating the legacy reply
    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.sendCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(replyContent(harness.sendCalls[0])).toContain("It's probably time to pass!");
  });

  test("deck prune does not convert its ephemeral legacy reply into V2 when posting status", async () => {
    const cardA = createCard({ id: "c1", name: "Ace", origin: "Main" });
    const deck = createDeck({ name: "Main", draw: [cardA] });
    const harness = createHarness({
      gameData: createActiveGame({ decks: [deck] }),
      options: { strings: { deck: "Main" } },
      stubFormatter: true,
    });
    openHarnesses.push(harness);

    const originalPaginated = DeckPrune.paginatedCardSelection;
    DeckPrune.paginatedCardSelection = async () => ["c1"];
    try {
      await DeckPrune.execute(harness.interaction, harness.client);
    } finally {
      DeckPrune.paginatedCardSelection = originalPaginated;
    }

    // No editReply should carry IsComponentsV2
    expect(harness.calls.editReply.every((call) => call.flags !== MessageFlags.IsComponentsV2)).toBe(
      true
    );

    // Public V2 status update is posted to the channel
    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.sendCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(replyContent(harness.sendCalls[0])).toContain('removed 1 card(s) from the "Main" deck');
  });
});
