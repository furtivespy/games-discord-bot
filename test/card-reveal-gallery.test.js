const { afterEach, describe, expect, spyOn, test } = require("bun:test");
const { ComponentType, MessageFlags } = require("discord.js");
const GameFormatter = require("../modules/GameFormatter");
const DiscordV2 = require("../modules/DiscordV2");
const UserPreferences = require("../modules/UserPreferences");
const PreferencesCommand = require("../slashcommands/util/preferences");
const CardsCommand = require("../slashcommands/genericgame/cards");
const {
  createActiveGame,
  createCard,
  createDeck,
  createPlayer,
  withHarness,
} = require("./helpers/harness");

function createMapStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      map.set(key, value);
      return map;
    },
    has: (key) => map.has(key),
    delete: (key) => map.delete(key),
    entries: () => Object.fromEntries(map.entries()),
  };
}

function makeUrlCard(index, overrides = {}) {
  return createCard({
    id: `card-${index}`,
    name: `Card ${index}`,
    type: "Spades",
    suit: "S",
    value: String(index),
    description: `Desc ${index}`,
    url: `https://example.com/cards/card-${index}.png`,
    ...overrides,
  });
}

function collectMediaGalleryItems(payload) {
  const items = [];
  DiscordV2.walkV2Components(payload?.components || [], (comp) => {
    if (comp.type === ComponentType.MediaGallery && Array.isArray(comp.items)) {
      for (const item of comp.items) {
        items.push(item);
      }
    }
  });
  return items;
}

describe("UserPreferences cardRevealStyle", () => {
  test("defaults to classic stitched image when unset or store is missing", () => {
    expect(UserPreferences.getCardRevealStyle(null, "u1")).toBe("image");
    expect(UserPreferences.getCardRevealStyle({}, "u1")).toBe("image");
    expect(UserPreferences.isMediaGalleryCardRevealEnabled({}, "u1")).toBe(false);

    const store = createMapStore();
    expect(
      UserPreferences.getCardRevealStyle({ userPreferences: store }, "u1")
    ).toBe("image");
  });

  test("persists gallery and image styles while preserving other preferences", () => {
    const store = createMapStore({
      u1: { timezone: "America/Los_Angeles", wrappedOptOut: true },
    });
    const client = { userPreferences: store };

    expect(UserPreferences.setCardRevealStyle(client, "u1", "gallery")).toBe(
      "gallery"
    );
    expect(UserPreferences.getCardRevealStyle(client, "u1")).toBe("gallery");
    expect(UserPreferences.isMediaGalleryCardRevealEnabled(client, "u1")).toBe(
      true
    );
    expect(store.get("u1")).toEqual({
      timezone: "America/Los_Angeles",
      wrappedOptOut: true,
      cardRevealStyle: "gallery",
    });

    expect(UserPreferences.setCardRevealStyle(client, "u1", "image")).toBe(
      "image"
    );
    expect(UserPreferences.isMediaGalleryCardRevealEnabled(client, "u1")).toBe(
      false
    );
  });

  test("rejects invalid style values and missing userId", () => {
    const store = createMapStore();
    expect(() =>
      UserPreferences.setCardRevealStyle({ userPreferences: store }, "u1", "grid")
    ).toThrow(/Invalid card reveal style/);
    expect(() =>
      UserPreferences.setCardRevealStyle({ userPreferences: store }, "", "gallery")
    ).toThrow(/User ID is required/);
    expect(() =>
      UserPreferences.setCardRevealStyle({ userPreferences: store }, null, "gallery")
    ).toThrow(/User ID is required/);
  });
});

describe("/preferences slash command", () => {
  test("show displays defaults, card-reveals toggles style, and preserves timezone", async () => {
    const userPreferences = createMapStore({
      "user-1": { timezone: "Europe/London" },
    });

    await withHarness(
      {
        options: { subcommand: "show" },
        clientExtras: { userPreferences },
      },
      async (harness) => {
        const cmd = new PreferencesCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.reply).toHaveLength(1);
        const reply = harness.calls.reply[0];
        expect(reply.flags).toBe(MessageFlags.Ephemeral);
        expect(reply.content).toContain("Classic Stitched Image");
        expect(reply.content).toContain("Europe/London");
      }
    );

    await withHarness(
      {
        options: {
          subcommand: "card-reveals",
          strings: { style: "gallery" },
        },
        clientExtras: { userPreferences },
      },
      async (harness) => {
        const cmd = new PreferencesCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.reply).toHaveLength(1);
        expect(harness.calls.reply[0].flags).toBe(MessageFlags.Ephemeral);
        expect(harness.calls.reply[0].content).toContain("Native Media Gallery");
        expect(userPreferences.get("user-1")).toEqual({
          timezone: "Europe/London",
          cardRevealStyle: "gallery",
        });
      }
    );

    await withHarness(
      {
        options: { subcommand: "show" },
        clientExtras: { userPreferences },
      },
      async (harness) => {
        const cmd = new PreferencesCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.reply[0].content).toContain("Native Media Gallery");
        expect(harness.calls.reply[0].content).toContain("Europe/London");
      }
    );

    await withHarness(
      {
        options: {
          subcommand: "card-reveals",
          strings: { style: "image" },
        },
        clientExtras: { userPreferences },
      },
      async (harness) => {
        const cmd = new PreferencesCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.reply[0].content).toContain("Classic Stitched Image");
        expect(userPreferences.get("user-1").cardRevealStyle).toBe("image");
      }
    );
  });
});

describe("GameFormatter MediaGallery rendering & fallbacks", () => {
  const spies = [];

  afterEach(() => {
    while (spies.length > 0) {
      spies.pop().mockRestore();
    }
  });

  test("canRenderCardsAsMediaGallery enforces preference, 1..10 cap, and valid HTTP(S) URLs", () => {
    const oneCard = [makeUrlCard(1)];
    const tenCards = Array.from({ length: 10 }, (_, i) => makeUrlCard(i + 1));
    const elevenCards = Array.from({ length: 11 }, (_, i) => makeUrlCard(i + 1));
    const mixedCards = [makeUrlCard(1), makeUrlCard(2, { url: "" })];
    const badUrlCards = [makeUrlCard(1, { url: "ftp://example.com/a.png" })];

    expect(
      GameFormatter.canRenderCardsAsMediaGallery(oneCard, {
        cardRevealStyle: "image",
      })
    ).toBe(false);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(oneCard, {})
    ).toBe(false);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery([], {
        cardRevealStyle: "gallery",
      })
    ).toBe(false);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(oneCard, {
        cardRevealStyle: "gallery",
      })
    ).toBe(true);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(tenCards, {
        cardRevealStyle: "gallery",
      })
    ).toBe(true);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(elevenCards, {
        cardRevealStyle: "gallery",
      })
    ).toBe(false);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(mixedCards, {
        cardRevealStyle: "gallery",
      })
    ).toBe(false);
    expect(
      GameFormatter.canRenderCardsAsMediaGallery(badUrlCards, {
        cardRevealStyle: "gallery",
      })
    ).toBe(false);
  });

  test("playerSecretHandAndImages renders MediaGallery with attachment:// files and no canvas when gallery is enabled and <=10 URL cards", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList");
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("png-bytes"));
    spies.push(stitchSpy, fetchSpy);

    const player = createPlayer({
      userId: "user-1",
      hands: {
        main: [makeUrlCard(1), makeUrlCard(2)],
        draft: [],
        simultaneous: [],
      },
      playArea: [makeUrlCard(3)],
    });
    const gameData = createActiveGame({ players: [player] });

    const handInfo = await GameFormatter.playerSecretHandAndImages(
      gameData,
      player,
      { cardRevealStyle: "gallery" }
    );

    expect(handInfo.isV2).toBe(true);
    expect(stitchSpy).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    const payload = GameFormatter.handInfoToReplyPayload(handInfo, {
      isEphemeral: true,
    });
    expect(payload.flags).toBe(
      MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
    );
    expect(payload.embeds).toBeUndefined();
    expect(payload.files).toHaveLength(3);

    const items = collectMediaGalleryItems(payload);
    expect(items.map((item) => item.media.url)).toEqual(
      payload.files.map((file) => `attachment://${file.name}`)
    );
    expect(new Set(payload.files.map((file) => file.name)).size).toBe(3);
    expect(
      DiscordV2.countV2Components(payload.components)
    ).toBeLessThanOrEqual(DiscordV2.MAX_V2_COMPONENTS);
    expect(
      DiscordV2.countV2TextDisplayChars(payload.components)
    ).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
  });

  test("playerSecretHandAndImages and buildMultiCardReply fall back to classic stitched PNG if a gallery image download fails", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockRejectedValue(new Error("404"));
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    spies.push(stitchSpy, fetchSpy, errorSpy);

    const cards = [makeUrlCard(1), makeUrlCard(2)];
    const player = createPlayer({
      userId: "user-1",
      hands: { main: cards, draft: [], simultaneous: [] },
    });
    const gameData = createActiveGame({ players: [player] });

    const handInfo = await GameFormatter.playerSecretHandAndImages(
      gameData,
      player,
      { cardRevealStyle: "gallery" }
    );
    expect(handInfo.isV2).toBeUndefined();
    expect(handInfo.embeds).toHaveLength(1);
    expect(handInfo.attachments).toHaveLength(1);
    expect(stitchSpy).toHaveBeenCalledTimes(1);

    stitchSpy.mockClear();
    const multiReply = await GameFormatter.buildMultiCardReply(
      cards,
      "Fallback Reveal",
      { cardRevealStyle: "gallery" }
    );
    expect(multiReply.flags).toBeUndefined();
    expect(multiReply.embeds).toHaveLength(1);
    expect(multiReply.files).toHaveLength(1);
    expect(stitchSpy).toHaveBeenCalledTimes(1);
  });

  test("playerSecretHandAndImages falls back to stitched PNG on image preference, >10 cards, or text-only cards", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    spies.push(stitchSpy);

    // 1. Classic preference
    const playerClassic = createPlayer({
      userId: "user-1",
      hands: { main: [makeUrlCard(1), makeUrlCard(2)], draft: [], simultaneous: [] },
    });
    const gameClassic = createActiveGame({ players: [playerClassic] });
    const classicInfo = await GameFormatter.playerSecretHandAndImages(
      gameClassic,
      playerClassic,
      { cardRevealStyle: "image" }
    );
    expect(classicInfo.isV2).toBeUndefined();
    expect(classicInfo.embeds).toHaveLength(1);
    expect(classicInfo.attachments).toHaveLength(1);
    expect(stitchSpy).toHaveBeenCalledTimes(1);

    // 2. >10 cards across hand + play area
    stitchSpy.mockClear();
    const playerMany = createPlayer({
      userId: "user-1",
      hands: {
        main: Array.from({ length: 8 }, (_, i) => makeUrlCard(i + 1)),
        draft: [],
        simultaneous: [],
      },
      playArea: [makeUrlCard(9), makeUrlCard(10), makeUrlCard(11)],
    });
    const gameMany = createActiveGame({ players: [playerMany] });
    const manyInfo = await GameFormatter.playerSecretHandAndImages(
      gameMany,
      playerMany,
      { cardRevealStyle: "gallery" }
    );
    expect(manyInfo.isV2).toBeUndefined();
    expect(manyInfo.embeds).toHaveLength(2);
    expect(manyInfo.attachments).toHaveLength(2);
    expect(stitchSpy).toHaveBeenCalledTimes(2);

    // 3. Mixed URL + text-only card
    stitchSpy.mockClear();
    const playerTextOnly = createPlayer({
      userId: "user-1",
      hands: {
        main: [makeUrlCard(1), makeUrlCard(2, { url: "" })],
        draft: [],
        simultaneous: [],
      },
    });
    const gameTextOnly = createActiveGame({ players: [playerTextOnly] });
    const textOnlyInfo = await GameFormatter.playerSecretHandAndImages(
      gameTextOnly,
      playerTextOnly,
      { cardRevealStyle: "gallery" }
    );
    expect(textOnlyInfo.isV2).toBeUndefined();
    expect(textOnlyInfo.embeds).toHaveLength(1);
    expect(stitchSpy).toHaveBeenCalledTimes(1);
  });

  test("buildOneCardReply renders V2 MediaGallery with attachment:// in gallery mode and falls back for text-only or classic mode", async () => {
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    spies.push(fetchSpy);

    const card = makeUrlCard(1);
    const galleryReply = await GameFormatter.buildOneCardReply(card, {
      cardRevealStyle: "gallery",
      headerText: "Showing a card:",
    });
    expect(galleryReply.flags).toBe(MessageFlags.IsComponentsV2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(galleryReply.files).toHaveLength(1);
    const items = collectMediaGalleryItems(galleryReply);
    expect(items).toHaveLength(1);
    expect(items[0].media.url).toBe(`attachment://${galleryReply.files[0].name}`);

    fetchSpy.mockClear();
    const classicReply = await GameFormatter.buildOneCardReply(card, {
      cardRevealStyle: "image",
      headerText: "Showing a card:",
    });
    expect(classicReply.flags).toBeUndefined();
    expect(classicReply.embeds).toHaveLength(1);
    expect(classicReply.files).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockClear();
    const textOnlyCard = makeUrlCard(2, { url: "" });
    const textReply = await GameFormatter.buildOneCardReply(textOnlyCard, {
      cardRevealStyle: "gallery",
      headerText: "Showing a card:",
    });
    expect(textReply.flags).toBeUndefined();
    expect(textReply.embeds).toHaveLength(1);
    expect(textReply.files).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("buildMultiCardReply and buildCardZoneReply render V2 MediaGallery with attachment:// and fall back cleanly", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    spies.push(stitchSpy, fetchSpy);

    const cards = [makeUrlCard(1), makeUrlCard(2), makeUrlCard(3)];
    const multiGallery = await GameFormatter.buildMultiCardReply(
      cards,
      "Revealed Cards",
      { cardRevealStyle: "gallery", headerText: "Showing all cards in hand:" }
    );
    expect(multiGallery.flags).toBe(MessageFlags.IsComponentsV2);
    expect(multiGallery.files).toHaveLength(3);
    expect(collectMediaGalleryItems(multiGallery).map((i) => i.media.url)).toEqual(
      multiGallery.files.map((f) => `attachment://${f.name}`)
    );
    expect(stitchSpy).not.toHaveBeenCalled();

    const zoneGallery = await GameFormatter.buildCardZoneReply(cards, {
      title: "Your Updated Play Area",
      color: "gold",
      cardRevealStyle: "gallery",
      isEphemeral: true,
    });
    expect(zoneGallery.flags).toBe(
      MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
    );
    expect(zoneGallery.files).toHaveLength(3);
    expect(collectMediaGalleryItems(zoneGallery)).toHaveLength(3);
    expect(stitchSpy).not.toHaveBeenCalled();

    // >10 cards falls back to canvas
    const eleven = Array.from({ length: 11 }, (_, i) => makeUrlCard(i + 1));
    const multiFallback = await GameFormatter.buildMultiCardReply(
      eleven,
      "Big Reveal",
      { cardRevealStyle: "gallery" }
    );
    expect(multiFallback.flags).toBeUndefined();
    expect(multiFallback.embeds).toHaveLength(1);
    expect(multiFallback.files).toHaveLength(1);
    expect(stitchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("/cards commands with user preference toggle", () => {
  const spies = [];

  afterEach(() => {
    while (spies.length > 0) {
      spies.pop().mockRestore();
    }
  });

  test("/cards hand view uses MediaGallery for gallery users and stitched PNG for classic users", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    spies.push(stitchSpy, fetchSpy);

    const player = createPlayer({
      userId: "user-1",
      hands: { main: [makeUrlCard(1), makeUrlCard(2)], draft: [], simultaneous: [] },
    });
    const gameData = createActiveGame({ players: [player] });

    // Gallery mode
    await withHarness(
      {
        gameData,
        stubFormatter: false,
        options: { subcommandGroup: "hand", subcommand: "view" },
        clientExtras: {
          userPreferences: createMapStore({
            "user-1": { cardRevealStyle: "gallery" },
          }),
        },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        const reply = harness.calls.editReply[0];
        expect(reply.flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        expect(reply.files).toHaveLength(2);
        expect(collectMediaGalleryItems(reply).map((i) => i.media.url)).toEqual(
          reply.files.map((f) => `attachment://${f.name}`)
        );
        expect(stitchSpy).not.toHaveBeenCalled();
      }
    );

    // Classic mode (default unset)
    await withHarness(
      {
        gameData,
        stubFormatter: false,
        options: { subcommandGroup: "hand", subcommand: "view" },
        clientExtras: { userPreferences: createMapStore() },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        const reply = harness.calls.editReply[0];
        expect(reply.flags).toBeUndefined();
        expect(reply.embeds).toHaveLength(1);
        expect(reply.files).toHaveLength(1);
        expect(stitchSpy).toHaveBeenCalledTimes(1);
      }
    );
  });

  test("/cards hand show renders public and ephemeral MediaGallery in gallery mode", async () => {
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    spies.push(fetchSpy, stitchSpy);

    const card1 = makeUrlCard(1);
    const card2 = makeUrlCard(2);
    const player = createPlayer({
      userId: "user-1",
      hands: { main: [card1, card2], draft: [], simultaneous: [] },
    });
    const gameData = createActiveGame({
      players: [player],
      decks: [createDeck({ name: "Standard", allCards: [card1, card2] })],
    });

    await withHarness(
      {
        gameData,
        stubFormatter: false,
        options: {
          subcommandGroup: "hand",
          subcommand: "show",
          strings: { card: card1.id },
        },
        clientExtras: {
          userPreferences: createMapStore({
            "user-1": { cardRevealStyle: "gallery" },
          }),
        },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        const publicReply = harness.calls.editReply[0];
        expect(publicReply.flags).toBe(MessageFlags.IsComponentsV2);
        expect(publicReply.files).toHaveLength(1);
        expect(collectMediaGalleryItems(publicReply)).toHaveLength(1);

        expect(harness.calls.followUp).toHaveLength(1);
        const ephemeralHand = harness.calls.followUp[0];
        expect(ephemeralHand.flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        expect(ephemeralHand.files).toHaveLength(2);
        expect(collectMediaGalleryItems(ephemeralHand)).toHaveLength(2);
        expect(fetchSpy).toHaveBeenCalledTimes(3);
        expect(stitchSpy).not.toHaveBeenCalled();
      }
    );
  });

  test("/cards hand showall renders MediaGallery for <=10 URL cards and falls back for >10 cards", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    spies.push(stitchSpy, fetchSpy);

    const smallHand = [makeUrlCard(1), makeUrlCard(2), makeUrlCard(3)];
    const smallGame = createActiveGame({
      players: [
        createPlayer({
          userId: "user-1",
          hands: { main: smallHand, draft: [], simultaneous: [] },
        }),
      ],
    });

    await withHarness(
      {
        gameData: smallGame,
        stubFormatter: false,
        options: { subcommandGroup: "hand", subcommand: "showall" },
        clientExtras: {
          userPreferences: createMapStore({
            "user-1": { cardRevealStyle: "gallery" },
          }),
        },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.editReply[0].flags).toBe(
          MessageFlags.IsComponentsV2
        );
        expect(collectMediaGalleryItems(harness.calls.editReply[0])).toHaveLength(
          3
        );
        expect(harness.calls.followUp[0].flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        expect(stitchSpy).not.toHaveBeenCalled();
      }
    );

    const bigHand = Array.from({ length: 11 }, (_, i) => makeUrlCard(i + 1));
    const bigGame = createActiveGame({
      players: [
        createPlayer({
          userId: "user-1",
          hands: { main: bigHand, draft: [], simultaneous: [] },
        }),
      ],
    });

    await withHarness(
      {
        gameData: bigGame,
        stubFormatter: false,
        options: { subcommandGroup: "hand", subcommand: "showall" },
        clientExtras: {
          userPreferences: createMapStore({
            "user-1": { cardRevealStyle: "gallery" },
          }),
        },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.editReply[0].flags).toBeUndefined();
        expect(harness.calls.editReply[0].embeds).toHaveLength(1);
        expect(harness.calls.editReply[0].files).toHaveLength(1);
        expect(harness.calls.followUp[0].flags).toBe(MessageFlags.Ephemeral);
        expect(harness.calls.followUp[0].embeds).toHaveLength(1);
        expect(stitchSpy).toHaveBeenCalledTimes(2);
      }
    );
  });

  test("/cards gameboard view and /cards pile view honor gallery preference", async () => {
    const stitchSpy = spyOn(GameFormatter, "ImagefromUrlList").mockResolvedValue(
      Buffer.from("png")
    );
    const fetchSpy = spyOn(
      GameFormatter,
      "fetchCardImageBuffer"
    ).mockResolvedValue(Buffer.from("img"));
    spies.push(stitchSpy, fetchSpy);

    const boardCards = [makeUrlCard(1), makeUrlCard(2)];
    const pileCards = [makeUrlCard(3), makeUrlCard(4)];
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "user-1" })],
      gameBoard: boardCards,
      globalPiles: [
        {
          id: "market",
          name: "Market",
          isSecret: false,
          showTopCard: true,
          cards: pileCards,
        },
      ],
    });
    const prefs = createMapStore({
      "user-1": { cardRevealStyle: "gallery" },
    });

    await withHarness(
      {
        gameData,
        stubFormatter: false,
        options: { subcommandGroup: "gameboard", subcommand: "view" },
        clientExtras: { userPreferences: prefs },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.followUp).toHaveLength(1);
        expect(harness.calls.followUp[0].flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        expect(collectMediaGalleryItems(harness.calls.followUp[0])).toHaveLength(
          2
        );
      }
    );

    await withHarness(
      {
        gameData,
        stubFormatter: false,
        options: {
          subcommandGroup: "pile",
          subcommand: "view",
          strings: { pile: "market" },
        },
        clientExtras: { userPreferences: prefs },
      },
      async (harness) => {
        const cmd = new CardsCommand(harness.client);
        await cmd.execute(harness.interaction);

        expect(harness.calls.followUp).toHaveLength(1);
        expect(harness.calls.followUp[0].flags).toBe(MessageFlags.IsComponentsV2);
        expect(collectMediaGalleryItems(harness.calls.followUp[0])).toHaveLength(
          2
        );
      }
    );

    expect(stitchSpy).not.toHaveBeenCalled();
  });
});
