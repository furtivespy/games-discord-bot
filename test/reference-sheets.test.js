const { describe, expect, test } = require("bun:test");
const { ComponentType, MessageFlags } = require("discord.js");
const GameDB = require("../db/anygame");
const DiscordV2 = require("../modules/DiscordV2");
const EmbeddedGames = require("../modules/embeddedGames");
const ImageProxy = require("../modules/embeddedImageProxy");
const ReferenceSheets = require("../modules/gameLogic/referenceSheets");
const RefSubcommand = require("../subcommands/genericgame/ref");
const {
  createActiveGame,
  createHarness,
  createUser,
} = require("./helpers/harness");
const {
  REFERENCE_SHEET_ID_PREFIX,
  inspectView,
  isReferenceSheetImage,
} = require("../embedded-client/src/cardInspect.ts");
const {
  UTILITY_TAB_IDS,
  UTILITY_TAB_TITLES,
} = require("../embedded-client/src/utilityDrawer.ts");

function collectComponentsByType(components, targetType) {
  const found = [];
  DiscordV2.walkV2Components(components, (comp) => {
    if (comp.type === targetType) found.push(comp);
  });
  return found;
}

describe("modules/gameLogic/referenceSheets", () => {
  test("defaultGameData initializes referenceSheets as an empty array", () => {
    expect(Array.isArray(GameDB.defaultGameData.referenceSheets)).toBe(true);
    expect(GameDB.defaultGameData.referenceSheets).toEqual([]);
  });

  test("addReferenceSheet validates, persists, and records move history", () => {
    const gameData = createActiveGame();
    delete gameData.referenceSheets; // simulate legacy game doc without field

    const actor = createUser({ id: "u-1", username: "Alice" });
    const res = ReferenceSheets.addReferenceSheet(gameData, {
      title: "  Turn Sequence  ",
      url: "  https://example.com/turn-sequence.png  ",
      actor,
      actorDisplayName: "Alice Display",
    });

    expect(res.ok).toBe(true);
    expect(res.sheet.id).toBeTruthy();
    expect(res.sheet.title).toBe("Turn Sequence");
    expect(res.sheet.url).toBe("https://example.com/turn-sequence.png");
    expect(res.sheet.addedBy).toBe("u-1");
    expect(res.sheet.addedAt).toBeTruthy();
    expect(gameData.referenceSheets).toHaveLength(1);

    const lastMove = gameData.history[gameData.history.length - 1];
    expect(lastMove.action.category).toBe(GameDB.ACTION_CATEGORIES.GAME);
    expect(lastMove.action.type).toBe(GameDB.ACTION_TYPES.ADD);
    expect(lastMove.summary).toContain("Turn Sequence");
  });

  test("addReferenceSheet rejects invalid URLs, missing/long titles, duplicates, cap, and deleted games", () => {
    const deleted = createActiveGame({ isdeleted: true });
    expect(
      ReferenceSheets.addReferenceSheet(deleted, {
        title: "Ref",
        url: "https://example.com/a.png",
      }).error
    ).toBe("no_game");

    const game = createActiveGame();
    expect(
      ReferenceSheets.addReferenceSheet(game, {
        title: "   ",
        url: "https://example.com/a.png",
      }).error
    ).toBe("missing_title");

    expect(
      ReferenceSheets.addReferenceSheet(game, {
        title: "x".repeat(101),
        url: "https://example.com/a.png",
      }).error
    ).toBe("title_too_long");

    for (const badUrl of [
      "",
      "not-a-url",
      "javascript:alert(1)",
      "ftp://example.com/a.png",
      "data:image/png;base64,AAAA",
      "https://user:pass@example.com/a.png",
    ]) {
      expect(
        ReferenceSheets.addReferenceSheet(game, {
          title: "Bad",
          url: badUrl,
        }).error
      ).toBe("invalid_url");
    }

    expect(
      ReferenceSheets.addReferenceSheet(game, {
        title: "Scoring",
        url: "http://example.com/score.png",
      }).ok
    ).toBe(true);

    expect(
      ReferenceSheets.addReferenceSheet(game, {
        title: "  scoring ",
        url: "https://example.com/score2.png",
      }).error
    ).toBe("duplicate_title");

    for (let i = 1; i < ReferenceSheets.MAX_REFERENCE_SHEETS_PER_GAME; i++) {
      const added = ReferenceSheets.addReferenceSheet(game, {
        title: `Sheet ${i}`,
        url: `https://example.com/sheet-${i}.png`,
      });
      expect(added.ok).toBe(true);
    }

    expect(
      ReferenceSheets.addReferenceSheet(game, {
        title: "One Too Many",
        url: "https://example.com/overflow.png",
      }).error
    ).toBe("limit_reached");
  });

  test("removeReferenceSheet removes by id or title and records history", () => {
    const game = createActiveGame();
    const actor = createUser({ id: "u-2", username: "Bob" });
    const first = ReferenceSheets.addReferenceSheet(game, {
      title: "Setup Guide",
      url: "https://example.com/setup.png",
      actor,
    });
    const second = ReferenceSheets.addReferenceSheet(game, {
      title: "Action Summary",
      url: "https://example.com/actions.png",
      actor,
    });

    const removedById = ReferenceSheets.removeReferenceSheet(game, {
      idOrTitle: first.sheet.id,
      actor,
    });
    expect(removedById.ok).toBe(true);
    expect(removedById.removed.title).toBe("Setup Guide");
    expect(ReferenceSheets.listReferenceSheets(game)).toHaveLength(1);

    const removedByTitle = ReferenceSheets.removeReferenceSheet(game, {
      idOrTitle: "action summary",
      actor,
    });
    expect(removedByTitle.ok).toBe(true);
    expect(removedByTitle.removed.id).toBe(second.sheet.id);
    expect(ReferenceSheets.listReferenceSheets(game)).toHaveLength(0);

    const lastMove = game.history[game.history.length - 1];
    expect(lastMove.action.category).toBe(GameDB.ACTION_CATEGORIES.GAME);
    expect(lastMove.action.type).toBe(GameDB.ACTION_TYPES.REMOVE);

    expect(
      ReferenceSheets.removeReferenceSheet(game, { idOrTitle: "missing" }).error
    ).toBe("not_found");
  });
});

describe("/game ref slash command", () => {
  test("add, view (ephemeral Components V2), autocomplete, and remove work end-to-end", async () => {
    const GameCommand = require("../slashcommands/genericgame/game");
    const gameData = createActiveGame();

    // 1. View when empty -> ephemeral hint pointing to /game ref add
    const hEmpty = createHarness({
      gameData,
      options: { subcommandGroup: "ref", subcommand: "view" },
    });
    try {
      const cmd = new GameCommand(hEmpty.client);
      await cmd.execute(hEmpty.interaction);
      const emptyReply = hEmpty.calls.reply[0];
      expect((emptyReply.flags & MessageFlags.Ephemeral) !== 0).toBe(true);
      expect(emptyReply.content).toContain("/game ref add");
    } finally {
      hEmpty.cleanup();
    }

    // 2. Add invalid URL -> clean error, nothing saved
    const hBad = createHarness({
      gameData,
      options: {
        subcommandGroup: "ref",
        subcommand: "add",
        strings: { title: "Bad Sheet", url: "ftp://example.com/bad.png" },
      },
    });
    try {
      const cmd = new GameCommand(hBad.client);
      await cmd.execute(hBad.interaction);
      expect(hBad.calls.editReply[0].content).toContain("http://");
      expect((await hBad.getSavedGame()).referenceSheets).toHaveLength(0);
    } finally {
      hBad.cleanup();
    }

    // 3. Add first sheet
    let savedGame;
    const hAdd1 = createHarness({
      gameData,
      options: {
        subcommandGroup: "ref",
        subcommand: "add",
        strings: {
          title: "Turn Order",
          url: "https://example.com/turn-order.png",
        },
      },
    });
    try {
      const cmd = new GameCommand(hAdd1.client);
      await cmd.execute(hAdd1.interaction);
      expect(hAdd1.calls.editReply[0].content).toContain("Turn Order");
      savedGame = await hAdd1.getSavedGame();
      expect(savedGame.referenceSheets).toHaveLength(1);
    } finally {
      hAdd1.cleanup();
    }

    // 4. View with 1 sheet -> ephemeral Components V2 Container + MediaGallery, no select menu
    const hView1 = createHarness({
      gameData: savedGame,
      options: { subcommandGroup: "ref", subcommand: "view" },
    });
    try {
      const cmd = new GameCommand(hView1.client);
      await cmd.execute(hView1.interaction);
      const v1Reply = hView1.calls.reply[0];
      expect((v1Reply.flags & MessageFlags.Ephemeral) !== 0).toBe(true);
      expect(DiscordV2.hasComponentsV2Flag(v1Reply)).toBe(true);
      const galleries1 = collectComponentsByType(
        v1Reply.components,
        ComponentType.MediaGallery
      );
      expect(galleries1).toHaveLength(1);
      expect(galleries1[0].items[0].media.url).toBe(
        "https://example.com/turn-order.png"
      );
      const selects1 = collectComponentsByType(
        v1Reply.components,
        ComponentType.StringSelect
      );
      expect(selects1).toHaveLength(0);
    } finally {
      hView1.cleanup();
    }

    // 5. Add second sheet
    const hAdd2 = createHarness({
      gameData: savedGame,
      options: {
        subcommandGroup: "ref",
        subcommand: "add",
        strings: {
          title: "Scoring Chart",
          url: "https://example.com/scoring.png",
        },
      },
    });
    try {
      const cmd = new GameCommand(hAdd2.client);
      await cmd.execute(hAdd2.interaction);
      savedGame = await hAdd2.getSavedGame();
      expect(savedGame.referenceSheets).toHaveLength(2);
    } finally {
      hAdd2.cleanup();
    }

    const savedSheets = savedGame.referenceSheets;

    // 6. View with 2 sheets -> includes StringSelectMenu switcher & handles select update
    const hView2 = createHarness({
      gameData: savedGame,
      options: {
        subcommandGroup: "ref",
        subcommand: "view",
        strings: { sheet: savedSheets[1].id },
      },
    });
    try {
      const handlers = {};
      hView2.interaction.fetchReply = async () => ({
        createMessageComponentCollector: () => ({
          on(event, fn) {
            handlers[event] = fn;
          },
        }),
      });
      const cmd = new GameCommand(hView2.client);
      await cmd.execute(hView2.interaction);
      const v2Reply = hView2.calls.reply[0];
      expect((v2Reply.flags & MessageFlags.Ephemeral) !== 0).toBe(true);
      expect(DiscordV2.hasComponentsV2Flag(v2Reply)).toBe(true);
      const galleries2 = collectComponentsByType(
        v2Reply.components,
        ComponentType.MediaGallery
      );
      expect(galleries2[0].items[0].media.url).toBe(
        "https://example.com/scoring.png"
      );
      const selects2 = collectComponentsByType(
        v2Reply.components,
        ComponentType.StringSelect
      );
      expect(selects2).toHaveLength(1);
      expect(selects2[0].custom_id).toBe(RefSubcommand.REF_SELECT_ID);
      expect(selects2[0].options).toHaveLength(2);
      expect(selects2[0].options[1].default).toBe(true);

      // Simulate selecting first sheet via inline switcher
      const updates = [];
      await handlers.collect({
        user: hView2.user,
        customId: RefSubcommand.REF_SELECT_ID,
        values: [savedSheets[0].id],
        update: async (payload) => updates.push(payload),
      });
      expect(updates).toHaveLength(1);
      const updatedGalleries = collectComponentsByType(
        updates[0].components,
        ComponentType.MediaGallery
      );
      expect(updatedGalleries[0].items[0].media.url).toBe(
        "https://example.com/turn-order.png"
      );
    } finally {
      hView2.cleanup();
    }

    // 7. Autocomplete filters by title and returns sheet IDs as values
    const hAuto = createHarness({
      gameData: savedGame,
      isAutocomplete: true,
      options: {
        subcommandGroup: "ref",
        subcommand: "remove",
        focused: "scor",
      },
    });
    try {
      const autoResponses = [];
      hAuto.interaction.respond = async (choices) => {
        autoResponses.push(choices);
      };
      const cmd = new GameCommand(hAuto.client);
      await cmd.execute(hAuto.interaction);
      expect(autoResponses).toHaveLength(1);
      expect(autoResponses[0]).toEqual([
        { name: "scoring Chart", value: savedSheets[1].id },
      ]);
    } finally {
      hAuto.cleanup();
    }

    // 8. Remove second sheet by ID
    const hRemove = createHarness({
      gameData: savedGame,
      options: {
        subcommandGroup: "ref",
        subcommand: "remove",
        strings: { sheet: savedSheets[1].id },
      },
    });
    try {
      const cmd = new GameCommand(hRemove.client);
      await cmd.execute(hRemove.interaction);
      expect(hRemove.calls.editReply[0].content).toContain("Scoring Chart");
      expect((await hRemove.getSavedGame()).referenceSheets).toHaveLength(1);
    } finally {
      hRemove.cleanup();
    }
  });

  test("canonicalizes URLs with spaces/parens and wraps confirmation link in angle brackets", async () => {
    const GameCommand = require("../slashcommands/genericgame/game");
    const hAdd = createHarness({
      gameData: createActiveGame(),
      options: {
        subcommandGroup: "ref",
        subcommand: "add",
        strings: {
          title: "Rules (v2)",
          url: "https://example.com/my sheet (v2).png",
        },
      },
    });
    try {
      const cmd = new GameCommand(hAdd.client);
      await cmd.execute(hAdd.interaction);
      const saved = await hAdd.getSavedGame();
      expect(saved.referenceSheets).toHaveLength(1);
      expect(saved.referenceSheets[0].url).toBe(
        "https://example.com/my%20sheet%20(v2).png"
      );
      expect(hAdd.calls.editReply[0].content).toContain(
        "([image](<https://example.com/my%20sheet%20(v2).png>))"
      );
    } finally {
      hAdd.cleanup();
    }
  });

  test("keeps /game ref add confirmation within Discord's 2,000-char limit at max title and URL lengths", async () => {
    const GameCommand = require("../slashcommands/genericgame/game");
    const maxTitle = "T".repeat(ReferenceSheets.MAX_REFERENCE_SHEET_TITLE_LENGTH);
    const prefix = "https://example.com/";
    const maxUrl = `${prefix}${"a".repeat(
      ReferenceSheets.MAX_REFERENCE_SHEET_URL_LENGTH - prefix.length
    )}`;
    expect(maxUrl.length).toBe(ReferenceSheets.MAX_REFERENCE_SHEET_URL_LENGTH);

    const hAdd = createHarness({
      gameData: createActiveGame(),
      options: {
        subcommandGroup: "ref",
        subcommand: "add",
        strings: { title: maxTitle, url: maxUrl },
      },
    });
    try {
      const cmd = new GameCommand(hAdd.client);
      await cmd.execute(hAdd.interaction);
      const reply = hAdd.calls.editReply[0].content;
      expect(reply.length).toBeLessThanOrEqual(2000);
      expect(reply).toContain(maxTitle);
      expect((await hAdd.getSavedGame()).referenceSheets).toHaveLength(1);
    } finally {
      hAdd.cleanup();
    }
  });

  test("caps not-found replies below Discord's 2,000-char limit", async () => {
    const GameCommand = require("../slashcommands/genericgame/game");
    const gameData = createActiveGame();
    for (let i = 0; i < ReferenceSheets.MAX_REFERENCE_SHEETS_PER_GAME; i++) {
      ReferenceSheets.addReferenceSheet(gameData, {
        title: `Sheet ${String(i).padStart(2, "0")} ${"A".repeat(90)}`,
        url: `https://example.com/s-${i}.png`,
      });
    }

    const hView = createHarness({
      gameData,
      options: {
        subcommandGroup: "ref",
        subcommand: "view",
        strings: { sheet: "Z".repeat(500) },
      },
    });
    try {
      const cmd = new GameCommand(hView.client);
      await cmd.execute(hView.interaction);
      const content = hView.calls.reply[0].content;
      expect(content.length).toBeLessThanOrEqual(2000);
      expect(content).toContain("was not found");
    } finally {
      hView.cleanup();
    }
  });

  test("collector handles deleted/emptied sheets and acknowledges component errors", async () => {
    const GameCommand = require("../slashcommands/genericgame/game");
    const gameData = createActiveGame();
    ReferenceSheets.addReferenceSheet(gameData, {
      title: "Sheet A",
      url: "https://example.com/a.png",
    });
    ReferenceSheets.addReferenceSheet(gameData, {
      title: "Sheet B",
      url: "https://example.com/b.png",
    });

    const hView = createHarness({
      gameData,
      options: { subcommandGroup: "ref", subcommand: "view" },
    });
    try {
      const handlers = {};
      const stopReasons = [];
      hView.interaction.fetchReply = async () => ({
        createMessageComponentCollector: () => ({
          on(event, fn) {
            handlers[event] = fn;
          },
          stop(reason) {
            stopReasons.push(reason);
          },
        }),
      });
      const cmd = new GameCommand(hView.client);
      await cmd.execute(hView.interaction);

      // Error during component.update -> acknowledges ephemerally
      const errorReplies = [];
      await handlers.collect({
        user: hView.user,
        customId: RefSubcommand.REF_SELECT_ID,
        values: [gameData.referenceSheets[1].id],
        update: async () => {
          throw new Error("boom");
        },
        reply: async (payload) => errorReplies.push(payload),
      });
      expect(errorReplies).toHaveLength(1);
      expect((errorReplies[0].flags & MessageFlags.Ephemeral) !== 0).toBe(true);

      // All sheets removed -> renders empty state and stops collector
      const emptyGame = await hView.getSavedGame();
      emptyGame.referenceSheets = [];
      await hView.client.setGameDataV2(
        hView.interaction.guildId,
        "game",
        hView.interaction.channelId,
        emptyGame
      );

      const updates = [];
      await handlers.collect({
        user: hView.user,
        customId: RefSubcommand.REF_SELECT_ID,
        values: ["gone"],
        update: async (payload) => updates.push(payload),
      });
      expect(updates).toHaveLength(1);
      expect(stopReasons).toEqual(["empty"]);

      // Collector end with reason "empty" does not overwrite empty state
      await handlers.end(null, "empty");
      expect(hView.calls.editReply).toHaveLength(0);
    } finally {
      hView.cleanup();
    }
  });
});

describe("/visual referenceSheets snapshot, proxy, and client helpers", () => {
  test("snapshotFromGameData includes referenceSheets and changes snapshotVersion", () => {
    const game = createActiveGame();
    const snap1 = EmbeddedGames.snapshotFromGameData(game, {
      channelId: "c1",
      guildId: "g1",
      userId: "user-1",
    });
    const v1 = EmbeddedGames.snapshotVersion(game, {
      channelId: "c1",
      guildId: "g1",
      userId: "user-1",
    });
    expect(snap1.referenceSheets).toEqual([]);

    ReferenceSheets.addReferenceSheet(game, {
      title: "Player Aid",
      url: "https://cdn.example.com/aid.png",
      actor: createUser(),
    });

    const snap2 = EmbeddedGames.snapshotFromGameData(game, {
      channelId: "c1",
      guildId: "g1",
      userId: "user-1",
    });
    const v2 = EmbeddedGames.snapshotVersion(game, {
      channelId: "c1",
      guildId: "g1",
      userId: "user-1",
    });

    expect(snap2.referenceSheets).toHaveLength(1);
    expect(snap2.referenceSheets[0].title).toBe("Player Aid");
    expect(snap2.referenceSheets[0].url).toBe("https://cdn.example.com/aid.png");
    expect(v2).not.toBe(v1);

    // proxySnapshotImages strips raw url and signs imageUrl
    const key = ImageProxy.deriveImageProxyKey("test-secret");
    const proxied = ImageProxy.proxySnapshotImages(snap2, key);
    expect(proxied.referenceSheets).toHaveLength(1);
    expect(proxied.referenceSheets[0].url).toBeUndefined();
    expect(proxied.referenceSheets[0].imageUrl).toStartWith("/api/card-image?");
  });

  test("cardInspect treats reference sheets as zoomable photos and utilityDrawer registers reference tab", () => {
    const refCard = {
      id: `${REFERENCE_SHEET_ID_PREFIX}sheet-1`,
      name: "Turn Sequence",
    };
    expect(isReferenceSheetImage(refCard)).toBe(true);
    const view = inspectView(refCard, "/api/card-image?u=test");
    expect(view.layout).toBe("photo");
    expect(view.showArt).toBe(true);
    expect(view.title).toBe("Turn Sequence");

    expect(UTILITY_TAB_IDS).toContain("reference");
    expect(UTILITY_TAB_TITLES.reference).toBe("Reference");
  });
});
