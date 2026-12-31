"use strict";

const { nanoid } = require("nanoid");
const GameDB = require("../../db/anygame.js");
const DiscordV2 = require("../DiscordV2");
const GameHelper = require("../GlobalGameHelper");

const MAX_REFERENCE_SHEET_TITLE_LENGTH = 100;
const MAX_REFERENCE_SHEET_URL_LENGTH = 2048;
const MAX_REFERENCE_SHEETS_PER_GAME = 20;

function actorDisplayName(actor, fallback) {
  const explicit =
    typeof fallback === "string" && fallback.trim() ? fallback.trim() : "";
  if (explicit) return explicit;
  const display =
    typeof actor?.displayName === "string" && actor.displayName.trim()
      ? actor.displayName.trim()
      : "";
  if (display) return display;
  const username =
    typeof actor?.username === "string" && actor.username.trim()
      ? actor.username.trim()
      : "";
  return username || "Player";
}

function recordActor(actor) {
  const username =
    typeof actor?.username === "string" && actor.username.trim()
      ? actor.username
      : actorDisplayName(actor);
  return {
    id: actor?.id,
    username,
  };
}

function normalizeUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_REFERENCE_SHEET_URL_LENGTH) return null;
  if (!DiscordV2.isHttpUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return null;
    if (parsed.href.length > MAX_REFERENCE_SHEET_URL_LENGTH) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function normalizeSheetRecord(sheet) {
  if (!sheet || typeof sheet !== "object" || Array.isArray(sheet)) return null;
  const id = typeof sheet.id === "string" ? sheet.id.trim() : "";
  const title = typeof sheet.title === "string" ? sheet.title.trim() : "";
  const url = typeof sheet.url === "string" ? sheet.url.trim() : "";
  if (!id || !title || !url) return null;
  return {
    id,
    title,
    url,
    addedBy:
      typeof sheet.addedBy === "string" && sheet.addedBy.trim()
        ? sheet.addedBy.trim()
        : null,
    addedAt:
      typeof sheet.addedAt === "string" && sheet.addedAt.trim()
        ? sheet.addedAt.trim()
        : null,
  };
}

function isActiveGame(gameData) {
  return Boolean(
    gameData && typeof gameData === "object" && gameData.isdeleted !== true
  );
}

function listReferenceSheets(gameData) {
  if (!Array.isArray(gameData?.referenceSheets)) return [];
  const results = [];
  for (const sheet of gameData.referenceSheets) {
    const normalized = normalizeSheetRecord(sheet);
    if (normalized) results.push(normalized);
  }
  return results;
}

function findReferenceSheetIndex(sheets, idOrTitle) {
  const query = typeof idOrTitle === "string" ? idOrTitle.trim() : "";
  if (!query || !Array.isArray(sheets)) return -1;

  const byId = sheets.findIndex(
    (sheet) => sheet && typeof sheet.id === "string" && sheet.id.trim() === query
  );
  if (byId >= 0) return byId;

  const byExactTitle = sheets.findIndex(
    (sheet) =>
      sheet && typeof sheet.title === "string" && sheet.title.trim() === query
  );
  if (byExactTitle >= 0) return byExactTitle;

  const lower = query.toLowerCase();
  return sheets.findIndex(
    (sheet) =>
      sheet &&
      typeof sheet.title === "string" &&
      sheet.title.trim().toLowerCase() === lower
  );
}

function findReferenceSheet(gameData, idOrTitle) {
  const sheets = listReferenceSheets(gameData);
  const index = findReferenceSheetIndex(sheets, idOrTitle);
  return index >= 0 ? sheets[index] : null;
}

function recordSheetHistory(gameData, actor, displayName, actionType, summary, details) {
  if (!actor || !actor.id) return;
  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.GAME,
      actionType,
      summary,
      details,
      displayName
    );
  } catch (error) {
    console.warn("Failed to record reference sheet action in history:", error);
  }
}

function addReferenceSheet(
  gameData,
  { title, url, actor, actorDisplayName: actorName } = {}
) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "No active game found in this channel. Start a new game first!",
    };
  }

  const trimmedTitle = typeof title === "string" ? title.trim() : "";
  if (!trimmedTitle) {
    return {
      ok: false,
      error: "missing_title",
      message: "Please provide a title for the reference sheet.",
    };
  }
  if (trimmedTitle.length > MAX_REFERENCE_SHEET_TITLE_LENGTH) {
    return {
      ok: false,
      error: "title_too_long",
      message: `Reference sheet titles must be ${MAX_REFERENCE_SHEET_TITLE_LENGTH} characters or fewer.`,
    };
  }

  const validUrl = normalizeUrl(url);
  if (!validUrl) {
    return {
      ok: false,
      error: "invalid_url",
      message: "Please provide a valid `http://` or `https://` image URL.",
    };
  }

  if (!Array.isArray(gameData.referenceSheets)) {
    gameData.referenceSheets = [];
  }

  if (gameData.referenceSheets.length >= MAX_REFERENCE_SHEETS_PER_GAME) {
    return {
      ok: false,
      error: "limit_reached",
      message: `This game already has the maximum of ${MAX_REFERENCE_SHEETS_PER_GAME} reference sheets. Remove one before adding another.`,
    };
  }

  const lowerTitle = trimmedTitle.toLowerCase();
  const duplicate = gameData.referenceSheets.some(
    (sheet) =>
      sheet &&
      typeof sheet.title === "string" &&
      sheet.title.trim().toLowerCase() === lowerTitle
  );
  if (duplicate) {
    return {
      ok: false,
      error: "duplicate_title",
      message: `A reference sheet named **${trimmedTitle}** already exists in this game.`,
    };
  }

  const sheet = {
    id: nanoid(),
    title: trimmedTitle,
    url: validUrl,
    addedBy: actor?.id ? String(actor.id) : null,
    addedAt: new Date().toISOString(),
  };

  gameData.referenceSheets.push(sheet);

  const displayName = actorDisplayName(actor, actorName);
  recordSheetHistory(
    gameData,
    actor,
    displayName,
    GameDB.ACTION_TYPES.ADD,
    `${displayName} added reference sheet "${sheet.title}"`,
    {
      action: "add_reference_sheet",
      sheetId: sheet.id,
      title: sheet.title,
      url: sheet.url,
    }
  );

  return {
    ok: true,
    error: null,
    sheet: { ...sheet },
    sheets: listReferenceSheets(gameData),
  };
}

function removeReferenceSheet(
  gameData,
  { idOrTitle, actor, actorDisplayName: actorName } = {}
) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "No active game found in this channel. Start a new game first!",
    };
  }

  const query = typeof idOrTitle === "string" ? idOrTitle.trim() : "";
  if (!query) {
    return {
      ok: false,
      error: "missing_sheet",
      message: "Specify which reference sheet to remove.",
    };
  }

  if (!Array.isArray(gameData.referenceSheets)) {
    gameData.referenceSheets = [];
  }

  const index = findReferenceSheetIndex(gameData.referenceSheets, query);
  if (index === -1) {
    return {
      ok: false,
      error: "not_found",
      message: `Reference sheet "${DiscordV2.truncateText(query, MAX_REFERENCE_SHEET_TITLE_LENGTH)}" was not found in this game.`,
    };
  }

  const [removed] = gameData.referenceSheets.splice(index, 1);
  const normalizedRemoved = normalizeSheetRecord(removed) || {
    id: String(removed?.id || ""),
    title: String(removed?.title || query),
    url: String(removed?.url || ""),
    addedBy: removed?.addedBy || null,
    addedAt: removed?.addedAt || null,
  };

  const displayName = actorDisplayName(actor, actorName);
  recordSheetHistory(
    gameData,
    actor,
    displayName,
    GameDB.ACTION_TYPES.REMOVE,
    `${displayName} removed reference sheet "${normalizedRemoved.title}"`,
    {
      action: "remove_reference_sheet",
      sheetId: normalizedRemoved.id,
      title: normalizedRemoved.title,
    }
  );

  return {
    ok: true,
    error: null,
    removed: { ...normalizedRemoved },
    sheets: listReferenceSheets(gameData),
  };
}

module.exports = {
  MAX_REFERENCE_SHEET_TITLE_LENGTH,
  MAX_REFERENCE_SHEET_URL_LENGTH,
  MAX_REFERENCE_SHEETS_PER_GAME,
  addReferenceSheet,
  findReferenceSheet,
  listReferenceSheets,
  removeReferenceSheet,
};
