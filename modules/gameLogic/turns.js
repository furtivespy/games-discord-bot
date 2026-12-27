"use strict";

const GameDB = require("../../db/anygame.js");
const GameHelper = require("../GlobalGameHelper");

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

function playerOrder(player) {
  return Number.isFinite(Number(player?.order)) ? Number(player.order) : 0;
}

function sortedPlayers(gameData) {
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  return [...players].sort((a, b) => playerOrder(a) - playerOrder(b));
}

function findPlayer(gameData, userId) {
  const uid = String(userId || "").trim();
  if (!uid || !Array.isArray(gameData?.players)) return null;
  return (
    gameData.players.find((player) => String(player?.userId || "").trim() === uid) ||
    null
  );
}

function playerNameFromMap(player, playerNames, fallbackName) {
  const explicit =
    typeof fallbackName === "string" && fallbackName.trim()
      ? fallbackName.trim()
      : "";
  if (explicit) return explicit;
  const id = String(player?.userId || "").trim();
  const mapped =
    playerNames && typeof playerNames === "object"
      ? playerNames[id] || playerNames[player?.userId]
      : null;
  if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
  if (typeof player?.name === "string" && player.name.trim()) {
    return player.name.trim();
  }
  return id ? `Player ${id}` : "Player";
}

function recordTurnHistory(gameData, actor, displayName, summary, details) {
  if (!actor || !actor.id) return;
  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.GAME,
      GameDB.ACTION_TYPES.ADVANCE,
      summary,
      details,
      displayName
    );
  } catch (error) {
    console.warn("Failed to record turn action in history:", error);
  }
}

/**
 * Returns the active player's userId if still seated in gameData.players, else null.
 */
function getActivePlayerId(gameData) {
  const raw = gameData?.activePlayerId;
  if (raw == null) return null;
  const uid = String(raw).trim();
  if (!uid) return null;
  const player = findPlayer(gameData, uid);
  return player ? String(player.userId) : null;
}

/**
 * Returns the active player object if still seated, else null.
 */
function getActivePlayer(gameData) {
  const activeId = getActivePlayerId(gameData);
  if (!activeId) return null;
  return findPlayer(gameData, activeId);
}

/**
 * Initializes activePlayerId to Player 1 (seat with order === 0, or first in seat order)
 * when players are seated and no valid active player is already set.
 */
function initializeActivePlayer(gameData) {
  if (!gameData || typeof gameData !== "object") return null;
  const current = getActivePlayerId(gameData);
  if (current) {
    gameData.activePlayerId = current;
    return current;
  }
  const ordered = sortedPlayers(gameData);
  if (ordered.length === 0) {
    gameData.activePlayerId = null;
    return null;
  }
  const first = ordered.find((p) => playerOrder(p) === 0) || ordered[0];
  const uid = String(first?.userId || "").trim();
  gameData.activePlayerId = uid || null;
  return gameData.activePlayerId;
}

/**
 * Assigns a seated player as active, updates activePlayerId, and records history.
 */
function setActivePlayer(
  gameData,
  { targetUserId, actor, actorDisplayName: actorName, targetDisplayName } = {}
) {
  const player = findPlayer(gameData, targetUserId);
  if (!player) {
    return {
      ok: false,
      error: "not_a_player",
      player: null,
      activePlayerId: getActivePlayerId(gameData),
      previousActivePlayerId: getActivePlayerId(gameData),
    };
  }

  const previousActivePlayerId = getActivePlayerId(gameData);
  const nextId = String(player.userId);
  gameData.activePlayerId = nextId;

  const displayName = actorDisplayName(actor, actorName);
  const targetName = playerNameFromMap(player, null, targetDisplayName);

  recordTurnHistory(
    gameData,
    actor,
    displayName,
    `${displayName} set active turn to ${targetName}`,
    {
      action: "set_turn",
      previousActivePlayerId,
      activePlayerId: nextId,
      targetUserId: nextId,
      targetUsername: targetName,
    }
  );

  return {
    ok: true,
    error: null,
    player,
    previousActivePlayerId,
    activePlayerId: nextId,
    content: `<@${nextId}>, it's your turn!`,
  };
}

/**
 * Clears activePlayerId to null and records history.
 */
function clearActivePlayer(
  gameData,
  { actor, actorDisplayName: actorName } = {}
) {
  const previousActivePlayerId = getActivePlayerId(gameData);
  gameData.activePlayerId = null;

  const displayName = actorDisplayName(actor, actorName);
  recordTurnHistory(
    gameData,
    actor,
    displayName,
    `${displayName} cleared the active turn`,
    {
      action: "clear_turn",
      previousActivePlayerId,
      activePlayerId: null,
    }
  );

  return {
    ok: true,
    error: null,
    previousActivePlayerId,
    activePlayerId: null,
    changed: previousActivePlayerId !== null,
    content: "Active turn cleared.",
  };
}

/**
 * Advances activePlayerId to the next seated player in turn order
 * (respecting reverseOrder and wrapping around).
 * Falls back to fallbackFromUserId when activePlayerId is unset or stale.
 */
function advanceActivePlayer(
  gameData,
  {
    actor,
    actorDisplayName: actorName,
    fallbackFromUserId,
    playerNames,
  } = {}
) {
  const ordered = sortedPlayers(gameData).filter((p) =>
    String(p?.userId || "").trim()
  );
  if (ordered.length === 0) {
    return {
      ok: false,
      error: "no_players",
      player: null,
      activePlayerId: null,
      previousActivePlayerId: null,
    };
  }

  const previousActivePlayerId = getActivePlayerId(gameData);
  const basePlayer =
    (previousActivePlayerId
      ? ordered.find((p) => String(p.userId) === previousActivePlayerId)
      : null) ||
    (fallbackFromUserId
      ? ordered.find(
          (p) => String(p.userId) === String(fallbackFromUserId).trim()
        )
      : null);

  let nextPlayer;
  if (!basePlayer) {
    nextPlayer = gameData?.reverseOrder ? ordered[ordered.length - 1] : ordered[0];
  } else {
    const currentIndex = ordered.findIndex(
      (p) => String(p.userId) === String(basePlayer.userId)
    );
    const step = gameData?.reverseOrder ? -1 : 1;
    const nextIndex = (currentIndex + step + ordered.length) % ordered.length;
    nextPlayer = ordered[nextIndex];
  }

  const nextId = String(nextPlayer.userId);
  gameData.activePlayerId = nextId;

  const displayName = actorDisplayName(actor, actorName);
  const nextName = playerNameFromMap(nextPlayer, playerNames);

  recordTurnHistory(
    gameData,
    actor,
    displayName,
    `${displayName} advanced the turn to ${nextName}`,
    {
      action: "next_turn",
      previousActivePlayerId,
      fromUserId: basePlayer ? String(basePlayer.userId) : null,
      activePlayerId: nextId,
      reverseOrder: Boolean(gameData?.reverseOrder),
    }
  );

  return {
    ok: true,
    error: null,
    player: nextPlayer,
    previousActivePlayerId,
    activePlayerId: nextId,
    content: `<@${nextId}>, it's your turn!`,
  };
}

/**
 * Clears activePlayerId if the removed player was currently active.
 */
function handlePlayerRemoved(gameData, removedUserId) {
  if (!gameData || typeof gameData !== "object") return false;
  const removed = String(removedUserId || "").trim();
  if (!removed || gameData.activePlayerId == null) return false;
  if (String(gameData.activePlayerId).trim() === removed) {
    gameData.activePlayerId = null;
    return true;
  }
  return false;
}

/**
 * Sets a custom player turn order (0-indexed `player.order`).
 * Specified seated players are placed first in exact order; any omitted seated
 * players keep their existing relative order and are appended at the end.
 */
function setPlayerOrder(
  gameData,
  orderedUserIds,
  { actor, actorDisplayName: actorName, playerNames } = {}
) {
  const existingOrdered = sortedPlayers(gameData).filter((p) =>
    String(p?.userId || "").trim()
  );
  if (existingOrdered.length === 0) {
    return {
      ok: false,
      error: "no_players",
      message: "There are no players in this game.",
    };
  }
  if (!Array.isArray(orderedUserIds) || orderedUserIds.length === 0) {
    return {
      ok: false,
      error: "missing_order",
      message: "Specify at least one player to set the turn order.",
    };
  }

  const playerById = new Map();
  for (const player of existingOrdered) {
    playerById.set(String(player.userId).trim(), player);
  }

  const normalized = [];
  const seen = new Set();
  for (const rawId of orderedUserIds) {
    if (typeof rawId !== "string" || !rawId.trim()) {
      return {
        ok: false,
        error: "invalid_order",
        message: "Provide a valid list of seated players.",
      };
    }
    const uid = rawId.trim();
    if (seen.has(uid)) {
      return {
        ok: false,
        error: "duplicate_player",
        duplicateUserId: uid,
        message: `Duplicate player <@${uid}> — each player can only appear once in the turn order.`,
      };
    }
    if (!playerById.has(uid)) {
      return {
        ok: false,
        error: "not_a_player",
        invalidUserId: uid,
        message: `<@${uid}> is not seated in this game.`,
      };
    }
    seen.add(uid);
    normalized.push(uid);
  }

  const previousOrder = existingOrdered.map((p) => String(p.userId).trim());
  const specified = normalized.map((uid) => playerById.get(uid));
  const skipped = existingOrdered.filter(
    (player) => !seen.has(String(player.userId).trim())
  );
  const finalPlayers = [...specified, ...skipped];

  finalPlayers.forEach((player, index) => {
    player.order = index;
  });

  const newOrder = finalPlayers.map((p) => String(p.userId).trim());
  const changed =
    previousOrder.length !== newOrder.length ||
    previousOrder.some((id, index) => id !== newOrder[index]);
  const orderedNames = finalPlayers.map((player) =>
    playerNameFromMap(player, playerNames)
  );
  const displayName = actorDisplayName(actor, actorName);

  if (actor && actor.id) {
    try {
      GameHelper.recordMove(
        gameData,
        recordActor(actor),
        GameDB.ACTION_CATEGORIES.PLAYER,
        GameDB.ACTION_TYPES.MODIFY,
        `${displayName} set turn order: ${orderedNames.join(", ")}`,
        {
          action: "set_order",
          previousOrder,
          newOrder,
          specifiedUserIds: normalized,
          orderedNames,
          playerCount: finalPlayers.length,
        },
        displayName
      );
    } catch (error) {
      console.warn("Failed to record turn order change in history:", error);
    }
  }

  const orderMentions = newOrder.map((id, i) => `${i + 1}. <@${id}>`).join(", ");
  return {
    ok: true,
    error: null,
    changed,
    previousOrder,
    newOrder,
    orderedPlayers: finalPlayers,
    content: `Turn order updated: ${orderMentions}`,
  };
}

module.exports = {
  advanceActivePlayer,
  clearActivePlayer,
  getActivePlayer,
  getActivePlayerId,
  handlePlayerRemoved,
  initializeActivePlayer,
  setActivePlayer,
  setPlayerOrder,
};
