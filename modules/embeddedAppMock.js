const {
  deckReviewFromGameData,
  snapshotFromGameData,
  snapshotVersion,
  userIsPlayer,
} = require("./embeddedGames");
const {
  DICEPOOL_ACTIONS,
  DRAFT_ACTIONS,
  TURN_ACTIONS,
  applyVisualCardAction,
  applyVisualDicePoolAction,
  applyVisualScoreAction,
  applyVisualTurnAction,
  createActionIdempotencyCache,
  scoresIdempotencyKey,
  visualActionErrorMessage,
} = require("./embeddedActions");
const {
  executeVisualRoll,
  findCustomDie,
  parseCustomDieName,
  parseRollExpression,
  rollCustomDie,
} = require("./gameLogic/diceRolls");
const { cloneDeep } = require("lodash");
const { nanoid } = require("nanoid");
const { defaultSuggestionObject } = require("./suggestions");

const ENV_NAME = "EMBEDDED_APP_MOCK";
const TRUTHY = new Set(["1", "true", "yes", "on"]);

const DEFAULT_MOCK_CLIENT_ID = "mock-client-id";
const DEFAULT_MOCK_CHANNEL_ID = "mock-channel";
const DEFAULT_MOCK_GUILD_ID = "mock-guild";
const DEFAULT_MOCK_CHANNEL_NAME = "Mock Table";
const MOCK_ACCESS_TOKEN = "mock-access-token";
const MOCK_OAUTH_CODE = "mock-oauth-code";

const MOCK_FIXTURE_NAMES = Object.freeze([
  "populated",
  "team-game",
  "host-images",
  "board-and-photos",
  "hidden-decks",
  "dice-pool",
  "draft",
  "no-game",
  "not-a-player",
]);

const GAME_LIST_FIXTURE_NAMES = Object.freeze([
  "several-games",
  "one-game",
  "no-games",
  "team-game",
]);

const GAME_LIST_FIXTURE_ALIASES = Object.freeze({
  populated: "several-games",
  "no-game": "no-games",
  "not-a-player": "no-games",
});

const TEAM_GAME_CHANNEL_ID = "team-thread";
const TEAM_GAME_CHANNEL_NAME = "Game 🎲 time";
const TEAM_CRAB_ID = "team-crab";
const TEAM_FISH_ID = "team-fish";

// Newest first: Friday Inis is the most recently created game.
const SEVERAL_GAMES_FIXTURE = Object.freeze([
  Object.freeze({
    channelId: "newest-thread",
    channelName: "Friday Inis",
  }),
  Object.freeze({
    channelId: "mid-table",
    channelName: "Thursday Root",
  }),
  Object.freeze({
    channelId: "oldest-channel",
    channelName: "Monday Poker",
  }),
]);

const ONE_GAME_FIXTURE = Object.freeze([
  Object.freeze({
    channelId: "solo-thread",
    channelName: "Solo Table",
  }),
]);

const TEAM_GAME_FIXTURE = Object.freeze([
  Object.freeze({
    channelId: TEAM_GAME_CHANNEL_ID,
    channelName: TEAM_GAME_CHANNEL_NAME,
  }),
]);

const MOCK_USER = Object.freeze({
  id: "mock-user-1",
  username: "qatester",
  global_name: "QA Tester",
});

const MOCK_SERVER_CUSTOM_DICE = Object.freeze([
  Object.freeze({
    name: "Weather",
    sides: Object.freeze(["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"]),
  }),
]);

function isTruthyEnvValue(value) {
  if (value == null) return false;
  return TRUTHY.has(String(value).trim().toLowerCase());
}

function isProductionEnv(env = process.env) {
  return String(env.NODE_ENV || "").trim().toLowerCase() === "production";
}

function isEmbeddedAppMockRequested(env = process.env) {
  return isTruthyEnvValue(env[ENV_NAME]);
}

function isEmbeddedAppMockEnabled(env = process.env) {
  return isEmbeddedAppMockRequested(env) && !isProductionEnv(env);
}

function allowEmbeddedAppMock(explicitMock, env = process.env) {
  if (isProductionEnv(env)) return false;
  return Boolean(explicitMock) || isEmbeddedAppMockEnabled(env);
}

function fixtureCard(id, name, extra = {}) {
  const card = {
    id,
    name,
    description: extra.description || "",
    type: extra.type || "",
    suit: extra.suit || "",
    value: extra.value || "",
    url: extra.url ?? null,
    origin: extra.origin || "Main",
    format: extra.format || "A",
  };
  if (typeof extra.imageUrl === "string" && extra.imageUrl.trim()) {
    card.imageUrl = extra.imageUrl.trim();
  }
  return card;
}

function otherPlayerHand() {
  return [fixtureCard("other-secret-1", "Other Player Secret")];
}

function populatedSeed() {
  const drawCards = Array.from({ length: 30 }, (_, i) =>
    fixtureCard(`draw-${i + 1}`, `Draw ${i + 1}`)
  );
  const eventDraw = Array.from({ length: 8 }, (_, i) =>
    fixtureCard(`event-draw-${i + 1}`, `Event ${i + 1}`)
  );
  const extraDraw = Array.from({ length: 12 }, (_, i) =>
    fixtureCard(`extra-draw-${i + 1}`, `Unused Chaos ${i + 1}`)
  );
  return {
    name: "Fixture Game",
    reverseOrder: false,
    activePlayerId: MOCK_USER.id,
    isCustomGame: false,
    tokens: [
      { id: "vp", name: "VP", isSecret: false, cap: 20 },
      { id: "clue", name: "Clue", isSecret: true, cap: 8 },
    ],
    teams: [],
    players: [
      {
        userId: MOCK_USER.id,
        name: MOCK_USER.global_name,
        order: 0,
        score: "12",
        color: "gold",
        tokens: { vp: 4, clue: 2 },
        hands: {
          main: [
            fixtureCard("hand-1", "Ace of Spades", {
              suit: "spades",
              value: "A",
              type: "Spades",
            }),
            fixtureCard("hand-2", "King of Hearts", {
              suit: "hearts",
              value: "K",
              type: "Hearts",
            }),
            fixtureCard("hand-3", "Queen of Diamonds", {
              suit: "diamonds",
              value: "Q",
              type: "Diamonds",
            }),
            fixtureCard("hand-4", "Jack of Clubs", {
              suit: "clubs",
              value: "J",
              type: "Clubs",
            }),
            fixtureCard("hand-5", "10 of Spades", {
              suit: "spades",
              value: "10",
              type: "Spades",
            }),
          ],
          draft: [],
          simultaneous: [fixtureCard("sim-1", "Simultaneous Only")],
        },
        playArea: [
          fixtureCard("play-1", "Village", {
            description: "Worth 1 action. Draw a card.",
          }),
          fixtureCard("play-2", "Market"),
        ],
      },
      {
        userId: "other-player-2",
        name: "Riley",
        order: 1,
        score: "7",
        color: "teal",
        tokens: { vp: 3, clue: 1 },
        hands: { main: otherPlayerHand() },
        playArea: [fixtureCard("other-play-1", "Other Play Area")],
      },
      {
        userId: "other-player-3",
        name: "Sam",
        order: 2,
        score: "4",
        color: "crimson",
        tokens: { vp: 1, clue: 0 },
        hands: {
          main: [
            fixtureCard("sam-1", "Sam Secret 1"),
            fixtureCard("sam-2", "Sam Secret 2"),
            fixtureCard("sam-3", "Sam Secret 3"),
            fixtureCard("sam-4", "Sam Secret 4"),
          ],
        },
        playArea: [],
      },
    ],
    gameBoard: [
      fixtureCard("board-1", "Province"),
      fixtureCard("board-2", "Duchy"),
      fixtureCard("board-3", "Estate"),
    ],
    decks: [
      {
        name: "Main",
        hiddenInfo: "visible",
        allCards: [
          fixtureCard("main-all-1", "Sanctuary", {
            type: "Action",
            description: "Place a sanctuary in a territory where you have at least one clan.",
            imageUrl: "/mock-host-setup.svg",
          }),
          fixtureCard("main-all-2", "Geis", {
            type: "Action",
            description: "Ignore the effect of an Action card just played by another player.",
          }),
          fixtureCard("main-all-3", "New Alliance", {
            type: "Action",
            description: "Place 1 clan in a territory where you are present, or replace an opponent's clan.",
          }),
          fixtureCard("main-all-4", "Conquest", {
            type: "Action",
            description: "Move any number of your clans from adjacent territories into one territory.",
          }),
          fixtureCard("main-all-5", "Druid", {
            type: "Advantage",
            description: "Look at the discarded Action cards and take one into your hand.",
            imageUrl: "/mock-host-reference.svg",
          }),
          fixtureCard("main-all-6", "Bard", {
            type: "Advantage",
            description: "Gain 1 deed token when you play this card.",
          }),
          fixtureCard("main-all-7", "Ace of Spades", {
            suit: "spades",
            value: "A",
            type: "Spades",
            description: "High trump card.",
          }),
          fixtureCard("main-all-8", "King of Hearts", {
            suit: "hearts",
            value: "K",
            type: "Hearts",
          }),
          ...Array.from({ length: 34 }, (_, i) =>
            fixtureCard(`main-all-${i + 9}`, `Main ${i + 9}`, {
              type: i % 3 === 0 ? "Epic Tale" : i % 3 === 1 ? "Action" : "Advantage",
              description:
                i % 2 === 0
                  ? `Fixture deck card #${i + 9} for scrollable review testing.`
                  : "",
            })
          ),
        ],
        piles: {
          draw: { cards: drawCards },
          discard: {
            cards: [
              fixtureCard("main-discard-1", "Discarded Copper"),
              fixtureCard("main-discard-2", "Discarded Silver"),
              fixtureCard("main-discard-3", "Discarded Village"),
              fixtureCard("main-discard-4", "Discarded Smithy"),
            ],
          },
        },
      },
      {
        name: "Events",
        hiddenInfo: "visible",
        allCards: Array.from({ length: 15 }, (_, i) =>
          fixtureCard(`event-all-${i + 1}`, `Event All ${i + 1}`)
        ),
        piles: {
          draw: { cards: eventDraw },
          discard: { cards: [fixtureCard("event-discard-1", "Discarded Event")] },
        },
      },
      {
        name: "Unused Chaos Deck",
        hiddenInfo: "visible",
        allCards: Array.from({ length: 20 }, (_, i) =>
          fixtureCard(`chaos-all-${i + 1}`, `Chaos ${i + 1}`)
        ),
        piles: { draw: { cards: extraDraw }, discard: { cards: [] } },
      },
    ],
    globalPiles: [{ name: "Market Row", cards: [{ name: "Copper" }], isSecret: false }],
    referenceSheets: [
      {
        id: "mock-ref-1",
        title: "Turn Sequence & Actions",
        imageUrl: "/mock-host-reference.svg",
      },
      {
        id: "mock-ref-2",
        title: "Table Setup Guide",
        imageUrl: "/mock-host-setup.svg",
      },
    ],
    customDice: [
      { name: "Combat", sides: ["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"] },
      { name: "Fate", sides: ["+", "0", "-"] },
    ],
    history: [
      { summary: "QA Tester drew 2 cards", action: { category: "card" } },
      { summary: "Riley played Village", action: { category: "card" } },
    ],
  };
}

const MOCK_HOST_BOARD_IMAGES = Object.freeze([
  Object.freeze({
    id: "host-image:host-msg-1:att-1",
    name: "Table setup",
    imageUrl: "/mock-host-setup.svg",
  }),
  Object.freeze({
    id: "host-image:host-msg-1:att-2",
    name: "Reference",
    imageUrl: "/mock-host-reference.svg",
  }),
]);

function hiddenDecksSeed() {
  const seed = populatedSeed();
  seed.name = "Hidden Decks";
  seed.decks[0].hiddenInfo = "deck";
  seed.decks[1].hiddenInfo = "all";
  seed.decks[1].piles.draw.cards = seed.decks[1].piles.draw.cards.slice(0, 1);
  seed.decks[1].piles.discard.cards = [];
  seed.decks[2].hiddenInfo = "deck";
  seed.decks[2].piles.draw.cards = [];
  seed.decks[2].piles.discard.cards = [
    fixtureCard("chaos-discard-1", "Discarded Chaos"),
  ];
  return seed;
}

function boardAndPhotosSeed() {
  const seed = populatedSeed();
  seed.name = "Board & Photos";
  seed.history = [
    {
      id: "create-1",
      timestamp: "2026-11-17T12:00:00.000Z",
      actor: {
        userId: MOCK_USER.id,
        username: MOCK_USER.username,
        displayName: MOCK_USER.global_name,
      },
      action: { category: "game", type: "create" },
      summary: "QA Tester created new game",
    },
    ...seed.history,
  ];
  return seed;
}

function hostImagesSeed() {
  const seed = boardAndPhotosSeed();
  seed.name = "Fixture Game";
  seed.gameBoard = [];
  return seed;
}

function hostBoardImagesForFixture(name) {
  return name === "host-images" || name === "board-and-photos"
    ? MOCK_HOST_BOARD_IMAGES.map((card) => ({ ...card }))
    : undefined;
}

function teamGameSeed() {
  const seed = populatedSeed();
  seed.name = TEAM_GAME_CHANNEL_NAME;
  seed.teams = [
    { id: TEAM_CRAB_ID, name: "🦀🦀", color: null },
    { id: TEAM_FISH_ID, name: "💪🐟", color: null },
  ];
  seed.players[0].order = 0;
  seed.players[0].teamId = TEAM_CRAB_ID;
  seed.players[1].order = 1;
  seed.players[1].teamId = TEAM_CRAB_ID;
  seed.players[2].order = 2;
  seed.players[2].teamId = TEAM_CRAB_ID;
  seed.players.push(
    {
      userId: "other-player-4",
      name: "Alex",
      order: 3,
      score: "9",
      color: "navy",
      teamId: TEAM_FISH_ID,
      tokens: { vp: 2, clue: 1 },
      hands: { main: [fixtureCard("alex-1", "Alex Secret")] },
      playArea: [],
    },
    {
      userId: "other-player-5",
      name: "Jordan",
      order: 4,
      score: "6",
      color: "olive",
      teamId: TEAM_FISH_ID,
      tokens: { vp: 1, clue: 0 },
      hands: {
        main: [
          fixtureCard("jordan-1", "Jordan Secret 1"),
          fixtureCard("jordan-2", "Jordan Secret 2"),
        ],
      },
      playArea: [fixtureCard("jordan-play-1", "Jordan Play Area")],
    },
    {
      userId: "other-player-6",
      name: "Casey",
      order: 5,
      score: "3",
      color: "purple",
      teamId: TEAM_FISH_ID,
      tokens: { vp: 0, clue: 1 },
      hands: { main: [] },
      playArea: [],
    }
  );
  seed.history = [
    { summary: "QA Tester drew 2 cards", action: { category: "card" } },
    { summary: "Riley played Village", action: { category: "card" } },
    { summary: "Alex scored 2 VP", action: { category: "token" } },
  ];
  return seed;
}

function dicePoolSeed() {
  const seed = populatedSeed();
  seed.name = "Clever Dice Table";
  seed.dicePools = [
    {
      id: "pool-clever",
      name: "That's Pretty Clever",
      rollCount: 2,
      zones: ["active", "kept", "platter"],
      dice: [
        { id: "1", label: "White", color: "white", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 5, zone: "active" },
        { id: "2", label: "Yellow", color: "yellow", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 4, zone: "kept" },
        { id: "3", label: "Blue", color: "blue", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 6, zone: "active" },
        { id: "4", label: "Green", color: "green", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 2, zone: "platter" },
        { id: "5", label: "Orange", color: "orange", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 3, zone: "active" },
        { id: "6", label: "Purple", color: "purple", kind: "standard", sides: 6, customDieName: null, customSides: null, value: 1, zone: "platter" },
      ],
    },
    {
      id: "pool-weather",
      name: "Weather Dice",
      rollCount: 1,
      zones: ["active", "kept"],
      dice: [
        { id: "1", label: "Weather 1", color: "teal", kind: "custom", sides: 6, customDieName: "Weather", customSides: ["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"], value: "☀️", zone: "active" },
        { id: "2", label: "Weather 2", color: "teal", kind: "custom", sides: 6, customDieName: "Weather", customSides: ["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"], value: "⛈️", zone: "kept" },
      ],
    },
  ];
  return seed;
}

function draftSeed() {
  const seed = populatedSeed();
  seed.name = "Draft Table";
  seed.players[0].hands.main = seed.players[0].hands.main.slice(0, 2);
  seed.players[0].hands.draft = [
    fixtureCard("draft-1", "Sanctuary", {
      suit: "spades",
      value: "A",
      description: "Place a sanctuary in a territory you control.",
    }),
    fixtureCard("draft-2", "Festival", {
      suit: "hearts",
      value: "K",
      description: "Place a festival token in a territory with a sanctuary.",
    }),
    fixtureCard("draft-3", "Conquest", {
      suit: "diamonds",
      value: "Q",
      description: "Move any number of clans into one adjacent territory.",
    }),
  ];
  seed.players[1].hands.draft = [
    fixtureCard("riley-draft-1", "Riley Draft Secret 1"),
    fixtureCard("riley-draft-2", "Riley Draft Secret 2"),
  ];
  seed.players[2].hands.draft = [
    fixtureCard("sam-draft-1", "Sam Draft Secret 1"),
    fixtureCard("sam-draft-2", "Sam Draft Secret 2"),
    fixtureCard("sam-draft-3", "Sam Draft Secret 3"),
  ];
  seed.draft = {
    lastDirection: "asc",
    picksThisRound: { "other-player-2": 1 },
  };
  return seed;
}

function mockGuildData() {
  return {
    customDice: MOCK_SERVER_CUSTOM_DICE.map((die) => ({
      name: die.name,
      sides: [...die.sides],
    })),
  };
}

function snapshotFromSeed(seed, { channelId, guildId, hostBoardImages, guildData } = {}) {
  return snapshotFromGameData(seed, {
    channelId,
    guildId,
    userId: MOCK_USER.id,
    hostBoardImages,
    guildData: guildData ?? mockGuildData(),
  });
}

function sanitizeFixtureName(value) {
  const name = String(value || "").trim().toLowerCase();
  if (!name) return "populated";
  if (MOCK_FIXTURE_NAMES.includes(name)) return name;
  if (name === "several-games" || name === "one-game") return "populated";
  if (name === "no-games") return "no-game";
  return null;
}

function sanitizeGamesFixtureName(value) {
  const name = String(value || "").trim().toLowerCase();
  if (!name) return "several-games";
  if (GAME_LIST_FIXTURE_NAMES.includes(name)) return name;
  return GAME_LIST_FIXTURE_ALIASES[name] || null;
}

function getMockGames({ fixture } = {}) {
  const name = sanitizeGamesFixtureName(fixture);
  if (!name) {
    return { status: 400, body: { error: "unknown_fixture" } };
  }
  if (name === "no-games") {
    return { status: 200, body: { games: [] } };
  }
  if (name === "one-game") {
    return {
      status: 200,
      body: { games: ONE_GAME_FIXTURE.map((game) => ({ ...game })) },
    };
  }
  if (name === "team-game") {
    return {
      status: 200,
      body: { games: TEAM_GAME_FIXTURE.map((game) => ({ ...game })) },
    };
  }
  return {
    status: 200,
    body: { games: SEVERAL_GAMES_FIXTURE.map((game) => ({ ...game })) },
  };
}

function getMockSnapshot({ fixture, channelId, guildId } = {}) {
  return createMockGameSession().getSnapshot({ fixture, channelId, guildId });
}

function mockActor() {
  return {
    id: MOCK_USER.id,
    username: MOCK_USER.username,
    displayName: MOCK_USER.global_name || MOCK_USER.username,
  };
}

function createMockGameSession() {
  const games = new Map();
  const suggestions = [];
  const chatMessages = [];
  const idempotency = createActionIdempotencyCache();

  function stateKey(name, channelId, guildId) {
    return `${name}:${channelId}:${guildId}`;
  }

  function loadSeed(name) {
    if (name === "team-game") return teamGameSeed();
    if (name === "host-images") return hostImagesSeed();
    if (name === "board-and-photos") return boardAndPhotosSeed();
    if (name === "hidden-decks") return hiddenDecksSeed();
    if (name === "dice-pool") return dicePoolSeed();
    if (name === "draft") return draftSeed();
    return populatedSeed();
  }

  function getGame(name, channelId, guildId) {
    const key = stateKey(name, channelId, guildId);
    if (!games.has(key)) {
      games.set(key, loadSeed(name));
    }
    return games.get(key);
  }

  function getSnapshot({ fixture, channelId, guildId } = {}) {
    const name = sanitizeFixtureName(fixture);
    if (!name) {
      return { status: 400, body: { error: "unknown_fixture" } };
    }
    if (name === "no-game") {
      return { status: 404, body: { error: "no_game" } };
    }
    if (name === "not-a-player") {
      return { status: 403, body: { error: "not_a_player" } };
    }
    const cid = channelId || DEFAULT_MOCK_CHANNEL_ID;
    const gid = guildId || DEFAULT_MOCK_GUILD_ID;
    const seed = getGame(name, cid, gid);
    const hostBoardImages = hostBoardImagesForFixture(name);
    const guildData = mockGuildData();
    const version = snapshotVersion(seed, {
      channelId: cid,
      guildId: gid,
      userId: MOCK_USER.id,
      hostBoardImages,
      guildData,
    });
    return {
      status: 200,
      version,
      body: {
        ...snapshotFromSeed(seed, {
          channelId: cid,
          guildId: gid,
          hostBoardImages,
          guildData,
        }),
        version,
      },
    };
  }

  function getVersion({ fixture, channelId, guildId } = {}) {
    const snapshot = getSnapshot({ fixture, channelId, guildId });
    if (snapshot.status !== 200) return snapshot;
    return {
      status: 200,
      version: snapshot.version,
      body: { version: snapshot.version },
    };
  }

  function getDeckReview({ fixture, channelId, guildId, deckName } = {}) {
    const name = sanitizeFixtureName(fixture);
    if (!name) {
      return { status: 400, body: { error: "unknown_fixture" } };
    }
    if (name === "no-game") {
      return { status: 404, body: { error: "no_game" } };
    }
    if (name === "not-a-player") {
      return { status: 403, body: { error: "not_a_player" } };
    }
    const cid = channelId || DEFAULT_MOCK_CHANNEL_ID;
    const gid = guildId || DEFAULT_MOCK_GUILD_ID;
    const seed = getGame(name, cid, gid);
    return deckReviewFromGameData(seed, deckName);
  }

  function applyAction({
    fixture,
    channelId,
    guildId,
    action,
    deckName,
    count,
    cardId,
    direction,
    destination,
    targetUserId,
    orderedUserIds,
    winnerUserId,
    source,
    scores,
    sides,
    expression,
    customDie,
    poolId,
    dieId,
    zone,
    requestId,
  } = {}) {
    const name = sanitizeFixtureName(fixture);
    if (!name) {
      return { status: 400, body: { error: "unknown_fixture" } };
    }
    if (name === "no-game") {
      return {
        status: 404,
        body: { error: "no_game", message: visualActionErrorMessage("no_game") },
      };
    }
    if (name === "not-a-player") {
      return {
        status: 403,
        body: {
          error: "not_a_player",
          message: visualActionErrorMessage("not_a_player"),
        },
      };
    }
    const cid = channelId || DEFAULT_MOCK_CHANNEL_ID;
    const gid = guildId || DEFAULT_MOCK_GUILD_ID;
    const run = () => {
      const gameData = getGame(name, cid, gid);
      if (action === "roll") {
        if (!gameData) {
          return {
            status: 404,
            body: {
              error: "no_game",
              message: visualActionErrorMessage("no_game"),
            },
          };
        }
        if (!userIsPlayer(gameData, MOCK_USER.id)) {
          return {
            status: 403,
            body: {
              error: "not_a_player",
              message: visualActionErrorMessage("not_a_player"),
            },
          };
        }
        if (customDie !== undefined && customDie !== null) {
          const validCustomDie = parseCustomDieName(customDie);
          if (!validCustomDie) {
            return {
              status: 400,
              body: {
                error: "invalid_custom_die",
                message: visualActionErrorMessage("invalid_custom_die"),
              },
            };
          }
          const foundDie = findCustomDie(validCustomDie, gameData, mockGuildData());
          if (!foundDie) {
            return {
              status: 404,
              body: {
                error: "unknown_custom_die",
                message: visualActionErrorMessage("unknown_custom_die"),
              },
            };
          }
          const rolledCustom = rollCustomDie(foundDie, { count: 1 });
          return {
            status: 200,
            body: {
              ok: true,
              roll: {
                ...rolledCustom,
                rollerName: mockActor().displayName,
              },
              channelPosted: true,
            },
          };
        }
        const rolled = executeVisualRoll({ sides, expression });
        if (!rolled.ok) {
          return {
            status: 400,
            body: {
              error: rolled.error,
              message: visualActionErrorMessage(rolled.error),
            },
          };
        }
        return {
          status: 200,
          body: {
            ok: true,
            roll: {
              ...rolled.roll,
              rollerName: mockActor().displayName,
            },
            channelPosted: true,
          },
        };
      }
      const guildData = mockGuildData();
      const applied =
        DICEPOOL_ACTIONS.has(action)
          ? applyVisualDicePoolAction(gameData, {
              action,
              poolId,
              dieId,
              zone,
              guildData,
              actor: mockActor(),
            })
          : TURN_ACTIONS.has(action)
          ? applyVisualTurnAction(gameData, {
              action,
              targetUserId,
              orderedUserIds,
              actor: mockActor(),
              userId: MOCK_USER.id,
            })
          : action === "scores"
          ? applyVisualScoreAction(gameData, {
              scores,
              actor: mockActor(),
            })
          : applyVisualCardAction(gameData, {
              action,
              deckName,
              count,
              cardId,
              direction,
              destination,
              targetUserId,
              winnerUserId,
              source,
              actor: mockActor(),
              userId: MOCK_USER.id,
            });
      if (!applied.ok) {
        return {
          status: applied.status,
          body: {
            error: applied.error,
            message: applied.content || visualActionErrorMessage(applied.error),
          },
        };
      }
      const hostBoardImages = hostBoardImagesForFixture(name);
      const version = snapshotVersion(gameData, {
        channelId: cid,
        guildId: gid,
        userId: MOCK_USER.id,
        hostBoardImages,
        guildData,
      });
      return {
        status: 200,
        version,
        body: {
          ...snapshotFromSeed(gameData, {
            channelId: cid,
            guildId: gid,
            hostBoardImages,
            guildData,
          }),
          version,
          message: applied.content,
          ...(applied.rolledDice ? { rolledDice: applied.rolledDice } : {}),
          channelPosted: true,
        },
      };
    };
    return idempotency.run(requestId, MOCK_USER.id, gid, cid, run, {
      action,
      detail:
        DICEPOOL_ACTIONS.has(action)
          ? `${action}:${String(poolId || "")}:${String(dieId || "")}:${String(zone || "")}`
          : TURN_ACTIONS.has(action)
          ? action === "set_order"
            ? `set_order:${Array.isArray(orderedUserIds) ? orderedUserIds.join(",") : ""}`
            : `${action}:${targetUserId ?? "clear"}`
          : action === "roll"
          ? customDie !== undefined && customDie !== null
            ? `custom:${(parseCustomDieName(customDie) ?? String(customDie).trim()).toLowerCase()}`
            : expression !== undefined && expression !== null
              ? `expr:${parseRollExpression(expression) ?? String(expression).trim()}`
              : `d${sides}`
          : DRAFT_ACTIONS.has(action)
          ? action === "draft_deal"
            ? `${action}:${deckName}:${count}`
            : action === "draft_pass"
              ? `${action}:${String(direction || "")}`
              : `${action}:${String(cardId || "")}`
          : action === "scores"
            ? scoresIdempotencyKey(scores)
            : action === "collect_trick" || action === "undo_trick"
              ? `${action}:${String(winnerUserId || "")}:${String(source || "")}`
              : cardId
                ? String(cardId)
                : `${deckName}:${count}`,
    });
  }

  function addSuggestion(text) {
    const now = new Date();
    const actor = mockActor();
    const entry = Object.assign({}, cloneDeep(defaultSuggestionObject), {
      id: nanoid(),
      user: actor.displayName,
      userId: actor.id,
      suggestion: text,
      createdAt: now,
      updatedAt: now,
    });
    suggestions.push(entry);
    return entry;
  }

  function getSuggestions() {
    return suggestions.map((entry) => ({ ...entry }));
  }

  function addChatMessage({ fixture, channelId, guildId, text } = {}) {
    const name = sanitizeFixtureName(fixture);
    if (!name) {
      return { status: 400, body: { error: "unknown_fixture" } };
    }
    if (name === "no-game") {
      return {
        status: 404,
        body: { error: "no_game", message: visualActionErrorMessage("no_game") },
      };
    }
    if (name === "not-a-player") {
      return {
        status: 403,
        body: {
          error: "not_a_player",
          message: visualActionErrorMessage("not_a_player"),
        },
      };
    }
    const actor = mockActor();
    const entry = {
      id: nanoid(),
      channelId: channelId || DEFAULT_MOCK_CHANNEL_ID,
      guildId: guildId || DEFAULT_MOCK_GUILD_ID,
      user: actor.displayName,
      userId: actor.id,
      message: text,
      createdAt: new Date(),
    };
    chatMessages.push(entry);
    return {
      status: 200,
      body: { ok: true, delivery: "mock" },
    };
  }

  function getChatMessages() {
    return chatMessages.map((entry) => ({ ...entry }));
  }

  return {
    getSnapshot,
    getVersion,
    getDeckReview,
    applyAction,
    addSuggestion,
    getSuggestions,
    addChatMessage,
    getChatMessages,
  };
}

function mockUserTokenBody({ originChannelName } = {}) {
  const body = {
    access_token: MOCK_ACCESS_TOKEN,
    display_name: MOCK_USER.global_name,
  };
  const origin = typeof originChannelName === "string" ? originChannelName.trim() : "";
  if (origin) {
    body.origin_channel_name = origin;
  }
  return body;
}

function handleMockTokenExchange({ originChannelName } = {}) {
  return {
    status: 200,
    body: mockUserTokenBody({
      originChannelName:
        originChannelName == null ? DEFAULT_MOCK_CHANNEL_NAME : originChannelName,
    }),
  };
}

function resolveMockRuntimeConfig(env = process.env) {
  const channelNameRaw = env.EMBEDDED_APP_MOCK_CHANNEL_NAME;
  return {
    enabled: isEmbeddedAppMockEnabled(env),
    requested: isEmbeddedAppMockRequested(env),
    channelId: String(env.EMBEDDED_APP_MOCK_CHANNEL_ID || DEFAULT_MOCK_CHANNEL_ID).trim(),
    guildId: String(env.EMBEDDED_APP_MOCK_GUILD_ID || DEFAULT_MOCK_GUILD_ID).trim(),
    channelName:
      channelNameRaw == null
        ? DEFAULT_MOCK_CHANNEL_NAME
        : String(channelNameRaw).trim(),
  };
}

module.exports = {
  DEFAULT_MOCK_CHANNEL_ID,
  DEFAULT_MOCK_CHANNEL_NAME,
  DEFAULT_MOCK_CLIENT_ID,
  DEFAULT_MOCK_GUILD_ID,
  ENV_NAME,
  GAME_LIST_FIXTURE_ALIASES,
  GAME_LIST_FIXTURE_NAMES,
  MOCK_ACCESS_TOKEN,
  MOCK_FIXTURE_NAMES,
  MOCK_HOST_BOARD_IMAGES,
  MOCK_OAUTH_CODE,
  MOCK_USER,
  ONE_GAME_FIXTURE,
  SEVERAL_GAMES_FIXTURE,
  TEAM_CRAB_ID,
  TEAM_FISH_ID,
  TEAM_GAME_CHANNEL_ID,
  TEAM_GAME_CHANNEL_NAME,
  TEAM_GAME_FIXTURE,
  allowEmbeddedAppMock,
  createMockGameSession,
  draftSeed,
  getMockGames,
  getMockSnapshot,
  handleMockTokenExchange,
  hiddenDecksSeed,
  boardAndPhotosSeed,
  hostImagesSeed,
  isEmbeddedAppMockEnabled,
  isEmbeddedAppMockRequested,
  isProductionEnv,
  mockUserTokenBody,
  otherPlayerHand,
  populatedSeed,
  resolveMockRuntimeConfig,
  teamGameSeed,
  sanitizeFixtureName,
  sanitizeGamesFixtureName,
  snapshotFromSeed,
};
