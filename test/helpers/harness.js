const fs = require("fs");
const os = require("os");
const path = require("path");
const {
  ComponentType,
  ContainerBuilder,
  MessageFlags,
  PermissionsBitField,
  TextDisplayBuilder,
} = require("discord.js");
const GameDB = require("../../db/anygame.js");
const GameStore = require("../../db/gameStore.js");
const Formatter = require("../../modules/GameFormatter");
const { embedPlainText } = require("../../modules/DiscordEmbeds");
const GameStatusHelper = require("../../modules/GameStatusHelper");
const BoardGameGeek = require("../../modules/BoardGameGeek");

const DEFAULT_GUILD_ID = "guild-1";
const DEFAULT_CHANNEL_ID = "channel-1";

const formatterOriginals = {
  createGameStatusReply: Formatter.createGameStatusReply,
  createGameStatusReplyV2: Formatter.createGameStatusReplyV2,
  playerSecretHandAndImages: Formatter.playerSecretHandAndImages,
  playerSecretTokens: Formatter.playerSecretTokens,
  genericCardZoneDisplay: Formatter.genericCardZoneDisplay,
  multiCard: Formatter.multiCard,
  GameStatusV2: Formatter.GameStatusV2,
};

function createUser({ id = "user-1", username = "Alice" } = {}) {
  return {
    id,
    username,
    toString() {
      return `<@${id}>`;
    },
    displayAvatarURL({ extension = "png", size = 512 } = {}) {
      return `https://cdn.discordapp.com/avatars/${id}/avatar.${extension}?size=${size}`;
    },
  };
}

function createMember({
  id = "user-1",
  username = "Alice",
  displayName = username,
} = {}) {
  const user = createUser({ id, username });
  return {
    id,
    displayName,
    user,
    displayAvatarURL(opts) {
      return user.displayAvatarURL(opts);
    },
  };
}

function createPlayer(overrides = {}) {
  return Object.assign(
    {},
    structuredClone(GameDB.defaultPlayer),
    {
      guildId: DEFAULT_GUILD_ID,
      userId: "user-1",
      order: 0,
      name: "Alice",
    },
    overrides
  );
}

function createCard(overrides = {}) {
  return {
    id: overrides.id || "card-1",
    name: overrides.name || "Ace",
    description: overrides.description || "",
    type: overrides.type || "",
    suit: overrides.suit || "",
    value: overrides.value || "",
    url: overrides.url ?? null,
    origin: overrides.origin || "Main",
    format: overrides.format || "A",
  };
}

function createDeck({
  name = "Main",
  draw = [],
  discard = [],
  shuffleStyle = "standard",
} = {}) {
  const deck = Object.assign({}, structuredClone(GameDB.defaultDeck), { name });
  deck.piles.draw.cards = draw;
  deck.piles.discard.cards = discard;
  deck.shuffleStyle = shuffleStyle;
  deck.allCards = [...draw, ...discard];
  return deck;
}

function createActiveGame(overrides = {}) {
  const { players: overridePlayers, ...rest } = overrides;
  const players = overridePlayers || [
    createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
    createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
  ];
  return Object.assign({}, structuredClone(GameDB.defaultGameData), {
    isdeleted: false,
    name: "test-channel",
    ...rest,
    players,
  });
}

function componentToPlainObject(component) {
  if (!component || typeof component !== "object") return null;
  if (typeof component.toJSON === "function") {
    try {
      return component.toJSON();
    } catch {
      // Fall back to builder internals if an incomplete builder throws in toJSON().
    }
  }
  if (component.data && typeof component.data === "object") {
    return {
      ...component.data,
      components: component.components ?? component.data.components,
    };
  }
  return component;
}

function componentPlainText(component) {
  const data = componentToPlainObject(component);
  if (!data) return [];

  if (data.type === ComponentType.TextDisplay) {
    return typeof data.content === "string" && data.content.length > 0 ? [data.content] : [];
  }

  if (data.type === ComponentType.Container || data.type === ComponentType.Section) {
    const children = Array.isArray(data.components) ? data.components : [];
    return children.flatMap(componentPlainText);
  }

  if (data.type === ComponentType.Collapsible) {
    const items = Array.isArray(data.items) ? data.items : [];
    return items.flatMap((item) => {
      const parts = [];
      if (typeof item?.label === "string" && item.label.length > 0) {
        parts.push(item.label);
      }
      if (typeof item?.description === "string" && item.description.length > 0) {
        parts.push(item.description);
      }
      if (Array.isArray(item?.components)) {
        parts.push(...item.components.flatMap(componentPlainText));
      }
      return parts;
    });
  }

  return [];
}

function replyContent(payload) {
  if (payload == null) return undefined;
  if (typeof payload === "string") return payload;
  if (payload.content) return payload.content;
  if (Array.isArray(payload.embeds) && payload.embeds.length) {
    const text = payload.embeds.map(embedPlainText).filter(Boolean).join("\n");
    if (text) return text;
  }
  if (Array.isArray(payload.components) && payload.components.length) {
    const text = payload.components.flatMap(componentPlainText).filter(Boolean).join("\n");
    if (text) return text;
  }
  return payload.content;
}

function collectedReplyText(harness) {
  return [
    ...harness.calls.reply.map(replyContent),
    ...harness.calls.editReply.map(replyContent),
    ...harness.calls.followUp.map(replyContent),
  ]
    .filter(Boolean)
    .join("\n");
}

function stubGameFormatter() {
  Formatter.createGameStatusReply = async (_gameData, _guild, _clientUserId, options = {}) => ({
    content: options.content ?? "📊",
    embeds: [{ title: "Game Status" }],
    files: [],
  });
  Formatter.createGameStatusReplyV2 = async (_gameData, _guild, _clientUserId, options = {}) => {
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
      files: [],
      flags: MessageFlags.IsComponentsV2,
    };
  };
  Formatter.playerSecretHandAndImages = async () => ({ embeds: [], attachments: [] });
  Formatter.playerSecretTokens = async () => null;
  Formatter.genericCardZoneDisplay = async () => null;
  Formatter.multiCard = async (cards, title) => {
    if (!Array.isArray(cards) || cards.length === 0) return [[], []];
    return [[{ title: title || "Cards" }], []];
  };
  Formatter.GameStatusV2 = async () => ({ attachment: null, embed: { title: "Game Status" } });
}

function restoreGameFormatter() {
  Object.assign(Formatter, formatterOriginals);
}

async function withBggStub({ CreateAndLoad, Search } = {}, run) {
  const originalCreate = BoardGameGeek.CreateAndLoad;
  const originalSearch = BoardGameGeek.Search;
  if (CreateAndLoad) BoardGameGeek.CreateAndLoad = CreateAndLoad;
  if (Search) BoardGameGeek.Search = Search;
  try {
    return await run();
  } finally {
    BoardGameGeek.CreateAndLoad = originalCreate;
    BoardGameGeek.Search = originalSearch;
  }
}

function createMessage({
  id = "chat-1",
  content = "",
  componentInteraction = null,
} = {}) {
  const collectorHandlers = {};
  return {
    id,
    content,
    pinned: false,
    awaitMessageComponent: async ({ filter, time } = {}) => {
      if (time === 0 || !componentInteraction) {
        const error = new Error("Collector timed out");
        error.code = "InteractionCollectorError";
        throw error;
      }
      if (filter && !filter(componentInteraction)) {
        throw new Error("Collector filter rejected the queued component");
      }
      return componentInteraction;
    },
    createMessageComponentCollector: () => ({
      on(event, fn) {
        collectorHandlers[event] = fn;
        return this;
      },
      emit(event, ...args) {
        return collectorHandlers[event]?.(...args);
      },
      stop() {
        collectorHandlers.end?.();
      },
    }),
  };
}

function missingOptionError(kind) {
  const error = new Error(`${kind} is required`);
  error.code = "CommandInteractionOptionNotFound";
  return error;
}

/**
 * Duck-typed Discord interaction + client for command.execute() tests.
 * Does not require DiscordBot.js (that file logs in).
 */
function createHarness({
  gameData = null,
  collectionData = {},
  options: optionValues = {},
  user = createUser(),
  member = null,
  memberPermissions = null,
  members = [],
  guildId = DEFAULT_GUILD_ID,
  channelId = DEFAULT_CHANNEL_ID,
  channelName = "test-channel",
  deferred = false,
  replied = false,
  manageMessages = true,
  pinMessages = manageMessages,
  useGameStore = false,
  componentInteraction = null,
  modalFields = {},
  modalUploadedFiles = {},
  isAutocomplete = false,
  isModalSubmit = false,
  modalCustomId = "",
  stubFormatter = true,
  pinThrows = null,
  fetchImpl = null,
  // Extra members for the fake client (for example getGuildData/setGuildData,
  // userPreferences, reminders) for commands that need more than game data.
  clientExtras = {},
} = {}) {
  if (stubFormatter) {
    stubGameFormatter();
  }

  const previousDataDir = process.env.GAMEBOT_DATA_DIR;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "gamebot-test-"));
  process.env.GAMEBOT_DATA_DIR = dataDir;

  const resolvedMember = member || createMember({
    id: user.id,
    username: user.username,
    displayName: user.username,
  });

  const memberById = new Map();
  memberById.set(user.id, resolvedMember);
  for (const extra of members) {
    memberById.set(extra.id, extra);
  }
  if (gameData?.players) {
    for (const player of gameData.players) {
      if (!memberById.has(player.userId)) {
        memberById.set(
          player.userId,
          createMember({
            id: player.userId,
            username: player.name || player.userId,
            displayName: player.name || player.userId,
          })
        );
      }
    }
  }

  const membersCache = {
    get: (id) => memberById.get(id) || null,
  };

  const pinCalls = [];
  const unpinCalls = [];
  const sendCalls = [];
  const fetchCalls = [];
  const editCalls = [];
  const persistCalls = [];
  const getCalls = [];
  const chatReplyCalls = [];
  const componentUpdateCalls = [];

  const queuedComponent = componentInteraction
    ? Object.assign(
        {
          update: async (payload) => {
            componentUpdateCalls.push(payload);
          },
          deferUpdate: async () => {
            componentUpdateCalls.push({ deferred: true });
          },
        },
        componentInteraction
      )
    : null;

  const pinMessage = {
    id: "pin-1",
    pinned: false,
    content: "",
    pin: async () => {
      pinCalls.push("pin");
      if (pinThrows) {
        throw pinThrows;
      }
      pinMessage.pinned = true;
    },
    unpin: async () => {
      unpinCalls.push("unpin");
      pinMessage.pinned = false;
    },
    edit: async (payload) => {
      editCalls.push(payload);
      if (typeof payload.content === "string") {
        pinMessage.content = payload.content;
      }
      return pinMessage;
    },
  };

  const guild = {
    id: guildId,
    members: {
      cache: membersCache,
      fetch: async (id) => {
        const found = memberById.get(id);
        if (!found) {
          const error = new Error("Unknown Member");
          error.code = 10007;
          throw error;
        }
        return found;
      },
    },
  };

  const channel = {
    id: channelId,
    name: channelName,
    guild,
    permissionsFor: () => ({
      has: (flag) =>
        (pinMessages && flag === PermissionsBitField.Flags.PinMessages) ||
        (manageMessages && flag === PermissionsBitField.Flags.ManageMessages),
    }),
    messages: {
      fetch: async (idOrOptions) => {
        const id =
          typeof idOrOptions === "object" && idOrOptions
            ? idOrOptions.message || idOrOptions.id
            : idOrOptions;
        fetchCalls.push(id);
        if (fetchImpl) {
          return fetchImpl(id, pinMessage);
        }
        if (id === pinMessage.id) {
          return pinMessage;
        }
        return {
          id,
          content: "old chat status",
          edit: async (payload) => {
            editCalls.push({ id, ...payload });
          },
        };
      },
    },
    send: async (payload) => {
      sendCalls.push(payload);
      const isLegacyPin =
        typeof payload.content === "string" &&
        payload.content.startsWith("📌 Live game status");
      const isV2Pin =
        payload.flags === MessageFlags.IsComponentsV2 &&
        String(replyContent(payload) || "").includes("Live Status");
      if (isLegacyPin || isV2Pin) {
        if (isV2Pin) {
          pinMessage.flags = { has: (flag) => flag === MessageFlags.IsComponentsV2 };
          pinMessage.components = payload.components || [];
        }
        return pinMessage;
      }
      return { id: "chat-1" };
    },
  };

  const calls = {
    deferReply: [],
    reply: [],
    editReply: [],
    followUp: [],
    showModal: [],
    respond: [],
    componentUpdate: componentUpdateCalls,
  };

  const memory = new Map();
  const memoryKey = (serverId, collection, channelKey) =>
    `${serverId}:${collection}:${channelKey}`;

  let store = null;
  if (useGameStore) {
    store = new GameStore();
  }

  let gameSeeded = Boolean(gameData);
  const storedGame = gameData ? structuredClone(gameData) : {};

  function isDefaultGame(serverId, collection, channelKey) {
    return (
      collection === "game" &&
      String(serverId) === String(guildId) &&
      String(channelKey) === String(channelId)
    );
  }

  function replaceStoredGame(data) {
    for (const key of Object.keys(storedGame)) {
      delete storedGame[key];
    }
    Object.assign(storedGame, structuredClone(data));
    gameSeeded = true;
  }

  const client = {
    user: { id: "bot-1" },
    config: { BGGToken: "test-token", botOwnerId: "owner-1" },
    logger: { log: () => {}, error: () => {}, warn: () => {} },
    googleClient: {
      getRandomGoogleImg: async () => ({ link: "https://example.test/img.png" }),
    },
    users: {
      fetch: async (id) => ({
        id,
        send: async () => {},
      }),
    },
    async getGameDataV2(serverId, collection, channelKey) {
      getCalls.push([serverId, collection, channelKey]);
      if (store) {
        return store.getSpecificGameData(serverId, collection, channelKey);
      }
      if (isDefaultGame(serverId, collection, channelKey)) {
        return gameSeeded ? structuredClone(storedGame) : null;
      }
      return memory.get(memoryKey(serverId, collection, channelKey)) ?? null;
    },
    async setGameDataV2(serverId, collection, channelKey, data, options = {}) {
      persistCalls.push([serverId, collection, channelKey, data]);
      if (store) {
        store.upsertGameData(serverId, collection, channelKey, data);
      } else if (isDefaultGame(serverId, collection, channelKey)) {
        replaceStoredGame(data);
      } else {
        memory.set(memoryKey(serverId, collection, channelKey), structuredClone(data));
      }

      if (collection === "game") {
        await GameStatusHelper.refreshPinnedStatusAfterGameSave(
          client,
          {
            guildId: serverId,
            channelId: channelKey,
            channel,
            interaction: { guildId: serverId, channelId: channelKey },
          },
          data,
          options
        );
      }
    },
  };
  Object.assign(client, clientExtras);

  function seedCollection(collection, data, { serverId = guildId, channel: seedChannel = channelId } = {}) {
    if (store) {
      store.upsertGameData(serverId, collection, seedChannel, data);
      return;
    }
    if (isDefaultGame(serverId, collection, seedChannel)) {
      replaceStoredGame(data);
      return;
    }
    memory.set(memoryKey(serverId, collection, seedChannel), structuredClone(data));
  }

  if (gameData) {
    seedCollection("game", gameData);
  }
  for (const [collection, data] of Object.entries(collectionData)) {
    seedCollection(collection, data);
  }

  const optionBag = {
    subcommand: optionValues.subcommand ?? null,
    subcommandGroup: optionValues.subcommandGroup ?? null,
    strings: optionValues.strings || {},
    integers: optionValues.integers || {},
    booleans: optionValues.booleans || {},
    users: optionValues.users || {},
    channels: optionValues.channels || {},
    focused: Object.prototype.hasOwnProperty.call(optionValues, "focused")
      ? optionValues.focused
      : undefined,
    focusedName: optionValues.focusedName,
  };

  function makeMessageForPayload(payload) {
    return createMessage({
      id: "chat-1",
      content: replyContent(payload) || "",
      componentInteraction: queuedComponent,
    });
  }

  function makeReplyResult(payload) {
    const withResponse = Boolean(payload && typeof payload === "object" && payload.withResponse);
    if (withResponse) {
      return {
        resource: {
          message: makeMessageForPayload(payload),
        },
      };
    }
    return { id: "chat-1" };
  }

  const interaction = {
    guildId,
    channelId,
    guild,
    channel,
    user,
    member: resolvedMember,
    ...(memberPermissions ? { memberPermissions } : {}),
    client,
    deferred,
    replied,
    customId: modalCustomId,
    isAutocomplete: () => isAutocomplete,
    isModalSubmit: () => isModalSubmit,
    options: {
      getSubcommand: (required = true) => {
        if (optionBag.subcommand == null && required) {
          throw missingOptionError("Subcommand");
        }
        return optionBag.subcommand;
      },
      getSubcommandGroup: (required = true) => {
        if (optionBag.subcommandGroup == null && required) {
          throw missingOptionError("Subcommand group");
        }
        return optionBag.subcommandGroup;
      },
      getString: (name) =>
        Object.prototype.hasOwnProperty.call(optionBag.strings, name)
          ? optionBag.strings[name]
          : null,
      getInteger: (name) =>
        Object.prototype.hasOwnProperty.call(optionBag.integers, name)
          ? optionBag.integers[name]
          : null,
      getBoolean: (name) =>
        Object.prototype.hasOwnProperty.call(optionBag.booleans, name)
          ? optionBag.booleans[name]
          : null,
      getUser: (name) => optionBag.users[name] || null,
      getChannel: (name) =>
        Object.prototype.hasOwnProperty.call(optionBag.channels, name)
          ? optionBag.channels[name]
          : null,
      getFocused: (whole = false) => {
        if (optionBag.focused === undefined && optionBag.focusedName === undefined) {
          throw missingOptionError("Focused option");
        }
        if (whole) {
          return {
            name: optionBag.focusedName || "query",
            value: optionBag.focused ?? "",
          };
        }
        return optionBag.focused ?? "";
      },
    },
    fields: {
      getTextInputValue: (name) => {
        if (!Object.prototype.hasOwnProperty.call(modalFields, name)) {
          const error = new Error(`Custom id ${name} not found.`);
          error.code = "ModalSubmitInteractionFieldNotFound";
          throw error;
        }
        return modalFields[name];
      },
      getUploadedFiles: (name, required = false) => {
        if (!Object.prototype.hasOwnProperty.call(modalUploadedFiles, name)) {
          if (required) {
            const error = new Error(`Custom id ${name} not found.`);
            error.code = "ModalSubmitInteractionFieldNotFound";
            throw error;
          }
          return null;
        }
        return modalUploadedFiles[name];
      },
    },
    deferReply: async (payload) => {
      calls.deferReply.push(payload ?? {});
      interaction.deferred = true;
    },
    fetchReply: async () => {
      const payload = calls.editReply.at(-1) ?? calls.reply.at(-1) ?? {};
      return createMessage({
        id: "reply-1",
        content: replyContent(payload) || "",
        componentInteraction: queuedComponent,
      });
    },
    reply: async (payload) => {
      calls.reply.push(payload);
      chatReplyCalls.push(payload);
      interaction.replied = true;
      return makeReplyResult(payload);
    },
    editReply: async (payload) => {
      calls.editReply.push(payload);
      chatReplyCalls.push(payload);
      interaction.replied = true;
      return makeMessageForPayload(payload);
    },
    followUp: async (payload) => {
      calls.followUp.push(payload);
      return makeMessageForPayload(payload);
    },
    showModal: async (modal) => {
      calls.showModal.push(modal);
    },
    respond: async (choices) => {
      if (Array.isArray(choices) && choices.length > 25) {
        throw new Error("Autocomplete cannot respond with more than 25 choices");
      }
      calls.respond.push(choices);
    },
  };

  function lastPayload() {
    return calls.editReply.at(-1) ?? calls.reply.at(-1);
  }

  function cleanup() {
    if (store) {
      store.db.close();
    }
    if (previousDataDir === undefined) {
      delete process.env.GAMEBOT_DATA_DIR;
    } else {
      process.env.GAMEBOT_DATA_DIR = previousDataDir;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (stubFormatter) {
      restoreGameFormatter();
    }
  }

  return {
    interaction,
    client,
    channel,
    guild,
    user,
    member: resolvedMember,
    gameData,
    storedGame,
    dataDir,
    calls,
    getCalls,
    persistCalls,
    chatReplyCalls,
    pinCalls,
    unpinCalls,
    sendCalls,
    fetchCalls,
    editCalls,
    pinMessage,
    seedCollection,
    getSavedGame: () => client.getGameDataV2(guildId, "game", channelId),
    lastPayload,
    lastContent: () => replyContent(lastPayload()),
    lastFollowUp: () => replyContent(calls.followUp.at(-1)),
    cleanup,
  };
}

async function withHarness(options, run) {
  const harness = createHarness(options);
  try {
    return await run(harness);
  } finally {
    harness.cleanup();
  }
}

module.exports = {
  DEFAULT_GUILD_ID,
  DEFAULT_CHANNEL_ID,
  createUser,
  createMember,
  createPlayer,
  createCard,
  createDeck,
  createActiveGame,
  createHarness,
  withHarness,
  withBggStub,
  stubGameFormatter,
  restoreGameFormatter,
  replyContent,
  collectedReplyText,
};
