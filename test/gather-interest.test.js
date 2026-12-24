const { describe, expect, test, beforeEach, afterEach } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ButtonStyle, ComponentType, MessageFlags } = require("discord.js");
const BoardGameGeek = require("../modules/BoardGameGeek");
const GatherInterest = require("../modules/GatherInterest");
const GameStore = require("../db/gameStore.js");
const Lfg = require("../slashcommands/info/lfg.js");
const { withHarness } = require("./helpers/harness");

function getV2Container(payload) {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.embeds).toBeUndefined();
  expect(payload.content).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const json = payload.components[0].toJSON();
  expect(json.type).toBe(ComponentType.Container);
  return json;
}

function getContainerActionRows(containerJson) {
  return containerJson.components.filter((c) => c.type === ComponentType.ActionRow);
}

function getContainerText(containerJson) {
  const parts = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === ComponentType.TextDisplay && typeof node.content === "string") {
      parts.push(node.content);
    }
    if (Array.isArray(node.components)) {
      for (const child of node.components) walk(child);
    }
    if (Array.isArray(node.items)) {
      for (const item of node.items) {
        if (Array.isArray(item.components)) {
          for (const child of item.components) walk(child);
        }
      }
    }
  };
  walk(containerJson);
  return parts.join("\n");
}

function sampleGame(overrides = {}) {
  return {
    bggId: "266192",
    name: "Wingspan",
    image: "https://example.com/wingspan.png",
    minPlayers: 1,
    maxPlayers: 5,
    minPlaytime: 40,
    maxPlaytime: 70,
    weight: "2.45",
    yearPublished: 2019,
    url: "https://boardgamegeek.com/boardgame/266192",
    ...overrides,
  };
}

function sampleGather(overrides = {}) {
  return GatherInterest.createGather({
    guildId: "guild-1",
    channelId: "channel-1",
    hostUserId: "host-1",
    hostDisplayName: "Hosty",
    game: sampleGame(),
    now: new Date("2026-09-07T12:00:00.000Z"),
    ...overrides,
  });
}

function memoryClient(initial = {}) {
  const store = { ...initial };
  return {
    store,
    getGameDataV2: async (guildId, collection, id) => {
      const key = `${guildId}:${collection}:${id}`;
      const value = store[key];
      return value ? JSON.parse(JSON.stringify(value)) : null;
    },
    setGameDataV2: async (guildId, collection, id, data) => {
      store[`${guildId}:${collection}:${id}`] = JSON.parse(JSON.stringify(data));
    },
  };
}

function buttonInteraction({
  customId,
  userId = "user-1",
  displayName = "Alex",
  guildId = "guild-1",
  edits,
  replies,
} = {}) {
  const interaction = {
    customId,
    guildId,
    user: { id: userId, username: displayName },
    member: { displayName },
    deferred: false,
    replied: false,
    message: {
      edit: async (payload) => {
        edits.push(payload);
        return payload;
      },
    },
    deferReply: async () => {
      interaction.deferred = true;
    },
    reply: async (payload) => {
      interaction.replied = true;
      replies.push(payload);
      return payload;
    },
    editReply: async (payload) => {
      replies.push(payload);
      return payload;
    },
  };
  return interaction;
}

describe("GatherInterest levels and roster", () => {
  test("counts header includes three levels with Flexible last", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "very", "A", new Date("2026-09-07T12:01:00Z"));
    GatherInterest.upsertInterest(gather, "b", "somewhat", "B", new Date("2026-09-07T12:02:00Z"));
    GatherInterest.upsertInterest(gather, "c", "somewhat", "C", new Date("2026-09-07T12:03:00Z"));
    GatherInterest.upsertInterest(gather, "d", "somewhat", "D", new Date("2026-09-07T12:04:00Z"));
    GatherInterest.upsertInterest(gather, "e", "flexible", "E", new Date("2026-09-07T12:05:00Z"));

    expect(GatherInterest.headerCounts(gather)).toBe(
      "Very: 1 · Somewhat: 3 · Flexible: 1"
    );
  });

  test("roster groups strongest-first and keeps one entry per user", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "somewhat", "Ann", new Date("2026-09-07T12:01:00Z"));
    GatherInterest.upsertInterest(gather, "a", "very", "Ann", new Date("2026-09-07T12:02:00Z"));
    GatherInterest.upsertInterest(gather, "b", "flexible", "Bob", new Date("2026-09-07T12:03:00Z"));

    const text = GatherInterest.buildRosterText(gather);
    expect(text.indexOf("Very interested")).toBeLessThan(text.indexOf("Flexibly interested"));
    expect(text).toContain("Ann · <@a>");
    expect(text).toContain("Bob · <@b>");
    expect(text).not.toContain("Only a little interested");
    expect(text).not.toContain("Give my spot away");
    expect(Object.keys(gather.interests)).toEqual(["a", "b"]);
    expect(gather.interests.a.level).toBe("very");
  });

  test("same-level click keeps registration instead of toggling off", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "somewhat", "Ann");
    GatherInterest.upsertInterest(gather, "a", "somewhat", "Ann");
    expect(gather.interests.a.level).toBe("somewhat");
    expect(Object.keys(gather.interests)).toHaveLength(1);
  });

  test("empty roster has a prompt instead of empty groups", () => {
    const gather = sampleGather();
    expect(GatherInterest.buildRosterText(gather)).toContain("No one has registered yet");
  });

  test("panel description shows host, game, and flexible as first-class", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "flex", "flexible", "Casey");
    const description = GatherInterest.buildPanelDescription(gather);
    expect(description).toContain("Hosty · <@host-1>");
    expect(description).toContain("[Wingspan](https://boardgamegeek.com/boardgame/266192)");
    expect(description).toContain("1–5 players");
    expect(description).toContain("**Flexibly interested**");
    expect(description).toContain("Casey · <@flex>");
    expect(description).toContain("Flexible: 1");
    expect(description).toContain(GatherInterest.FLEXIBLE_MEANING);
    expect(description).not.toContain("Give my spot away");
  });

  test("custom gather panel uses the playtest name without BGG art, weight, or link", () => {
    const gather = sampleGather({
      game: GatherInterest.snapshotFromCustom("My Prototype v3"),
    });
    const description = GatherInterest.buildPanelDescription(gather);
    expect(description).toContain("My Prototype v3");
    expect(description).toContain(GatherInterest.CUSTOM_PLAYTEST_LABEL);
    expect(description).not.toContain("boardgamegeek.com");
    expect(description).not.toContain("players");
    expect(description).not.toContain("weight");
    const embed = GatherInterest.buildPanelEmbed(gather).toJSON();
    expect(embed.thumbnail).toBeUndefined();
    expect(embed.url).toBeUndefined();
    const gameEmbed = GatherInterest.buildCustomGameEmbed("My Prototype v3").toJSON();
    expect(gameEmbed.title).toBe("My Prototype v3");
    expect(gameEmbed.description).toBe("Custom / playtest");
    expect(gameEmbed.url).toBeUndefined();
    expect(gameEmbed.thumbnail).toBeUndefined();
    expect(gameEmbed.image).toBeUndefined();
  });
});

describe("GatherInterest panel components", () => {
  test("open panel has three interest buttons plus host Close and Start game", () => {
    const gather = sampleGather();
    const rows = GatherInterest.buildPanelComponents(gather).map((row) => row.toJSON());
    expect(rows[0].components.map((c) => c.label)).toEqual([
      "Very interested",
      "Somewhat interested",
      "Flexibly interested",
    ]);
    expect(rows[0].components.every((c) => c.disabled === false)).toBe(true);
    expect(rows[1].components.map((c) => c.label)).toEqual([
      "Close interest",
      "Start game",
    ]);
    expect(rows[0].components[2].custom_id).toBe(
      GatherInterest.interestCustomId(gather.id, "flexible")
    );
    expect(rows[1].components[1].custom_id).toBe(
      GatherInterest.startCustomId(gather.id)
    );
  });

  test("closed panel disables interest buttons and offers Re-open plus Start game", () => {
    const gather = sampleGather();
    GatherInterest.setStatus(gather, "closed", new Date("2026-09-07T13:00:00Z"));
    const rows = GatherInterest.buildPanelComponents(gather).map((row) => row.toJSON());
    expect(rows[0].components.every((c) => c.disabled === true)).toBe(true);
    expect(rows[1].components.map((c) => c.label)).toEqual([
      "Re-open interest",
      "Start game",
    ]);
    expect(gather.status).toBe("closed");
    expect(gather.closedAt).toBe("2026-09-07T13:00:00.000Z");
  });

  test("started panel locks interest and links to the game thread", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "very", "Ann");
    GatherInterest.markStarted(gather, {
      threadId: "thread-1",
      gameId: "thread-1",
      seatedUserIds: ["a"],
      now: new Date("2026-09-07T14:00:00Z"),
    });
    const rows = GatherInterest.buildPanelComponents(gather).map((row) => row.toJSON());
    expect(rows[0].components.every((c) => c.disabled === true)).toBe(true);
    expect(rows[1].components[0].style).toBe(5); // Link
    expect(rows[1].components[0].url).toBe(
      "https://discord.com/channels/guild-1/thread-1"
    );
    const description = GatherInterest.buildPanelDescription(gather);
    expect(description).toContain("**Game Started**");
    expect(description).toContain("**Currently Playing**");
    expect(description).toContain("**Interest**");
    expect(description.indexOf("**Currently Playing**")).toBeLessThan(
      description.indexOf("**Interest**")
    );
    expect(description.indexOf("**Game Started**")).toBeLessThan(
      description.indexOf("**Currently Playing**")
    );
    expect(description).toContain("<#thread-1>");
    expect(description).toContain("Ann · <@a>");
    expect(description).not.toContain("**Started.**");
    expect(gather.status).toBe("started");
    expect(gather.startedAt).toBe("2026-09-07T14:00:00.000Z");
  });

  test("started panel keeps Currently Playing above Interest for non-interest seats", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "very", "Ann");
    GatherInterest.markStarted(gather, {
      threadId: "thread-1",
      gameId: "thread-1",
      seatedUserIds: ["a", "ghost"],
      seatedDisplayNames: { ghost: "Guest" },
    });
    const description = GatherInterest.buildPanelDescription(gather);
    expect(description).toContain("Guest · <@ghost>");
    expect(description.indexOf("Guest · <@ghost>")).toBeLessThan(
      description.indexOf("**Interest**")
    );
    expect(description.indexOf("**Very interested**")).toBeGreaterThan(
      description.indexOf("**Interest**")
    );
  });
});

describe("GatherInterest custom ids", () => {
  test("parses interest, close, reopen, and start ids", () => {
    expect(GatherInterest.parseCustomId("gather:somewhat:abc")).toEqual({
      action: "interest",
      level: "somewhat",
      gatherId: "abc",
    });
    expect(GatherInterest.parseCustomId("gather:close:abc")).toEqual({
      action: "close",
      gatherId: "abc",
    });
    expect(GatherInterest.parseCustomId("gather:reopen:abc")).toEqual({
      action: "reopen",
      gatherId: "abc",
    });
    expect(GatherInterest.parseCustomId("gather:start:abc")).toEqual({
      action: "start",
      gatherId: "abc",
    });
    expect(GatherInterest.parseCustomId("gather:little:abc")).toEqual({
      action: "interest",
      level: "somewhat",
      gatherId: "abc",
    });
    expect(GatherInterest.parseCustomId("public")).toBeNull();
    expect(GatherInterest.parseCustomId("gather:nope:abc")).toBeNull();
  });
});

describe("GatherInterest legacy four-level migration", () => {
  test("upserting little stores somewhat so old clicks keep people on the roster", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "d", "little", "Dee");
    expect(gather.interests.d.level).toBe("somewhat");
    expect(GatherInterest.headerCounts(gather)).toBe(
      "Very: 0 · Somewhat: 1 · Flexible: 0"
    );
    expect(GatherInterest.buildRosterText(gather)).toContain("**Somewhat interested**");
    expect(GatherInterest.buildRosterText(gather)).toContain("Dee · <@d>");
    expect(GatherInterest.buildRosterText(gather)).not.toContain("Only a little interested");
  });

  test("normalizeGather maps stored little to somewhat and is idempotent", () => {
    const gather = sampleGather();
    gather.interests = {
      a: { level: "little", displayName: "Ann", updatedAt: "2026-09-07T12:04:00.000Z" },
      b: { level: "very", displayName: "Bob", updatedAt: "2026-09-07T12:01:00.000Z" },
      c: { level: "flexible", displayName: "Casey", updatedAt: "2026-09-07T12:05:00.000Z" },
    };
    GatherInterest.normalizeGather(gather);
    expect(gather.interests.a.level).toBe("somewhat");
    expect(gather.interests.b.level).toBe("very");
    expect(gather.interests.c.level).toBe("flexible");
    GatherInterest.normalizeGather(gather);
    expect(gather.interests.a.level).toBe("somewhat");
    expect(GatherInterest.headerCounts(gather)).toBe(
      "Very: 1 · Somewhat: 1 · Flexible: 1"
    );
  });

  test("loadGather rewrites little onto somewhat without dropping the person", async () => {
    const gather = sampleGather();
    gather.interests = {
      d: { level: "little", displayName: "Dee", updatedAt: "2026-09-07T12:04:00.000Z" },
    };
    const client = memoryClient({
      [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
    });
    const loaded = await GatherInterest.loadGather(client, gather.guildId, gather.id);
    expect(loaded.interests.d.level).toBe("somewhat");
    expect(GatherInterest.buildRosterText(loaded)).toContain("Dee · <@d>");
    expect(GatherInterest.buildRosterText(loaded)).toContain("**Somewhat interested**");
  });

  test("clicking an old little button on a legacy gather registers as somewhat and rebuilds three buttons", async () => {
    const gather = sampleGather({ panelVersion: GatherInterest.PANEL_VERSION_LEGACY });
    gather.interests = {
      other: { level: "little", displayName: "Other", updatedAt: "2026-09-07T12:04:00.000Z" },
    };
    const client = memoryClient({
      [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
    });
    const edits = [];
    const replies = [];
    await GatherInterest.handleButton(
      buttonInteraction({
        customId: `gather:little:${gather.id}`,
        userId: "user-1",
        displayName: "Alex",
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toBe("Registered: Somewhat interested");
    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.interests["user-1"].level).toBe("somewhat");
    expect(stored.interests.other.level).toBe("somewhat");
    expect(edits[0].flags).toBeUndefined();
    expect(edits[0].embeds).toHaveLength(1);
    expect(edits[0].components[0].components.map((c) => c.data.label)).toEqual([
      "Very interested",
      "Somewhat interested",
      "Flexibly interested",
    ]);
  });
});

describe("GatherInterest BGG snapshot", () => {
  test("captures the fields used on the panel", () => {
    const snapshot = GatherInterest.snapshotFromBgg({
      gameId: 266192,
      gameName: "Wingspan",
      gameInfo: {
        image: "https://example.com/wingspan.png",
        minplayers: 1,
        maxplayers: 5,
        minplaytime: 40,
        maxplaytime: 70,
        yearpublished: 2019,
        statistics: { ratings: { averageweight: "2.45" } },
      },
    });
    expect(snapshot).toEqual(sampleGame());
  });

  test("custom snapshot stores name without BGG scrape fields", () => {
    const snapshot = GatherInterest.snapshotFromCustom("My Prototype v3");
    expect(snapshot).toEqual({
      bggId: null,
      customName: "My Prototype v3",
      isCustom: true,
      name: "My Prototype v3",
      image: null,
      minPlayers: null,
      maxPlayers: null,
      minPlaytime: null,
      maxPlaytime: null,
      weight: null,
      yearPublished: null,
      url: null,
    });
    expect(GatherInterest.gameSummaryLine(snapshot)).toBe("");
  });
});

describe("GatherInterest persistence shape", () => {
  test("does not use game-document fields that would trigger migrateGameData", () => {
    const gather = sampleGather();
    expect(gather.kind).toBe("gather");
    expect(gather.name).toBeUndefined();
    expect(gather.players).toBeUndefined();
    expect(gather.decks).toBeUndefined();
    expect(gather.tokens).toBeUndefined();
    expect(gather.game.name).toBe("Wingspan");
    expect(gather.status).toBe("open");
    expect(gather.startedThreadId).toBeNull();
    expect(gather.startedGameId).toBeNull();
    expect(gather.seatedUserIds).toEqual([]);
    expect(gather.seatedDisplayNames).toEqual({});
    expect(gather.startedAt).toBeNull();
  });

  test("survives JSON round-trip used by sqlite documents", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "flexible", "Ann");
    const restored = JSON.parse(JSON.stringify(gather));
    expect(restored.interests.a.level).toBe("flexible");
    expect(GatherInterest.headerCounts(restored)).toBe(
      "Very: 0 · Somewhat: 0 · Flexible: 1"
    );
  });

  test("GameStore keeps gather documents across a new connection", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gather-store-"));
    const previous = process.env.GAMEBOT_DATA_DIR;
    process.env.GAMEBOT_DATA_DIR = tmp;
    let store1;
    let store2;
    try {
      store1 = new GameStore();
      const gather = sampleGather();
      GatherInterest.upsertInterest(gather, "a", "very", "Ann");
      store1.upsertGameData(gather.guildId, GatherInterest.COLLECTION, gather.id, gather);
      store1.db.close();

      store2 = new GameStore();
      const loaded = store2.getSpecificGameData(
        gather.guildId,
        GatherInterest.COLLECTION,
        gather.id
      );
      expect(loaded.kind).toBe("gather");
      expect(loaded.hostUserId).toBe("host-1");
      expect(loaded.interests.a.level).toBe("very");
      expect(loaded.game.bggId).toBe("266192");
    } finally {
      try { store2?.db.close(); } catch {}
      if (previous === undefined) delete process.env.GAMEBOT_DATA_DIR;
      else process.env.GAMEBOT_DATA_DIR = previous;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("custom gather identity survives a new GameStore connection", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gather-custom-"));
    const previous = process.env.GAMEBOT_DATA_DIR;
    process.env.GAMEBOT_DATA_DIR = tmp;
    let store1;
    let store2;
    try {
      store1 = new GameStore();
      const gather = sampleGather({
        game: GatherInterest.snapshotFromCustom("My Prototype v3"),
      });
      GatherInterest.upsertInterest(gather, "a", "very", "Ann");
      store1.upsertGameData(gather.guildId, GatherInterest.COLLECTION, gather.id, gather);
      store1.db.close();

      store2 = new GameStore();
      const loaded = store2.getSpecificGameData(
        gather.guildId,
        GatherInterest.COLLECTION,
        gather.id
      );
      expect(loaded.kind).toBe("gather");
      expect(loaded.game.isCustom).toBe(true);
      expect(loaded.game.customName).toBe("My Prototype v3");
      expect(loaded.game.name).toBe("My Prototype v3");
      expect(loaded.game.bggId).toBeNull();
      expect(loaded.interests.a.level).toBe("very");
    } finally {
      try { store2?.db.close(); } catch {}
      if (previous === undefined) delete process.env.GAMEBOT_DATA_DIR;
      else process.env.GAMEBOT_DATA_DIR = previous;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("GatherInterest button handler", () => {
  let gather;
  let client;
  let edits;
  let replies;

  beforeEach(() => {
    gather = sampleGather();
    client = memoryClient({
      [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
    });
    edits = [];
    replies = [];
  });

  test("registers interest, edits the V2 panel in place, and confirms ephemerally", async () => {
    const interaction = buttonInteraction({
      customId: GatherInterest.interestCustomId(gather.id, "somewhat"),
      edits,
      replies,
    });

    const handled = await GatherInterest.handleButton(interaction, client);
    expect(handled).toBe(true);
    expect(edits).toHaveLength(1);
    expect(edits[0].allowedMentions).toEqual({ parse: [] });
    const container = getV2Container(edits[0]);
    expect(container.accent_color).toBe(0x2ecc71);
    expect(getContainerText(container)).toContain("Alex · <@user-1>");
    expect(replies[0]).toMatchObject({
      content: "Registered: Somewhat interested",
      flags: MessageFlags.Ephemeral,
    });

    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.interests["user-1"].level).toBe("somewhat");
  });

  test("changing level updates the single roster entry in V2 container", async () => {
    GatherInterest.upsertInterest(gather, "user-1", "very", "Alex");
    await client.setGameDataV2(gather.guildId, GatherInterest.COLLECTION, gather.id, gather);

    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.interestCustomId(gather.id, "flexible"),
        edits,
        replies,
      }),
      client
    );

    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(Object.keys(stored.interests)).toEqual(["user-1"]);
    expect(stored.interests["user-1"].level).toBe("flexible");
    expect(replies[0].content).toBe(
      `Registered: ${GatherInterest.LEVELS.flexible.confirm}`
    );
    const container = getV2Container(edits[0]);
    const text = getContainerText(container);
    expect(text).toContain("**Flexibly interested**");
    expect(text).not.toContain("**Very interested**");
  });

  test("host can close interest so buttons stop accepting clicks", async () => {
    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.closeCustomId(gather.id),
        userId: "host-1",
        displayName: "Hosty",
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toContain("Interest closed");
    const container = getV2Container(edits[0]);
    expect(container.accent_color).toBe(0x95a5a6);
    const rows = getContainerActionRows(container);
    expect(rows[0].components.every((c) => c.disabled)).toBe(true);
    expect(rows[1].components.map((c) => c.label)).toEqual([
      "Re-open interest",
      "Start game",
    ]);

    const closedClicks = [];
    const closedReplies = [];
    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.interestCustomId(gather.id, "very"),
        edits: closedClicks,
        replies: closedReplies,
      }),
      client
    );
    expect(closedClicks).toHaveLength(0);
    expect(closedReplies[0].content).toBe("Interest is closed for this gather.");
  });

  test("non-host cannot close interest", async () => {
    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.closeCustomId(gather.id),
        userId: "intruder",
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toBe("Only the host can close interest.");
    expect(edits).toHaveLength(0);
    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("open");
  });

  test("host can re-open a closed gather", async () => {
    GatherInterest.setStatus(gather, "closed");
    await client.setGameDataV2(gather.guildId, GatherInterest.COLLECTION, gather.id, gather);

    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.reopenCustomId(gather.id),
        userId: "host-1",
        displayName: "Hosty",
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toContain("re-opened");
    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("open");
    const container = getV2Container(edits[0]);
    expect(container.accent_color).toBe(0x2ecc71);
    const rows = getContainerActionRows(container);
    expect(rows[0].components.every((c) => !c.disabled)).toBe(true);
    expect(rows[1].components.map((c) => c.label)).toEqual([
      "Close interest",
      "Start game",
    ]);
  });

  test("host cannot re-open a gather that already started", async () => {
    GatherInterest.markStarted(gather, {
      threadId: "thread-1",
      gameId: "thread-1",
      seatedUserIds: ["user-1"],
    });
    await client.setGameDataV2(gather.guildId, GatherInterest.COLLECTION, gather.id, gather);

    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.reopenCustomId(gather.id),
        userId: "host-1",
        displayName: "Hosty",
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toContain("already started");
    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(edits).toHaveLength(0);
  });

  test("ignores unrelated buttons so collectors keep working", async () => {
    const interaction = buttonInteraction({
      customId: "public",
      edits,
      replies,
    });
    const handled = await GatherInterest.handleButton(interaction, client);
    expect(handled).toBe(false);
    expect(interaction.deferred).toBe(false);
    expect(replies).toHaveLength(0);
  });
});

describe("GatherInterest two-phase save race", () => {
  test("post-save does not clobber a click that already registered", async () => {
    const gather = sampleGather();
    const client = memoryClient();
    await GatherInterest.saveGather(client, gather);

    const posted = JSON.parse(JSON.stringify(gather));
    posted.gameMessageId = "game-msg";
    posted.interestMessageId = "panel-msg";

    const edits = [];
    const replies = [];
    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.interestCustomId(gather.id, "very"),
        edits,
        replies,
      }),
      client
    );
    expect(replies[0].content).toBe("Registered: Very interested");

    const afterClick = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(afterClick.interests["user-1"].level).toBe("very");
    expect(afterClick.interestMessageId).toBeNull();

    // Command save #2 still holds the empty in-memory roster plus new ids.
    await GatherInterest.saveGatherAfterPost(client, posted);

    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.interests["user-1"].level).toBe("very");
    expect(stored.gameMessageId).toBe("game-msg");
    expect(stored.interestMessageId).toBe("panel-msg");
    expect(Object.keys(stored.interests)).toEqual(["user-1"]);
  });

  test("concurrent click and post-save keep both interests and message ids", async () => {
    const gather = sampleGather();
    const client = memoryClient();
    await GatherInterest.saveGather(client, gather);

    const posted = JSON.parse(JSON.stringify(gather));
    posted.gameMessageId = "game-msg";
    posted.interestMessageId = "panel-msg";

    const originalSet = client.setGameDataV2;
    client.setGameDataV2 = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      return originalSet(...args);
    };

    const edits = [];
    const replies = [];
    await Promise.all([
      GatherInterest.handleButton(
        buttonInteraction({
          customId: GatherInterest.interestCustomId(gather.id, "somewhat"),
          edits,
          replies,
        }),
        client
      ),
      GatherInterest.saveGatherAfterPost(client, posted),
    ]);

    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.interests["user-1"].level).toBe("somewhat");
    expect(stored.gameMessageId).toBe("game-msg");
    expect(stored.interestMessageId).toBe("panel-msg");
    expect(replies[0].content).toBe("Registered: Somewhat interested");
  });

  test("withGatherLock serializes the same gather and releases the map entry", async () => {
    const order = [];
    await Promise.all([
      GatherInterest.withGatherLock("lock-a", async () => {
        order.push("a-start");
        await new Promise((resolve) => setTimeout(resolve, 20));
        order.push("a-end");
      }),
      GatherInterest.withGatherLock("lock-a", async () => {
        order.push("b-start");
        order.push("b-end");
      }),
    ]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);

    // After both waiters finish the last one must delete the entry so a
    // later lock is not chained onto a resolved leftover promise forever.
    expect(GatherInterest.hasActiveLock("lock-a")).toBe(false);
    const after = [];
    await GatherInterest.withGatherLock("lock-a", async () => {
      after.push("c");
    });
    expect(after).toEqual(["c"]);
    expect(GatherInterest.hasActiveLock("lock-a")).toBe(false);
  });
});

describe("/lfg command", () => {
  test("slash description fits Discord's 100-character limit and teaches the feature", () => {
    const command = new Lfg({ config: {}, logger: { log: () => {} } });
    const json = command.data.toJSON();
    expect(json.name).toBe("lfg");
    expect(json.description).toBe(
      "Open a Who's interested? panel for a BGG title or custom playtest."
    );
    expect(json.description.length).toBeLessThanOrEqual(100);
    expect(json.options.find((option) => option.name === "game").required).toBe(false);
    expect(json.options.find((option) => option.name === "customname")).toMatchObject({
      required: false,
      min_length: 1,
      max_length: 100,
    });
    expect(json.options[0].description.length).toBeLessThanOrEqual(100);
    expect(json.options[1].description.length).toBeLessThanOrEqual(100);
  });

  test("rejects a raw name that is not a BGG id, matching /bgg", async () => {
    const replies = [];
    const command = new Lfg({ config: { BGGToken: "token" }, logger: { log: () => {} } });
    await command.execute({
      guildId: "guild-1",
      isAutocomplete: () => false,
      options: {
        getString: (name) => (name === "game" ? "Wingspan" : null),
      },
      reply: async (payload) => replies.push(payload),
    });
    expect(replies[0].content).toContain("available options");
    expect(replies[0].flags).toBe(MessageFlags.Ephemeral);
  });

  test("autocomplete uses BoardGameGeek.Search like /bgg and /game newgame", async () => {
    const BoardGameGeek = require("../modules/BoardGameGeek");
    const original = BoardGameGeek.Search;
    const calls = [];
    BoardGameGeek.Search = async (query, token) => {
      calls.push([query, token]);
      return [{ name: "Wingspan (2019)", value: "266192" }];
    };
    try {
      const command = new Lfg({ config: { BGGToken: "bgg-token" }, logger: { log: () => {} } });
      const responded = [];
      await command.execute({
        isAutocomplete: () => true,
        options: {
          getString: (name) => (name === "game" ? "wing" : null),
        },
        respond: async (choices) => responded.push(choices),
      });
      expect(calls).toEqual([["wing", "bgg-token"]]);
      expect(responded[0]).toEqual([{ name: "Wingspan (2019)", value: "266192" }]);
    } finally {
      BoardGameGeek.Search = original;
    }
  });

  test("customname posts an interest panel without hitting BGG", async () => {
    const BoardGameGeek = require("../modules/BoardGameGeek");
    const originalCreate = BoardGameGeek.CreateAndLoad;
    const originalSearch = BoardGameGeek.Search;
    BoardGameGeek.CreateAndLoad = async () => {
      throw new Error("BGG should not be called for custom LFG");
    };
    BoardGameGeek.Search = async () => {
      throw new Error("BGG search should not run on custom LFG");
    };
    try {
      const client = memoryClient();
      client.config = { BGGToken: "token" };
      client.logger = { log: () => {} };
      const command = new Lfg(client);
      const edits = [];
      const followUps = [];
      await command.execute({
        guildId: "guild-1",
        channelId: "channel-1",
        user: { id: "host-1", username: "Hosty" },
        member: { displayName: "Hosty" },
        isAutocomplete: () => false,
        deferred: false,
        replied: false,
        options: {
          getString: (name) => (name === "customname" ? "My Prototype v3" : null),
        },
        deferReply: async () => {},
        reply: async () => {
          throw new Error("custom LFG should not ephemeral-reply on success");
        },
        editReply: async (payload) => {
          edits.push(payload);
          return { id: "game-msg" };
        },
        followUp: async (payload) => {
          followUps.push(payload);
          return { id: "panel-msg" };
        },
      });

      const stored = Object.values(client.store).find((row) => row.kind === "gather");
      expect(stored).toBeTruthy();
      expect(stored.panelVersion).toBe(GatherInterest.PANEL_VERSION_V2);
      expect(stored.game.isCustom).toBe(true);
      expect(stored.game.customName).toBe("My Prototype v3");
      expect(stored.game.bggId).toBeNull();
      expect(stored.gameMessageId).toBe("game-msg");
      expect(stored.interestMessageId).toBe("game-msg");
      expect(edits).toHaveLength(1);
      expect(followUps).toHaveLength(0);

      const container = getV2Container(edits[0]);
      expect(container.accent_color).toBe(0x2ecc71);
      expect(container.components.some((c) => c.type === ComponentType.Section)).toBe(false);
      const text = getContainerText(container);
      expect(text).toContain("## My Prototype v3");
      expect(text).toContain("Custom / playtest");
      expect(text).not.toContain("boardgamegeek.com");
      const rows = getContainerActionRows(container);
      expect(rows[0].components).toHaveLength(3);
      expect(rows[1].components.map((c) => c.label)).toEqual([
        "Close interest",
        "Start game",
      ]);
    } finally {
      BoardGameGeek.CreateAndLoad = originalCreate;
      BoardGameGeek.Search = originalSearch;
    }
  });

  test("BGG + custom together fails clearly without hitting BGG", async () => {
    const BoardGameGeek = require("../modules/BoardGameGeek");
    const originalCreate = BoardGameGeek.CreateAndLoad;
    BoardGameGeek.CreateAndLoad = async () => {
      throw new Error("BGG should not be called when both options are set");
    };
    try {
      const replies = [];
      const command = new Lfg({ config: { BGGToken: "token" }, logger: { log: () => {} } });
      await command.execute({
        guildId: "guild-1",
        isAutocomplete: () => false,
        options: {
          getString: (name) => {
            if (name === "game") return "266192";
            if (name === "customname") return "My Prototype v3";
            return null;
          },
        },
        reply: async (payload) => replies.push(payload),
      });
      expect(replies[0].content).toBe("Pick BGG or custom name, not both");
      expect(replies[0].flags).toBe(MessageFlags.Ephemeral);
    } finally {
      BoardGameGeek.CreateAndLoad = originalCreate;
    }
  });

  test("neither BGG game nor custom name fails clearly", async () => {
    const replies = [];
    const command = new Lfg({ config: { BGGToken: "token" }, logger: { log: () => {} } });
    await command.execute({
      guildId: "guild-1",
      isAutocomplete: () => false,
      options: { getString: () => null },
      reply: async (payload) => replies.push(payload),
    });
    expect(replies[0].content).toBe("Provide a BGG game or a custom name.");
    expect(replies[0].flags).toBe(MessageFlags.Ephemeral);
  });

  test("existing BGG path posts a single V2 container with BGG summary", async () => {
    const originalCreate = BoardGameGeek.CreateAndLoad;
    const calls = [];
    BoardGameGeek.CreateAndLoad = async (id) => {
      calls.push(id);
      return {
        gameId: id,
        gameName: "Wingspan",
        gameInfo: {
          image: "https://example.com/wingspan.png",
          minplayers: 1,
          maxplayers: 5,
          minplaytime: 40,
          maxplaytime: 70,
          yearpublished: 2019,
          statistics: { ratings: { averageweight: "2.45" } },
        },
        getV2SummaryData: async () => ({
          headerMeta: "Published **2019**  ·  Age **10+**\nBy Elizabeth Hargrave",
          statsBar:
            "👥 **Players:** 1–5  ·  ⏱️ **Time:** 40–70 min\n⭐ **Rating:** 8.10  ·  🏆 **Rank:** #25  ·  ⚖️ **Weight:** 2.45/5",
          sections: [
            {
              label: "Details & Credits",
              description: "Ranks, suggested players, credits & expansions",
              text: "**Designer(s):** Elizabeth Hargrave",
            },
            {
              label: "Description",
              description: "Full BoardGameGeek overview",
              text: "Attract the best birds to your wildlife preserves.",
            },
          ],
        }),
      };
    };
    try {
      const client = memoryClient();
      client.config = { BGGToken: "token" };
      client.logger = { log: () => {} };
      const command = new Lfg(client);
      const edits = [];
      const followUps = [];
      await command.execute({
        guildId: "guild-1",
        channelId: "channel-1",
        user: { id: "host-1", username: "Hosty" },
        member: { displayName: "Hosty" },
        isAutocomplete: () => false,
        deferred: false,
        replied: false,
        options: {
          getString: (name) => (name === "game" ? "266192" : null),
        },
        deferReply: async () => {},
        editReply: async (payload) => {
          edits.push(payload);
          return { id: "panel-msg" };
        },
        followUp: async (payload) => {
          followUps.push(payload);
          return { id: "unexpected-followup" };
        },
      });
      expect(calls).toEqual(["266192"]);
      expect(edits).toHaveLength(1);
      expect(followUps).toHaveLength(0);

      const stored = Object.values(client.store).find((row) => row.kind === "gather");
      expect(stored.panelVersion).toBe(GatherInterest.PANEL_VERSION_V2);
      expect(stored.gameMessageId).toBe("panel-msg");
      expect(stored.interestMessageId).toBe("panel-msg");
      expect(stored.game.bggId).toBe("266192");
      expect(stored.game.isCustom).toBeUndefined();
      expect(stored.game.name).toBe("Wingspan");
      expect(stored.game.bggSections).toHaveLength(2);

      const container = getV2Container(edits[0]);
      expect(container.accent_color).toBe(0x2ecc71);
      const header = container.components[0];
      expect(header.type).toBe(ComponentType.Section);
      expect(header.accessory.type).toBe(ComponentType.Thumbnail);
      expect(header.accessory.media.url).toBe("https://example.com/wingspan.png");

      const collapsible = container.components.find(
        (c) => c.type === ComponentType.Collapsible
      );
      expect(collapsible).toBeDefined();
      expect(collapsible.items.map((i) => i.label)).toEqual([
        "Details & Credits",
        "Description",
      ]);
      expect(collapsible.items.every((i) => i.expanded === false)).toBe(true);

      const text = getContainerText(container);
      expect(text).toContain("Wingspan");
      expect(text).toContain("Elizabeth Hargrave");
      expect(text).toContain("1–5");
      expect(text).toContain("Who's interested?");
      expect(BoardGameGeek.countV2TextDisplayChars(edits[0].components)).toBeLessThanOrEqual(
        BoardGameGeek.MAX_V2_TEXT_CHARS
      );
      expect(BoardGameGeek.countV2Components(edits[0].components)).toBeLessThanOrEqual(
        BoardGameGeek.MAX_V2_COMPONENTS
      );
    } finally {
      BoardGameGeek.CreateAndLoad = originalCreate;
    }
  });
});

describe("GatherInterest Components V2 and legacy compatibility", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("pre-rollout gathers without panelVersion normalize to legacy and update without IsComponentsV2", async () => {
    const legacyDoc = sampleGather();
    delete legacyDoc.panelVersion;

    const client = memoryClient({
      [`${legacyDoc.guildId}:${GatherInterest.COLLECTION}:${legacyDoc.id}`]: legacyDoc,
    });
    const edits = [];
    const replies = [];

    await GatherInterest.handleButton(
      buttonInteraction({
        customId: GatherInterest.interestCustomId(legacyDoc.id, "very"),
        userId: "user-1",
        displayName: "Alex",
        edits,
        replies,
      }),
      client
    );

    expect(edits).toHaveLength(1);
    expect(edits[0].flags).toBeUndefined();
    expect(edits[0].embeds).toHaveLength(1);
    expect(edits[0].embeds[0].data.description).toContain("Alex · <@user-1>");
    expect(edits[0].components).toHaveLength(2);
    expect(edits[0].components[0].toJSON().type).toBe(ComponentType.ActionRow);
  });

  test("message without IsComponentsV2 flag forces legacy embed path even if gather says V2", async () => {
    const gather = sampleGather({ panelVersion: GatherInterest.PANEL_VERSION_V2 });
    const client = memoryClient({
      [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
    });
    const edits = [];
    const replies = [];
    const interaction = buttonInteraction({
      customId: GatherInterest.closeCustomId(gather.id),
      userId: "host-1",
      displayName: "Hosty",
      edits,
      replies,
    });
    interaction.message.flags = {
      has: (flag) => flag !== MessageFlags.IsComponentsV2 && false,
    };
    interaction.message.embeds = [{ title: "Who's interested?" }];

    await GatherInterest.handleButton(interaction, client);

    expect(edits).toHaveLength(1);
    expect(edits[0].flags).toBeUndefined();
    expect(edits[0].embeds).toHaveLength(1);
    expect(edits[0].embeds[0].data.title).toBe("Who's interested? (closed)");
  });

  test("message with IsComponentsV2 flag uses V2 path even if stored doc lacked panelVersion", async () => {
    const gather = sampleGather();
    delete gather.panelVersion;
    const client = memoryClient({
      [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
    });
    const edits = [];
    const replies = [];
    const interaction = buttonInteraction({
      customId: GatherInterest.interestCustomId(gather.id, "very"),
      edits,
      replies,
    });
    interaction.message.flags = {
      has: (flag) => flag === MessageFlags.IsComponentsV2,
    };

    await GatherInterest.handleButton(interaction, client);

    const container = getV2Container(edits[0]);
    expect(getContainerText(container)).toContain("Alex · <@user-1>");
  });

  test("BGG gather without box-art image falls back to a View on BGG link button accessory", () => {
    const gather = sampleGather({
      game: sampleGame({ image: null }),
    });
    const payload = GatherInterest.buildPanelPayload(gather);
    const container = getV2Container(payload);
    const header = container.components[0];
    expect(header.type).toBe(ComponentType.Section);
    expect(header.accessory.type).toBe(ComponentType.Button);
    expect(header.accessory.style).toBe(ButtonStyle.Link);
    expect(header.accessory.url).toBe("https://boardgamegeek.com/boardgame/266192");
  });

  test("started V2 panel uses blue accent, shows Currently Playing above Interest, and links to thread", () => {
    const gather = sampleGather();
    GatherInterest.upsertInterest(gather, "a", "very", "Ann");
    GatherInterest.markStarted(gather, {
      threadId: "thread-9",
      gameId: "thread-9",
      seatedUserIds: ["a", "guest-1"],
      seatedDisplayNames: { "guest-1": "Guest" },
    });

    const payload = GatherInterest.buildPanelPayload(gather);
    const container = getV2Container(payload);
    expect(container.accent_color).toBe(0x3498db);
    const text = getContainerText(container);
    expect(text).toContain("### Game started");
    expect(text).toContain("<#thread-9>");
    expect(text).toContain("**Currently Playing**");
    expect(text).toContain("Guest · <@guest-1>");
    expect(text.indexOf("**Currently Playing**")).toBeLessThan(
      text.indexOf("**Interest**")
    );
    const rows = getContainerActionRows(container);
    expect(rows[0].components.every((c) => c.disabled)).toBe(true);
    expect(rows[1].components[0].style).toBe(ButtonStyle.Link);
    expect(rows[1].components[0].url).toBe(
      "https://discord.com/channels/guild-1/thread-9"
    );
  });

  test("V2 panel prioritizes roster over huge BGG collapsible sections to stay under 4000 chars and 40 components", () => {
    const gather = sampleGather({
      game: sampleGame({
        bggSections: [
          {
            label: "Description",
            description: "Full BoardGameGeek overview",
            text: "A".repeat(3800),
          },
          {
            label: "Details & Credits",
            description: "Credits",
            text: "B".repeat(2500),
          },
        ],
      }),
    });
    for (let i = 1; i <= 20; i++) {
      GatherInterest.upsertInterest(gather, `u-${i}`, "very", `Player ${i}`);
    }

    const payload = GatherInterest.buildPanelPayload(gather);
    const container = getV2Container(payload);
    const text = getContainerText(container);
    expect(text).toContain("Player 20 · <@u-20>");
    expect(BoardGameGeek.countV2TextDisplayChars(payload.components)).toBeLessThanOrEqual(
      BoardGameGeek.MAX_V2_TEXT_CHARS
    );
    expect(BoardGameGeek.countV2Components(payload.components)).toBeLessThanOrEqual(
      BoardGameGeek.MAX_V2_COMPONENTS
    );
  });

  test("/lfg with real BGG XML fixture renders single /bgg-style V2 container via harness", async () => {
    const xml = fs
      .readFileSync(path.join(__dirname, "fixtures", "bgg-boardgame.xml"), "utf8")
      .replace(
        "<yearpublished>2013</yearpublished>",
        "<image>https://cf.geekdo-images.com/example/pic1234.jpg</image>\n    <yearpublished>2013</yearpublished>"
      );
    globalThis.fetch = async (url) => {
      if (String(url).includes("/xmlapi/boardgame/")) {
        return new Response(xml, {
          status: 200,
          headers: { "content-type": "text/xml" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    };

    await withHarness(
      {
        options: { strings: { game: "102794" } },
        clientExtras: {
          queryGameData: async () => [
            { id: "chan-1", isdeleted: false, winner: "Alice" },
          ],
        },
      },
      async (harness) => {
        harness.guild.name = "Board Game Club";
        const command = new Lfg(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);

        const payload = harness.calls.editReply[0];
        const container = getV2Container(payload);
        expect(container.accent_color).toBe(0x2ecc71);
        const header = container.components[0];
        expect(header.type).toBe(ComponentType.Section);
        expect(header.accessory.type).toBe(ComponentType.Thumbnail);
        expect(header.accessory.media.url).toBe(
          "https://cf.geekdo-images.com/example/pic1234.jpg"
        );
        expect(header.components[0].content).toContain("Sid Meier's Caverna");

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible).toBeDefined();
        expect(collapsible.items.map((i) => i.label)).toEqual([
          "Details & Credits",
          "Description",
          "Awards & Honors",
          "Play History in Board Game Club",
        ]);
        expect(collapsible.items.every((i) => i.expanded === false)).toBe(true);

        const text = getContainerText(container);
        expect(text).toContain("1–7");
        expect(text).toContain("30–210 min");
        expect(text).toContain("8.12");
        expect(text).toContain("#25");
        expect(text).toContain("3.80/5");
        expect(text).toContain("Who's interested?");

        expect(BoardGameGeek.countV2TextDisplayChars(payload.components)).toBeLessThanOrEqual(
          BoardGameGeek.MAX_V2_TEXT_CHARS
        );
        expect(BoardGameGeek.countV2Components(payload.components)).toBeLessThanOrEqual(
          BoardGameGeek.MAX_V2_COMPONENTS
        );
      }
    );
  });
});
