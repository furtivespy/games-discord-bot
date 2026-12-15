"use strict";

const { shuffle } = require("lodash");
const GameDB = require("../../db/anygame.js");
const GameHelper = require("../GlobalGameHelper");

const TRICK_ACTION_TYPES = Object.freeze({
  COLLECT: "trick_collect",
  UNDO: "trick_undo",
  END_ROUND: "trick_end_round",
});

const TRICK_SOURCES = Object.freeze({
  BOARD: "board",
  PLAYAREAS: "playareas",
});

function defaultTricksState() {
  return {
    round: 1,
    source: TRICK_SOURCES.BOARD,
    leadWinner: false,
    enabled: false,
    won: {},
    playerNames: {},
    lastCollect: null,
  };
}

function normalizeSource(value, fallback = TRICK_SOURCES.BOARD) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === TRICK_SOURCES.PLAYAREAS) return TRICK_SOURCES.PLAYAREAS;
  if (raw === TRICK_SOURCES.BOARD) return TRICK_SOURCES.BOARD;
  return fallback;
}

function readTricksState(gameData) {
  const raw = gameData?.tricks;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaultTricksState();
  }
  const round =
    Number.isInteger(raw.round) && raw.round >= 1 ? raw.round : 1;
  const source = normalizeSource(raw.source, TRICK_SOURCES.BOARD);
  const leadWinner = Boolean(raw.leadWinner);
  const enabled = Boolean(raw.enabled);
  const won =
    raw.won && typeof raw.won === "object" && !Array.isArray(raw.won)
      ? raw.won
      : {};
  const playerNames =
    raw.playerNames &&
    typeof raw.playerNames === "object" &&
    !Array.isArray(raw.playerNames)
      ? raw.playerNames
      : {};
  const lastCollect =
    raw.lastCollect &&
    typeof raw.lastCollect === "object" &&
    !Array.isArray(raw.lastCollect)
      ? raw.lastCollect
      : null;
  return { round, source, leadWinner, enabled, won, playerNames, lastCollect };
}

function ensureTricksState(gameData) {
  const state = readTricksState(gameData);
  gameData.tricks = {
    round: state.round,
    source: state.source,
    leadWinner: state.leadWinner,
    enabled: state.enabled,
    won: state.won,
    playerNames: state.playerNames,
    lastCollect: state.lastCollect,
  };
  return gameData.tricks;
}

function totalTricksWon(gameData) {
  const { won } = readTricksState(gameData);
  let total = 0;
  for (const list of Object.values(won)) {
    if (Array.isArray(list)) total += list.length;
  }
  return total;
}

function tricksWonCount(gameData, userId) {
  const uid = String(userId || "");
  if (!uid) return 0;
  const { won } = readTricksState(gameData);
  const list = won[uid];
  return Array.isArray(list) ? list.length : 0;
}

function isTricksActive(gameData) {
  const raw = gameData?.tricks;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const state = readTricksState(gameData);
  return (
    state.enabled ||
    state.round > 1 ||
    state.lastCollect != null ||
    totalTricksWon(gameData) > 0
  );
}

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

function sortedPlayers(gameData) {
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  return [...players].sort(
    (a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0)
  );
}

function findPlayerByUserId(gameData, userId) {
  const uid = String(userId || "");
  if (!uid || !Array.isArray(gameData?.players)) return null;
  return (
    gameData.players.find((player) => String(player?.userId) === uid) || null
  );
}

function resolveDisplayName(gameData, userId, playerNames, fallback = null) {
  const uid = String(userId || "");
  if (!uid) return fallback || "unknown";
  if (playerNames && typeof playerNames[uid] === "string" && playerNames[uid].trim()) {
    return playerNames[uid].trim();
  }
  const seated = findPlayerByUserId(gameData, uid);
  if (typeof seated?.name === "string" && seated.name.trim()) {
    return seated.name.trim();
  }
  const stored = readTricksState(gameData).playerNames[uid];
  if (typeof stored === "string" && stored.trim()) {
    return stored.trim();
  }
  if (typeof fallback === "string" && fallback.trim()) {
    return fallback.trim();
  }
  return uid;
}

function cardShortName(card) {
  try {
    const Formatter = require("../GameFormatter");
    return Formatter.cardShortName(card);
  } catch {
    const name = typeof card?.name === "string" ? card.name.trim() : "";
    return name || "card";
  }
}

function isBoardPlayHistoryEntry(entry) {
  const destType = String(entry?.details?.destinationType || "").toLowerCase();
  const destName = String(entry?.details?.destination || "").toLowerCase();
  if (destType === "gameboard" || destName === "game board") return true;
  // Also accept generic play entries if destinationType was omitted.
  if (
    entry?.action?.type === GameDB.ACTION_TYPES.PLAY &&
    !destType &&
    !destName
  ) {
    return true;
  }
  return false;
}

function historyEntryMatchesCardId(entry, cardId) {
  if (!cardId) return false;
  if (String(entry?.details?.cardId || "") === cardId) return true;
  const ids = entry?.details?.cardIds;
  if (Array.isArray(ids)) {
    return ids.some((id) => String(id || "") === cardId);
  }
  return false;
}

function resolveCardAttribution(
  gameData,
  card,
  { source = TRICK_SOURCES.BOARD, ownerUserId = null, playerNames = null } = {}
) {
  const cardId = String(card?.id || "");
  const history = Array.isArray(gameData?.history) ? gameData.history : [];

  if (source === TRICK_SOURCES.PLAYAREAS) {
    if (cardId) {
      for (let i = history.length - 1; i >= 0; i--) {
        const entry = history[i];
        if (!historyEntryMatchesCardId(entry, cardId)) continue;
        const destType = String(entry?.details?.destinationType || "").toLowerCase();
        if (destType === "playarea" && entry?.actor?.userId) {
          const uid = String(entry.actor.userId);
          return {
            playedBy: uid,
            playedByName: resolveDisplayName(
              gameData,
              uid,
              playerNames,
              entry.actor.displayName || entry.actor.username
            ),
          };
        }
      }
    }
    if (ownerUserId) {
      const uid = String(ownerUserId);
      return {
        playedBy: uid,
        playedByName: resolveDisplayName(gameData, uid, playerNames),
      };
    }
    return { playedBy: null, playedByName: "unknown" };
  }

  if (cardId) {
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i];
      if (!historyEntryMatchesCardId(entry, cardId)) continue;
      if (!isBoardPlayHistoryEntry(entry)) continue;
      const uid = entry?.actor?.userId ? String(entry.actor.userId) : null;
      if (uid) {
        return {
          playedBy: uid,
          playedByName: resolveDisplayName(
            gameData,
            uid,
            playerNames,
            entry.actor.displayName || entry.actor.username
          ),
        };
      }
    }
  }

  return { playedBy: null, playedByName: "unknown" };
}

function previewCurrentTrick(gameData, { source, playerNames } = {}) {
  const state = readTricksState(gameData);
  const actualSource = normalizeSource(source, state.source);
  const items = [];

  if (actualSource === TRICK_SOURCES.PLAYAREAS) {
    for (const player of sortedPlayers(gameData)) {
      const playArea = Array.isArray(player?.playArea) ? player.playArea : [];
      const ownerId = String(player?.userId || "");
      for (const card of playArea) {
        if (!card || typeof card !== "object") continue;
        const attr = resolveCardAttribution(gameData, card, {
          source: TRICK_SOURCES.PLAYAREAS,
          ownerUserId: ownerId,
          playerNames,
        });
        items.push({
          card,
          cardId: String(card.id || ""),
          cardName: cardShortName(card),
          playedBy: attr.playedBy,
          playedByName: attr.playedByName,
          fromUserId: ownerId,
        });
      }
    }
  } else {
    const board = Array.isArray(gameData?.gameBoard) ? gameData.gameBoard : [];
    for (const card of board) {
      if (!card || typeof card !== "object") continue;
      const attr = resolveCardAttribution(gameData, card, {
        source: TRICK_SOURCES.BOARD,
        playerNames,
      });
      items.push({
        card,
        cardId: String(card.id || ""),
        cardName: cardShortName(card),
        playedBy: attr.playedBy,
        playedByName: attr.playedByName,
        fromUserId: null,
      });
    }
  }

  return { source: actualSource, cards: items };
}

function nextTrickNumber(tricks) {
  let maxN = 0;
  for (const list of Object.values(tricks.won || {})) {
    if (!Array.isArray(list)) continue;
    for (const trick of list) {
      const n = Number(trick?.n) || 0;
      if (n > maxN) maxN = n;
    }
  }
  return maxN + 1;
}

function formatCountsLine(gameData, playerNames) {
  const state = readTricksState(gameData);
  const seated = sortedPlayers(gameData);
  const seatedIds = new Set(seated.map((p) => String(p.userId)));
  const parts = seated.map((p) => {
    const uid = String(p.userId);
    const name = resolveDisplayName(gameData, uid, playerNames);
    const count = tricksWonCount(gameData, uid);
    return `${name} ${count}`;
  });
  for (const [uid, list] of Object.entries(state.won)) {
    if (seatedIds.has(uid) || !Array.isArray(list) || list.length === 0) continue;
    const storedName =
      state.playerNames[uid] || list[0]?.winnerName || uid;
    parts.push(`${storedName} (removed) ${list.length}`);
  }
  return `Tricks (Round ${state.round}): ${parts.join(" · ")}`;
}

function formatCardPlayList(items) {
  return items
    .map((item) => `${item.playedByName || "unknown"}: ${item.cardName}`)
    .join(" · ");
}

/**
 * Collect all cards from the Game Board (or every player's Play Area when
 * `source: "playareas"`) into `winnerUserId`'s face-down tricks pile.
 */
function collectTrick(
  gameData,
  { winnerUserId, source, actor, playerNames } = {}
) {
  const actorId = String(actor?.id || "");
  if (!findPlayerByUserId(gameData, actorId)) {
    return {
      ok: false,
      error: "not_a_player",
      content: "You're not a player in this game.",
    };
  }

  const winnerId = String(winnerUserId || "").trim();
  const winner = findPlayerByUserId(gameData, winnerId);
  if (!winner) {
    return {
      ok: false,
      error: "invalid_winner",
      content: "That player is not seated in this game.",
    };
  }

  const preview = previewCurrentTrick(gameData, { source, playerNames });
  const actualSource = preview.source;
  if (preview.cards.length === 0) {
    if (actualSource === TRICK_SOURCES.PLAYAREAS) {
      return {
        ok: false,
        error: "empty_playareas",
        content: "No cards in play areas to collect.",
      };
    }
    return {
      ok: false,
      error: "empty_board",
      content: "No cards on the board to collect.",
    };
  }

  const tricks = ensureTricksState(gameData);
  tricks.enabled = true;

  if (actualSource === TRICK_SOURCES.PLAYAREAS) {
    for (const player of sortedPlayers(gameData)) {
      player.playArea = [];
    }
  } else {
    gameData.gameBoard = [];
  }

  const trickNumber = nextTrickNumber(tricks);
  const winnerName = resolveDisplayName(gameData, winnerId, playerNames);
  const collectedAt = new Date().toISOString();

  tricks.playerNames[winnerId] = winnerName;
  for (const item of preview.cards) {
    if (item.playedBy && item.playedByName && item.playedByName !== "unknown") {
      tricks.playerNames[item.playedBy] = item.playedByName;
    }
  }

  const trickRecord = {
    n: trickNumber,
    round: tricks.round,
    winnerId,
    winnerName,
    collectedBy: actorId,
    collectedAt,
    source: actualSource,
    cards: preview.cards.map((item) => ({
      card: item.card,
      playedBy: item.playedBy,
      playedByName: item.playedByName,
    })),
  };

  if (!Array.isArray(tricks.won[winnerId])) {
    tricks.won[winnerId] = [];
  }
  tricks.won[winnerId].push(trickRecord);

  tricks.lastCollect = {
    trickNumber,
    round: tricks.round,
    winnerId,
    winnerName,
    source: actualSource,
    cards: preview.cards.map((item) => ({
      card: item.card,
      playedBy: item.playedBy,
      playedByName: item.playedByName,
      fromUserId: item.fromUserId,
    })),
  };

  const displayName = actorDisplayName(actor);
  const cardsSummary = formatCardPlayList(preview.cards);
  const sourceNote =
    actualSource === TRICK_SOURCES.PLAYAREAS ? " (from play areas)" : "";

  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      TRICK_ACTION_TYPES.COLLECT,
      `${displayName} collected Trick #${trickNumber}${sourceNote} for ${winnerName}: ${cardsSummary}`,
      {
        trickNumber,
        round: tricks.round,
        winnerId,
        winnerName,
        source: actualSource,
        cards: preview.cards.map((item) => ({
          cardId: item.cardId,
          cardName: item.cardName,
          playedBy: item.playedBy,
        })),
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record trick collect in history:", error);
  }

  const countsLine = formatCountsLine(gameData, playerNames);
  const lines = [
    `**Trick #${trickNumber}${sourceNote}:** ${cardsSummary} → won by **${winnerName}**`,
    countsLine,
  ];
  const leadWinnerPing = tricks.leadWinner
    ? `<@${winnerId}>, you lead next!`
    : null;
  if (leadWinnerPing) {
    lines.push(leadWinnerPing);
  }

  return {
    ok: true,
    error: null,
    trick: trickRecord,
    countsLine,
    leadWinnerPing,
    content: lines.join("\n"),
  };
}

/**
 * Undo the most recent trick collect, restoring cards to the Game Board or
 * their original Play Areas. Only the most recent collect can be undone.
 */
function undoLastCollect(gameData, { actor, playerNames } = {}) {
  const actorId = String(actor?.id || "");
  if (!findPlayerByUserId(gameData, actorId)) {
    return {
      ok: false,
      error: "not_a_player",
      content: "You're not a player in this game.",
    };
  }

  const state = readTricksState(gameData);
  if (!state.lastCollect) {
    return {
      ok: false,
      error: "nothing_to_undo",
      content: "There is no collected trick to undo.",
    };
  }

  const tricks = ensureTricksState(gameData);
  const last = tricks.lastCollect;
  const winnerId = String(last.winnerId || "");
  const winnerList = Array.isArray(tricks.won[winnerId])
    ? tricks.won[winnerId]
    : [];

  let removedIndex = -1;
  for (let i = winnerList.length - 1; i >= 0; i--) {
    if (
      winnerList[i]?.n === last.trickNumber &&
      winnerList[i]?.round === last.round
    ) {
      removedIndex = i;
      break;
    }
  }
  if (removedIndex !== -1) {
    winnerList.splice(removedIndex, 1);
  }

  const restoredCards = Array.isArray(last.cards) ? last.cards : [];
  let restoredToPlayAreas = 0;
  let restoredToBoard = 0;
  if (last.source === TRICK_SOURCES.PLAYAREAS) {
    for (const item of restoredCards) {
      if (!item?.card) continue;
      const targetPlayer = item.fromUserId
        ? findPlayerByUserId(gameData, item.fromUserId)
        : null;
      if (targetPlayer) {
        if (!Array.isArray(targetPlayer.playArea)) targetPlayer.playArea = [];
        targetPlayer.playArea.push(item.card);
        restoredToPlayAreas++;
      } else {
        if (!Array.isArray(gameData.gameBoard)) gameData.gameBoard = [];
        gameData.gameBoard.push(item.card);
        restoredToBoard++;
      }
    }
  } else {
    if (!Array.isArray(gameData.gameBoard)) gameData.gameBoard = [];
    for (const item of restoredCards) {
      if (item?.card) {
        gameData.gameBoard.push(item.card);
        restoredToBoard++;
      }
    }
  }

  tricks.lastCollect = null;

  const displayName = actorDisplayName(actor);
  const winnerName = resolveDisplayName(
    gameData,
    winnerId,
    playerNames,
    last.winnerName
  );
  const destinationLabel =
    last.source === TRICK_SOURCES.PLAYAREAS
      ? restoredToBoard > 0
        ? restoredToPlayAreas > 0
          ? "play areas and the Game Board"
          : "the Game Board"
        : "play areas"
      : "the Game Board";

  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      TRICK_ACTION_TYPES.UNDO,
      `${displayName} undid Trick #${last.trickNumber} (returned ${restoredCards.length} card(s) to ${destinationLabel})`,
      {
        trickNumber: last.trickNumber,
        round: last.round,
        winnerId,
        winnerName,
        source: last.source,
        cards: restoredCards.map((item) => ({
          cardId: String(item?.card?.id || ""),
          cardName: cardShortName(item?.card),
          playedBy: item?.playedBy ?? null,
        })),
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record trick undo in history:", error);
  }

  const countsLine = formatCountsLine(gameData, playerNames);
  const content = [
    `${displayName} undid **Trick #${last.trickNumber}** (was won by **${winnerName}**) and returned ${restoredCards.length} card(s) to ${destinationLabel}.`,
    countsLine,
  ].join("\n");

  return {
    ok: true,
    error: null,
    undone: last,
    content,
  };
}

/**
 * Read-only summary of tricks won in the current round. Cards stay hidden
 * unless `showCards` is true.
 */
function formatTrickSummary(
  gameData,
  { showCards = false, playerNames } = {}
) {
  const state = readTricksState(gameData);
  const seated = sortedPlayers(gameData);
  const seatedIds = new Set(seated.map((p) => String(p.userId)));
  const rows = [];

  for (const player of seated) {
    const uid = String(player.userId);
    const list = Array.isArray(state.won[uid]) ? state.won[uid] : [];
    rows.push({
      userId: uid,
      name: resolveDisplayName(gameData, uid, playerNames),
      removed: false,
      count: list.length,
      tricks: list,
    });
  }

  for (const [uid, list] of Object.entries(state.won)) {
    if (seatedIds.has(uid) || !Array.isArray(list) || list.length === 0) continue;
    rows.push({
      userId: uid,
      name: state.playerNames[uid] || list[0]?.winnerName || uid,
      removed: true,
      count: list.length,
      tricks: list,
    });
  }

  const totalTricks = rows.reduce((sum, r) => sum + r.count, 0);
  const lines = [`**Round ${state.round} Trick Summary** (${totalTricks} trick${totalTricks === 1 ? "" : "s"} won)`];

  if (rows.length === 0) {
    lines.push("No players in this game.");
  } else {
    for (const row of rows) {
      const label = row.removed ? `${row.name} *(removed)*` : row.name;
      const trickWord = row.count === 1 ? "trick" : "tricks";
      lines.push(`• **${label}**: ${row.count} ${trickWord}`);
      if (showCards && row.tricks.length > 0) {
        for (const trick of row.tricks) {
          const cardsText = (trick.cards || [])
            .map((entry) => {
              const who = entry.playedBy
                ? resolveDisplayName(
                    gameData,
                    entry.playedBy,
                    playerNames,
                    entry.playedByName
                  )
                : entry.playedByName || "unknown";
              return `${who}: ${cardShortName(entry.card)}`;
            })
            .join(" · ");
          lines.push(`  - Trick #${trick.n}: ${cardsText}`);
        }
      }
    }
  }

  return {
    round: state.round,
    totalTricks,
    rows,
    content: lines.join("\n"),
  };
}

function findDeckByName(gameData, name) {
  const decks = Array.isArray(gameData?.decks) ? gameData.decks : [];
  return decks.find((deck) => deck?.name === name) || null;
}

/**
 * End the current round: capture the round summary, return all trick-pile
 * cards and any cards left on the Game Board to their origin decks, reshuffle
 * affected decks, reset trick piles, and increment the round number.
 */
function endRound(gameData, { actor, playerNames } = {}) {
  const actorId = String(actor?.id || "");
  if (!findPlayerByUserId(gameData, actorId)) {
    return {
      ok: false,
      error: "not_a_player",
      content: "You're not a player in this game.",
    };
  }

  const tricks = ensureTricksState(gameData);
  tricks.enabled = true;
  const finishedRound = tricks.round;
  const summary = formatTrickSummary(gameData, {
    showCards: false,
    playerNames,
  });

  const cardsToReturn = [];
  for (const list of Object.values(tricks.won)) {
    if (!Array.isArray(list)) continue;
    for (const trick of list) {
      for (const entry of trick?.cards || []) {
        if (entry?.card) cardsToReturn.push(entry.card);
      }
    }
  }

  const boardCards = Array.isArray(gameData.gameBoard)
    ? gameData.gameBoard
    : [];
  const clearedBoardCount = boardCards.length;
  for (const card of boardCards) {
    if (card) cardsToReturn.push(card);
  }
  gameData.gameBoard = [];

  const touchedDecks = new Set();
  let returnedCardCount = 0;
  for (const card of cardsToReturn) {
    const deck = findDeckByName(gameData, card.origin);
    if (deck?.piles?.draw && Array.isArray(deck.piles.draw.cards)) {
      deck.piles.draw.cards.push(card);
      touchedDecks.add(deck.name);
      returnedCardCount++;
    }
  }

  for (const deckName of touchedDecks) {
    const deck = findDeckByName(gameData, deckName);
    if (deck?.piles?.draw && Array.isArray(deck.piles.draw.cards)) {
      deck.piles.draw.cards = shuffle(deck.piles.draw.cards);
    }
  }

  tricks.won = {};
  tricks.lastCollect = null;
  tricks.round = finishedRound + 1;

  const decksReshuffled = [...touchedDecks];
  const displayName = actorDisplayName(actor);

  try {
    GameHelper.recordMove(
      gameData,
      recordActor(actor),
      GameDB.ACTION_CATEGORIES.CARD,
      TRICK_ACTION_TYPES.END_ROUND,
      `${displayName} ended Round ${finishedRound} (${summary.totalTricks} tricks, ${returnedCardCount} card(s) returned and reshuffled)`,
      {
        round: finishedRound,
        nextRound: tricks.round,
        totalTricks: summary.totalTricks,
        returnedCardCount,
        clearedBoardCount,
        decksReshuffled,
      },
      displayName
    );
  } catch (error) {
    console.warn("Failed to record trick end round in history:", error);
  }

  const deckNote =
    decksReshuffled.length > 0
      ? `Returned ${returnedCardCount} card(s) and reshuffled: ${decksReshuffled.join(", ")}.`
      : "No trick or board cards needed returning.";

  const content = [
    summary.content,
    "",
    `${deckNote} Starting **Round ${tricks.round}**.`,
  ].join("\n");

  return {
    ok: true,
    error: null,
    finishedRound,
    nextRound: tricks.round,
    returnedCardCount,
    clearedBoardCount,
    decksReshuffled,
    content,
  };
}

/**
 * Configure trick-taking options (`lead`: 'winner' | 'off', `source`: 'board' | 'playareas').
 */
function configureTricks(gameData, { lead, source } = {}) {
  const tricks = ensureTricksState(gameData);
  tricks.enabled = true;

  if (lead === "winner") {
    tricks.leadWinner = true;
  } else if (lead === "off") {
    tricks.leadWinner = false;
  }

  if (source === TRICK_SOURCES.BOARD || source === TRICK_SOURCES.PLAYAREAS) {
    tricks.source = source;
  }

  const sourceLabel =
    tricks.source === TRICK_SOURCES.PLAYAREAS ? "Play Areas" : "Game Board";
  const leadLabel = tricks.leadWinner ? "Winner leads (ping on)" : "Off";

  return {
    ok: true,
    tricks,
    content: `Trick settings (Round ${tricks.round}): default source **${sourceLabel}** · winner-leads ping **${leadLabel}**.`,
  };
}

/**
 * Remove any cards belonging to `deckName` from trick piles (used by `/cards deck recall`).
 */
function removeDeckCardsFromTricks(gameData, deckName) {
  if (!gameData?.tricks || !deckName) return 0;
  const tricks = ensureTricksState(gameData);
  let removed = 0;

  for (const [uid, list] of Object.entries(tricks.won)) {
    if (!Array.isArray(list)) continue;
    const nextList = [];
    for (const trick of list) {
      const kept = (trick?.cards || []).filter((entry) => {
        if (entry?.card?.origin === deckName) {
          removed++;
          return false;
        }
        return true;
      });
      if (kept.length > 0) {
        trick.cards = kept;
        nextList.push(trick);
      }
    }
    tricks.won[uid] = nextList;
  }

  if (
    tricks.lastCollect &&
    Array.isArray(tricks.lastCollect.cards) &&
    tricks.lastCollect.cards.some((entry) => entry?.card?.origin === deckName)
  ) {
    tricks.lastCollect = null;
  }

  return removed;
}

/**
 * Split a long Discord message into line-boundary chunks that each fit
 * safely under Discord's 2000-character message content limit.
 */
function splitDiscordChunks(text, maxLength = 1950) {
  const limit = Math.max(1, Number(maxLength) || 1950);
  const raw = String(text || "");
  if (raw.length <= limit) return [raw];

  const lines = raw.split("\n");
  const chunks = [];
  let current = "";

  const pushLine = (line) => {
    if (line.length <= limit) {
      if (!current) {
        current = line;
      } else if (current.length + 1 + line.length <= limit) {
        current += `\n${line}`;
      } else {
        chunks.push(current);
        current = line;
      }
      return;
    }

    if (current) {
      chunks.push(current);
      current = "";
    }
    for (let i = 0; i < line.length; i += limit) {
      const slice = line.slice(i, i + limit);
      if (slice.length === limit) {
        chunks.push(slice);
      } else {
        current = slice;
      }
    }
  };

  for (const line of lines) {
    pushLine(line);
  }
  if (current) {
    chunks.push(current);
  }
  return chunks.length > 0 ? chunks : [""];
}

module.exports = {
  TRICK_ACTION_TYPES,
  TRICK_SOURCES,
  collectTrick,
  configureTricks,
  defaultTricksState,
  endRound,
  ensureTricksState,
  formatTrickSummary,
  isTricksActive,
  previewCurrentTrick,
  readTricksState,
  removeDeckCardsFromTricks,
  resolveCardAttribution,
  splitDiscordChunks,
  totalTricksWon,
  tricksWonCount,
  undoLastCollect,
};
