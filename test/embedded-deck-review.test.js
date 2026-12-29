const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createEmbeddedApp } = require("../modules/embeddedApp");
const {
  DEFAULT_MOCK_CHANNEL_ID,
  DEFAULT_MOCK_GUILD_ID,
  MOCK_ACCESS_TOKEN,
} = require("../modules/embeddedAppMock");
const {
  deckReviewForUser,
  deckReviewFromGameData,
  snapshotFromGameData,
  snapshotVersion,
  sortDeckReviewCards,
} = require("../modules/embeddedGames");
const {
  CARD_IMAGE_PATH,
  deriveImageProxyKey,
  proxyDeckReviewImages,
} = require("../modules/embeddedImageProxy");
const { deckReviewRequestUrl } = require("../embedded-client/src/handshake.ts");
const {
  deckReviewCountLabel,
  deckReviewErrorMessage,
  filterDeckReviewCards,
  isDeckReviewAction,
  parseDeckReviewPayload,
  shouldShowDeckReviewSearch,
} = require("../embedded-client/src/deckReview.ts");

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
    server.on("error", reject);
  });
}

function makeStaticDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "embedded-deck-review-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><html></html>");
  return dir;
}

describe("deck review canonical sorting and data isolation", () => {
  test("sortDeckReviewCards sorts deterministically without leaking draw-pile order", () => {
    const cardsA = [
      { id: "c3", name: "Zebra", type: "Epic Tale", description: "Last", secretPileIndex: 0 },
      { id: "c1", name: "Card 10", type: "Action", description: "Ten" },
      { id: "c2", name: "Card 2", type: "Action", description: "Two" },
      { id: "c4", name: "Untyped Alpha", type: "", description: "No type" },
      { id: "c5", name: "Bard", type: "Advantage", description: "Gain 1 deed" },
    ];
    const cardsB = [...cardsA].reverse();

    const sortedA = sortDeckReviewCards(cardsA);
    const sortedB = sortDeckReviewCards(cardsB);

    expect(sortedA).toEqual(sortedB);
    expect(sortedA.map((c) => c.name)).toEqual([
      "Card 2",
      "Card 10",
      "Bard",
      "Zebra",
      "Untyped Alpha",
    ]);
    // Strips arbitrary/internal properties so secret metadata cannot leak.
    expect(sortedA[3].secretPileIndex).toBeUndefined();
  });

  test("deckReviewFromGameData resolves decks case-insensitively and handles errors", () => {
    const gameData = {
      name: "Inis",
      players: [{ userId: "u1", name: "Alice" }],
      decks: [
        {
          name: "Epic Tales",
          hiddenInfo: "deck",
          allCards: [
            { id: "e2", name: "Morrigan", type: "Epic Tale", url: "https://cdn.example.com/morrigan.png" },
            { id: "e1", name: "Cuchulain", type: "Epic Tale", description: "Roll extra attack" },
          ],
          piles: {
            draw: { cards: [{ id: "e2", name: "Morrigan" }] },
            discard: { cards: [] },
          },
        },
        {
          name: "Empty Deck",
          allCards: [],
          piles: { draw: { cards: [] }, discard: { cards: [] } },
        },
      ],
    };

    expect(deckReviewFromGameData(gameData, "")).toEqual({
      status: 400,
      body: { error: "missing_deck" },
    });
    expect(deckReviewFromGameData(gameData, "No Such Deck")).toEqual({
      status: 404,
      body: { error: "unknown_deck" },
    });

    const found = deckReviewFromGameData(gameData, "epic tales");
    expect(found.status).toBe(200);
    expect(found.body.deckName).toBe("Epic Tales");
    expect(found.body.totalCount).toBe(2);
    expect(found.body.cards.map((c) => c.name)).toEqual(["Cuchulain", "Morrigan"]);

    const empty = deckReviewFromGameData(gameData, "Empty Deck");
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({
      deckName: "Empty Deck",
      totalCount: 0,
      cards: [],
    });

    // Regular snapshot polling stays lightweight and never includes allCards.
    const snapshot = snapshotFromGameData(gameData, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "u1",
    });
    expect(snapshot.decks[0].allCards).toBeUndefined();
    const versionBefore = snapshotVersion(gameData, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "u1",
    });
    gameData.decks[0].allCards.reverse();
    const versionAfter = snapshotVersion(gameData, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "u1",
    });
    expect(versionAfter).toBe(versionBefore);
  });

  test("proxyDeckReviewImages signs external card URLs and strips raw url", () => {
    const key = deriveImageProxyKey("test-secret");
    const proxied = proxyDeckReviewImages(
      {
        deckName: "Main",
        totalCount: 2,
        cards: [
          { id: "1", name: "Sanctuary", url: "https://cdn.example.com/sanctuary.png" },
          { id: "2", name: "Mock Art", url: null, imageUrl: "/mock-host-setup.svg" },
        ],
      },
      key
    );
    expect(proxied.cards[0].url).toBeUndefined();
    expect(proxied.cards[0].imageUrl.startsWith(`${CARD_IMAGE_PATH}?`)).toBe(true);
    expect(proxied.cards[1].url).toBeUndefined();
    expect(proxied.cards[1].imageUrl).toBe("/mock-host-setup.svg");
  });

  test("deckReviewForUser enforces player membership and missing game", async () => {
    const game = {
      name: "Table",
      players: [{ userId: "u1", name: "Alice" }],
      decks: [{ name: "Main", allCards: [{ id: "1", name: "Card A" }] }],
    };
    const getGameData = async () => game;

    const denied = await deckReviewForUser({
      getGameData,
      guildId: "g1",
      channelId: "c1",
      userId: "stranger",
      deckName: "Main",
    });
    expect(denied).toEqual({ status: 403, body: { error: "not_a_player" } });

    const ok = await deckReviewForUser({
      getGameData,
      guildId: "g1",
      channelId: "c1",
      userId: "u1",
      deckName: "Main",
    });
    expect(ok.status).toBe(200);
    expect(ok.body.totalCount).toBe(1);
  });
});

describe("GET /api/game/deck-review HTTP endpoint", () => {
  test("serves mock deck review with auth, canonical order, and no-store header", async () => {
    const staticDir = makeStaticDir();
    const app = createEmbeddedApp({
      staticDir,
      mock: true,
      env: { NODE_ENV: "test" },
    });
    const { server, url } = await listen(app);
    try {
      const unauth = await fetch(`${url}/api/game/deck-review?deck=Main`);
      expect(unauth.status).toBe(401);

      const missingDeck = await fetch(`${url}/api/game/deck-review`, {
        headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` },
      });
      expect(missingDeck.status).toBe(400);
      expect(await missingDeck.json()).toEqual({ error: "missing_deck" });

      const unknownDeck = await fetch(
        `${url}/api/game/deck-review?deck=Unknown&channelId=${DEFAULT_MOCK_CHANNEL_ID}&guildId=${DEFAULT_MOCK_GUILD_ID}`,
        { headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` } }
      );
      expect(unknownDeck.status).toBe(404);
      expect(await unknownDeck.json()).toEqual({ error: "unknown_deck" });

      const okRes = await fetch(
        `${url}/.proxy/api/game/deck-review?deck=Main&fixture=populated`,
        { headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` } }
      );
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("cache-control")).toBe("no-store");
      const body = await okRes.json();
      expect(body.deckName).toBe("Main");
      expect(body.totalCount).toBe(42);
      expect(body.cards).toHaveLength(42);
      expect(body.cards.some((c) => c.name === "Sanctuary" && c.imageUrl === "/mock-host-setup.svg")).toBe(true);
    } finally {
      server.close();
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });

  test("serves live deck review with proxied card image URLs", async () => {
    const staticDir = makeStaticDir();
    const game = {
      name: "Inis",
      players: [{ userId: "user-42", name: "Will" }],
      decks: [
        {
          name: "Action",
          allCards: [
            {
              id: "a2",
              name: "Sanctuary",
              type: "Action",
              description: "Place a sanctuary.",
              url: "https://cdn.example.com/sanctuary.png",
            },
            {
              id: "a1",
              name: "Conquest",
              type: "Action",
              description: "Move clans.",
            },
          ],
        },
      ],
    };
    const app = createEmbeddedApp({
      staticDir,
      clientId: "cid",
      clientSecret: "csecret",
      env: { NODE_ENV: "test" },
      fetchImpl: async (reqUrl) => {
        if (String(reqUrl).includes("/users/@me")) {
          return new Response(JSON.stringify({ id: "user-42", username: "will" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 404 });
      },
      getGameData: async () => game,
    });
    const { server, url } = await listen(app);
    try {
      const res = await fetch(
        `${url}/api/game/deck-review?guildId=g1&channelId=c1&deck=Action`,
        { headers: { Authorization: "Bearer live-token" } }
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.deckName).toBe("Action");
      expect(body.totalCount).toBe(2);
      expect(body.cards.map((c) => c.name)).toEqual(["Conquest", "Sanctuary"]);
      expect(body.cards[1].url).toBeUndefined();
      expect(body.cards[1].imageUrl.startsWith(`${CARD_IMAGE_PATH}?`)).toBe(true);
    } finally {
      server.close();
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  });
});

describe("embedded-client deckReview helpers", () => {
  test("deckReviewRequestUrl encodes deck and game query params", () => {
    expect(
      deckReviewRequestUrl("gamebot.example", "https:", {
        deck: "Epic Tales",
        channelId: "ch-1",
        guildId: "g-1",
        fixture: "populated",
      })
    ).toBe(
      "https://gamebot.example/api/game/deck-review?deck=Epic+Tales&fixture=populated&channelId=ch-1&guildId=g-1"
    );
  });

  test("isDeckReviewAction matches review actions only", () => {
    expect(isDeckReviewAction({ deckAction: "review", deckName: "Main" })).toEqual({
      deckName: "Main",
    });
    expect(isDeckReviewAction({ deckAction: "deal", deckName: "Main" })).toBeNull();
    expect(isDeckReviewAction({ deckAction: "review", deckName: "  " })).toBeNull();
  });

  test("parseDeckReviewPayload normalizes valid responses and rejects invalid ones", () => {
    expect(parseDeckReviewPayload(null)).toBeNull();
    expect(parseDeckReviewPayload({ deckName: "", cards: [] })).toBeNull();
    expect(
      parseDeckReviewPayload({
        deckName: " Main ",
        totalCount: 1,
        cards: [{ id: "1", name: " Sanctuary ", type: "Action", description: "Place 1" }],
      })
    ).toEqual({
      deckName: "Main",
      totalCount: 1,
      cards: [{ id: "1", name: "Sanctuary", type: "Action", description: "Place 1" }],
    });
  });

  test("filterDeckReviewCards matches across name, type, suit, value, and description", () => {
    const cards = [
      { id: "1", name: "Sanctuary", type: "Action", description: "Place a sanctuary." },
      { id: "2", name: "Ace of Spades", type: "Spades", suit: "spades", value: "A" },
      { id: "3", name: "Druid", type: "Advantage", description: "Recover an action card." },
    ];
    expect(filterDeckReviewCards(cards, "")).toHaveLength(3);
    expect(filterDeckReviewCards(cards, "advantage").map((c) => c.id)).toEqual(["3"]);
    expect(filterDeckReviewCards(cards, "spades").map((c) => c.id)).toEqual(["2"]);
    expect(filterDeckReviewCards(cards, "sanctuary").map((c) => c.id)).toEqual(["1"]);
    expect(filterDeckReviewCards(cards, "nonexistent")).toEqual([]);
  });

  test("count label, search visibility, and error copy helpers", () => {
    expect(deckReviewCountLabel(1, 1, false)).toBe("1 card");
    expect(deckReviewCountLabel(42, 42, false)).toBe("42 cards");
    expect(deckReviewCountLabel(5, 42, true)).toBe("5 of 42 cards");
    expect(shouldShowDeckReviewSearch(0)).toBe(false);
    expect(shouldShowDeckReviewSearch(1)).toBe(true);
    expect(deckReviewErrorMessage("unknown_deck")).toBe(
      "That deck was not found in this game."
    );
    expect(deckReviewErrorMessage("other", "Custom error")).toBe("Custom error");
  });
});
