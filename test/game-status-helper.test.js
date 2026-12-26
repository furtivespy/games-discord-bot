const { describe, expect, test, beforeEach, afterEach, afterAll } = require("bun:test");
const {
  ChannelType,
  ComponentType,
  ContainerBuilder,
  MessageFlags,
  TextDisplayBuilder,
} = require("discord.js");
const GameStatusHelper = require("../modules/GameStatusHelper");
const VisualLaunch = require("../modules/visualLaunch");
const Formatter = require("../modules/GameFormatter");
const DiscordV2 = require("../modules/DiscordV2");
const GameDB = require("../db/anygame");
const { createHarness: createSharedHarness, replyContent } = require("./helpers/harness");

const originalCreateGameStatusReply = Formatter.createGameStatusReply;
const originalCreateGameStatusReplyV2 = Formatter.createGameStatusReplyV2;
const openHarnesses = [];

function snapshotReply(content = "📊") {
  return {
    content,
    embeds: [{ title: "Game Status" }],
    files: [{ name: "table.png" }],
  };
}

function snapshotReplyV2(options = {}) {
  const components = [];
  const rawContent = typeof options.content === "string" ? options.content.trim() : "";
  if (!options.isPinned && rawContent && rawContent !== "📊") {
    components.push(new TextDisplayBuilder().setContent(rawContent));
  }
  const header = options.isPinned ? "## 📌 Game Status — Live Status" : "## 📊 Game Status";
  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(header)
  );
  if (Array.isArray(options.statusComponents) && options.statusComponents.length > 0) {
    container.addActionRowComponents(...options.statusComponents);
  }
  components.push(container);
  return {
    components,
    files: [{ name: "table.png" }],
    flags: MessageFlags.IsComponentsV2,
  };
}

function isPinnedPayload(payload) {
  if (
    typeof payload?.content === "string" &&
    payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
  ) {
    return true;
  }
  return (
    payload?.flags === MessageFlags.IsComponentsV2 &&
    String(replyContent(payload) || "").includes("Live Status")
  );
}

function createGameData(overrides = {}) {
  return {
    lastStatusMessageId: null,
    lastStatusMessageTimestamp: null,
    pinnedStatusEnabled: false,
    pinnedStatusMessageId: null,
    pinnedStatusChannelId: null,
    pinnedStatusPinned: false,
    ...overrides,
  };
}

function createHarness({
  gameData = createGameData(),
  manageMessages = true,
  pinMessages = manageMessages,
  pinThrows = null,
  fetchImpl = null,
  deferred = true,
} = {}) {
  const harness = createSharedHarness({
    gameData,
    manageMessages,
    pinMessages,
    pinThrows,
    fetchImpl,
    deferred,
    stubFormatter: false,
  });
  openHarnesses.push(harness);
  return harness;
}

describe("GameStatusHelper pinned live status", () => {
  beforeEach(() => {
    Formatter.createGameStatusReply = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReply(options.content);
    Formatter.createGameStatusReplyV2 = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReplyV2(options);
  });

  afterEach(() => {
    while (openHarnesses.length) {
      openHarnesses.pop().cleanup();
    }
  });

  afterAll(() => {
    Formatter.createGameStatusReply = originalCreateGameStatusReply;
    Formatter.createGameStatusReplyV2 = originalCreateGameStatusReplyV2;
  });

  test("new games default pinned live status to off", () => {
    expect(GameDB.defaultGameData.pinnedStatusMode).toBe("off");
    expect(GameDB.defaultGameData.pinnedStatusEnabled).toBe(false);
    expect(GameDB.defaultGameData.pinnedStatusMessageId).toBeNull();
    expect(GameDB.defaultGameData.pinnedStatusChannelId).toBeNull();
    expect(GameDB.defaultGameData.pinnedStatusPinned).toBe(false);
  });

  test("config off (default) does no pin work", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
    expect(harness.persistCalls).toHaveLength(1);
  });

  test("undefined pinnedStatusEnabled is treated as off", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: undefined }),
    });

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "drew a card",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(replyContent(harness.sendCalls[0])).toContain("drew a card");
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
  });

  test("sendPublicStatusUpdate without resolveDeferredReply leaves a deferred interaction unresolved", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });
    expect(harness.interaction.deferred).toBe(true);
    expect(harness.interaction.replied).toBe(false);

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Forest cleared the Game Board (1 cards moved to discard piles)",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.interaction.deferred).toBe(true);
    expect(harness.interaction.replied).toBe(false);
  });

  test("sendPublicStatusUpdate with resolveDeferredReply edits the deferred reply instead of posting a new channel message", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Forest cleared the Game Board (1 card moved to discard piles)",
      resolveDeferredReply: true,
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(replyContent(harness.chatReplyCalls[0])).toContain(
      "Forest cleared the Game Board (1 card moved to discard piles)"
    );
    const chatSends = harness.sendCalls.filter(
      (payload) =>
        replyContent(payload)?.includes("Forest cleared the Game Board (1 card moved to discard piles)")
    );
    expect(chatSends).toHaveLength(0);
    expect(harness.interaction.replied).toBe(true);
  });

  test("persist failure after editReply still leaves the deferred interaction resolved", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });
    const originalError = console.error;
    console.error = () => {};
    harness.client.setGameDataV2 = async () => {
      throw new Error("db locked");
    };

    try {
      await GameStatusHelper.sendPublicStatusUpdate(
        harness.interaction,
        harness.client,
        harness.gameData,
        {
          content: "Forest cleared the Game Board (1 card moved to discard piles)",
          resolveDeferredReply: true,
        }
      );
    } finally {
      console.error = originalError;
    }

    expect(harness.interaction.replied).toBe(true);
    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(replyContent(harness.chatReplyCalls[0])).toContain(
      "Forest cleared the Game Board (1 card moved to discard piles)"
    );
  });

  test("persistPinFields merges pin ids into the latest saved game state", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        players: [{ userId: "p1", score: 0 }],
      }),
    });

    harness.storedGame.players = [{ userId: "p1", score: 99 }];
    harness.gameData.pinnedStatusMessageId = "pin-1";
    harness.gameData.pinnedStatusChannelId = "channel-1";
    harness.gameData.pinnedStatusPinned = true;

    await GameStatusHelper.persistPinFields(harness.client, harness.interaction, harness.gameData);

    expect(harness.persistCalls).toHaveLength(1);
    const saved = harness.persistCalls[0][3];
    expect(saved.players[0].score).toBe(99);
    expect(saved.pinnedStatusMessageId).toBe("pin-1");
    expect(saved.pinnedStatusChannelId).toBe("channel-1");
    expect(saved.pinnedStatusPinned).toBe(true);
    expect(harness.sendCalls).toHaveLength(0);
  });

  test("persistPinFields does not create a pin as a side effect of saving pin metadata", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        players: [{ userId: "p1", score: 0 }],
      }),
    });

    await GameStatusHelper.persistPinFields(harness.client, harness.interaction, harness.gameData);

    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.persistCalls).toHaveLength(1);
  });

  test("persistStatusUpdate merges chat status ids into the latest saved game state", async () => {
    const harness = createHarness({
      gameData: createGameData({
        players: [{ userId: "p1", score: 0 }],
        gameBoard: [],
      }),
    });

    harness.storedGame.players = [{ userId: "p1", score: 99 }];
    harness.storedGame.gameBoard = [{ id: "newer-card" }];

    await GameStatusHelper.persistStatusUpdate(harness.client, harness.interaction, harness.gameData, {
      lastStatusMessageId: "chat-1",
      lastStatusMessageTimestamp: 123,
    });

    expect(harness.persistCalls).toHaveLength(1);
    const saved = harness.persistCalls[0][3];
    expect(saved.players[0].score).toBe(99);
    expect(saved.gameBoard).toEqual([{ id: "newer-card" }]);
    expect(saved.lastStatusMessageId).toBe("chat-1");
    expect(saved.lastStatusMessageTimestamp).toBe(123);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
  });

  test("persistStatusUpdate runs the metadata merge inside withChannelLock when provided", async () => {
    const harness = createHarness({
      gameData: createGameData({
        players: [{ userId: "p1", score: 0 }],
      }),
    });
    let duringLock = false;
    let sawDuringLock = false;
    const originalSet = harness.client.setGameDataV2.bind(harness.client);
    harness.client.setGameDataV2 = async (...args) => {
      sawDuringLock = duringLock;
      return originalSet(...args);
    };

    await GameStatusHelper.persistStatusUpdate(
      harness.client,
      harness.interaction,
      harness.gameData,
      {
        lastStatusMessageId: "chat-locked",
        lastStatusMessageTimestamp: 456,
      },
      {
        withChannelLock: async (fn) => {
          duringLock = true;
          try {
            return await fn();
          } finally {
            duringLock = false;
          }
        },
      }
    );

    expect(sawDuringLock).toBe(true);
    expect(harness.persistCalls).toHaveLength(1);
    expect(harness.persistCalls[0][3].lastStatusMessageId).toBe("chat-locked");
  });

  test("persistStatusUpdate does not write chat metadata over a deleted game", async () => {
    const harness = createHarness({
      gameData: createGameData({
        players: [{ userId: "p1", score: 0 }],
        isdeleted: false,
      }),
    });
    harness.storedGame.isdeleted = true;
    harness.storedGame.lastStatusMessageId = null;

    await GameStatusHelper.persistStatusUpdate(
      harness.client,
      harness.interaction,
      harness.gameData,
      {
        lastStatusMessageId: "chat-after-delete",
        lastStatusMessageTimestamp: 100,
      }
    );

    expect(harness.persistCalls).toHaveLength(0);
    expect(harness.storedGame.isdeleted).toBe(true);
    expect(harness.storedGame.lastStatusMessageId).toBeNull();
  });

  test("first status with pin enabled creates, pins, and persists a separate pin id", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.sendCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.pinnedStatusChannelId).toBe("channel-1");
    expect(harness.gameData.pinnedStatusPinned).toBe(true);
    expect(harness.gameData.pinnedStatusVersion).toBe(GameStatusHelper.PINNED_STATUS_VERSION_V2);
    expect(harness.persistCalls.length).toBeGreaterThanOrEqual(2);
    const lastPersist = harness.persistCalls[harness.persistCalls.length - 1][3];
    expect(lastPersist.pinnedStatusMessageId).toBe("pin-1");
    expect(lastPersist.lastStatusMessageId).toBe("chat-1");
  });

  test("later status edits the pin in place and still sends a new chat status", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew 3 cards",
    });

    const pinSends = harness.sendCalls.filter((payload) => isPinnedPayload(payload));
    const chatSends = harness.sendCalls.filter((payload) =>
      replyContent(payload)?.includes("Alice drew 3 cards")
    );
    expect(chatSends).toHaveLength(1);
    expect(pinSends).toHaveLength(0);
    expect(harness.fetchCalls).toContain("pin-1");
    expect(harness.editCalls.some((payload) =>
      typeof payload.content === "string" && payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    )).toBe(true);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    // In-place pin edits should not rewrite the whole game document.
    expect(harness.persistCalls).toHaveLength(1);
  });

  test("upsertPinnedStatus uses the stored pin id instead of creating a second pin", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: null,
        pinnedStatusChannelId: null,
        pinnedStatusPinned: false,
      }),
    });
    harness.storedGame.pinnedStatusMessageId = "pin-1";
    harness.storedGame.pinnedStatusChannelId = "channel-1";
    harness.storedGame.pinnedStatusPinned = true;
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(
      harness.interaction,
      harness.client,
      harness.gameData,
      { content: "Alice drew 3 cards", pinFromLatest: true }
    );

    const pinSends = harness.sendCalls.filter(
      (payload) =>
        typeof payload.content === "string" &&
        payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    );
    expect(pinSends).toHaveLength(0);
    expect(harness.fetchCalls).toContain("pin-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("pinFromLatest paints the stored board, not the persist-time snapshot", async () => {
    Formatter.createGameStatusReply = async (gameData, _guild, _clientUserId, options = {}) => ({
      content: options.content ?? "📊",
      embeds: [
        {
          title: "Game Status",
          remaining: gameData?.decks?.[0]?.piles?.draw?.cards?.length ?? -1,
          handSize: gameData?.players?.[0]?.hands?.main?.length ?? 0,
        },
      ],
      files: [],
    });
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
        decks: [{ piles: { draw: { cards: [{ id: "stale-1" }, { id: "stale-2" }, { id: "stale-3" }] } } }],
        players: [{ hands: { main: [{ id: "h1" }] } }],
      }),
    });
    harness.storedGame.decks = [{ piles: { draw: { cards: [{ id: "fresh-1" }] } } }];
    harness.storedGame.players = [{ hands: { main: [{ id: "h1" }, { id: "h2" }, { id: "h3" }] } }];
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(
      harness.interaction,
      harness.client,
      harness.gameData,
      { content: "Alice drew 2 cards", pinFromLatest: true }
    );

    const pinEdit = harness.editCalls.find(
      (payload) =>
        typeof payload.content === "string" &&
        payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    );
    expect(pinEdit.embeds[0].remaining).toBe(1);
    expect(pinEdit.embeds[0].handSize).toBe(3);
  });

  test("persistPinFields failure discards the pin that was just created", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });
    let deleted = false;
    harness.pinMessage.delete = async () => {
      deleted = true;
      harness.pinMessage.pinned = false;
    };
    const originalSet = harness.client.setGameDataV2.bind(harness.client);
    harness.client.setGameDataV2 = async (...args) => {
      const data = args[3];
      if (data?.pinnedStatusMessageId) {
        throw new Error("pin persist failed");
      }
      return originalSet(...args);
    };
    const originalError = console.error;
    console.error = () => {};
    try {
      await GameStatusHelper.sendPublicStatusUpdate(
        harness.interaction,
        harness.client,
        harness.gameData,
        { content: "Alice drew 3 cards" }
      );
    } finally {
      console.error = originalError;
    }

    expect(deleted).toBe(true);
    expect(harness.unpinCalls).toContain("unpin");
    expect(harness.pinMessage.pinned).toBe(false);
  });

  test("cleanUpPreviousMessage never fetches or edits the pinned id", async () => {
    const harness = createHarness();
    const gameData = createGameData({
      lastStatusMessageId: "pin-1",
      lastStatusMessageTimestamp: Date.now(),
      pinnedStatusMessageId: "pin-1",
    });

    await GameStatusHelper.cleanUpPreviousMessage(harness.channel, gameData);

    expect(harness.fetchCalls).toHaveLength(0);
    expect(harness.editCalls).toHaveLength(0);
  });

  test("cleanUpPreviousMessage still strips a recent chat status that is not the pin", async () => {
    const harness = createHarness();
    const gameData = createGameData({
      lastStatusMessageId: "chat-old",
      lastStatusMessageTimestamp: Date.now(),
      pinnedStatusMessageId: "pin-1",
    });

    await GameStatusHelper.cleanUpPreviousMessage(harness.channel, gameData);

    expect(harness.fetchCalls).toEqual(["chat-old"]);
    expect(harness.editCalls.some((payload) => payload.id === "chat-old")).toBe(true);
  });

  test("unknown pin message is recreated and the new id is persisted", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "missing-pin",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
      fetchImpl: async (id) => {
        if (id === "missing-pin") {
          const error = new Error("Unknown Message");
          error.code = 10008;
          throw error;
        }
        return { id };
      },
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    const lastPersist = harness.persistCalls[harness.persistCalls.length - 1][3];
    expect(lastPersist.pinnedStatusMessageId).toBe("pin-1");
  });

  test("pin() failure still persists chat status and records pinnedStatusPinned = false", async () => {
    const pinError = new Error("Missing Permissions");
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
      pinThrows: pinError,
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
    expect(harness.persistCalls.some((call) => call[3].lastStatusMessageId === "chat-1")).toBe(true);
  });

  test("clearPinnedStatus marks the pin ended, unpins, and clears pin fields", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.clearPinnedStatus(harness.channel, harness.client, harness.gameData, { ended: true });

    expect(harness.editCalls.some((payload) =>
      payload.content === `${GameStatusHelper.PINNED_STATUS_HEADER} — this game has ended.`
    )).toBe(true);
    expect(harness.unpinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusChannelId).toBeNull();
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
  });

  test("clearPinnedStatus marks the pin off when the feature is toggled off", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.clearPinnedStatus(harness.channel, harness.client, harness.gameData, { ended: false });

    expect(harness.editCalls.some((payload) =>
      payload.content === `${GameStatusHelper.PINNED_STATUS_HEADER} is off for this game.`
    )).toBe(true);
    expect(harness.unpinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusChannelId).toBeNull();
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
  });

  test("clearPinnedStatus still clears fields when Discord fetch fails", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
      fetchImpl: async () => {
        throw new Error("boom");
      },
    });

    await GameStatusHelper.clearPinnedStatus(harness.channel, harness.client, harness.gameData, { ended: true });

    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusChannelId).toBeNull();
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
  });

  test("auto-pinning works when the bot has PinMessages without ManageMessages", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
      manageMessages: false,
      pinMessages: true,
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.pinnedStatusPinned).toBe(true);
    expect(
      GameStatusHelper.buildManualPinCommandNotice(
        harness.channel,
        harness.client,
        harness.gameData
      )
    ).toBe("");
  });

  test("missing Manage Messages still creates the live message without pinning", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
      manageMessages: false,
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
  });

  test("pin() permission failure still persists chat status without editing the live message notice", async () => {
    const pinError = Object.assign(new Error("Missing Permissions"), { code: 50013 });
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
      pinThrows: pinError,
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
    expect(harness.pinMessage.content).not.toContain(GameStatusHelper.MANUAL_PIN_COMMAND_NOTICE);
  });

  test("buildManualPinCommandNotice prompts manual pin when the bot cannot pin", () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true, pinnedStatusPinned: false }),
      manageMessages: false,
    });

    const notice = GameStatusHelper.buildManualPinCommandNotice(
      harness.channel,
      harness.client,
      harness.gameData
    );

    expect(notice).toBe(GameStatusHelper.MANUAL_PIN_COMMAND_NOTICE);
  });

  test("unpinned live message is re-pinned on a later update", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = false;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew 3 cards",
    });

    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusPinned).toBe(true);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("pin send failure does not fail the chat status", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });
    harness.channel.send = async (payload) => {
      harness.sendCalls.push(payload);
      if (isPinnedPayload(payload)) {
        throw new Error("cannot send pin");
      }
      return { id: "chat-1" };
    };

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
  });

  test("missing Manage Messages still edits the live message in place", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: false,
      }),
      manageMessages: false,
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.editCalls.some((payload) =>
      typeof payload.content === "string" && payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    )).toBe(true);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.pinnedStatusPinned).toBe(false);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
  });
});

describe("GameStatusHelper pinnedStatusMode", () => {
  beforeEach(() => {
    Formatter.createGameStatusReply = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReply(options.content);
    Formatter.createGameStatusReplyV2 = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReplyV2(options);
  });

  afterAll(() => {
    Formatter.createGameStatusReply = originalCreateGameStatusReply;
    Formatter.createGameStatusReplyV2 = originalCreateGameStatusReplyV2;
  });

  test("legacy boolean true/false/undefined map to on/off, and an existing mode wins", () => {
    expect(GameStatusHelper.resolvePinnedStatusMode({ pinnedStatusEnabled: true })).toBe("on");
    expect(GameStatusHelper.resolvePinnedStatusMode({ pinnedStatusEnabled: false })).toBe("off");
    expect(GameStatusHelper.resolvePinnedStatusMode({ pinnedStatusEnabled: undefined })).toBe("off");
    expect(GameStatusHelper.resolvePinnedStatusMode({})).toBe("off");
    expect(GameStatusHelper.resolvePinnedStatusMode({
      pinnedStatusMode: "full",
      pinnedStatusEnabled: false,
    })).toBe("full");
    expect(GameStatusHelper.resolvePinnedStatusMode({
      pinnedStatusMode: "on",
      pinnedStatusEnabled: false,
    })).toBe("on");
    expect(GameStatusHelper.resolvePinnedStatusMode({
      pinnedStatusMode: "off",
      pinnedStatusEnabled: true,
    })).toBe("off");
  });

  test("applyPinnedStatusModeDefaults is idempotent and does not overwrite a migrated mode", () => {
    const fromTrue = { pinnedStatusEnabled: true };
    GameStatusHelper.applyPinnedStatusModeDefaults(fromTrue);
    GameStatusHelper.applyPinnedStatusModeDefaults(fromTrue);
    expect(fromTrue.pinnedStatusMode).toBe("on");
    expect(fromTrue.pinnedStatusEnabled).toBe(true);

    const fromFalse = { pinnedStatusEnabled: false };
    GameStatusHelper.applyPinnedStatusModeDefaults(fromFalse);
    GameStatusHelper.applyPinnedStatusModeDefaults(fromFalse);
    expect(fromFalse.pinnedStatusMode).toBe("off");
    expect(fromFalse.pinnedStatusEnabled).toBe(false);

    const fromUndefined = {};
    GameStatusHelper.applyPinnedStatusModeDefaults(fromUndefined);
    GameStatusHelper.applyPinnedStatusModeDefaults(fromUndefined);
    expect(fromUndefined.pinnedStatusMode).toBe("off");
    expect(fromUndefined.pinnedStatusEnabled).toBe(false);

    const alreadyFull = { pinnedStatusMode: "full", pinnedStatusEnabled: false };
    GameStatusHelper.applyPinnedStatusModeDefaults(alreadyFull);
    GameStatusHelper.applyPinnedStatusModeDefaults(alreadyFull);
    expect(alreadyFull.pinnedStatusMode).toBe("full");
    expect(alreadyFull.pinnedStatusEnabled).toBe(false);
  });

  test("setPinnedStatusMode dual-writes the legacy boolean without deleting it", () => {
    const gameData = createGameData({ pinnedStatusEnabled: false });
    GameStatusHelper.setPinnedStatusMode(gameData, "full");
    expect(gameData.pinnedStatusMode).toBe("full");
    expect(gameData.pinnedStatusEnabled).toBe(true);

    GameStatusHelper.setPinnedStatusMode(gameData, "off");
    expect(gameData.pinnedStatusMode).toBe("off");
    expect(gameData.pinnedStatusEnabled).toBe(false);
  });

  test("mode on with a conflicting false boolean still pins (mode wins)", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMode: "on",
        pinnedStatusEnabled: false,
      }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("mode off with a conflicting true boolean does not pin", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMode: "off",
        pinnedStatusEnabled: true,
      }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
  });

  test("full mode sendGameStatus skips the chat table but still updates the pin", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew a card",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].content).toBe("Alice drew a card");
    expect(harness.chatReplyCalls[0].embeds).toBeUndefined();
    expect(harness.chatReplyCalls[0].files).toBeUndefined();
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.sendCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.lastStatusMessageId).toBeNull();
  });

  test("full mode sendPublicStatusUpdate skips the chat table but still updates the pin", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMode: "full",
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew 3 cards",
    });

    const pinSends = harness.sendCalls.filter((payload) =>
      typeof payload.content === "string" && payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    );
    const chatSends = harness.sendCalls.filter((payload) => payload.content === "Alice drew 3 cards");
    expect(chatSends).toHaveLength(1);
    expect(chatSends[0].embeds).toBeUndefined();
    expect(chatSends[0].files).toBeUndefined();
    expect(pinSends).toHaveLength(0);
    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.editCalls.some((payload) =>
      typeof payload.content === "string" && payload.content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)
    )).toBe(true);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("full mode sendGameStatus keeps command card embeds and skips the status table", async () => {
    const cardEmbed = { title: "Ace of Spades", image: { url: "https://cards.example/ace.png" } };
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "Alice played Ace of Spades to discard",
      additionalEmbeds: [cardEmbed],
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].content).toBe("Alice played Ace of Spades to discard");
    expect(harness.chatReplyCalls[0].embeds).toEqual([cardEmbed]);
    expect(harness.chatReplyCalls[0].files).toBeUndefined();
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.sendCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.sendCalls[0].files).toEqual([{ name: "table.png" }]);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("full mode sendPublicStatusUpdate keeps command card embeds and skips the status table", async () => {
    const cardEmbed = { title: "Queen of Hearts", image: { url: "https://cards.example/queen.png" } };
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMode: "full",
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice played a card to **River**",
      additionalEmbeds: [cardEmbed],
    });

    const chatSends = harness.sendCalls.filter((payload) => payload.content === "Alice played a card to **River**");
    expect(chatSends).toHaveLength(1);
    expect(chatSends[0].embeds).toEqual([cardEmbed]);
    expect(chatSends[0].files).toBeUndefined();
    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("full mode sendPublicStatusUpdate posts attached card media without the status table", async () => {
    const cardEmbed = { title: "Combat: Staged Incident", image: { url: "attachment://played-card-staged-1.png" } };
    const cardFile = { name: "played-card-staged-1.png" };
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusMode: "full",
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice has Played to discard pile:",
      additionalEmbeds: [cardEmbed],
      additionalFiles: [cardFile],
    });

    const chatSends = harness.sendCalls.filter((payload) =>
      payload.content === "Alice has Played to discard pile:"
    );
    expect(chatSends).toHaveLength(1);
    expect(chatSends[0].embeds).toEqual([cardEmbed]);
    expect(chatSends[0].files).toEqual([cardFile]);
    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
  });

  test("full mode preserves command-owned files without the status table image", async () => {
    const cardFile = { name: "played-card.png" };
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "Alice played a card to their play area",
      additionalFiles: [cardFile],
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].content).toBe("Alice played a card to their play area");
    expect(harness.chatReplyCalls[0].files).toEqual([cardFile]);
    expect(harness.chatReplyCalls[0].embeds).toBeUndefined();
    expect(harness.sendCalls[0].files).toEqual([{ name: "table.png" }]);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
  });

  test("full mode plus explicitStatus still posts the chat table and updates the pin", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
      explicitStatus: true,
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("on mode with pinnedStatusMode still posts chat status and updates the pin", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "on" }),
    });

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(harness.sendCalls).toHaveLength(1);
    expect(harness.gameData.lastStatusMessageId).toBe("chat-1");
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("off mode with pinnedStatusMode still posts chat status and does not pin", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "off" }),
    });

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "drew a card",
    });

    expect(harness.sendCalls).toHaveLength(1);
    expect(replyContent(harness.sendCalls[0])).toContain("drew a card");
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.gameData.pinnedStatusMessageId).toBeNull();
  });

  test("full mode resolveDeferredReply resolves the interaction without the table", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "created a new pile",
      resolveDeferredReply: true,
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].content).toBe("created a new pile");
    expect(harness.chatReplyCalls[0].embeds).toBeUndefined();
    const chatSends = harness.sendCalls.filter((payload) => payload.content === "created a new pile");
    expect(chatSends).toHaveLength(0);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
    expect(harness.gameData.lastStatusMessageId).toBeNull();
  });

  test("full mode does not overwrite an interaction that already has a bespoke reply", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });
    harness.interaction.replied = true;
    harness.interaction.deferred = true;

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "should not replace bespoke reply",
    });

    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("full mode does not strip embeds from an interaction that already replied with card media", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });
    harness.interaction.replied = true;
    harness.interaction.deferred = true;

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "should not replace card image",
      additionalEmbeds: [{ title: "should not be posted as a second reply" }],
    });

    expect(harness.chatReplyCalls).toHaveLength(0);
    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
  });

  test("full mode resolveDeferredReply keeps command card embeds without the table", async () => {
    const cardEmbed = { title: "Two of Clubs" };
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice played Two of Clubs",
      additionalEmbeds: [cardEmbed],
      resolveDeferredReply: true,
    });

    expect(harness.chatReplyCalls).toHaveLength(1);
    expect(harness.chatReplyCalls[0].content).toBe("Alice played Two of Clubs");
    expect(harness.chatReplyCalls[0].embeds).toEqual([cardEmbed]);
    const chatSends = harness.sendCalls.filter((payload) => payload.content === "Alice played Two of Clubs");
    expect(chatSends).toHaveLength(0);
    expect(harness.gameData.lastStatusMessageId).toBeNull();
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });
});

describe("GameStatusHelper.refreshPinnedStatusAfterGameSave", () => {
  beforeEach(() => {
    Formatter.createGameStatusReply = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReply(options.content);
    Formatter.createGameStatusReplyV2 = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReplyV2(options);
  });

  afterEach(() => {
    while (openHarnesses.length) {
      openHarnesses.pop().cleanup();
    }
  });

  test("no-ops when pinned live status is off", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      harness.client,
      { channel: harness.channel, guildId: harness.interaction.guildId, channelId: harness.interaction.channelId },
      harness.gameData
    );

    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
    expect(harness.editCalls).toHaveLength(0);
  });

  test("no-ops for deleted games even when pin mode is on", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        isdeleted: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      harness.client,
      { channel: harness.channel, guildId: harness.interaction.guildId, channelId: harness.interaction.channelId },
      harness.gameData
    );

    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.editCalls).toHaveLength(0);
  });

  test("skipPinnedRefresh avoids creating or editing the pin", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      harness.client,
      { channel: harness.channel, guildId: harness.interaction.guildId, channelId: harness.interaction.channelId },
      harness.gameData,
      { skipPinnedRefresh: true }
    );

    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.pinCalls).toHaveLength(0);
  });

  test("creates and pins a live status message after a game save", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      harness.client,
      {
        channel: harness.channel,
        guildId: harness.interaction.guildId,
        channelId: harness.interaction.channelId,
        interaction: harness.interaction,
      },
      harness.gameData
    );

    expect(harness.sendCalls).toHaveLength(1);
    expect(isPinnedPayload(harness.sendCalls[0])).toBe(true);
    expect(harness.pinCalls).toHaveLength(1);
    expect(harness.gameData.pinnedStatusMessageId).toBe("pin-1");
  });

  test("edits an existing pin in place instead of posting a new chat status", async () => {
    const harness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      harness.client,
      { channel: harness.channel, guildId: harness.interaction.guildId, channelId: harness.interaction.channelId },
      harness.gameData
    );

    expect(harness.sendCalls).toHaveLength(0);
    expect(harness.editCalls.length).toBeGreaterThanOrEqual(1);
    expect(harness.editCalls[0].content.startsWith(GameStatusHelper.PINNED_STATUS_HEADER)).toBe(true);
    expect(harness.chatReplyCalls).toHaveLength(0);
  });
});

describe("GameStatusHelper Open Table button", () => {
  beforeEach(() => {
    Formatter.createGameStatusReply = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReply(options.content);
    Formatter.createGameStatusReplyV2 = async (_gameData, _guild, _clientUserId, options = {}) =>
      snapshotReplyV2(options);
  });

  afterEach(() => {
    while (openHarnesses.length) {
      openHarnesses.pop().cleanup();
    }
  });

  afterAll(() => {
    Formatter.createGameStatusReply = originalCreateGameStatusReply;
    Formatter.createGameStatusReplyV2 = originalCreateGameStatusReplyV2;
  });

  function openTableButtonJson(payload) {
    let found = null;
    DiscordV2.walkV2Components(payload?.components || [], (comp) => {
      if (comp.type === ComponentType.Button && comp.label === VisualLaunch.OPEN_TABLE_LABEL) {
        found = comp;
      }
    });
    return found;
  }

  test("attaches Open Table button to chat status and pinned status in a normal text channel", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });
    harness.channel.type = ChannelType.GuildText;

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(openTableButtonJson(harness.chatReplyCalls[0])).toEqual(
      expect.objectContaining({
        label: VisualLaunch.OPEN_TABLE_LABEL,
        custom_id: VisualLaunch.openVisualCustomId("channel-1"),
      })
    );
    expect(openTableButtonJson(harness.sendCalls[0])).toEqual(
      expect.objectContaining({
        label: VisualLaunch.OPEN_TABLE_LABEL,
        custom_id: VisualLaunch.openVisualCustomId("channel-1"),
      })
    );
  });

  test("attaches Open Table button on sendPublicStatusUpdate in a normal text channel", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: false }),
    });
    harness.channel.type = ChannelType.GuildText;

    await GameStatusHelper.sendPublicStatusUpdate(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew a card",
    });

    expect(openTableButtonJson(harness.sendCalls[0])).toEqual(
      expect.objectContaining({
        label: VisualLaunch.OPEN_TABLE_LABEL,
        custom_id: VisualLaunch.openVisualCustomId("channel-1"),
      })
    );
  });

  test("omits Open Table button in forum post threads on chat status and pinned status", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusEnabled: true }),
    });
    harness.channel.type = ChannelType.PublicThread;
    harness.channel.isThread = () => true;
    harness.channel.parent = { id: "forum-1", type: ChannelType.GuildForum, name: "games" };

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "📊",
    });

    expect(openTableButtonJson(harness.chatReplyCalls[0])).toBeNull();
    expect(openTableButtonJson(harness.sendCalls[0])).toBeNull();
  });

  test("full mode keeps Open Table on the pin and does not add it to non-status chat replies", async () => {
    const harness = createHarness({
      gameData: createGameData({ pinnedStatusMode: "full" }),
    });
    harness.channel.type = ChannelType.GuildText;

    await GameStatusHelper.sendGameStatus(harness.interaction, harness.client, harness.gameData, {
      content: "Alice drew a card",
    });

    expect(harness.chatReplyCalls[0].components).toBeUndefined();
    expect(openTableButtonJson(harness.sendCalls[0])).toEqual(
      expect.objectContaining({
        label: VisualLaunch.OPEN_TABLE_LABEL,
        custom_id: VisualLaunch.openVisualCustomId("channel-1"),
      })
    );
  });

  test("refreshPinnedStatusAfterGameSave includes Open Table in text channels and omits it in forum posts", async () => {
    const textHarness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    textHarness.channel.type = ChannelType.GuildText;

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      textHarness.client,
      { channel: textHarness.channel, guildId: textHarness.interaction.guildId, channelId: textHarness.interaction.channelId },
      textHarness.gameData
    );

    expect(openTableButtonJson(textHarness.editCalls[0])).toEqual(
      expect.objectContaining({
        label: VisualLaunch.OPEN_TABLE_LABEL,
        custom_id: VisualLaunch.openVisualCustomId("channel-1"),
      })
    );

    const forumHarness = createHarness({
      gameData: createGameData({
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    forumHarness.channel.type = ChannelType.PublicThread;
    forumHarness.channel.isThread = () => true;
    forumHarness.channel.parent = { id: "forum-1", type: ChannelType.GuildForum, name: "games" };

    await GameStatusHelper.refreshPinnedStatusAfterGameSave(
      forumHarness.client,
      { channel: forumHarness.channel, guildId: forumHarness.interaction.guildId, channelId: forumHarness.interaction.channelId },
      forumHarness.gameData
    );

    expect(forumHarness.editCalls[0].components).toEqual([]);
  });

  test("cleanUpPreviousMessage and clearPinnedStatus strip components", async () => {
    const harness = createHarness({
      gameData: createGameData({
        lastStatusMessageId: "chat-old",
        lastStatusMessageTimestamp: Date.now(),
        pinnedStatusEnabled: true,
        pinnedStatusMessageId: "pin-1",
        pinnedStatusChannelId: "channel-1",
        pinnedStatusPinned: true,
      }),
    });
    harness.pinMessage.pinned = true;

    await GameStatusHelper.cleanUpPreviousMessage(harness.channel, harness.gameData);
    const cleanupEdit = harness.editCalls.find((payload) => payload.id === "chat-old");
    expect(cleanupEdit.components).toEqual([]);

    await GameStatusHelper.clearPinnedStatus(harness.channel, harness.client, harness.gameData, {
      ended: true,
    });
    const clearEdit = harness.editCalls.find(
      (payload) => payload.content === `${GameStatusHelper.PINNED_STATUS_HEADER} — this game has ended.`
    );
    expect(clearEdit.components).toEqual([]);
  });
});
