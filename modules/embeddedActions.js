"use strict";

const { cloneDeep } = require("lodash");
const GameDB = require("../db/anygame");
const GameHelper = require("./GlobalGameHelper");
const GameStatusHelper = require("./GameStatusHelper");
const Formatter = require("./GameFormatter");
const CardMoves = require("./gameLogic/cardMoves");
const DicePools = require("./gameLogic/dicePools");
const DiceRolls = require("./gameLogic/diceRolls");
const Draft = require("./gameLogic/draft");
const PlayerScores = require("./gameLogic/playerScores");
const Tricks = require("./gameLogic/tricks");
const Turns = require("./gameLogic/turns");
const { parseActionCount } = require("./actionCount");
const {
  ACTION_ERROR_MESSAGES: SHARED_ACTION_ERROR_MESSAGES,
} = require("./visualActionShared.json");
const {
  GAME_COLLECTION,
  isMissingGame,
  loadGuildData,
  resolveGetGameData,
  resolveHostBoardImages,
  resolvePlayerDisplays,
  snapshotFromGameData,
  snapshotVersion,
  userIsPlayer,
} = require("./embeddedGames");
const {
  createGameChannelLock,
  defaultGameChannelLock,
  withGameDocumentLock,
} = require("./gameDocumentLock");

const TRICK_ACTIONS = new Set(["collect_trick", "undo_trick"]);
const TRICK_SOURCES = new Set(["board", "playareas"]);
const TURN_ACTIONS = new Set(["set_turn", "next_turn", "set_order"]);
const DICEPOOL_ACTIONS = new Set([
  "dicepool_roll",
  "dicepool_move",
  "dicepool_reset",
]);
const DICEPOOL_ZONES = new Set(["active", "kept", "platter"]);
const DRAFT_ACTIONS = new Set([
  "draft_deal",
  "draft_take",
  "draft_return",
  "draft_pass",
]);
const DRAFT_DIRECTIONS = new Set(["asc", "desc"]);
const HAND_ACTIONS = new Set(["play", "discard", "show", "pass", "return"]);
const VISUAL_ACTIONS = new Set([
  "deal",
  "draw",
  "draft_deal",
  "draft_take",
  "draft_return",
  "draft_pass",
  "scores",
  "play",
  "discard",
  "show",
  "pass",
  "return",
  "roll",
  "collect_trick",
  "undo_trick",
  "dicepool_roll",
  "dicepool_move",
  "dicepool_reset",
  "set_turn",
  "next_turn",
  "set_order",
]);
const PLAY_DESTINATIONS = new Set(["gameboard", "playarea"]);
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const ACTION_IDEMPOTENCY_MAX = 500;
/** Sequential SHOW of the same card (new requestIds) within this window reuse the first post. */
const SHOW_COALESCE_TTL_MS = 2000;
const ACTION_ERROR_MESSAGES = Object.freeze({
  ...SHARED_ACTION_ERROR_MESSAGES,
  unspecified_deck: GameHelper.SPECIFY_DECK_MESSAGE,
});

function visualActionErrorMessage(error, fallback) {
  const code = String(error || "").trim();
  if (code && ACTION_ERROR_MESSAGES[code]) return ACTION_ERROR_MESSAGES[code];
  if (typeof fallback === "string" && fallback.trim()) return fallback.trim();
  return ACTION_ERROR_MESSAGES.action_failed;
}

function errorBody(error, status, fallback) {
  return {
    status,
    body: { error, message: visualActionErrorMessage(error, fallback) },
  };
}

function parseVisualActionRequestId(value) {
  const id = String(value || "").trim();
  if (!REQUEST_ID_PATTERN.test(id)) return null;
  return id;
}

function displayNameFromDiscordUser(user) {
  if (!user || typeof user !== "object") return null;
  for (const value of [user.global_name, user.username]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function displayNameFromGuildMember(member) {
  if (!member || typeof member !== "object") return null;
  for (const value of [member.nick, member.displayName, member.nickname]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return displayNameFromDiscordUser(member.user);
}

function parseVisualScoreMap(value) {
  const scores = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return scores;
  for (const [userId, score] of Object.entries(value)) {
    const id = String(userId || "").trim();
    if (!id) continue;
    scores[id] = PlayerScores.scoreValue(score);
  }
  return scores;
}

function scoresIdempotencyKey(scores) {
  const map = parseVisualScoreMap(scores);
  return Object.keys(map)
    .sort()
    .map((id) => `${id}=${map[id]}`)
    .join("&");
}

function parseVisualActionBody(body = {}) {
  const action = String(body.action || "").trim().toLowerCase();
  if (!VISUAL_ACTIONS.has(action)) {
    return {
      error: "invalid_action",
      status: 400,
      message: ACTION_ERROR_MESSAGES.invalid_action,
    };
  }
  const requestId = parseVisualActionRequestId(body.requestId);
  if (action === "scores") {
    return {
      action,
      scores: parseVisualScoreMap(body.scores),
      requestId,
    };
  }
  if (action === "collect_trick") {
    const winnerUserId =
      typeof body.winnerUserId === "string" ? body.winnerUserId.trim() : "";
    if (!winnerUserId) {
      return {
        error: "missing_winner",
        status: 400,
        message: ACTION_ERROR_MESSAGES.missing_winner,
      };
    }
    const rawSource = String(body.source || "").trim().toLowerCase();
    const parsed = { action, winnerUserId, requestId };
    if (TRICK_SOURCES.has(rawSource)) parsed.source = rawSource;
    return parsed;
  }
  if (action === "undo_trick") {
    return { action, requestId };
  }
  if (action === "set_turn") {
    const rawTarget = body.targetUserId;
    if (rawTarget === null) {
      return { action, targetUserId: null, requestId };
    }
    if (typeof rawTarget === "string" && rawTarget.trim() !== "") {
      return { action, targetUserId: rawTarget.trim(), requestId };
    }
    return {
      error: "invalid_turn_target",
      status: 400,
      message: ACTION_ERROR_MESSAGES.invalid_turn_target,
    };
  }
  if (action === "next_turn") {
    return { action, requestId };
  }
  if (action === "set_order") {
    if (!Array.isArray(body.orderedUserIds) || body.orderedUserIds.length === 0) {
      return {
        error: "invalid_order",
        status: 400,
        message: ACTION_ERROR_MESSAGES.invalid_order,
      };
    }
    const orderedUserIds = [];
    const seen = new Set();
    for (const rawId of body.orderedUserIds) {
      if (typeof rawId !== "string" || !rawId.trim()) {
        return {
          error: "invalid_order",
          status: 400,
          message: ACTION_ERROR_MESSAGES.invalid_order,
        };
      }
      const uid = rawId.trim();
      if (seen.has(uid)) {
        return {
          error: "duplicate_player",
          status: 400,
          message: ACTION_ERROR_MESSAGES.duplicate_player,
        };
      }
      seen.add(uid);
      orderedUserIds.push(uid);
    }
    return { action, orderedUserIds, requestId };
  }
  if (DICEPOOL_ACTIONS.has(action)) {
    const poolId = typeof body.poolId === "string" ? body.poolId.trim() : "";
    if (!poolId) {
      return {
        error: "missing_pool",
        status: 400,
        message: ACTION_ERROR_MESSAGES.missing_pool,
      };
    }
    if (action === "dicepool_move") {
      const dieId = typeof body.dieId === "string" ? body.dieId.trim() : "";
      if (!dieId) {
        return {
          error: "missing_die",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_die,
        };
      }
      const parsed = { action, poolId, dieId, requestId };
      if (body.zone !== undefined && body.zone !== null && String(body.zone).trim() !== "") {
        const zone = String(body.zone).trim().toLowerCase();
        if (!DICEPOOL_ZONES.has(zone)) {
          return {
            error: "invalid_zone",
            status: 400,
            message: ACTION_ERROR_MESSAGES.invalid_zone,
          };
        }
        parsed.zone = zone;
      }
      return parsed;
    }
    return { action, poolId, requestId };
  }
  if (action === "roll") {
    if (body.customDie !== undefined && body.customDie !== null) {
      const customDie = DiceRolls.parseCustomDieName(body.customDie);
      if (customDie == null) {
        return {
          error: "invalid_custom_die",
          status: 400,
          message: ACTION_ERROR_MESSAGES.invalid_custom_die,
        };
      }
      return {
        action,
        customDie,
        requestId,
      };
    }
    if (body.expression !== undefined && body.expression !== null) {
      const expression = DiceRolls.parseRollExpression(body.expression);
      if (expression == null) {
        return {
          error: "invalid_roll_expression",
          status: 400,
          message: ACTION_ERROR_MESSAGES.invalid_roll_expression,
        };
      }
      return {
        action,
        expression,
        requestId,
      };
    }
    const sides = DiceRolls.parseStandardDieSides(body.sides);
    if (sides == null) {
      return {
        error: "invalid_die",
        status: 400,
        message: ACTION_ERROR_MESSAGES.invalid_die,
      };
    }
    return {
      action,
      sides,
      requestId,
    };
  }
  if (DRAFT_ACTIONS.has(action)) {
    if (action === "draft_deal") {
      const deckName = typeof body.deck === "string" ? body.deck.trim() : "";
      if (!deckName) {
        return {
          error: "missing_deck",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_deck,
        };
      }
      const count = parseActionCount(body.count);
      if (count == null) {
        return {
          error: "invalid_count",
          status: 400,
          message: ACTION_ERROR_MESSAGES.invalid_count,
        };
      }
      return { action, deckName, count, requestId };
    }
    if (action === "draft_take" || action === "draft_return") {
      const cardId = typeof body.cardId === "string" ? body.cardId.trim() : "";
      if (!cardId) {
        return {
          error: "missing_card",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_card,
        };
      }
      return { action, cardId, requestId };
    }
    const direction = String(body.direction || "").trim().toLowerCase();
    if (!DRAFT_DIRECTIONS.has(direction)) {
      return {
        error: "invalid_direction",
        status: 400,
        message: ACTION_ERROR_MESSAGES.invalid_direction,
      };
    }
    return { action, direction, requestId };
  }
  if (HAND_ACTIONS.has(action)) {
    const cardId = typeof body.cardId === "string" ? body.cardId.trim() : "";
    if (!cardId) {
      return {
        error: "missing_card",
        status: 400,
        message: ACTION_ERROR_MESSAGES.missing_card,
      };
    }
    const parsed = {
      action,
      cardId,
      requestId,
    };
    if (action === "play") {
      const destination = String(body.destination || "")
        .trim()
        .toLowerCase();
      if (PLAY_DESTINATIONS.has(destination)) {
        parsed.destination = destination;
      }
    }
    if (action === "pass") {
      const targetUserId =
        typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
      if (!targetUserId) {
        return {
          error: "missing_target",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_target,
        };
      }
      parsed.targetUserId = targetUserId;
    }
    return parsed;
  }
  const deckName = typeof body.deck === "string" ? body.deck.trim() : "";
  if (!deckName) {
    return {
      error: "missing_deck",
      status: 400,
      message: ACTION_ERROR_MESSAGES.missing_deck,
    };
  }
  const count = parseActionCount(body.count);
  if (count == null) {
    return {
      error: "invalid_count",
      status: 400,
      message: ACTION_ERROR_MESSAGES.invalid_count,
    };
  }
  return {
    action,
    deckName,
    count,
    requestId,
  };
}

function actorFromDiscordUser(user, member) {
  const displayName =
    displayNameFromGuildMember(member) ||
    displayNameFromDiscordUser(user) ||
    (typeof user?.username === "string" ? user.username.trim() : "") ||
    "Player";
  const username =
    (typeof user?.username === "string" && user.username.trim()) || displayName;
  return {
    id: user?.id,
    username,
    displayName,
  };
}

function findPlayer(gameData, userId) {
  const uid = String(userId || "");
  if (!uid || !Array.isArray(gameData?.players)) return null;
  return gameData.players.find((player) => String(player?.userId) === uid) || null;
}

function ensurePlayer(gameData, { userId, guildId, displayName }) {
  const existing = findPlayer(gameData, userId);
  if (existing) return existing;
  if (!Array.isArray(gameData.players)) gameData.players = [];
  gameData.players.push(
    Object.assign({}, cloneDeep(GameDB.defaultPlayer), {
      guildId: String(guildId || ""),
      userId: String(userId),
      order: gameData.players.length + 1,
      name: displayName,
    })
  );
  return findPlayer(gameData, userId);
}

async function resolveDiscordChannel(discordClient, channelId) {
  const id = String(channelId || "").trim();
  if (!discordClient || !id) return null;
  try {
    const cached = discordClient.channels?.cache?.get?.(id);
    if (cached) return cached;
    if (typeof discordClient.channels?.fetch === "function") {
      return await discordClient.channels.fetch(id);
    }
  } catch {
    return null;
  }
  return null;
}

async function persistGameData({
  discordClient,
  gameStore,
  guildId,
  channelId,
  gameData,
}) {
  if (typeof discordClient?.setGameDataV2 === "function") {
    await discordClient.setGameDataV2(guildId, GAME_COLLECTION, channelId, gameData, {
      skipPinnedRefresh: true,
    });
    return;
  }
  if (typeof gameStore?.upsertGameData === "function") {
    gameStore.upsertGameData(guildId, GAME_COLLECTION, channelId, gameData);
  }
}

async function postCommandToGameChannel({
  discordClient,
  guildId,
  channelId,
  actor,
  gameData,
  content,
  logger,
  withChannelLock,
  skipPin,
  additionalEmbeds,
  additionalFiles,
}) {
  if (!discordClient) return false;
  const channel = await resolveDiscordChannel(discordClient, channelId);
  if (!channel) {
    logger?.log?.(
      `Visual-mode action could not resolve Discord channel ${channelId}`,
      "warn"
    );
    return false;
  }
  const interaction = {
    guildId,
    channelId,
    channel,
    user: { id: actor.id, username: actor.username },
    member: { displayName: actor.displayName, user: { id: actor.id } },
    deferred: false,
    replied: false,
  };
  await GameStatusHelper.sendPublicStatusUpdate(
    interaction,
    discordClient,
    gameData,
    {
      content,
      withChannelLock,
      pinFromLatest: true,
      skipPin,
      additionalEmbeds,
      additionalFiles,
    }
  );
  return true;
}

async function cardReplyPartsForChannel(card, logger) {
  if (!card) return { additionalEmbeds: undefined, additionalFiles: undefined };
  try {
    const parts = await Formatter.oneCardReplyParts(card);
    return {
      additionalEmbeds: parts?.embed ? [parts.embed] : undefined,
      additionalFiles: parts?.files?.length ? parts.files : undefined,
    };
  } catch (err) {
    logger?.log?.(
      `Failed to attach card image for visual-mode action: ${err.message || err}`,
      "warn"
    );
    return { additionalEmbeds: undefined, additionalFiles: undefined };
  }
}

async function finishVisualCardAction({
  discordClient,
  guildId,
  channelId,
  actor,
  gameData,
  content,
  logger,
  withChannelLock,
  skipPin,
  additionalEmbeds,
  additionalFiles,
}) {
  let posted = false;
  try {
    posted = Boolean(
      await postCommandToGameChannel({
        discordClient,
        guildId,
        channelId,
        actor,
        gameData,
        content,
        logger,
        withChannelLock,
        skipPin,
        additionalEmbeds,
        additionalFiles,
      })
    );
  } catch (err) {
    logger?.log?.(
      `Failed to post visual-mode action to Discord: ${err.message || err}`,
      "warn"
    );
    posted = false;
  }
  const skipPinnedRefresh =
    typeof skipPin === "function" ? skipPin() : Boolean(skipPin);
  if (!posted && !skipPinnedRefresh) {
    try {
      await GameStatusHelper.refreshPinnedStatusAfterGameSave(
        discordClient,
        { guildId, channelId },
        gameData,
        { withChannelLock, pinFromLatest: true }
      );
    } catch (err) {
      logger?.log?.(
        `Pinned status refresh after visual-mode action failed: ${err.message || err}`,
        "warn"
      );
    }
  }
  return posted;
}

async function loadLatestGameForVisualPost({
  getGameData,
  discordClient,
  gameStore,
  guildId,
  channelId,
  withChannelLock,
}) {
  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) return null;
  const load = () => loader(guildId, GAME_COLLECTION, channelId);
  if (typeof withChannelLock === "function") {
    return withChannelLock(load);
  }
  return load();
}

async function postLatestVisualCardAction(args, { shouldSkipPin } = {}) {
  try {
    const latest = await loadLatestGameForVisualPost(args);
    if (isMissingGame(latest)) {
      return false;
    }
  } catch {
    // Keep the persist-time snapshot if a refresh read fails.
  }
  if (!args.gameData || args.gameData.isdeleted) return false;
  return finishVisualCardAction({
    ...args,
    skipPin: shouldSkipPin,
  });
}

function applyVisualHandAction(
  gameData,
  { action, cardId, actor, userId, destination, targetUserId }
) {
  const player = findPlayer(gameData, userId);
  if (!player) {
    return {
      ok: false,
      status: 403,
      error: "not_a_player",
      content: ACTION_ERROR_MESSAGES.not_a_player,
    };
  }
  const result =
    action === "play"
      ? CardMoves.playFromHand(gameData, { player, cardId, actor, destination })
      : action === "discard"
        ? CardMoves.discardFromHand(gameData, { player, cardId, actor })
        : action === "pass"
          ? CardMoves.passFromHand(gameData, { player, cardId, actor, targetUserId })
          : action === "return"
            ? CardMoves.returnFromHand(gameData, { player, cardId, actor })
            : CardMoves.showFromHand(gameData, { player, cardId, actor });
  if (!result.ok) {
    const status = result.error === "not_a_player" ? 403 : 409;
    return {
      ok: false,
      status,
      error: result.error,
      content: result.content,
    };
  }
  return {
    ok: true,
    content: result.content,
    card: result.card,
    revealCard: action === "play" || action === "show",
  };
}

function applyVisualTrickAction(
  gameData,
  { action, winnerUserId, source, actor, playerNames } = {}
) {
  const result =
    action === "collect_trick"
      ? Tricks.collectTrick(gameData, {
          winnerUserId,
          source,
          actor,
          playerNames,
        })
      : Tricks.undoLastCollect(gameData, { actor, playerNames });
  if (!result.ok) {
    const status = result.error === "not_a_player" ? 403 : 409;
    return {
      ok: false,
      status,
      error: result.error,
      content: result.content,
    };
  }
  return {
    ok: true,
    content: result.content,
  };
}

function applyVisualDraftAction(
  gameData,
  { action, deckName, count, cardId, direction, actor, userId, playerNames } = {}
) {
  const player = findPlayer(gameData, userId);
  if (!player) {
    return {
      ok: false,
      status: 403,
      error: "not_a_player",
      content: ACTION_ERROR_MESSAGES.not_a_player,
    };
  }
  if (action === "draft_deal") {
    const deckResult = GameHelper.resolveDeckOption(gameData, deckName);
    if (deckResult.unspecified) {
      return {
        ok: false,
        status: 409,
        error: "unspecified_deck",
        content: GameHelper.SPECIFY_DECK_MESSAGE,
      };
    }
    const deck = deckResult.deck;
    if (!deck) {
      return { ok: false, status: 404, error: "unknown_deck", content: "Unknown deck." };
    }
    const result = Draft.dealDraft(gameData, { deck, count, actor, playerNames });
    if (!result.ok) {
      return { ok: false, status: 409, error: result.error, content: result.content };
    }
    return { ok: true, content: result.content };
  }
  if (action === "draft_take") {
    const result = Draft.takeDraftCard(gameData, { player, cardId, actor });
    if (!result.ok) {
      const status = result.error === "not_a_player" ? 403 : 409;
      return { ok: false, status, error: result.error, content: result.content };
    }
    const content = result.readyToPass
      ? `${result.content}\nIt's probably time to pass!`
      : result.content;
    return { ok: true, content, revealCard: false };
  }
  if (action === "draft_return") {
    const result = Draft.returnDraftCard(gameData, { player, cardId, actor });
    if (!result.ok) {
      const status = result.error === "not_a_player" ? 403 : 409;
      return { ok: false, status, error: result.error, content: result.content };
    }
    return { ok: true, content: result.content, revealCard: false };
  }
  if (action === "draft_pass") {
    const result = Draft.passDraftHands(gameData, { direction, actor, playerNames });
    if (!result.ok) {
      return { ok: false, status: 409, error: result.error, content: result.content };
    }
    return { ok: true, content: result.content };
  }
  return { ok: false, status: 400, error: "invalid_action", content: ACTION_ERROR_MESSAGES.invalid_action };
}

function applyVisualCardAction(
  gameData,
  {
    action,
    deckName,
    count,
    cardId,
    direction,
    actor,
    userId,
    destination,
    targetUserId,
    winnerUserId,
    source,
    playerNames,
  }
) {
  if (DRAFT_ACTIONS.has(action)) {
    return applyVisualDraftAction(gameData, {
      action,
      deckName,
      count,
      cardId,
      direction,
      actor,
      userId,
      playerNames,
    });
  }
  if (TRICK_ACTIONS.has(action)) {
    return applyVisualTrickAction(gameData, {
      action,
      winnerUserId,
      source,
      actor,
      playerNames,
    });
  }
  if (DRAFT_ACTIONS.has(action)) {
    if (action === "draft_deal") {
      const deckName = typeof body.deck === "string" ? body.deck.trim() : "";
      if (!deckName) {
        return {
          error: "missing_deck",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_deck,
        };
      }
      const count = parseActionCount(body.count);
      if (count == null) {
        return {
          error: "invalid_count",
          status: 400,
          message: ACTION_ERROR_MESSAGES.invalid_count,
        };
      }
      return { action, deckName, count, requestId };
    }
    if (action === "draft_take" || action === "draft_return") {
      const cardId = typeof body.cardId === "string" ? body.cardId.trim() : "";
      if (!cardId) {
        return {
          error: "missing_card",
          status: 400,
          message: ACTION_ERROR_MESSAGES.missing_card,
        };
      }
      return { action, cardId, requestId };
    }
    const direction = String(body.direction || "").trim().toLowerCase();
    if (!DRAFT_DIRECTIONS.has(direction)) {
      return {
        error: "invalid_direction",
        status: 400,
        message: ACTION_ERROR_MESSAGES.invalid_direction,
      };
    }
    return { action, direction, requestId };
  }
  if (HAND_ACTIONS.has(action)) {
    return applyVisualHandAction(gameData, {
      action,
      cardId,
      actor,
      userId,
      destination,
      targetUserId,
    });
  }

  const deckResult = GameHelper.resolveDeckOption(gameData, deckName);
  if (deckResult.unspecified) {
    return {
      ok: false,
      status: 409,
      error: "unspecified_deck",
      content: GameHelper.SPECIFY_DECK_MESSAGE,
    };
  }
  const deck = deckResult.deck;
  if (!deck) {
    return { ok: false, status: 404, error: "unknown_deck", content: "Unknown deck." };
  }

  if (action === "deal") {
    const result = CardMoves.dealMultiple(gameData, { deck, count, actor });
    if (!result.ok) {
      return { ok: false, status: 409, error: result.error, content: result.content };
    }
    return { ok: true, content: result.content };
  }

  const player = findPlayer(gameData, userId);
  const result = CardMoves.drawMultiple(gameData, {
    deck,
    count,
    actor,
    player,
  });
  if (!result.ok) {
    const status = result.error === "not_a_player" ? 403 : 409;
    return { ok: false, status, error: result.error, content: result.content };
  }
  return { ok: true, content: result.content };
}

function applyVisualScoreAction(gameData, { scores, actor, playerNames } = {}) {
  const result = PlayerScores.applyPlayerScores(gameData, {
    scores,
    actor,
    actorDisplayName: actor?.displayName,
    playerNames,
  });
  return {
    ok: true,
    content: result.content,
    changed: result.changed,
  };
}

function pendingScoreUserIds(gameData, scores) {
  const ids = [];
  const updates = scores && typeof scores === "object" ? scores : {};
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  for (const player of players) {
    const id = String(player?.userId || "");
    if (!id) continue;
    if (
      !Object.prototype.hasOwnProperty.call(updates, id) &&
      !Object.prototype.hasOwnProperty.call(updates, player.userId)
    ) {
      continue;
    }
    const raw = Object.prototype.hasOwnProperty.call(updates, id)
      ? updates[id]
      : updates[player.userId];
    const newScore = PlayerScores.scoreValue(raw);
    if (newScore && player.score !== newScore) ids.push(id);
  }
  return ids;
}

async function playerNamesForScoreUpdate(gameData, scores, { discordClient, guildId }) {
  const userIds = pendingScoreUserIds(gameData, scores);
  const playerNames = {};
  if (!userIds.length) return playerNames;
  const displays = await resolvePlayerDisplays({
    discordClient,
    guildId,
    userIds,
    fetchMissing: true,
  });
  for (const userId of userIds) {
    const name = displays[userId]?.name;
    playerNames[userId] =
      typeof name === "string" && name.trim()
        ? name.trim()
        : `Player ${userId}`;
  }
  return playerNames;
}

/**
 * Best-effort Discord posts after the game lock. One worker per channel
 * serializes channel.send so leftover pins cannot race into existence.
 * Every queued chat action line is posted; pin refresh is skipped when a
 * later job is already waiting so only one official pin remains. A hung
 * send stalls this queue only, not mutations or the HTTP response.
 */
function createVisualChannelPostQueue() {
  const pending = new Map();
  const pumps = new Map();

  function settle(entry, value, error) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    if (error) entry.reject(error);
    else entry.resolve(value);
  }

  function queueFor(key) {
    const queue = pending.get(key);
    return Array.isArray(queue) ? queue : [];
  }

  function hasPending(key) {
    return queueFor(key).length > 0;
  }

  function enqueue(guildId, channelId, job) {
    const key = `${guildId}:${channelId}`;
    return new Promise((resolve, reject) => {
      const queue = queueFor(key);
      queue.push({ job, resolve, reject, settled: false });
      pending.set(key, queue);
      if (!pumps.has(key)) {
        pumps.set(key, pump(key));
      }
    });
  }

  async function pump(key) {
    try {
      while (hasPending(key)) {
        const queue = queueFor(key);
        const current = queue.shift();
        if (queue.length === 0) pending.delete(key);
        else pending.set(key, queue);
        try {
          const posted = await current.job({
            shouldSkipPin: () => hasPending(key),
          });
          settle(current, Boolean(posted));
        } catch (err) {
          settle(current, false, err);
        }
      }
    } finally {
      pumps.delete(key);
      if (hasPending(key)) {
        const next = pump(key);
        pumps.set(key, next);
        await next;
      }
    }
  }

  async function drain() {
    for (;;) {
      const inFlight = [...pumps.values()];
      if (inFlight.length === 0 && pending.size === 0) return;
      if (inFlight.length === 0) {
        await Promise.resolve();
        continue;
      }
      await Promise.all(inFlight);
    }
  }

  return { enqueue, drain };
}

const defaultVisualChannelPostQueue = createVisualChannelPostQueue();
const pendingLockedVisualActions = new Set();

function trackLockedVisualAction(work) {
  const promise = Promise.resolve()
    .then(work)
    .catch(() => false);
  pendingLockedVisualActions.add(promise);
  promise.finally(() => pendingLockedVisualActions.delete(promise));
  return promise;
}

async function drainLockedVisualActions() {
  for (;;) {
    const pending = [...pendingLockedVisualActions];
    const queueDrain = defaultVisualChannelPostQueue.drain();
    if (pending.length === 0) {
      await queueDrain;
      if (pendingLockedVisualActions.size === 0) return;
      continue;
    }
    await Promise.all([...pending, queueDrain]);
  }
}

async function enrichActorDisplayName(actor, { discordClient, guildId, userId }) {
  try {
    const displays = await resolvePlayerDisplays({
      discordClient,
      guildId,
      userIds: [userId],
      fetchMissing: false,
    });
    const guildName = displays[userId]?.name;
    if (typeof guildName === "string" && guildName.trim()) {
      actor.displayName = guildName.trim();
    }
  } catch {
    // OAuth global_name / username / member nick is enough if the cache misses.
  }
}

function visualHandIdempotencyDetail({ action, cardId, destination, targetUserId } = {}) {
  const id = String(cardId || "");
  if (action === "pass") return `${id}:${String(targetUserId || "").trim()}`;
  if (action === "play" && destination) return `${id}:${destination}`;
  return id;
}

/**
 * Per-process in-memory TTL map. A second instance still runs the same
 * requestId. The key includes action plus a per-action detail (deck:count for
 * Deal/Draw, the score map for scores) so a reused id for a different action
 * is not swallowed.
 */
function createActionIdempotencyCache({
  ttlMs = 5 * 60 * 1000,
  maxSize = ACTION_IDEMPOTENCY_MAX,
  showCoalesceTtlMs = SHOW_COALESCE_TTL_MS,
} = {}) {
  const completed = new Map();
  const inflight = new Map();

  function cacheKey(userId, guildId, channelId, requestId, action, detail) {
    return `${userId}:${guildId}:${channelId}:${requestId}:${action}:${detail}`;
  }

  function remember(key, result, entryTtlMs = ttlMs) {
    if (completed.size >= maxSize && !completed.has(key)) {
      const oldest = completed.keys().next().value;
      if (oldest != null) completed.delete(oldest);
    }
    completed.set(key, result);
    const held = result;
    setTimeout(() => {
      if (completed.get(key) === held) completed.delete(key);
    }, entryTtlMs).unref?.();
  }

  async function run(requestId, userId, guildId, channelId, fn, actionParts = {}) {
    const id = parseVisualActionRequestId(requestId);
    const action = String(actionParts.action || "");
    const detail = String(actionParts.detail ?? "");
    const key = id ? cacheKey(userId, guildId, channelId, id, action, detail) : null;
    // SHOW does not remove the card, so two tabs / sequential clicks with
    // different requestIds would both 200. Coalesce inflight SHOW of the same
    // card, and reuse a successful SHOW of that card for a short window.
    const coalesceKey =
      action === "show" && detail
        ? `coalesce:show:${userId}:${guildId}:${channelId}:${detail}`
        : null;
    if (!key && !coalesceKey) return fn();
    if (key) {
      const cached = completed.get(key);
      if (cached) return cached;
      if (inflight.has(key)) return inflight.get(key);
    }
    if (coalesceKey) {
      const cachedShow = completed.get(coalesceKey);
      if (cachedShow) return cachedShow;
      if (inflight.has(coalesceKey)) return inflight.get(coalesceKey);
    }
    const promise = Promise.resolve()
      .then(fn)
      .then((result) => {
        if (key) inflight.delete(key);
        if (coalesceKey) inflight.delete(coalesceKey);
        if (result?.status === 200 && key) {
          remember(key, result);
        }
        if (result?.status === 200 && coalesceKey) {
          remember(coalesceKey, result, showCoalesceTtlMs);
        }
        return result;
      })
      .catch((err) => {
        if (key) inflight.delete(key);
        if (coalesceKey) inflight.delete(coalesceKey);
        throw err;
      });
    if (key) inflight.set(key, promise);
    if (coalesceKey) inflight.set(coalesceKey, promise);
    return promise;
  }

  return { run, size: () => completed.size };
}

async function snapshotFromCurrentGame({
  gameData,
  getGuildData,
  discordClient,
  gameStore,
  guildId,
  channelId,
  userId,
  fetchImpl,
  botToken,
  hostImageCache,
  logger,
}) {
  const userIds = Array.isArray(gameData?.players)
    ? gameData.players.map((player) => String(player?.userId || "")).filter(Boolean)
    : [];
  const [playerDisplays, hostBoardImages, guildData] = await Promise.all([
    resolvePlayerDisplays({
      discordClient,
      guildId,
      userIds,
      fetchMissing: false,
    }),
    resolveHostBoardImages(gameData, {
      fetchImpl,
      botToken,
      discordClient,
      channelId,
      hostImageCache,
      preferStale: true,
    }),
    loadGuildData({
      getGuildData,
      discordClient,
      gameStore,
      guildId,
      logger,
    }),
  ]);
  const customDice = DiceRolls.collectCustomDiceOptions(gameData, guildData);
  return {
    body: snapshotFromGameData(gameData, {
      channelId,
      guildId,
      userId,
      playerDisplays,
      hostBoardImages,
      customDice,
    }),
    hostBoardImages,
    customDice,
  };
}

async function runVisualCardAction({
  action,
  deckName,
  count,
  cardId,
  direction,
  destination,
  targetUserId,
  winnerUserId,
  source,
  user,
  member,
  guildId,
  channelId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  requestId,
  idempotency,
  gameChannelLock,
  channelPostQueue,
  fetchImpl,
  botToken,
  hostImageCache,
  idempotencyDetail,
  mutateOnce,
} = {}) {
  const gid = String(guildId || "").trim();
  const cid = String(channelId || "").trim();
  const uid = String(user?.id || "").trim();
  if (!gid) return errorBody("missing_guild", 400);
  if (!cid) return errorBody("missing_channel", 400);
  if (!uid) return errorBody("unauthorized", 401);

  const actor = actorFromDiscordUser(user, member);
  await enrichActorDisplayName(actor, {
    discordClient,
    guildId: gid,
    userId: uid,
  });

  const lock =
    gameChannelLock && typeof gameChannelLock.run === "function"
      ? gameChannelLock
      : defaultGameChannelLock;

  const withChannelLock = (fn) => lock.run(gid, cid, fn);
  const postQueue =
    channelPostQueue && typeof channelPostQueue.enqueue === "function"
      ? channelPostQueue
      : defaultVisualChannelPostQueue;

  const execute = () => {
    let releaseHttp;
    const httpReady = new Promise((resolve, reject) => {
      releaseHttp = { resolve, reject };
    });
    trackLockedVisualAction(async () => {
      let pendingPost = null;
      try {
        pendingPost = await lock.run(gid, cid, async () => {
          try {
            const persisted = await (typeof mutateOnce === "function"
              ? mutateOnce({
                  actor,
                  guildId: gid,
                  channelId: cid,
                  userId: uid,
                  getGameData,
                  discordClient,
                  gameStore,
                  logger,
                })
              : runVisualCardActionOnce({
                  action,
                  deckName,
                  count,
                  cardId,
                  direction,
                  destination,
                  targetUserId,
                  winnerUserId,
                  source,
                  actor,
                  guildId: gid,
                  channelId: cid,
                  userId: uid,
                  getGameData,
                  discordClient,
                  gameStore,
                  logger,
                }));
            if (persisted.status !== 200) {
              releaseHttp.resolve(persisted);
              return null;
            }
            // Snapshot (host-image fetches) stays off the persist lock so
            // slash `/cards hand *` is not stalled by Discord CDN I/O.
            return {
              gameData: cloneDeep(persisted.gameData),
              content: persisted.applied.content,
              card: persisted.applied.card,
              revealCard: persisted.applied.revealCard,
              rolledDice: persisted.applied.rolledDice || null,
            };
          } catch (err) {
            releaseHttp.reject(err);
            throw err;
          }
        });
      } catch {
        return false;
      }
      if (!pendingPost) return false;
      try {
        const snapshot = await snapshotFromCurrentGame({
          gameData: pendingPost.gameData,
          getGuildData,
          discordClient,
          gameStore,
          guildId: gid,
          channelId: cid,
          userId: uid,
          fetchImpl,
          botToken,
          hostImageCache,
          logger,
        });
        const snapshotBody = snapshot.body;
        const version = snapshotVersion(pendingPost.gameData, {
          channelId: cid,
          guildId: gid,
          userId: uid,
          hostBoardImages: snapshot.hostBoardImages,
          customDice: snapshot.customDice,
        });
        releaseHttp.resolve({
          status: 200,
          version,
          body: {
            ...snapshotBody,
            version,
            message: pendingPost.content,
            ...(pendingPost.rolledDice ? { rolledDice: pendingPost.rolledDice } : {}),
          },
        });
      } catch (err) {
        releaseHttp.reject(err);
        return false;
      }
      return postQueue.enqueue(gid, cid, async (queue) => {
        let additionalEmbeds;
        let additionalFiles;
        if (pendingPost.revealCard && pendingPost.card) {
          const parts = await cardReplyPartsForChannel(pendingPost.card, logger);
          additionalEmbeds = parts.additionalEmbeds;
          additionalFiles = parts.additionalFiles;
        }
        return postLatestVisualCardAction(
          {
            discordClient,
            gameStore,
            getGameData,
            guildId: gid,
            channelId: cid,
            actor,
            gameData: pendingPost.gameData,
            content: pendingPost.content,
            logger,
            withChannelLock,
            additionalEmbeds,
            additionalFiles,
          },
          queue
        );
      });
    });
    return httpReady;
  };

  if (idempotency && typeof idempotency.run === "function") {
    return idempotency.run(requestId, uid, gid, cid, execute, {
      action,
      detail:
        idempotencyDetail != null
          ? String(idempotencyDetail)
          : DRAFT_ACTIONS.has(action)
            ? action === "draft_deal"
              ? `${action}:${deckName}:${count}`
              : action === "draft_pass"
                ? `${action}:${String(direction || "")}`
                : `${action}:${String(cardId || "")}`
          : TRICK_ACTIONS.has(action)
            ? `${action}:${String(winnerUserId || "")}:${String(source || "")}`
            : cardId
              ? visualHandIdempotencyDetail({
                  action,
                  cardId,
                  destination,
                  targetUserId,
                })
              : `${deckName}:${count}`,
    });
  }
  return execute();
}

async function runVisualCardActionOnce({
  action,
  deckName,
  count,
  cardId,
  direction,
  destination,
  targetUserId,
  winnerUserId,
  source,
  actor,
  guildId,
  channelId,
  userId,
  getGameData,
  discordClient,
  gameStore,
  logger,
}) {
  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) {
    return errorBody("no_game", 404);
  }

  let gameData = null;
  try {
    gameData = await loader(guildId, GAME_COLLECTION, channelId);
  } catch (err) {
    logger?.log?.(
      `Failed to load game for visual-mode action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  if (isMissingGame(gameData)) {
    return errorBody("no_game", 404);
  }

  if (action === "draw" && !userIsPlayer(gameData, userId)) {
    ensurePlayer(gameData, {
      userId,
      guildId,
      displayName: actor.displayName,
    });
  }
  let playerNames;
  if (
    (TRICK_ACTIONS.has(action) || DRAFT_ACTIONS.has(action)) &&
    Array.isArray(gameData?.players)
  ) {
    const userIds = gameData.players
      .map((player) => String(player?.userId || ""))
      .filter(Boolean);
    const displays = await resolvePlayerDisplays({
      discordClient,
      guildId,
      userIds,
      fetchMissing: false,
    });
    playerNames = {};
    for (const [id, info] of Object.entries(displays)) {
      if (typeof info?.name === "string" && info.name.trim()) {
        playerNames[id] = info.name.trim();
      }
    }
  }
  const applied = applyVisualCardAction(gameData, {
    action,
    deckName,
    count,
    cardId,
    direction,
    destination,
    targetUserId,
    winnerUserId,
    source,
    playerNames,
    actor,
    userId,
  });
  if (!applied.ok) {
    return errorBody(applied.error, applied.status, applied.content);
  }

  try {
    await persistGameData({
      discordClient,
      gameStore,
      guildId,
      channelId,
      gameData,
    });
  } catch (err) {
    logger?.log?.(
      `Failed to save visual-mode action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  return { status: 200, gameData, applied };
}

async function runVisualScoreActionOnce({
  scores,
  actor,
  guildId,
  channelId,
  userId,
  getGameData,
  discordClient,
  gameStore,
  logger,
}) {
  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) {
    return errorBody("no_game", 404);
  }

  let gameData = null;
  try {
    gameData = await loader(guildId, GAME_COLLECTION, channelId);
  } catch (err) {
    logger?.log?.(
      `Failed to load game for visual-mode action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  if (isMissingGame(gameData)) {
    return errorBody("no_game", 404);
  }

  if (!userIsPlayer(gameData, userId)) {
    return errorBody("not_a_player", 403);
  }

  const playerNames = await playerNamesForScoreUpdate(gameData, scores, {
    discordClient,
    guildId,
  });

  let applied;
  try {
    applied = applyVisualScoreAction(gameData, { scores, actor, playerNames });
  } catch (err) {
    logger?.log?.(
      `Failed to apply visual-mode scores: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  if (applied.changed) {
    try {
      await persistGameData({
        discordClient,
        gameStore,
        guildId,
        channelId,
        gameData,
      });
    } catch (err) {
      logger?.log?.(
        `Failed to save visual-mode action: ${err.message || err}`,
        "error"
      );
      return errorBody("action_failed", 500);
    }
  }

  return { status: 200, gameData, applied };
}

async function runVisualScoreAction({
  scores,
  user,
  member,
  guildId,
  channelId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  requestId,
  idempotency,
  gameChannelLock,
  fetchImpl,
  botToken,
  hostImageCache,
} = {}) {
  return runVisualCardAction({
    action: "scores",
    user,
    member,
    guildId,
    channelId,
    getGameData,
    getGuildData,
    discordClient,
    gameStore,
    logger,
    requestId,
    idempotency,
    gameChannelLock,
    fetchImpl,
    botToken,
    hostImageCache,
    idempotencyDetail: scoresIdempotencyKey(scores),
    mutateOnce: (ctx) =>
      runVisualScoreActionOnce({
        scores,
        ...ctx,
      }),
  });
}

function dicePoolErrorStatus(error) {
  if (error === "no_game" || error === "no_pools" || error === "pool_not_found" || error === "die_not_found" || error === "unknown_custom_die") {
    return 404;
  }
  return 400;
}

function applyVisualDicePoolAction(
  gameData,
  { action, poolId, dieId, zone, guildData, actor, rng } = {}
) {
  let result;
  if (action === "dicepool_roll") {
    result = DicePools.rollActive(gameData, {
      poolNameOrId: poolId,
      guildData,
      actor,
      displayName: actor?.displayName,
      rng,
    });
  } else if (action === "dicepool_move") {
    result = zone
      ? DicePools.moveDice(gameData, {
          poolNameOrId: poolId,
          selectors: [dieId],
          targetZone: zone,
          actor,
          displayName: actor?.displayName,
        })
      : DicePools.cycleDieZone(gameData, {
          poolNameOrId: poolId,
          dieId,
          actor,
          displayName: actor?.displayName,
        });
  } else if (action === "dicepool_reset") {
    result = DicePools.resetPool(gameData, {
      poolNameOrId: poolId,
      actor,
      displayName: actor?.displayName,
    });
  } else {
    return { ok: false, error: "invalid_action", status: 400 };
  }

  if (!result.ok) {
    return {
      ok: false,
      error: result.error || "action_failed",
      status: dicePoolErrorStatus(result.error),
      content: result.message,
    };
  }

  return {
    ok: true,
    content: result.summary,
    rolledDice: result.rolledDice || null,
    changed: true,
  };
}

async function runVisualDicePoolActionOnce({
  action,
  poolId,
  dieId,
  zone,
  actor,
  guildId,
  channelId,
  userId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  rng,
}) {
  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) {
    return errorBody("no_game", 404);
  }
  let gameData = null;
  try {
    gameData = await loader(guildId, GAME_COLLECTION, channelId);
  } catch (err) {
    logger?.log?.(
      `Failed to load game for visual-mode dice pool action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }
  if (isMissingGame(gameData)) {
    return errorBody("no_game", 404);
  }
  if (!userIsPlayer(gameData, userId)) {
    return errorBody("not_a_player", 403);
  }

  let guildData = null;
  if (action === "dicepool_roll") {
    try {
      guildData = await loadGuildData({
        getGuildData,
        discordClient,
        gameStore,
        guildId,
        logger,
      });
    } catch {
      guildData = null;
    }
  }

  const applied = applyVisualDicePoolAction(gameData, {
    action,
    poolId,
    dieId,
    zone,
    guildData,
    actor,
    rng,
  });
  if (!applied.ok) {
    return errorBody(applied.error, applied.status, applied.content);
  }

  try {
    await persistGameData({
      discordClient,
      gameStore,
      guildId,
      channelId,
      gameData,
    });
  } catch (err) {
    logger?.log?.(
      `Failed to save visual-mode dice pool action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  return { status: 200, gameData, applied };
}

async function runVisualDicePoolAction({
  action,
  poolId,
  dieId,
  zone,
  user,
  member,
  guildId,
  channelId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  requestId,
  idempotency,
  gameChannelLock,
  fetchImpl,
  botToken,
  hostImageCache,
  rng,
} = {}) {
  return runVisualCardAction({
    action,
    user,
    member,
    guildId,
    channelId,
    getGameData,
    getGuildData,
    discordClient,
    gameStore,
    logger,
    requestId,
    idempotency,
    gameChannelLock,
    fetchImpl,
    botToken,
    hostImageCache,
    idempotencyDetail: `${action}:${String(poolId || "")}:${String(dieId || "")}:${String(zone || "")}`,
    mutateOnce: (ctx) =>
      runVisualDicePoolActionOnce({
        action,
        poolId,
        dieId,
        zone,
        rng,
        ...ctx,
      }),
  });
}

function applyVisualTurnAction(
  gameData,
  { action, targetUserId, orderedUserIds, actor, userId, playerNames } = {}
) {
  if (action === "set_turn") {
    if (targetUserId === null) {
      const result = Turns.clearActivePlayer(gameData, {
        actor,
        actorDisplayName: actor?.displayName,
      });
      return {
        ok: true,
        content: result.content,
      };
    }
    const uid = typeof targetUserId === "string" ? targetUserId.trim() : "";
    if (!uid) {
      return {
        ok: false,
        error: "invalid_turn_target",
        status: 400,
      };
    }
    const result = Turns.setActivePlayer(gameData, {
      targetUserId: uid,
      actor,
      actorDisplayName: actor?.displayName,
      targetDisplayName: playerNames?.[uid],
    });
    if (!result.ok) {
      return {
        ok: false,
        error: "invalid_turn_target",
        status: 400,
      };
    }
    return {
      ok: true,
      content: result.content,
    };
  }
  if (action === "next_turn") {
    const result = Turns.advanceActivePlayer(gameData, {
      actor,
      actorDisplayName: actor?.displayName,
      fallbackFromUserId: userId,
      playerNames,
    });
    if (!result.ok) {
      return {
        ok: false,
        error: result.error || "action_failed",
        status: 400,
      };
    }
    return {
      ok: true,
      content: result.content,
    };
  }
  if (action === "set_order") {
    const result = Turns.setPlayerOrder(gameData, orderedUserIds, {
      actor,
      actorDisplayName: actor?.displayName,
      playerNames,
    });
    if (!result.ok) {
      const errorCode =
        result.error === "not_a_player"
          ? "invalid_turn_target"
          : result.error || "invalid_order";
      return {
        ok: false,
        error: errorCode,
        status: 400,
      };
    }
    return {
      ok: true,
      content: result.content,
    };
  }
  return { ok: false, error: "invalid_action", status: 400 };
}

async function runVisualTurnActionOnce({
  action,
  targetUserId,
  orderedUserIds,
  actor,
  guildId,
  channelId,
  userId,
  getGameData,
  discordClient,
  gameStore,
  logger,
}) {
  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) {
    return errorBody("no_game", 404);
  }
  let gameData = null;
  try {
    gameData = await loader(guildId, GAME_COLLECTION, channelId);
  } catch (err) {
    logger?.log?.(
      `Failed to load game for visual-mode turn action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }
  if (isMissingGame(gameData)) {
    return errorBody("no_game", 404);
  }
  if (!userIsPlayer(gameData, userId)) {
    return errorBody("not_a_player", 403);
  }

  let playerNames;
  if (Array.isArray(gameData?.players)) {
    const userIds = gameData.players
      .map((player) => String(player?.userId || ""))
      .filter(Boolean);
    const displays = await resolvePlayerDisplays({
      discordClient,
      guildId,
      userIds,
      fetchMissing: false,
    });
    playerNames = {};
    for (const [id, info] of Object.entries(displays)) {
      if (typeof info?.name === "string" && info.name.trim()) {
        playerNames[id] = info.name.trim();
      }
    }
  }

  const applied = applyVisualTurnAction(gameData, {
    action,
    targetUserId,
    orderedUserIds,
    actor,
    userId,
    playerNames,
  });
  if (!applied.ok) {
    return errorBody(applied.error, applied.status, applied.content);
  }

  try {
    await persistGameData({
      discordClient,
      gameStore,
      guildId,
      channelId,
      gameData,
    });
  } catch (err) {
    logger?.log?.(
      `Failed to save visual-mode turn action: ${err.message || err}`,
      "error"
    );
    return errorBody("action_failed", 500);
  }

  return { status: 200, gameData, applied };
}

async function runVisualTurnAction({
  action,
  targetUserId,
  orderedUserIds,
  user,
  member,
  guildId,
  channelId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  requestId,
  idempotency,
  gameChannelLock,
  channelPostQueue,
  fetchImpl,
  botToken,
  hostImageCache,
} = {}) {
  const idempotencyDetail =
    action === "set_order"
      ? `set_order:${Array.isArray(orderedUserIds) ? orderedUserIds.join(",") : ""}`
      : `${action}:${targetUserId ?? "clear"}`;
  return runVisualCardAction({
    action,
    user,
    member,
    guildId,
    channelId,
    getGameData,
    getGuildData,
    discordClient,
    gameStore,
    logger,
    requestId,
    idempotency,
    gameChannelLock,
    channelPostQueue,
    fetchImpl,
    botToken,
    hostImageCache,
    idempotencyDetail,
    mutateOnce: (ctx) =>
      runVisualTurnActionOnce({
        action,
        targetUserId,
        orderedUserIds,
        ...ctx,
      }),
  });
}

async function postRollToGameChannel({
  discordClient,
  channelId,
  actor,
  roll,
  logger,
}) {
  if (!discordClient) return false;
  const channel = await resolveDiscordChannel(discordClient, channelId);
  if (!channel || typeof channel.send !== "function") {
    logger?.log?.(
      `Visual-mode roll could not resolve Discord channel ${channelId}`,
      "warn"
    );
    return false;
  }
  const isCustomRoll = roll?.rollType === "custom";
  const embed = isCustomRoll
    ? DiceRolls.buildCustomRollEmbed({
        dieName: roll.customDieName,
        source: roll.source,
        count: 1,
        results: roll.results,
        total: roll.total,
        dieSides: roll.dieSides,
        rollerName: actor.displayName,
      })
    : DiceRolls.buildRollEmbed({
        expression: roll.expression,
        result: roll.result,
        rolled: roll.rolled,
        sides: roll.sides,
        rollerName: actor.displayName,
      });
  const content = isCustomRoll
    ? `${actor.displayName} rolled 1x ${roll.customDieName}`
    : `${actor.displayName} rolled ${roll.expression}`;
  try {
    await channel.send({
      content,
      embeds: [embed],
    });
    return true;
  } catch (err) {
    logger?.log?.(
      `Failed to post visual-mode roll to Discord channel ${channelId}: ${err.message || err}`,
      "warn"
    );
    return false;
  }
}

async function runVisualRollAction({
  sides,
  expression,
  customDie,
  user,
  member,
  guildId,
  channelId,
  getGameData,
  getGuildData,
  discordClient,
  gameStore,
  logger,
  requestId,
  idempotency,
  gameChannelLock,
  channelPostQueue,
  rng,
} = {}) {
  const hasCustomDie = customDie !== undefined && customDie !== null;
  const validCustomDie = hasCustomDie
    ? DiceRolls.parseCustomDieName(customDie)
    : null;
  const hasExpression =
    !hasCustomDie && expression !== undefined && expression !== null;
  const validExpression = hasExpression
    ? DiceRolls.parseRollExpression(expression)
    : null;
  const validSides =
    hasCustomDie || hasExpression ? null : DiceRolls.parseStandardDieSides(sides);
  if (hasCustomDie && validCustomDie == null) {
    return errorBody("invalid_custom_die", 400);
  }
  if (hasExpression && validExpression == null) {
    return errorBody("invalid_roll_expression", 400);
  }
  if (!hasCustomDie && !hasExpression && validSides == null) {
    return errorBody("invalid_die", 400);
  }
  const uid = String(user?.id || "").trim();
  const gid = String(guildId || "").trim();
  const cid = String(channelId || "").trim();
  if (!uid) return errorBody("unauthorized", 401);
  if (!gid) return errorBody("missing_guild", 400);
  if (!cid) return errorBody("missing_channel", 400);

  const actor = actorFromDiscordUser(user, member);
  const channelLock =
    gameChannelLock && typeof gameChannelLock.run === "function"
      ? gameChannelLock
      : defaultGameChannelLock;
  const postQueue =
    channelPostQueue && typeof channelPostQueue.enqueue === "function"
      ? channelPostQueue
      : defaultVisualChannelPostQueue;

  const execute = async () => {
    const outcome = await channelLock.run(gid, cid, async () => {
      const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
      if (!loader) {
        return errorBody("no_game", 404);
      }
      let gameData = null;
      try {
        gameData = await loader(gid, GAME_COLLECTION, cid);
      } catch (err) {
        logger?.log?.(
          `Failed to load game for visual-mode roll: ${err.message || err}`,
          "error"
        );
        return errorBody("action_failed", 500);
      }
      if (isMissingGame(gameData)) {
        return errorBody("no_game", 404);
      }
      if (!userIsPlayer(gameData, uid)) {
        return errorBody("not_a_player", 403);
      }
      let roll;
      if (hasCustomDie) {
        let foundDie = DiceRolls.findCustomDie(validCustomDie, gameData, null);
        if (!foundDie) {
          let guildData;
          try {
            guildData = await loadGuildData({
              getGuildData,
              discordClient,
              gameStore,
              guildId: gid,
              logger,
              throwOnError: true,
            });
          } catch {
            return errorBody("action_failed", 500);
          }
          foundDie = DiceRolls.findCustomDie(validCustomDie, null, guildData);
        }
        if (!foundDie) {
          return errorBody("unknown_custom_die", 404);
        }
        roll = DiceRolls.rollCustomDie(foundDie, { count: 1, rng });
        DiceRolls.recordCustomRoll(gameData, {
          actor,
          displayName: actor.displayName,
          count: 1,
          dieName: foundDie.name,
          source: foundDie.source,
          results: roll.results,
          total: roll.total,
        });
      } else {
        const rolled = DiceRolls.executeVisualRoll({
          sides: hasExpression ? undefined : validSides,
          expression: hasExpression ? validExpression : undefined,
          rng,
        });
        if (!rolled.ok) {
          return errorBody(rolled.error, 400);
        }
        roll = rolled.roll;
        DiceRolls.recordStandardRoll(gameData, {
          actor,
          displayName: actor.displayName,
          expression: roll.expression,
          rolled: roll.rolled,
          result: roll.result,
        });
      }
      try {
        await persistGameData({
          discordClient,
          gameStore,
          guildId: gid,
          channelId: cid,
          gameData,
        });
      } catch (err) {
        logger?.log?.(
          `Failed to save visual-mode roll: ${err.message || err}`,
          "error"
        );
        return errorBody("action_failed", 500);
      }
      return { status: 200, roll };
    });

    if (outcome.status !== 200) {
      return outcome;
    }

    const { roll } = outcome;
    if (discordClient) {
      trackLockedVisualAction(() =>
        postQueue.enqueue(gid, cid, () =>
          postRollToGameChannel({
            discordClient,
            channelId: cid,
            actor,
            roll,
            logger,
          })
        )
      );
    }
    return {
      status: 200,
      body: {
        ok: true,
        roll: {
          ...roll,
          rollerName: actor.displayName,
        },
        ...(discordClient ? {} : { channelPosted: false }),
      },
    };
  };

  if (idempotency && typeof idempotency.run === "function") {
    return idempotency.run(requestId, uid, gid, cid, execute, {
      action: "roll",
      detail: hasCustomDie
        ? `custom:${validCustomDie.toLowerCase()}`
        : hasExpression
          ? `expr:${validExpression}`
          : `d${validSides}`,
    });
  }
  return execute();
}

module.exports = {
  ACTION_ERROR_MESSAGES,
  ACTION_IDEMPOTENCY_MAX,
  DICEPOOL_ACTIONS,
  DRAFT_ACTIONS,
  SHOW_COALESCE_TTL_MS,
  TURN_ACTIONS,
  actorFromDiscordUser,
  applyVisualCardAction,
  applyVisualDicePoolAction,
  applyVisualDraftAction,
  applyVisualScoreAction,
  applyVisualTrickAction,
  applyVisualTurnAction,
  createActionIdempotencyCache,
  createGameChannelLock,
  createVisualChannelPostQueue,
  withGameDocumentLock,
  drainLockedVisualActions,
  parseVisualActionBody,
  parseVisualActionRequestId,
  postCommandToGameChannel,
  postRollToGameChannel,
  scoresIdempotencyKey,
  runVisualCardAction,
  runVisualDicePoolAction,
  runVisualRollAction,
  runVisualScoreAction,
  runVisualTurnAction,
  visualActionErrorMessage,
};
