const { describe, expect, test, beforeEach } = require("bun:test");
const { ChannelType, MessageFlags } = require("discord.js");
const GatherInterest = require("../modules/GatherInterest");
const GatherStartGame = require("../modules/GatherStartGame");
// slashcommands/info/lfg.js — Start game creates the play thread.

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
    channelId: "lfg-channel",
    hostUserId: "host-1",
    hostDisplayName: "Hosty",
    game: sampleGame(),
    now: new Date("2026-09-07T12:00:00.000Z"),
    ...overrides,
  });
}

function memoryClient(initial = {}, settings = { lfg_game_parent_channel_id: "games-channel" }) {
  const store = { ...initial };
  return {
    store,
    settings,
    logger: { log() {} },
    getSettings: () => ({ ...settings }),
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

function addInterest(gather, userId, level, displayName, at) {
  GatherInterest.upsertInterest(
    gather,
    userId,
    level,
    displayName,
    at || new Date("2026-09-07T12:01:00Z")
  );
}

const STUB_BGG = {
  embeds: [{ title: "Stubbed Wingspan" }],
  attachments: [],
  otherAttachments: [],
};

function startDeps(values, extra = {}) {
  return {
    selectedUserIds: extra.selectedUserIds || values,
    shuffle: extra.shuffle || ((players) => players),
    loadBgg: extra.loadBgg || (async () => STUB_BGG),
    ...extra,
  };
}

function runStart(interaction, client, gather, extra = {}) {
  return GatherStartGame.promptAndStart(
    interaction,
    client,
    gather,
    startDeps(interaction._values || extra.selectedUserIds || ["a"], extra)
  );
}

describe("GatherInterest seat picker helpers", () => {
  test("sorts Very → Somewhat → Flexibly and tags labels", () => {
    const gather = sampleGather();
    addInterest(gather, "flex", "flexible", "Casey", new Date("2026-09-07T12:01:00Z"));
    addInterest(gather, "some", "somewhat", "Sam", new Date("2026-09-07T12:02:00Z"));
    addInterest(gather, "very", "very", "Val", new Date("2026-09-07T12:03:00Z"));

    const sorted = GatherInterest.interestedSorted(gather).map((p) => p.userId);
    expect(sorted).toEqual(["very", "some", "flex"]);

    const { options, truncated, total } = GatherInterest.buildSeatSelectOptions(gather);
    expect(truncated).toBe(false);
    expect(total).toBe(3);
    expect(options.map((o) => o.value)).toEqual(["very", "some", "flex"]);
    expect(options[0].label).toBe("Val · Very");
    expect(options[1].label).toBe("Sam · Somewhat");
    expect(options[2].label).toBe("Casey · Flexible");
  });

  test("defaults max seats to BGG max clamped by interested count and 25", () => {
    const gather = sampleGather();
    expect(GatherInterest.defaultSeatCount(gather, 8)).toBe(5);
    expect(GatherInterest.defaultSeatCount(gather, 3)).toBe(3);
    gather.game.maxPlayers = 40;
    expect(GatherInterest.defaultSeatCount(gather, 30)).toBe(25);
    gather.game.maxPlayers = null;
    expect(GatherInterest.defaultSeatCount(gather, 9)).toBe(9);
  });

  test("seat select maxValues is interested count, not BGG max", () => {
    const gather = sampleGather({ game: sampleGame({ maxPlayers: 2 }) });
    addInterest(gather, "a", "very", "Ann");
    addInterest(gather, "b", "somewhat", "Bob");
    addInterest(gather, "c", "flexible", "Casey");
    const meta = GatherStartGame.buildSeatSelectRow(gather);
    expect(meta.maxValues).toBe(3);
    expect(meta.row.components[0].data.max_values).toBe(3);
    expect(meta.row.components[0].data.min_values).toBe(0);
  });

  test("picker includes interested select, searchable server members, and confirm", () => {
    const gather = sampleGather();
    addInterest(gather, "a", "very", "Ann");
    const rows = GatherStartGame.buildSeatPickerComponents(gather).map((row) =>
      row.toJSON()
    );
    expect(rows).toHaveLength(3);
    expect(rows[0].components[0].custom_id).toBe(
      GatherInterest.seatsCustomId(gather.id)
    );
    expect(rows[1].components[0].custom_id).toBe(
      GatherInterest.anyoneCustomId(gather.id)
    );
    expect(rows[1].components[0].type).toBe(5); // User select
    expect(rows[1].components[0].min_values).toBe(0);
    expect(rows[1].components[0].max_values).toBe(25);
    expect(rows[2].components[0].label).toBe("Start with these seats");
  });

  test("empty interest still offers the server-member picker", () => {
    const gather = sampleGather();
    expect(GatherStartGame.startPreconditionsError(
      gather,
      gather.hostUserId,
      memoryClient(),
      { id: gather.guildId }
    )).toBeNull();
    const rows = GatherStartGame.buildSeatPickerComponents(gather).map((row) =>
      row.toJSON()
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].components[0].custom_id).toBe(
      GatherInterest.anyoneCustomId(gather.id)
    );
    expect(rows[1].components[0].label).toBe("Start with these seats");
    const content = GatherStartGame.buildPickerContent(
      gather,
      GatherStartGame.buildSeatSelectRow(gather)
    );
    expect(content).toContain("Nobody has logged interest yet");
    expect(content).toContain("any other member of this server");
  });

  test("merges interested and server-member picks without duplicates", () => {
    expect(GatherStartGame.mergeSeatSelections(["a", "b"], ["b", "ghost"])).toEqual([
      "a",
      "b",
      "ghost",
    ]);
    const gather = sampleGather();
    addInterest(gather, "a", "very", "Ann");
    const seated = GatherStartGame.resolveSeatedPeople(gather, ["a", "ghost"], {
      ghost: "Guest",
    });
    expect(seated.map((p) => p.userId)).toEqual(["a", "ghost"]);
    expect(seated[0].displayName).toBe("Ann");
    expect(seated[1].displayName).toBe("Guest");
  });

  test("always includes the host in the seated list even when not selected", () => {
    expect(GatherStartGame.ensureHostSeated(["a", "b"], "host-1")).toEqual([
      "host-1",
      "a",
      "b",
    ]);
    expect(GatherStartGame.ensureHostSeated(["host-1", "a"], "host-1")).toEqual([
      "host-1",
      "a",
    ]);
    expect(GatherStartGame.ensureHostSeated([], "host-1")).toEqual(["host-1"]);
  });

  test("collector unions interested and server-member picks on confirm", async () => {
    const gather = sampleGather();
    addInterest(gather, "a", "very", "Ann");
    const handlers = {};
    const fakeCollector = {
      on(event, handler) {
        handlers[event] = handler;
      },
      stop(reason) {
        handlers.end?.([], reason);
      },
    };
    const seatedPromise = GatherStartGame.collectSeatSelections(
      {},
      { user: { id: "host-1" }, editReply: async () => {} },
      gather,
      { createCollector: () => fakeCollector }
    );
    await handlers.collect({
      customId: GatherInterest.seatsCustomId(gather.id),
      values: ["a"],
      update: async () => {},
    });
    await handlers.collect({
      customId: GatherInterest.anyoneCustomId(gather.id),
      values: ["ghost"],
      users: { values: () => [{ id: "ghost", username: "Guest" }] },
      update: async () => {},
    });
    await handlers.collect({
      customId: GatherInterest.confirmSeatsCustomId(gather.id),
      deferUpdate: async () => {},
    });
    await expect(seatedPromise).resolves.toEqual(["host-1", "a", "ghost"]);
  });

  test("successful start clears picker components from the ephemeral reply", async () => {
    const gather = sampleGather();
    addInterest(gather, "a", "very", "Ann");
    gather.interestMessageId = "panel-1";
    const env = createThreadEnv({ gather });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    interaction.deferred = true;
    interaction.replied = true;
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const started = replies.find((r) =>
      String(r.content || "").includes("Game started")
    );
    expect(started).toBeTruthy();
    expect(started.components).toEqual([]);
  });

  test("keeps the top 25 by strength when more than 25 people are interested", () => {
    const gather = sampleGather();
    for (let i = 0; i < 20; i++) {
      addInterest(gather, `flex-${i}`, "flexible", `Flex${i}`, new Date(2026, 8, 7, 12, i));
    }
    for (let i = 0; i < 10; i++) {
      addInterest(gather, `very-${i}`, "very", `Very${i}`, new Date(2026, 8, 7, 13, i));
    }
    const { options, truncated, total, shown } =
      GatherInterest.buildSeatSelectOptions(gather);
    expect(total).toBe(30);
    expect(shown).toBe(25);
    expect(truncated).toBe(true);
    expect(options.filter((o) => o.value.startsWith("very-"))).toHaveLength(10);
    expect(options[0].value).toBe("very-0");
    expect(options[24].value).toBe("flex-14");
  });
});

describe("GatherStartGame warnings and create post", () => {
  test("warns below BGG min but does not warn inside range", () => {
    const gather = sampleGather({ game: sampleGame({ minPlayers: 3, maxPlayers: 5 }) });
    expect(GatherStartGame.seatCountWarnings(gather, 2)[0]).toContain("minimum of 3");
    expect(GatherStartGame.seatCountWarnings(gather, 3)).toEqual([]);
    expect(GatherStartGame.seatCountWarnings(gather, 6)[0]).toContain("maximum of 5");
  });

  test("create post names seated players, links LFG, and pings them", () => {
    const gather = sampleGather();
    gather.interestMessageId = "panel-9";
    const post = GatherStartGame.buildCreatePost(
      gather,
      [
        { userId: "a", displayName: "Ann" },
        { userId: "b", displayName: "Bob" },
      ],
      ["BGG lists a minimum of 3 players; you seated 2."]
    );
    expect(post.content).toContain("**Wingspan** is on the table.");
    expect(post.content).toContain("Seated: <@a> <@b>");
    expect(post.content).toContain("Host: <@host-1>");
    expect(post.content).toContain(
      "https://discord.com/channels/guild-1/lfg-channel/panel-9"
    );
    expect(post.content).toContain("/help");
    expect(post.content).toContain("/help topic:decks");
    expect(post.content).toContain("minimum of 3");
    expect(post.allowedMentions.users).toEqual(["host-1", "a", "b"]);
  });

  test("create post includes /game newgame BGG embeds and files", () => {
    const gather = sampleGather();
    const post = GatherStartGame.buildCreatePost(
      gather,
      [{ userId: "a", displayName: "Ann" }],
      [],
      {
        embeds: [{ title: "Stubbed Wingspan" }],
        attachments: ["cover.png"],
        otherAttachments: ["rules.pdf"],
      }
    );
    expect(post.embeds).toEqual([{ title: "Stubbed Wingspan" }]);
    expect(post.files).toEqual(["cover.png"]);
    expect(post.content).toContain("**Wingspan** is on the table.");
  });

  test("custom create post uses the playtest name and has no BGG embed", () => {
    const gather = sampleGather({
      game: GatherInterest.snapshotFromCustom("My Prototype v3"),
    });
    gather.interestMessageId = "panel-9";
    const post = GatherStartGame.buildCreatePost(
      gather,
      [{ userId: "a", displayName: "Ann" }],
      []
    );
    expect(post.content).toContain("**My Prototype v3** is on the table.");
    expect(post.embeds).toBeUndefined();
    expect(post.files).toBeUndefined();
  });

  test("thread names truncate to Discord's 100-character limit", () => {
    const name = GatherStartGame.threadNameFromGame(`${"A".repeat(120)}\nB`);
    expect(name.length).toBe(100);
    expect(name).not.toContain("\n");
  });

  test("thread names can take an emoji prefix without exceeding 100 characters", () => {
    const name = GatherStartGame.threadNameFromGame("A".repeat(100), "🚂");
    expect(name.length).toBe(100);
    expect(name.startsWith("🚂 ")).toBe(true);
  });
});

function createThreadEnv({
  gather,
  pinThrows = null,
  failGameSave = false,
  failThreadCreate = false,
  failThreadCreateTimes = 0,
  failThreadCreateError = "Invalid Form Body",
  failThreadCreateCode = null,
  failCreatePostTimes = 0,
  failGatherSaves = 0,
  parentType = ChannelType.GuildText,
} = {}) {
  const threadSends = [];
  const deleted = [];
  const renamed = [];
  const created = [];
  let nextMessageId = 1;
  let createPostFailuresLeft = failCreatePostTimes;
  let gatherFailuresLeft = failGatherSaves;
  let threadCreateFailuresLeft = failThreadCreate
    ? Math.max(1, failThreadCreateTimes)
    : failThreadCreateTimes;

  const thread = {
    id: "thread-1",
    name: "Wingspan",
    guildId: "guild-1",
    send: async (payload) => {
      const content =
        typeof payload === "string" ? payload : payload?.content || "";
      if (
        String(content).includes("is on the table.") &&
        createPostFailuresLeft > 0
      ) {
        createPostFailuresLeft--;
        throw new Error("Missing Permissions");
      }
      const message = {
        id: `msg-${nextMessageId++}`,
        payload,
        pinned: false,
        pin: async () => {
          if (pinThrows) throw pinThrows;
          message.pinned = true;
        },
      };
      threadSends.push({ payload, id: message.id });
      return message;
    },
    delete: async () => {
      deleted.push(thread.id);
    },
    setName: async (name) => {
      renamed.push(name);
      thread.name = name;
    },
  };

  const parent = {
    id: "games-channel",
    type: parentType,
    guildId: "guild-1",
    isThread: () => false,
    threads: {
      create: async (opts) => {
        created.push(opts);
        if (threadCreateFailuresLeft > 0) {
          threadCreateFailuresLeft--;
          const error = new Error(failThreadCreateError);
          if (failThreadCreateCode != null) error.code = failThreadCreateCode;
          throw error;
        }
        if (opts?.name) thread.name = opts.name;
        return thread;
      },
    },
  };

  const lfgChannel = {
    id: "lfg-channel",
    type: ChannelType.GuildText,
    guildId: "guild-1",
    isThread: () => false,
    threads: {
      create: async () => {
        throw new Error("should not create a thread under LFG");
      },
    },
  };

  const client = memoryClient({
    [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather,
  });
  if (failGameSave || failGatherSaves) {
    const original = client.setGameDataV2;
    client.setGameDataV2 = async (guildId, collection, id, data, options) => {
      if (failGameSave && collection === "game") {
        throw new Error("sqlite boom");
      }
      if (
        collection === GatherInterest.COLLECTION &&
        gatherFailuresLeft > 0
      ) {
        gatherFailuresLeft--;
        throw new Error("gather sqlite boom");
      }
      return original(guildId, collection, id, data, options);
    };
  }
  client.channels = {
    fetch: async (id) => {
      if (id === parent.id) return parent;
      if (id === lfgChannel.id) return lfgChannel;
      return null;
    },
  };

  return { client, parent, thread, threadSends, deleted, renamed, created, lfgChannel };
}

function startInteraction({ gather, client, edits, replies, values = ["a"] }) {
  const pickerMessage = {
    awaitMessageComponent: async () => ({
      user: { id: gather.hostUserId, username: "Hosty" },
      customId: GatherInterest.seatsCustomId(gather.id),
      values,
      deferUpdate: async () => {},
    }),
  };
  const interaction = {
    customId: GatherInterest.startCustomId(gather.id),
    guildId: gather.guildId,
    guild: { id: gather.guildId },
    user: { id: gather.hostUserId, username: "Hosty" },
    member: { displayName: "Hosty" },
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
      return pickerMessage;
    },
    editReply: async (payload) => {
      replies.push(payload);
      return pickerMessage;
    },
    _values: values,
  };
  return interaction;
}

describe("GatherStartGame start flow", () => {
  let gather;

  beforeEach(() => {
    gather = sampleGather();
    gather.interestMessageId = "panel-1";
    addInterest(gather, "a", "very", "Ann", new Date("2026-09-07T12:01:00Z"));
    addInterest(gather, "b", "somewhat", "Bob", new Date("2026-09-07T12:02:00Z"));
    addInterest(gather, "c", "flexible", "Casey", new Date("2026-09-07T12:03:00Z"));
  });

  test("Start refuses clearly when the games parent channel is unset", async () => {
    const client = memoryClient(
      { [`${gather.guildId}:${GatherInterest.COLLECTION}:${gather.id}`]: gather },
      {}
    );
    const edits = [];
    const replies = [];
    await GatherInterest.handleButton(
      startInteraction({ gather, client, edits, replies }),
      client
    );
    expect(replies[0].content).toContain("/config games-channel");
    expect(edits).toHaveLength(0);
    const stored = await client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("open");
  });

  test("Start refuses non-hosts", async () => {
    const { client } = createThreadEnv({ gather });
    const edits = [];
    const replies = [];
    await GatherInterest.handleButton(
      {
        ...startInteraction({ gather, client, edits, replies }),
        user: { id: "intruder", username: "Nope" },
      },
      client
    );
    expect(replies[0].content).toBe("Only the host can start the game.");
  });

  test("host picks seats, thread is created in the games channel, status is first, create post is second", async () => {
    const env = createThreadEnv({ gather });
    const edits = [];
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits,
      replies,
      values: ["a", "b"],
    });

    const pinOrder = [];
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        pinOrder.push("status");
        expect(thread.id).toBe("thread-1");
        expect(pinInteraction.channelId).toBe("thread-1");
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        await sent.pin();
        gameData.pinnedStatusPinned = true;
      },
    });

    expect(env.created).toHaveLength(1);
    expect(env.created[0].name).toBe("Wingspan");
    expect(env.parent.id).toBe("games-channel");
    expect(env.threadSends[0].payload.content).toContain("Live game status");
    expect(env.threadSends[1].payload.content).toContain("**Wingspan** is on the table.");
    expect(env.threadSends[1].payload.content).toContain("Seated: <@host-1> <@a> <@b>");
    expect(env.threadSends[1].payload.content).toContain("lfg-channel");
    expect(env.threadSends[1].payload.embeds).toEqual(STUB_BGG.embeds);
    expect(pinOrder).toEqual(["status"]);

    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.isdeleted).toBe(false);
    expect(game.bggGameId).toBe("266192");
    expect(game.isCustomGame).toBe(false);
    expect(game.pinnedStatusMode).toBe("full");
    expect(game.pinnedStatusMessageId).toBe("msg-1");
    expect(game.players.map((p) => p.userId)).toEqual(["host-1", "a", "b"]);

    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(stored.startedThreadId).toBe("thread-1");
    expect(stored.startedGameId).toBe("thread-1");
    expect(stored.seatedUserIds).toEqual(["host-1", "a", "b"]);

    const { ComponentType, MessageFlags } = require("discord.js");
    expect(edits[0].flags).toBe(MessageFlags.IsComponentsV2);
    expect(edits[0].embeds).toBeUndefined();
    const container = edits[0].components[0].toJSON();
    expect(container.type).toBe(ComponentType.Container);
    expect(container.accent_color).toBe(0x3498db);
    const textDisplays = container.components
      .filter((c) => c.type === ComponentType.TextDisplay)
      .map((c) => c.content)
      .join("\n");
    expect(textDisplays).toContain("### Game started");
    const actionRows = container.components.filter(
      (c) => c.type === ComponentType.ActionRow
    );
    expect(actionRows[0].components.every((c) => c.disabled)).toBe(true);
    expect(replies.some((r) => String(r.content || "").includes("<#thread-1>"))).toBe(
      true
    );
  });

  test("second Start on the same gather is refused", async () => {
    const env = createThreadEnv({ gather });
    GatherInterest.markStarted(gather, {
      threadId: "thread-1",
      gameId: "thread-1",
      seatedUserIds: ["a"],
    });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    await GatherInterest.handleButton(
      startInteraction({ gather, client: env.client, edits: [], replies }),
      env.client
    );
    expect(replies[0].content).toContain("already started");
    expect(env.created).toHaveLength(0);
  });

  test("Close without starting still freezes the roster", async () => {
    const env = createThreadEnv({ gather });
    const edits = [];
    const replies = [];
    const interaction = {
      customId: GatherInterest.closeCustomId(gather.id),
      guildId: gather.guildId,
      user: { id: "host-1", username: "Hosty" },
      member: { displayName: "Hosty" },
      deferred: false,
      replied: false,
      message: { edit: async (payload) => edits.push(payload) },
      deferReply: async () => {
        interaction.deferred = true;
      },
      reply: async (payload) => {
        interaction.replied = true;
        replies.push(payload);
      },
      editReply: async (payload) => replies.push(payload),
    };
    await GatherInterest.handleButton(interaction, env.client);
    expect(replies[0].content).toContain("Interest closed");
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("closed");
    expect(stored.startedThreadId).toBeNull();
    expect(env.created).toHaveLength(0);
  });

  test("game save failure after thread create deletes the thread and does not start the gather", async () => {
    const env = createThreadEnv({ gather, failGameSave: true });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async () => {
        throw new Error("should not pin if save failed");
      },
    });
    expect(env.created).toHaveLength(1);
    expect(env.deleted).toEqual(["thread-1"]);
    expect(replies.some((r) => String(r.content || "").includes("cleaned up") || String(r.content || "").includes("try again") || String(r.content || "").includes("Could not start"))).toBe(true);
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("open");
    expect(stored.startedThreadId).toBeNull();
  });

  test("pin failure still posts status text and continues the start", async () => {
    const env = createThreadEnv({
      gather,
      pinThrows: Object.assign(new Error("Missing Permissions"), { code: 50013 }),
    });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    const logs = [];
    env.client.logger = { log: (msg) => logs.push(String(msg)) };

    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        try {
          await sent.pin();
          gameData.pinnedStatusPinned = true;
        } catch (error) {
          console.error("Failed to pin live game status message.", error);
          gameData.pinnedStatusPinned = false;
        }
      },
    });

    expect(env.deleted).toEqual([]);
    expect(env.threadSends[0].payload.content).toContain("Live game status");
    expect(env.threadSends[1].payload.content).toContain("on the table");
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.pinnedStatusPinned).toBe(false);
    expect(game.pinnedStatusMessageId).toBe("msg-1");
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
  });

  test("host can start from a closed gather", async () => {
    GatherInterest.setStatus(gather, "closed");
    const env = createThreadEnv({ gather });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["c"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(stored.seatedUserIds).toEqual(["host-1", "c"]);
  });

  test("warns when seating below BGG min", async () => {
    gather.game.minPlayers = 3;
    gather.game.maxPlayers = 5;
    const env = createThreadEnv({ gather });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const hostReply = replies.find((r) => String(r.content || "").includes("Game started"));
    expect(hostReply.content).toContain("minimum of 3");
    expect(env.threadSends[1].payload.content).toContain("minimum of 3");
  });

  test("warns when seating above BGG max instead of blocking the select", async () => {
    gather.game.minPlayers = 1;
    gather.game.maxPlayers = 2;
    const env = createThreadEnv({ gather });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a", "b", "c"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const hostReply = replies.find((r) =>
      String(r.content || "").includes("Game started")
    );
    expect(hostReply.content).toContain("maximum of 2");
    expect(env.threadSends[1].payload.content).toContain("maximum of 2");
  });

  test("create-post failure is an error, keeps the table, and marks the gather started", async () => {
    const env = createThreadEnv({ gather, failCreatePostTimes: 2 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.deleted).toEqual([]);
    expect(env.threadSends.some((s) => String(s.payload?.content || "").includes("on the table"))).toBe(
      false
    );
    expect(
      replies.some((r) => String(r.content || "").includes("Game started"))
    ).toBe(false);
    expect(
      replies.some((r) =>
        String(r.content || "").includes("couldn't post the table announcement")
      )
    ).toBe(true);
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(stored.startedThreadId).toBe("thread-1");
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.isdeleted).toBe(false);

    const secondReplies = [];
    await GatherInterest.handleButton(
      startInteraction({
        gather,
        client: env.client,
        edits: [],
        replies: secondReplies,
      }),
      env.client
    );
    expect(secondReplies[0].content).toContain("already started");
    expect(env.created).toHaveLength(1);
  });

  test("create-post succeeds on retry", async () => {
    const env = createThreadEnv({ gather, failCreatePostTimes: 1 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.deleted).toEqual([]);
    expect(env.threadSends[1].payload.content).toContain("on the table");
    expect(
      replies.some((r) => String(r.content || "").includes("Game started"))
    ).toBe(true);
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
  });

  test("gather save failure after status still marks started on retry and refuses a second Start", async () => {
    const env = createThreadEnv({ gather, failGatherSaves: 1 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.deleted).toEqual([]);
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(stored.startedThreadId).toBe("thread-1");
    expect(
      replies.some((r) => String(r.content || "").includes("Game started"))
    ).toBe(true);

    const secondReplies = [];
    await GatherInterest.handleButton(
      startInteraction({
        gather,
        client: env.client,
        edits: [],
        replies: secondReplies,
      }),
      env.client
    );
    expect(secondReplies[0].content).toContain("already started");
    expect(env.created).toHaveLength(1);
  });

  test("status post then gather-save outage keeps the table and still persists started", async () => {
    // persistGatherStarted tries twice per call; createGameInThread calls it
    // after status, again after the announcement, and once more in catch.
    const env = createThreadEnv({ gather, failGatherSaves: 2 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.deleted).toEqual([]);
    expect(env.threadSends[1].payload.content).toContain("on the table");
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
    expect(env.created).toHaveLength(1);
  });

  test("forum parents are allowed and create posts with a starter message", async () => {
    expect(
      GatherStartGame.parentChannelError({
        type: ChannelType.GuildForum,
        threads: { create: async () => ({}) },
        isThread: () => false,
      })
    ).toBeNull();

    const env = createThreadEnv({ gather, parentType: ChannelType.GuildForum });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });

    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        expect(gameData.pinnedStatusMessageId).toBe(thread.id);
        expect(gameData.pinnedStatusChannelId).toBe(thread.id);
        gameData.pinnedStatusPinned = true;
      },
    });

    expect(env.created).toHaveLength(1);
    expect(env.created[0].message?.flags).toBe(MessageFlags.IsComponentsV2);
    expect(env.created[0].message?.components?.[0]?.toJSON?.().content).toContain("Last updated:");
    expect(env.threadSends[0].payload.content).toContain("is on the table");
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.pinnedStatusMessageId).toBe("thread-1");
  });

  test("starts with the host seated even when they only pick other players", async () => {
    const env = createThreadEnv({ gather });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a", "b"],
    });
    await runStart(interaction, env.client, gather, {
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.players.map((p) => p.userId)).toEqual(["host-1", "a", "b"]);
    const started = replies.find((r) => String(r.content || "").includes("Game started"));
    expect(started.content).toContain("<@host-1>");
  });

  test("host can seat a server member who never logged interest", async () => {
    const env = createThreadEnv({ gather });
    const edits = [];
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits,
      replies,
      values: ["a", "ghost"],
    });
    await runStart(interaction, env.client, gather, {
      displayNames: { ghost: "Guest" },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.players.map((p) => p.userId)).toEqual(["host-1", "a", "ghost"]);
    expect(game.players.find((p) => p.userId === "ghost").name).toBe("Guest");
    expect(game.players.find((p) => p.userId === "host-1").name).toBe("Hosty");
    expect(env.threadSends[1].payload.content).toContain("<@ghost>");
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.seatedUserIds).toEqual(["host-1", "a", "ghost"]);
    expect(stored.seatedDisplayNames.ghost).toBe("Guest");
    expect(stored.seatedDisplayNames["host-1"]).toBe("Hosty");
    const panelJson = JSON.stringify(
      GatherInterest.buildV2PanelContainer(stored).toJSON()
    );
    expect(panelJson.indexOf("**Currently Playing**")).toBeLessThan(
      panelJson.indexOf("**Interest**")
    );
    expect(panelJson).toContain("Guest · <@ghost>");
  });

  test("BGG announce load failure is an error after the table is live", async () => {
    const env = createThreadEnv({ gather });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    let bggAttempts = 0;
    await runStart(interaction, env.client, gather, {
      loadBgg: async () => {
        bggAttempts += 1;
        throw new Error("bgg down");
      },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(bggAttempts).toBe(2);
    expect(env.deleted).toEqual([]);
    expect(
      replies.some((r) =>
        String(r.content || "").includes("couldn't post the table announcement")
      )
    ).toBe(true);
    expect(
      replies.some((r) => String(r.content || "").includes("Game started"))
    ).toBe(false);
    const stored = await env.client.getGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id
    );
    expect(stored.status).toBe("started");
  });

  test("custom gather starts a session with FUR-91 metadata and skips BGG", async () => {
    gather.game = GatherInterest.snapshotFromCustom("My Prototype v3");
    const env = createThreadEnv({ gather });
    await env.client.setGameDataV2(
      gather.guildId,
      GatherInterest.COLLECTION,
      gather.id,
      gather
    );
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    let bggAttempts = 0;
    await runStart(interaction, env.client, gather, {
      loadBgg: async () => {
        bggAttempts += 1;
        throw new Error("BGG should not load for custom gathers");
      },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });

    expect(bggAttempts).toBe(0);
    expect(env.created[0].name).toBe("My Prototype v3");
    expect(env.threadSends[1].payload.content).toContain(
      "**My Prototype v3** is on the table."
    );
    expect(env.threadSends[1].payload.embeds).toBeUndefined();

    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.name).toBe("My Prototype v3");
    expect(game.isCustomGame).toBe(true);
    expect(game.bggGameId).toBeNull();

    const picker = GatherStartGame.buildPickerContent(
      gather,
      GatherStartGame.buildSeatSelectRow(gather)
    );
    expect(picker).toContain("**My Prototype v3**");
    expect(picker).not.toContain("BGG player count");
  });

  test("Start prefixes the thread name with a Gemini-chosen emoji", async () => {
    const env = createThreadEnv({ gather });
    env.client.config = { geminiKey: "test-key" };
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => "🚂",
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.created[0].name).toBe("🚂 Wingspan");
    const game = await env.client.getGameDataV2(gather.guildId, "game", "thread-1");
    expect(game.name).toBe("🚂 Wingspan");
    expect(env.threadSends[1].payload.content).toContain("**Wingspan** is on the table.");
  });

  test("Start still creates the thread when emoji selection fails", async () => {
    const env = createThreadEnv({ gather });
    env.client.config = { geminiKey: "test-key" };
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => {
        throw new Error("Gemini emoji selection timed out");
      },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.created[0].name).toBe("Wingspan");
    const started = replies.find((r) =>
      String(r.content || "").includes("Game started")
    );
    expect(started).toBeTruthy();
  });

  test("emoji selection does not hold the gather lock", async () => {
    const env = createThreadEnv({ gather });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    let lockHeldDuringChoose = null;
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => {
        lockHeldDuringChoose = GatherInterest.hasActiveLock(gather.id);
        return "🚂";
      },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(lockHeldDuringChoose).toBe(false);
    expect(env.created[0].name).toBe("🚂 Wingspan");
  });

  test("deferred Start picker path still prefixes after emoji selection", async () => {
    const env = createThreadEnv({ gather });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
    });
    interaction.deferred = true;
    interaction.replied = true;
    delete interaction._values;

    const handlers = {};
    const fakeCollector = {
      on(event, handler) {
        handlers[event] = handler;
        if (event === "collect") {
          Promise.resolve().then(async () => {
            await handler({
              customId: GatherInterest.seatsCustomId(gather.id),
              user: { id: gather.hostUserId },
              values: ["a"],
              update: async () => {},
            });
            await handler({
              customId: GatherInterest.confirmSeatsCustomId(gather.id),
              user: { id: gather.hostUserId },
              deferUpdate: async () => {},
            });
          });
        }
      },
      stop(reason) {
        handlers.end?.([], reason);
      },
    };

    let deferredWhenChoosing = false;
    await GatherStartGame.promptAndStart(interaction, env.client, gather, {
      createCollector: () => fakeCollector,
      loadBgg: async () => STUB_BGG,
      chooseGameEmoji: async () => {
        deferredWhenChoosing = interaction.deferred;
        return "🚂";
      },
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });

    expect(deferredWhenChoosing).toBe(true);
    expect(env.created[0].name).toBe("🚂 Wingspan");
    const started = replies.find((r) =>
      String(r.content || "").includes("Game started")
    );
    expect(started).toBeTruthy();
  });

  test("retries thread create with the unprefixed name if the prefixed name fails", async () => {
    const env = createThreadEnv({ gather, failThreadCreateTimes: 1 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => "🚂",
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.created.map((opts) => opts.name)).toEqual([
      "🚂 Wingspan",
      "Wingspan",
    ]);
    const started = replies.find((r) =>
      String(r.content || "").includes("Game started")
    );
    expect(started).toBeTruthy();
  });

  test("does not retry thread create when the name was already unprefixed", async () => {
    const env = createThreadEnv({ gather, failThreadCreateTimes: 1 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => null,
    });
    expect(env.created).toHaveLength(1);
    expect(env.created[0].name).toBe("Wingspan");
    expect(
      replies.some((r) =>
        String(r.content || "").includes("couldn't create a thread")
      )
    ).toBe(true);
  });

  test("surfaces a permissions-shaped error when the unprefixed retry also fails", async () => {
    const env = createThreadEnv({ gather, failThreadCreateTimes: 2 });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => "🚂",
    });
    expect(env.created).toHaveLength(2);
    expect(
      replies.some((r) =>
        String(r.content || "").includes("couldn't create a thread")
      )
    ).toBe(true);
  });

  test("does not retry thread create on a permissions error", async () => {
    const env = createThreadEnv({
      gather,
      failThreadCreateTimes: 1,
      failThreadCreateError: "Missing Permissions",
      failThreadCreateCode: 50013,
    });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => "🚂",
    });
    expect(env.created).toHaveLength(1);
    expect(env.created[0].name).toBe("🚂 Wingspan");
    expect(
      replies.some((r) =>
        String(r.content || "").includes("couldn't create a thread")
      )
    ).toBe(true);
  });

  test("abandonThread rename stays within 100 well-formed characters", async () => {
    const renamed = [];
    const thread = {
      name: `${"A".repeat(90)}😀`,
      delete: async () => {
        throw new Error("Missing Permissions");
      },
      setName: async (name) => {
        renamed.push(name);
        thread.name = name;
      },
    };
    await GatherStartGame.abandonThread(thread, { logger: { log() {} } });
    expect(renamed).toHaveLength(1);
    expect(renamed[0].isWellFormed()).toBe(true);
    expect(renamed[0].length).toBeLessThanOrEqual(100);
    expect(renamed[0].startsWith("[failed] ")).toBe(true);
    expect(renamed[0].endsWith("\uD83D")).toBe(false);
  });

  test("Start does not double-prefix a game name that already starts with an emoji", async () => {
    gather.game.name = "🚂 Brass";
    const env = createThreadEnv({ gather });
    const replies = [];
    const interaction = startInteraction({
      gather,
      client: env.client,
      edits: [],
      replies,
      values: ["a"],
    });
    await runStart(interaction, env.client, gather, {
      chooseGameEmoji: async () => "🐦",
      upsertPinnedStatus: async (thread, client, pinInteraction, gameData) => {
        const sent = await thread.send({ content: "📌 Live game status" });
        gameData.pinnedStatusMessageId = sent.id;
        gameData.pinnedStatusChannelId = thread.id;
        gameData.pinnedStatusPinned = true;
      },
    });
    expect(env.created[0].name).toBe("🚂 Brass");
  });
});
