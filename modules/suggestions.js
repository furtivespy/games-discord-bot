const { cloneDeep } = require("lodash");
const { nanoid } = require("nanoid");

// Status constants with emojis
const SUGGESTION_STATUS = {
  SUGGESTED: "SUGGESTED",
  IN_PROGRESS: "IN_PROGRESS",
  COMPLETED: "COMPLETED",
  REJECTED: "REJECTED",
};

const STATUS_EMOJIS = {
  [SUGGESTION_STATUS.SUGGESTED]: "💡",
  [SUGGESTION_STATUS.IN_PROGRESS]: "🔨",
  [SUGGESTION_STATUS.COMPLETED]: "✅",
  [SUGGESTION_STATUS.REJECTED]: "❌",
};

// Admin user ID for notifications
const ADMIN_USER_ID = "84025085047869440";

const GLOBAL_SUGGESTIONS_GUILD_ID = "global";
const SUGGESTIONS_COLLECTION = "suggest";
const SUGGESTIONS_CHANNEL_ID = "x";
const SUGGESTION_MAX_LENGTH = 1000;

const defaultSuggestionObject = {
  id: "",
  user: "",
  userId: "",
  suggestion: "",
  status: SUGGESTION_STATUS.SUGGESTED,
  votes: {
    count: 0,
    voters: [],
  },
  createdAt: null,
  updatedAt: null,
};

const defaultSuggestionsObject = {
  suggestions: [],
};

let suggestionsWriteQueue = Promise.resolve();

function withSuggestionsLock(fn) {
  const run = suggestionsWriteQueue.then(fn, fn);
  suggestionsWriteQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function migrateSuggestion(oldSuggestion) {
  if (oldSuggestion.id) {
    return oldSuggestion;
  }

  const now = new Date();
  return Object.assign({}, cloneDeep(defaultSuggestionObject), {
    id: nanoid(),
    user: oldSuggestion.user || "Unknown User",
    userId: oldSuggestion.userId || "",
    suggestion: oldSuggestion.suggestion || "",
    status: oldSuggestion.status || SUGGESTION_STATUS.SUGGESTED,
    votes: oldSuggestion.votes || { count: 0, voters: [] },
    createdAt: oldSuggestion.createdAt || now,
    updatedAt: oldSuggestion.updatedAt || now,
  });
}

function validateSuggestionText(raw, { maxLength = SUGGESTION_MAX_LENGTH } = {}) {
  if (typeof raw !== "string") {
    return { ok: false, error: "empty_suggestion" };
  }
  const text = raw.trim();
  if (!text) {
    return { ok: false, error: "empty_suggestion" };
  }
  if (maxLength && text.length > maxLength) {
    return { ok: false, error: "suggestion_too_long", maxLength };
  }
  return { ok: true, text };
}

async function readRawSuggestionsData({ discordClient, gameStore, getGameData }) {
  if (typeof getGameData === "function") {
    return getGameData(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID
    );
  }
  if (typeof discordClient?.getGameDataV2 === "function") {
    return discordClient.getGameDataV2(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID
    );
  }
  if (typeof gameStore?.getSpecificGameData === "function") {
    return gameStore.getSpecificGameData(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID
    );
  }
  return null;
}

async function persistSuggestionsData({
  discordClient,
  gameStore,
  setGameData,
  suggestionData,
}) {
  if (typeof setGameData === "function") {
    await setGameData(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID,
      suggestionData
    );
    return true;
  }
  if (typeof discordClient?.setGameDataV2 === "function") {
    await discordClient.setGameDataV2(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID,
      suggestionData
    );
    return true;
  }
  if (typeof gameStore?.upsertGameData === "function") {
    gameStore.upsertGameData(
      GLOBAL_SUGGESTIONS_GUILD_ID,
      SUGGESTIONS_COLLECTION,
      SUGGESTIONS_CHANNEL_ID,
      suggestionData
    );
    return true;
  }
  return false;
}

function hasSuggestionsStore({ discordClient, gameStore, setGameData } = {}) {
  return (
    typeof setGameData === "function" ||
    typeof discordClient?.setGameDataV2 === "function" ||
    typeof gameStore?.upsertGameData === "function"
  );
}

function normalizeSuggestionsData(rawSuggestionData) {
  const suggestionData = Object.assign(
    {},
    cloneDeep(defaultSuggestionsObject),
    rawSuggestionData
  );
  if (!Array.isArray(suggestionData.suggestions)) {
    suggestionData.suggestions = [];
  }
  return suggestionData;
}

async function notifyAdminOfSuggestion({
  discordClient,
  userDisplayName,
  suggestionText,
  logger,
}) {
  if (!ADMIN_USER_ID || ADMIN_USER_ID === "your-discord-id") return;
  if (typeof discordClient?.users?.fetch !== "function") return;
  try {
    const admin = await discordClient.users.fetch(ADMIN_USER_ID);
    await admin.send(`New suggestion from ${userDisplayName}: ${suggestionText}`);
  } catch (e) {
    logger?.log?.(`Failed to send admin notification: ${e}`, "error");
  }
}

async function addGlobalSuggestion({
  suggestion,
  user,
  userId,
  discordClient,
  gameStore,
  getGameData,
  setGameData,
  logger,
  notifyClient,
} = {}) {
  const displayName =
    typeof user === "string" && user.trim() ? user.trim() : "Unknown User";

  const { newSuggestion, suggestionData } = await withSuggestionsLock(
    async () => {
      const suggestionData = normalizeSuggestionsData(
        await readRawSuggestionsData({ discordClient, gameStore, getGameData })
      );

      if (suggestionData.suggestions.length > 0) {
        suggestionData.suggestions = suggestionData.suggestions.map((s) =>
          migrateSuggestion(s)
        );
      }

      const now = new Date();
      const newSuggestion = Object.assign(
        {},
        cloneDeep(defaultSuggestionObject),
        {
          id: nanoid(),
          user: displayName,
          userId: String(userId || ""),
          suggestion,
          createdAt: now,
          updatedAt: now,
        }
      );

      suggestionData.suggestions.push(newSuggestion);
      const persisted = await persistSuggestionsData({
        discordClient,
        gameStore,
        setGameData,
        suggestionData,
      });
      if (!persisted) {
        throw new Error("suggestions_store_unavailable");
      }

      return { newSuggestion, suggestionData };
    }
  );

  await notifyAdminOfSuggestion({
    discordClient: notifyClient || discordClient,
    userDisplayName: displayName,
    suggestionText: suggestion,
    logger: logger || discordClient?.logger,
  });

  return { suggestion: newSuggestion, suggestionData };
}

module.exports = {
  ADMIN_USER_ID,
  GLOBAL_SUGGESTIONS_GUILD_ID,
  STATUS_EMOJIS,
  SUGGESTION_MAX_LENGTH,
  SUGGESTION_STATUS,
  SUGGESTIONS_CHANNEL_ID,
  SUGGESTIONS_COLLECTION,
  addGlobalSuggestion,
  defaultSuggestionObject,
  defaultSuggestionsObject,
  hasSuggestionsStore,
  migrateSuggestion,
  normalizeSuggestionsData,
  notifyAdminOfSuggestion,
  persistSuggestionsData,
  readRawSuggestionsData,
  validateSuggestionText,
  withSuggestionsLock,
};
