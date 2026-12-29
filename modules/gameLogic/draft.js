"use strict";

const GameDB = require("../../db/anygame.js");
const GameHelper = require("../GlobalGameHelper");
const Shuffle = require("../../subcommands/cards/shuffle");

const VALID_DIRECTIONS = new Set(["asc", "desc"]);

function actorDisplayName(actor) {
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
  return {
    id: String(actor?.id || ""),
    username:
      typeof actor?.username === "string" && actor.username.trim()
        ? actor.username.trim()
        : actorDisplayName(actor),
  };
}

function ensureHands(player) {
  if (!player.hands || typeof player.hands !== "object" || Array.isArray(player.hands)) {
    player.hands = { main: [], draft: [] };
  }
  return player.hands;
}

function ensureMainHand(player) {
  const hands = ensureHands(player);
  if (!Array.isArray(hands.main)) {
    hands.main = [];
  }
  return hands.main;
}

function ensureDraftHand(player) {
  const hands = ensureHands(player);
  if (!Array.isArray(hands.draft)) {
    hands.draft = [];
  }
  return hands.draft;
}

function draftHandCount(player) {
  return Array.isArray(player?.hands?.draft) ? player.hands.draft.length : 0;
}

function drawPileLength(deck) {
  return Array.isArray(deck?.piles?.draw?.cards) ? deck.piles.draw.cards.length : 0;
}

function discardPileLength(deck) {
  return Array.isArray(deck?.piles?.discard?.cards)
    ? deck.piles.discard.cards.length
    : 0;
}

function cardIdOf(card) {
  return typeof card?.id === "string" ? card.id : String(card?.id ?? "");
}

function findCardIndex(cards, cardId) {
  const id = String(cardId || "");
  if (!id || !Array.isArray(cards)) return -1;
  return cards.findIndex((card) => cardIdOf(card) === id);
}

function playerOrder(player) {
  return Number.isFinite(Number(player?.order)) ? Number(player.order) : 0;
}

function sortedPlayers(gameData, direction = "asc") {
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  const dir = direction === "desc" ? -1 : 1;
  return [...players].sort((a, b) => (playerOrder(a) - playerOrder(b)) * dir);
}

function findPlayerByUserId(gameData, userId) {
  const uid = String(userId || "");
  if (!uid || !Array.isArray(gameData?.players)) return null;
  return gameData.players.find((player) => String(player?.userId) === uid) || null;
}

function resolvePlayerDisplayName(player, playerNames) {
  const uid = String(player?.userId || "");
  if (playerNames && typeof playerNames[uid] === "string" && playerNames[uid].trim()) {
    return playerNames[uid].trim();
  }
  if (typeof player?.name === "string" && player.name.trim()) {
    return player.name.trim();
  }
  return uid || "Player";
}

function readDraftMeta(gameData) {
  const raw = gameData?.draft;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { lastDirection: null, picksThisRound: {} };
  }
  const lastDirection = VALID_DIRECTIONS.has(raw.lastDirection)
    ? raw.lastDirection
    : null;
  const picksThisRound = {};
  if (
    raw.picksThisRound &&
    typeof raw.picksThisRound === "object" &&
    !Array.isArray(raw.picksThisRound)
  ) {
    for (const [uid, val] of Object.entries(raw.picksThisRound)) {
      const n = Number(val);
      if (uid && Number.isFinite(n) && n > 0) {
        picksThisRound[String(uid)] = Math.trunc(n);
      }
    }
  }
  return { lastDirection, picksThisRound };
}

function ensureDraftMeta(gameData) {
  const meta = readDraftMeta(gameData);
  gameData.draft = {
    lastDirection: meta.lastDirection,
    picksThisRound: meta.picksThisRound,
  };
  return gameData.draft;
}

function isDraftActive(gameData) {
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  return players.some((player) => draftHandCount(player) > 0);
}

function copyCards(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((card) => card && typeof card === "object" && !Array.isArray(card))
    .map((card) => ({ ...card }));
}

/**
 * Deal `count` cards round-robin to each player's `hands.draft`, auto-shuffling
 * the discard pile when draw runs out. Refuses to overwrite an active draft.
 */
function dealDraft(gameData, { deck, count, actor, playerNames } = {}) {
  const players = sortedPlayers(gameData, "asc");
  if (players.length < 1) {
    return {
      ok: false,
      error: "no_players",
      dealCount: 0,
      wasShuffled: false,
      content: "There are no players in this game.",
    };
  }

  const cardCount = Number(count);
  if (!Number.isInteger(cardCount) || cardCount < 1 || cardCount > 1000) {
    return {
      ok: false,
      error: "invalid_count",
      dealCount: 0,
      wasShuffled: false,
      content: "Enter a whole number from 1 to 1000.",
    };
  }

  if (isDraftActive(gameData)) {
    return {
      ok: false,
      error: "draft_already_active",
      dealCount: 0,
      wasShuffled: false,
      content: "A draft is already in progress. Finish the current draft before dealing a new one.",
    };
  }

  if (!deck || drawPileLength(deck) + discardPileLength(deck) < 1) {
    return {
      ok: false,
      error: "no_cards_to_deal",
      dealCount: 0,
      wasShuffled: false,
      content: "No cards to deal.",
    };
  }

  for (const player of players) {
    ensureHands(player).draft = [];
  }

  let dealCount = 0;
  let wasShuffled = false;

  dealLoop: for (let i = 0; i < cardCount; i++) {
    for (const player of players) {
      if (drawPileLength(deck) < 1) {
        if (discardPileLength(deck) > 0) {
          Shuffle.DoShuffle(deck);
          wasShuffled = true;
        }
      }
      if (drawPileLength(deck) < 1) {
        break dealLoop;
      }
      const card = deck.piles.draw.cards.shift();
      ensureDraftHand(player).push(card);
      dealCount++;
    }
  }

  const meta = ensureDraftMeta(gameData);
  meta.picksThisRound = {};

  const displayName = actorDisplayName(actor);
  const playerDrafts = players.map((player) => ({
    userId: String(player.userId),
    displayName: resolvePlayerDisplayName(player, playerNames),
    draftHandSize: draftHandCount(player),
  }));

  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      GameDB.ACTION_TYPES.DEAL,
      `${displayName} dealt ${dealCount} cards for drafting (${cardCount} per player)`,
      {
        deckName: deck.name,
        cardsPerPlayer: cardCount,
        totalCardsDealt: dealCount,
        playersReceived: players.length,
        playerDrafts,
        action: "draft deal to all players",
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record draft deal in history:", error);
  }

  return {
    ok: true,
    error: null,
    dealCount,
    wasShuffled,
    content: `Dealt out a total of ${dealCount} cards.`,
  };
}

/**
 * Move 1 card from `player.hands.draft` to `player.hands.main`.
 * Records privacy-safe history and computes `readyToPass` and `draftComplete`.
 */
function takeDraftCard(gameData, { player, cardId, actor } = {}) {
  if (!player) {
    return {
      ok: false,
      error: "not_a_player",
      content: "You're not a player in this game.",
    };
  }
  const draft = ensureDraftHand(player);
  const index = findCardIndex(draft, cardId);
  if (index === -1) {
    return {
      ok: false,
      error: "card_not_in_draft",
      content: "You don't seem to have that card to draft.",
    };
  }

  const [card] = draft.splice(index, 1);
  ensureMainHand(player).push(card);

  const meta = ensureDraftMeta(gameData);
  const uid = String(player.userId || "");
  if (uid) {
    meta.picksThisRound[uid] = (meta.picksThisRound[uid] || 0) + 1;
  }

  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  const counts = players.map((p) => draftHandCount(p));
  const draftComplete = players.length > 0 && counts.every((c) => c === 0);
  const readyToPass =
    !draftComplete &&
    players.length > 0 &&
    counts[0] > 0 &&
    counts.every((c) => c === counts[0]);

  if (draftComplete) {
    meta.picksThisRound = {};
  }

  const displayName = actorDisplayName(actor);
  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      GameDB.ACTION_TYPES.TAKE,
      `${displayName} drafted a card.`,
      { cardId: card.id },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record draft take in history:", error);
  }

  return {
    ok: true,
    error: null,
    card,
    readyToPass,
    draftComplete,
    content: `${displayName} has drafted a card!`,
  };
}

/**
 * Move 1 card from `player.hands.main` back to `player.hands.draft`.
 * Records privacy-safe history (never naming the card).
 */
function returnDraftCard(gameData, { player, cardId, actor } = {}) {
  if (!player) {
    return {
      ok: false,
      error: "not_a_player",
      content: "You're not a player in this game.",
    };
  }
  const main = ensureMainHand(player);
  const index = findCardIndex(main, cardId);
  if (index === -1) {
    return {
      ok: false,
      error: "card_not_in_hand",
      content: "You don't have that card.",
    };
  }

  const [card] = main.splice(index, 1);
  const draft = ensureDraftHand(player);
  draft.push(card);

  const meta = ensureDraftMeta(gameData);
  const uid = String(player.userId || "");
  if (uid && meta.picksThisRound[uid]) {
    meta.picksThisRound[uid] = Math.max(0, meta.picksThisRound[uid] - 1);
    if (meta.picksThisRound[uid] === 0) {
      delete meta.picksThisRound[uid];
    }
  }

  const displayName = actorDisplayName(actor);
  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      GameDB.ACTION_TYPES.RETURN,
      `${displayName} returned a card to the draft pack`,
      {
        cardId: card.id,
        playerUserId: String(player.userId || ""),
        mainHandSizeBefore: main.length + 1,
        mainHandSizeAfter: main.length,
        draftHandSizeBefore: draft.length - 1,
        draftHandSizeAfter: draft.length,
        action: "main hand to draft hand",
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record draft return in history:", error);
  }

  return {
    ok: true,
    error: null,
    card,
    content: `${displayName} returned a card to the draft pack`,
  };
}

/**
 * Rotate every seated player's `hands.draft` by `player.order` in `direction`
 * (`"asc"` = clockwise, `"desc"` = counter-clockwise).
 */
function passDraftHands(gameData, { direction, actor, playerNames } = {}) {
  const dir = String(direction || "").trim().toLowerCase();
  if (!VALID_DIRECTIONS.has(dir)) {
    return {
      ok: false,
      error: "invalid_direction",
      content: "I don't know how to pass in that direction",
    };
  }

  const ordered = sortedPlayers(gameData, dir);
  if (ordered.length < 1) {
    return {
      ok: false,
      error: "no_players",
      content: "There are no players in this game.",
    };
  }

  if (!isDraftActive(gameData)) {
    return {
      ok: false,
      error: "no_active_draft",
      content: "There is no active draft to pass.",
    };
  }

  for (const player of ordered) {
    ensureDraftHand(player);
  }

  if (ordered.length > 1) {
    let prevHand = ordered[0].hands.draft;
    for (let i = 1; i < ordered.length; i++) {
      const currentHand = ordered[i].hands.draft;
      ordered[i].hands.draft = prevHand;
      prevHand = currentHand;
    }
    ordered[0].hands.draft = prevHand;
  }

  const meta = ensureDraftMeta(gameData);
  meta.lastDirection = dir;
  meta.picksThisRound = {};

  const displayName = actorDisplayName(actor);
  const directionLabel = dir === "asc" ? "clockwise" : "counter-clockwise";
  const directionTitle = dir === "asc" ? "Clockwise" : "Counter-Clockwise";
  const allPlayers = sortedPlayers(gameData, "asc");
  const playerInfo = allPlayers.map((player) => ({
    userId: String(player.userId),
    displayName: resolvePlayerDisplayName(player, playerNames),
    draftHandSize: draftHandCount(player),
  }));

  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      GameDB.ACTION_TYPES.PASS,
      `${displayName} passed draft hands ${directionLabel} to all players`,
      {
        direction: directionLabel,
        directionCode: dir,
        playersAffected: allPlayers.length,
        playerInfo,
        action: "draft hand rotation",
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record draft pass in history:", error);
  }

  const mentions = allPlayers.map((p) => `<@${p.userId}>`).join(" ");
  const content = `New Draft Round Has Started! Draft Round Passed ${directionTitle}\n${mentions}${mentions ? " " : ""}`;

  return {
    ok: true,
    error: null,
    direction: dir,
    directionLabel,
    content,
  };
}

/**
 * Viewer-scoped draft summary for `/visual` snapshots.
 * Exposes ONLY the viewer's own `hands.draft` (never other players' cards).
 */
function summarizeDraft(gameData, viewerUserId) {
  const uid = String(viewerUserId || "");
  const players = sortedPlayers(gameData, "asc");
  const meta = readDraftMeta(gameData);
  const counts = players.map((player) => draftHandCount(player));
  const active = counts.some((c) => c > 0);
  const maxCount = counts.length > 0 ? Math.max(...counts) : 0;
  const allEqual = counts.length > 0 && counts.every((c) => c === counts[0]);
  const anyPicked = players.some((player) => {
    const playerId = String(player?.userId || "");
    return playerId && (meta.picksThisRound[playerId] || 0) > 0;
  });
  const readyToPass = active && allEqual && anyPicked;

  const viewer = uid ? findPlayerByUserId(gameData, uid) : null;
  const cards = active && viewer ? copyCards(viewer.hands?.draft) : [];

  return {
    active,
    cards,
    readyToPass,
    lastDirection: meta.lastDirection,
    players: players.map((player, index) => {
      const playerId = String(player?.userId || "");
      const count = counts[index];
      const pickedCount = meta.picksThisRound[playerId] || 0;
      const status =
        active && (pickedCount > 0 || count < maxCount) ? "picked" : "waiting";
      return {
        userId: playerId,
        draftCount: count,
        status,
      };
    }),
  };
}

module.exports = {
  dealDraft,
  isDraftActive,
  passDraftHands,
  readDraftMeta,
  returnDraftCard,
  summarizeDraft,
  takeDraftCard,
};
