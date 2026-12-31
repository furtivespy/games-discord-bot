"use strict";

const { createHash } = require("crypto");
const { ChannelType, PermissionFlagsBits } = require("discord.js");
const GameDB = require("../db/anygame");
const {
  HOST_IMAGE_MESSAGE_LIMIT,
  collectHostBoardImages,
  gameHostUserId,
  hostImageMessagesPath,
  shouldUseHostBoardImages,
} = require("./embeddedHostImages");
const DeckBack = require("./DeckBack");
const DicePools = require("./gameLogic/dicePools");
const DiceRolls = require("./gameLogic/diceRolls");
const Draft = require("./gameLogic/draft");
const ReferenceSheets = require("./gameLogic/referenceSheets");
const Tricks = require("./gameLogic/tricks");
const Turns = require("./gameLogic/turns");

const GAME_COLLECTION = GameDB.ACTION_CATEGORIES.GAME;
const GUILD_DATA_COLLECTION = "custom_data";
const GUILD_DATA_KEY = "main";
const DISCORD_EPOCH_MS = 1_420_070_400_000;
// recordMove keeps only the last 500 history rows; a truncated log is not a
// reliable creation signal.
const HISTORY_KEEP_LIMIT = 500;

/**
 * Game documents have no dedicated createdAt field. Newest-first sorting uses
 * this signal, in order:
 * 1. earliest history[] GAME + CREATE timestamp (written at /game newgame,
 *    newgameplus, and LFG start via recordMove)
 * 2. earliest history[].timestamp, only when the log is shorter than the
 *    500-entry cap (so CREATE was never written, not dropped)
 * 3. Discord channel/thread snowflake time from channel_id
 * 4. SQLite game_documents.updated_at (last write, not creation)
 */

function parseTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(raw)
    ? `${raw.replace(" ", "T")}${raw.endsWith("Z") ? "" : "Z"}`
    : raw;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function discordSnowflakeMs(id) {
  const s = String(id || "").trim();
  if (!/^\d{17,20}$/.test(s)) return null;
  try {
    return Number((BigInt(s) >> 22n) + BigInt(DISCORD_EPOCH_MS));
  } catch {
    return null;
  }
}

function gameCreateHistoryMs(data) {
  const history = Array.isArray(data?.history) ? data.history : [];
  let earliest = null;
  for (const entry of history) {
    if (entry?.action?.category !== GameDB.ACTION_CATEGORIES.GAME) continue;
    if (entry?.action?.type !== GameDB.ACTION_TYPES.CREATE) continue;
    const ms = parseTimestampMs(entry.timestamp);
    if (ms == null) continue;
    if (earliest == null || ms < earliest) earliest = ms;
  }
  return earliest;
}

function earliestHistoryMs(data) {
  const history = Array.isArray(data?.history) ? data.history : [];
  let earliest = null;
  for (const entry of history) {
    const ms = parseTimestampMs(entry.timestamp);
    if (ms == null) continue;
    if (earliest == null || ms < earliest) earliest = ms;
  }
  return earliest;
}

function createdAtMs(doc) {
  const data = doc?.data && typeof doc.data === "object" ? doc.data : doc;
  const fromCreate = gameCreateHistoryMs(data);
  if (fromCreate != null) return fromCreate;
  const history = Array.isArray(data?.history) ? data.history : [];
  if (history.length < HISTORY_KEEP_LIMIT) {
    const fromHistory = earliestHistoryMs(data);
    if (fromHistory != null) return fromHistory;
  }
  const fromSnowflake = discordSnowflakeMs(doc?.channelId);
  if (fromSnowflake != null) return fromSnowflake;
  const fromUpdated = parseTimestampMs(doc?.updatedAt);
  if (fromUpdated != null) return fromUpdated;
  return 0;
}

function userIsPlayer(data, userId) {
  const id = String(userId || "");
  if (!id || !Array.isArray(data?.players)) return false;
  return data.players.some((player) => String(player?.userId) === id);
}

function isActivePlayerGame(data, userId) {
  if (!data || typeof data !== "object") return false;
  if (data.isdeleted === true) return false;
  return userIsPlayer(data, userId);
}

function fallbackChannelName(data, channelId) {
  const name = typeof data?.name === "string" ? data.name.trim() : "";
  if (name) return name;
  return `Channel ${channelId}`;
}

function filterAndSortActiveGames(documents, userId) {
  const rows = Array.isArray(documents) ? documents : [];
  return rows
    .filter((doc) => isActivePlayerGame(doc?.data, userId))
    .sort((a, b) => {
      const diff = createdAtMs(b) - createdAtMs(a);
      if (diff !== 0) return diff;
      return String(a.channelId).localeCompare(String(b.channelId));
    });
}

async function resolveChannelName(channelId, fetchChannelName) {
  if (typeof fetchChannelName !== "function") return null;
  try {
    const name = await fetchChannelName(channelId);
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch {
    return null;
  }
  return null;
}

async function listActiveGamesForUser({
  gameStore,
  guildId,
  userId,
  fetchChannelName,
  logger,
} = {}) {
  let documents = [];
  try {
    if (gameStore && typeof gameStore.listGameDocuments === "function") {
      documents = gameStore.listGameDocuments(guildId, GAME_COLLECTION) || [];
    }
  } catch (err) {
    logger?.log?.(
      `Failed to list embedded-app games: ${err.message || err}`,
      "error"
    );
    return { status: 500, body: { error: "list_failed" } };
  }

  const active = filterAndSortActiveGames(documents, userId);
  const games = await Promise.all(
    active.map(async (doc) => {
      const channelId = String(doc.channelId);
      const channelName =
        (await resolveChannelName(channelId, fetchChannelName)) ||
        fallbackChannelName(doc.data, channelId);
      return { channelId, channelName };
    })
  );
  return { status: 200, body: { games } };
}

async function channelNameFromDiscordClient(discordClient, channelId) {
  if (!discordClient || channelId == null || channelId === "") return null;
  const id = String(channelId);
  try {
    const cached = discordClient.channels?.cache?.get?.(id);
    const channel =
      cached ||
      (typeof discordClient.channels?.fetch === "function"
        ? await discordClient.channels.fetch(id)
        : null);
    const name = channel?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

function isMissingGame(data) {
  if (!data || typeof data !== "object") return true;
  if (data.isdeleted === true) return true;
  return Object.keys(data).length === 0;
}

const STATUS_HISTORY_LIMIT = 8;
const AVATAR_SIZE = 128;

function copyCards(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((card) => card && typeof card === "object" && !Array.isArray(card))
    .map((card) => ({ ...card }));
}

function playerOrder(player) {
  return Number.isFinite(Number(player?.order)) ? Number(player.order) : 0;
}

function sortedPlayers(data) {
  const players = Array.isArray(data?.players) ? data.players : [];
  return [...players].sort((a, b) => playerOrder(a) - playerOrder(b));
}

function handCountsHidden(data) {
  const decks = Array.isArray(data?.decks) ? data.decks : [];
  return decks.some(
    (deck) => deck?.hiddenInfo === "hand" || deck?.hiddenInfo === "all"
  );
}

function mainHandCount(player) {
  return Array.isArray(player?.hands?.main) ? player.hands.main.length : 0;
}

function publicHandCount(data, player) {
  if (handCountsHidden(data)) return "?";
  return mainHandCount(player);
}

function displayForPlayer(player, displays) {
  const id = String(player?.userId || "");
  const extra = displays && id ? displays[id] : null;
  const fromDiscord =
    typeof extra?.name === "string" && extra.name.trim() ? extra.name.trim() : "";
  const fromPlayer =
    typeof player?.name === "string" && player.name.trim() ? player.name.trim() : "";
  const name = fromDiscord || fromPlayer || id || "Player";
  const avatarUrl =
    typeof extra?.avatarUrl === "string" && extra.avatarUrl.trim()
      ? extra.avatarUrl.trim()
      : null;
  return { name, avatarUrl };
}

function teamForPlayer(data, player) {
  if (!Array.isArray(data?.teams) || player?.teamId == null || player.teamId === "") {
    return null;
  }
  const id = String(player.teamId);
  return data.teams.find((row) => row && String(row.id) === id) || null;
}

function teamNameForPlayer(data, player) {
  const team = teamForPlayer(data, player);
  return team && typeof team.name === "string" ? team.name : "";
}

function teamIdForPlayer(data, player) {
  const team = teamForPlayer(data, player);
  if (team?.id != null && String(team.id)) return String(team.id);
  if (player?.teamId == null || player.teamId === "") return "";
  return String(player.teamId);
}

function teamRoster(data) {
  if (!Array.isArray(data?.teams)) return [];
  return data.teams
    .filter((team) => team && typeof team === "object" && !Array.isArray(team))
    .map((team) => ({
      id: team.id == null ? "" : String(team.id),
      name: typeof team.name === "string" ? team.name.trim() : "",
      color:
        typeof team.color === "string" && team.color.trim()
          ? team.color.trim()
          : null,
    }))
    .filter((team) => team.name);
}

function tablePlayersSummary(data, userId, displays) {
  const uid = String(userId || "");
  const activePlayerId = Turns.getActivePlayerId(data);
  return sortedPlayers(data)
    .filter((player) => String(player?.userId || ""))
    .map((player) => {
      const id = String(player.userId);
      const { name, avatarUrl } = displayForPlayer(player, displays);
      return {
        userId: id,
        name,
        handCount: publicHandCount(data, player),
        tricksWon: Tricks.tricksWonCount(data, id),
        avatarUrl,
        teamId: teamIdForPlayer(data, player),
        teamName: teamNameForPlayer(data, player),
        order: playerOrder(player),
        isYou: id === uid,
        isActiveTurn: activePlayerId !== null && id === activePlayerId,
      };
    });
}

function deckBackSource(deck) {
  return DeckBack.readBackUrl(deck);
}

function isDeckCountHidden(deck) {
  return deck?.hiddenInfo === "all" || deck?.hiddenInfo === "deck";
}

function pileCardCount(pile) {
  return Array.isArray(pile?.cards) ? pile.cards.length : 0;
}

function hiddenPileCount(deck, pileName) {
  const count = pileCardCount(deck?.piles?.[pileName]);
  if (!isDeckCountHidden(deck)) return count;
  // Same 0/1 reveal as Discord GameFormatter.deckStatus / deckStatus2: empty
  // and one-card piles stay public; only counts above 1 become "?".
  if (count > 1) return "?";
  return count;
}

function deckRemaining(deck) {
  return hiddenPileCount(deck, "draw");
}

function deckDiscard(deck) {
  return hiddenPileCount(deck, "discard");
}

function deckTotal(deck) {
  if (isDeckCountHidden(deck)) return "?";
  if (Array.isArray(deck?.allCards)) return deck.allCards.length;
  const piles = deck?.piles && typeof deck.piles === "object" ? deck.piles : {};
  let total = 0;
  for (const pile of Object.values(piles)) {
    total += pileCardCount(pile);
  }
  return total;
}

function deckSummaries(data) {
  const decks = Array.isArray(data?.decks) ? data.decks : [];
  // Send every deck. The Activity windows to two visible piles and rotates.
  return decks.map((deck) => {
    const name =
      typeof deck?.name === "string" && deck.name.trim() ? deck.name.trim() : "Deck";
    const summary = {
      name,
      remaining: deckRemaining(deck),
      total: deckTotal(deck),
      discard: deckDiscard(deck),
    };
    const backUrl = deckBackSource(deck);
    if (backUrl) summary.backUrl = backUrl;
    return summary;
  });
}

function compareTextCanonical(a, b) {
  return String(a || "").localeCompare(String(b || ""), "en", {
    numeric: true,
    sensitivity: "base",
  });
}

function compareOptionalTextCanonical(a, b) {
  const left = String(a || "").trim();
  const right = String(b || "").trim();
  if (left && !right) return -1;
  if (!left && right) return 1;
  return compareTextCanonical(left, right);
}

function isSafeLocalMockImagePath(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith("/") &&
    !trimmed.startsWith("//") &&
    !trimmed.startsWith("/api/")
  );
}

function sanitizeDeckReviewCard(card) {
  const out = {
    id: card?.id == null ? "" : String(card.id).trim(),
    name: typeof card?.name === "string" ? card.name.trim() : "",
    type: typeof card?.type === "string" ? card.type.trim() : "",
    suit: typeof card?.suit === "string" ? card.suit.trim() : "",
    value: card?.value == null ? "" : String(card.value).trim(),
    description:
      typeof card?.description === "string" ? card.description.trim() : "",
    url: typeof card?.url === "string" && card.url.trim() ? card.url.trim() : null,
  };
  if (!out.url && isSafeLocalMockImagePath(card?.imageUrl)) {
    out.imageUrl = card.imageUrl.trim();
  }
  return out;
}

/**
 * Deterministic canonical sort for Deck Review so live draw-pile order never
 * leaks. Groups typed cards by type (untyped last), then sorts alphabetically
 * by name (numeric-aware), suit, value, description, and id.
 */
function sortDeckReviewCards(cards) {
  if (!Array.isArray(cards)) return [];
  return cards
    .filter((card) => card && typeof card === "object" && !Array.isArray(card))
    .map(sanitizeDeckReviewCard)
    .sort((a, b) => {
      return (
        compareOptionalTextCanonical(a.type, b.type) ||
        compareTextCanonical(a.name, b.name) ||
        compareOptionalTextCanonical(a.suit, b.suit) ||
        compareOptionalTextCanonical(a.value, b.value) ||
        compareTextCanonical(a.description, b.description) ||
        compareTextCanonical(a.id, b.id)
      );
    });
}

function deckDisplayName(deck) {
  return typeof deck?.name === "string" && deck.name.trim()
    ? deck.name.trim()
    : "Deck";
}

function findDeckByName(data, deckName) {
  const wanted = String(deckName || "").trim();
  if (!wanted) return null;
  const decks = Array.isArray(data?.decks) ? data.decks : [];
  const exact = decks.find((deck) => deck && deckDisplayName(deck) === wanted);
  if (exact) return exact;
  const lower = wanted.toLowerCase();
  return (
    decks.find(
      (deck) => deck && deckDisplayName(deck).toLowerCase() === lower
    ) || null
  );
}

function deckReviewFromGameData(data, deckName) {
  const wanted = String(deckName || "").trim();
  if (!wanted) {
    return { status: 400, body: { error: "missing_deck" } };
  }
  const deck = findDeckByName(data, wanted);
  if (!deck) {
    return { status: 404, body: { error: "unknown_deck" } };
  }
  const resolvedName =
    typeof deck.name === "string" && deck.name.trim() ? deck.name.trim() : wanted;
  const cards = sortDeckReviewCards(deck.allCards);
  return {
    status: 200,
    body: {
      deckName: resolvedName,
      totalCount: cards.length,
      cards,
    },
  };
}

function tokenValueForPlayer(token, player, viewerId) {
  const count = Number(player?.tokens?.[token.id]) || 0;
  if (token?.isSecret && String(player?.userId) !== String(viewerId)) return "?";
  return count;
}

function playerStatusRow(data, player, viewerId, displays, activePlayerId) {
  const id = String(player?.userId || "");
  const { name } = displayForPlayer(player, displays);
  const tokens = {};
  if (Array.isArray(data?.tokens)) {
    for (const token of data.tokens) {
      if (!token || token.id == null) continue;
      tokens[String(token.id)] = tokenValueForPlayer(token, player, viewerId);
    }
  }
  return {
    userId: id,
    name,
    order: playerOrder(player),
    score: player?.score == null ? "" : String(player.score),
    handCount: publicHandCount(data, player),
    playAreaCount: Array.isArray(player?.playArea) ? player.playArea.length : 0,
    tricksWon: Tricks.tricksWonCount(data, id),
    teamName: teamNameForPlayer(data, player),
    color: typeof player?.color === "string" && player.color.trim() ? player.color : null,
    isYou: id === String(viewerId || ""),
    isActiveTurn: activePlayerId !== null && id === activePlayerId,
    tokens,
  };
}

function tokenSupply(data) {
  const tokens = Array.isArray(data?.tokens) ? data.tokens : [];
  const players = Array.isArray(data?.players) ? data.players : [];
  return tokens
    .filter((token) => token && token.id != null)
    .map((token) => {
      let held = 0;
      for (const player of players) {
        held += Number(player?.tokens?.[token.id]) || 0;
      }
      const cap =
        typeof token.cap === "number" && Number.isFinite(token.cap) ? token.cap : null;
      const circulation = token.isSecret ? "?" : held;
      let available = null;
      if (cap != null) {
        const left = cap - held;
        available = token.isSecret
          ? left <= 0
            ? "0 (cap met)"
            : String(left)
          : String(Math.max(0, left));
      }
      return {
        id: String(token.id),
        name:
          typeof token.name === "string" && token.name.trim()
            ? token.name.trim()
            : "Token",
        isSecret: Boolean(token.isSecret),
        cap,
        circulation,
        available,
      };
    });
}

function globalPileSummaries(data) {
  const piles = Array.isArray(data?.globalPiles) ? data.globalPiles : [];
  return piles
    .filter((pile) => pile && typeof pile === "object")
    .map((pile) => {
      const cards = Array.isArray(pile.cards) ? pile.cards : [];
      const summary = {
        name:
          typeof pile.name === "string" && pile.name.trim() ? pile.name.trim() : "Pile",
        count: cards.length,
        isSecret: Boolean(pile.isSecret),
      };
      if (pile.showTopCard && cards.length > 0) {
        const top = cards[cards.length - 1];
        if (top && typeof top.name === "string" && top.name.trim()) {
          summary.topCardName = top.name.trim();
        }
      }
      return summary;
    });
}

function historySummaries(data) {
  const history = Array.isArray(data?.history) ? data.history : [];
  return history
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof entry.summary === "string" &&
        entry.summary.trim()
    )
    .slice(-STATUS_HISTORY_LIMIT)
    .map((entry) => {
      const row = {
        summary: entry.summary.trim(),
        category:
          typeof entry.action?.category === "string" ? entry.action.category : "",
      };
      if (entry.id != null && String(entry.id).trim()) {
        row.id = String(entry.id).trim();
      }
      if (typeof entry.timestamp === "string" && entry.timestamp.trim()) {
        row.timestamp = entry.timestamp.trim();
      }
      return row;
    });
}

function opaqueSnapshotHash(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

/**
 * Opaque fingerprint of the per-viewer snapshot. Hidden hands, secret piles,
 * and other players' cards are not in the hash, so they cannot leak via ETag.
 */
function snapshotVersion(data, ids = {}) {
  const opts = ids && typeof ids === "object" ? ids : { userId: ids };
  try {
    const visible = snapshotFromGameData(data, {
      userId: String(opts.userId || ""),
      channelId: String(opts.channelId || ""),
      guildId: String(opts.guildId || ""),
      hostBoardImages: opts.hostBoardImages,
      guildData: opts.guildData,
      customDice: opts.customDice,
    });
    return opaqueSnapshotHash(JSON.stringify(visible));
  } catch {
    return "";
  }
}

function formatEtag(version) {
  const raw = String(version || "");
  return `"${raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function etagMatches(header, version) {
  if (!version) return false;
  const expected = formatEtag(version);
  const tags = String(header || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (tags.includes("*")) return true;
  return tags.includes(expected) || tags.includes(`W/${expected}`);
}

function statusSummary(data, userId, displays) {
  const activePlayerId = Turns.getActivePlayerId(data);
  return {
    gameName: typeof data?.name === "string" ? data.name : "",
    reverseOrder: Boolean(data?.reverseOrder),
    isCustomGame: Boolean(data?.isCustomGame),
    activePlayerId,
    players: sortedPlayers(data).map((player) =>
      playerStatusRow(data, player, userId, displays, activePlayerId)
    ),
    teams: teamRoster(data),
    tokens: tokenSupply(data),
    globalPiles: globalPileSummaries(data),
    history: historySummaries(data),
  };
}

function tricksSummary(data, displays) {
  const playerNames = {};
  if (displays && typeof displays === "object") {
    for (const [uid, info] of Object.entries(displays)) {
      if (typeof info?.name === "string" && info.name.trim()) {
        playerNames[uid] = info.name.trim();
      }
    }
  }
  const state = Tricks.readTricksState(data);
  const preview = Tricks.previewCurrentTrick(data, { playerNames });
  const last = state.lastCollect;
  const lastWinnerName = last
    ? playerNames[last.winnerId] ||
      last.winnerName ||
      state.playerNames[last.winnerId] ||
      last.winnerId
    : null;
  return {
    active: Tricks.isTricksActive(data),
    round: state.round,
    source: state.source,
    canCollect: preview.cards.length > 0,
    canUndo: last != null,
    lastCollectSummary: last
      ? `Trick #${last.trickNumber} won by ${lastWinnerName}`
      : null,
    boardPreview: preview.cards.map((item) => ({
      cardId: item.cardId,
      cardName: item.cardName,
      playedBy: item.playedBy,
      playedByName: item.playedByName,
    })),
  };
}

function referenceSheetSummaries(data) {
  const fromLogic = ReferenceSheets.listReferenceSheets(data).map((sheet) => ({
    id: sheet.id,
    title: sheet.title,
    url: sheet.url,
  }));
  const seenIds = new Set(fromLogic.map((s) => s.id));
  const raw = Array.isArray(data?.referenceSheets) ? data.referenceSheets : [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    if (!id || !title || seenIds.has(id)) continue;
    if (isSafeLocalMockImagePath(item.imageUrl)) {
      fromLogic.push({ id, title, imageUrl: item.imageUrl.trim() });
      seenIds.add(id);
    }
  }
  return fromLogic;
}

function snapshotFromGameData(
  data,
  { channelId, guildId, userId, playerDisplays, hostBoardImages, guildData, customDice } = {}
) {
  const uid = String(userId || "");
  const displays =
    playerDisplays && typeof playerDisplays === "object" ? playerDisplays : {};
  const player = Array.isArray(data?.players)
    ? data.players.find((row) => String(row?.userId) === uid)
    : null;
  const resolvedCustomDice = Array.isArray(customDice)
    ? customDice
    : DiceRolls.collectCustomDiceOptions(data, guildData);
  return {
    gameName: typeof data?.name === "string" ? data.name : "",
    channelId: String(channelId || ""),
    guildId: String(guildId || ""),
    hand: copyCards(player?.hands?.main),
    playArea: copyCards(player?.playArea),
    gameBoard: copyCards(data?.gameBoard),
    hostBoardImages: copyCards(hostBoardImages),
    referenceSheets: referenceSheetSummaries(data),
    otherPlayers: tablePlayersSummary(data, uid, displays),
    decks: deckSummaries(data),
    customDice: resolvedCustomDice,
    dicePools: DicePools.summarizeDicePools(data),
    draft: Draft.summarizeDraft(data, uid),
    tricks: tricksSummary(data, displays),
    status: statusSummary(data, uid, displays),
  };
}

function avatarUrlFromMember(member) {
  const opts = { extension: "png", size: AVATAR_SIZE };
  if (typeof member?.displayAvatarURL === "function") {
    try {
      const url = member.displayAvatarURL(opts);
      if (url) return url;
    } catch {
      // fall through
    }
  }
  const user = member?.user;
  if (typeof user?.displayAvatarURL === "function") {
    try {
      const url = user.displayAvatarURL(opts);
      if (url) return url;
    } catch {
      // ignore
    }
  }
  return null;
}

async function playerDisplayFromDiscord(
  discordClient,
  guildId,
  userId,
  { fetchMissing = true } = {}
) {
  if (!discordClient || !guildId || !userId) return null;
  try {
    const guilds = discordClient.guilds;
    const cachedGuild = guilds?.cache?.get?.(guildId);
    const guild =
      cachedGuild ||
      (fetchMissing && typeof guilds?.fetch === "function"
        ? await guilds.fetch(guildId)
        : null);
    if (!guild) return null;
    const cachedMember = guild.members?.cache?.get?.(userId);
    const member =
      cachedMember ||
      (fetchMissing && typeof guild.members?.fetch === "function"
        ? await guild.members.fetch(userId)
        : null);
    if (!member) return null;
    const name =
      (typeof member.displayName === "string" && member.displayName.trim()
        ? member.displayName.trim()
        : "") ||
      (typeof member.user?.global_name === "string" && member.user.global_name.trim()
        ? member.user.global_name.trim()
        : "") ||
      (typeof member.user?.username === "string" && member.user.username.trim()
        ? member.user.username.trim()
        : "") ||
      null;
    return {
      name,
      avatarUrl: avatarUrlFromMember(member),
    };
  } catch {
    return null;
  }
}

async function resolvePlayerDisplays({
  discordClient,
  guildId,
  userIds,
  fetchMissing = true,
} = {}) {
  const displays = {};
  const ids = Array.isArray(userIds)
    ? [...new Set(userIds.map((id) => String(id || "")).filter(Boolean))]
    : [];
  if (!ids.length) return displays;
  await Promise.all(
    ids.map(async (userId) => {
      const display = await playerDisplayFromDiscord(discordClient, guildId, userId, {
        fetchMissing,
      });
      if (display && (display.name || display.avatarUrl)) {
        displays[userId] = display;
      }
    })
  );
  return displays;
}

function resolveGetGameData({ getGameData, discordClient, gameStore } = {}) {
  if (typeof getGameData === "function") return getGameData;
  if (typeof discordClient?.getGameDataV2 === "function") {
    return (guildId, collection, channelId) =>
      discordClient.getGameDataV2(guildId, collection, channelId);
  }
  if (typeof gameStore?.getSpecificGameData === "function") {
    return (guildId, collection, channelId) =>
      gameStore.getSpecificGameData(guildId, collection, channelId);
  }
  return null;
}

function resolveGetGuildData({ getGuildData, discordClient, gameStore } = {}) {
  if (typeof getGuildData === "function") return getGuildData;
  if (typeof discordClient?.getGuildData === "function") {
    return (guildId) => discordClient.getGuildData(guildId);
  }
  if (typeof gameStore?.getSpecificGameData === "function") {
    return (guildId) =>
      gameStore.getSpecificGameData(guildId, GUILD_DATA_COLLECTION, GUILD_DATA_KEY);
  }
  return null;
}

async function loadGuildData({
  getGuildData,
  discordClient,
  gameStore,
  guildId,
  logger,
  throwOnError = false,
} = {}) {
  const gid = String(guildId || "").trim();
  if (!gid) return { customDice: [] };
  const loader = resolveGetGuildData({ getGuildData, discordClient, gameStore });
  if (!loader) return { customDice: [] };
  try {
    const data = await loader(gid);
    return data && typeof data === "object" ? data : { customDice: [] };
  } catch (err) {
    logger?.log?.(
      `Failed to load guild data for embedded app: ${err.message || err}`,
      throwOnError ? "error" : "warn"
    );
    if (throwOnError) throw err;
    return { customDice: [] };
  }
}

const DISCORD_API_BASE = "https://discord.com/api/v10";

function discordErrorCode(err) {
  return err?.code || err?.status || null;
}

/**
 * Optional cheap guard: the user is a guild member and the selected channel
 * exists. Fail-open on network / permission errors. A 404 member is a hard no.
 * A missing channel does not skip the game-document lookup — the selected
 * channel id is the document key, and a leftover thread game should still load.
 */
async function optionalDiscordAccessGuard({
  fetchImpl,
  botToken,
  discordClient,
  guildId,
  channelId,
  userId,
  lookupCache,
  wait,
} = {}) {
  const token = String(botToken || discordClient?.token || "").trim();
  const gid = String(guildId || "").trim();
  const uid = String(userId || "").trim();
  const cid = String(channelId || "").trim();
  if (!token || !gid || !uid) return { ok: true };

  const fetchFn = fetchImpl || fetch;
  const headers = { Authorization: `Bot ${token}` };
  const memberPath = `/guilds/${encodeURIComponent(gid)}/members/${encodeURIComponent(uid)}`;
  const channelPath = cid ? `/channels/${encodeURIComponent(cid)}` : "";

  const memberPromise = discordBotGet({
    fetchFn,
    headers,
    path: memberPath,
    cache: lookupCache,
    wait,
    retry429: false,
    cacheEmpty200: false,
  });
  const channelPromise = channelPath
    ? discordBotGet({
        fetchFn,
        headers,
        path: channelPath,
        cache: lookupCache,
        wait,
        retry429: false,
        cacheEmpty200: false,
      })
    : null;

  const memberRes = await memberPromise;
  if (memberRes.status === 404 || memberRes.errorCode === 10007 || memberRes.errorCode === 404) {
    return { ok: false, status: 403, body: { error: "not_a_player" } };
  }
  if (channelPromise) {
    await channelPromise;
  }
  return { ok: true };
}

const THREAD_CHANNEL_TYPES = new Set([
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
]);

function accessDenied(error, status = 403) {
  return { ok: false, status, body: { error } };
}

const DISCORD_LOOKUP_TTL_MS = 45_000;
const DISCORD_LOOKUP_CACHE_MAX = 256;
const CHEAP_RETRY_AFTER_MS = 1_000;
/** Short TTL for 429/5xx so a Visual version poll (2.5s) does not retry Discord every tick. */
const DISCORD_ERROR_CACHE_TTL_MS = 10_000;
/** Cap on Retry-After cache TTL so long or hostile headers cannot stick lookups for hours. */
const DISCORD_RETRY_AFTER_MAX_TTL_MS = 120_000;

function asPermissionBits(value) {
  try {
    return BigInt(value ?? 0);
  } catch {
    return 0n;
  }
}

function hasPermission(bits, flag) {
  return (bits & flag) === flag;
}

async function readJsonBody(res) {
  if (res == null || typeof res.json !== "function") return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  if (headers[name] != null) return headers[name];
  if (headers[lower] != null) return headers[lower];
  for (const key of Object.keys(headers)) {
    if (String(key).toLowerCase() === lower) return headers[key];
  }
  return null;
}

function retryAfterMs(result) {
  const rawHeader = headerValue(result?.headers, "retry-after");
  if (rawHeader != null && String(rawHeader).trim() !== "") {
    const seconds = Number(rawHeader);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.ceil(seconds * 1000);
    }
  }
  const fromBody = Number(result?.body?.retry_after);
  if (Number.isFinite(fromBody) && fromBody >= 0) {
    return Math.ceil(fromBody * 1000);
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDiscordLookupCache({
  ttlMs = DISCORD_LOOKUP_TTL_MS,
  maxSize = DISCORD_LOOKUP_CACHE_MAX,
  now = () => Date.now(),
} = {}) {
  const entries = new Map();
  const inflight = new Map();

  function get(key) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      return undefined;
    }
    return entry.value;
  }

  function getStale(key) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    return { value: entry.value, expired: entry.expiresAt <= now() };
  }

  function set(key, value, entryTtlMs = ttlMs) {
    if (entries.size >= maxSize && !entries.has(key)) {
      const oldest = entries.keys().next().value;
      if (oldest != null) entries.delete(oldest);
    }
    const ttl = Number.isFinite(entryTtlMs) && entryTtlMs > 0 ? entryTtlMs : ttlMs;
    entries.set(key, { value, expiresAt: now() + ttl });
  }

  return { get, getStale, set, inflight, size: () => entries.size };
}

function discordLookupCacheTtlMs(result) {
  if (result.status === 200 || result.status === 404) return undefined;
  if (result.status === 429) {
    const delayMs = retryAfterMs(result);
    if (delayMs != null && delayMs > CHEAP_RETRY_AFTER_MS) {
      return Math.min(delayMs, DISCORD_RETRY_AFTER_MAX_TTL_MS);
    }
    return DISCORD_ERROR_CACHE_TTL_MS;
  }
  if (result.status >= 500 && result.status <= 599) {
    const delayMs = retryAfterMs(result);
    if (delayMs != null && delayMs > 0) {
      return Math.min(delayMs, DISCORD_RETRY_AFTER_MAX_TTL_MS);
    }
    return DISCORD_ERROR_CACHE_TTL_MS;
  }
  return null;
}

async function discordBotGet({
  fetchFn,
  headers,
  path,
  cache,
  wait = sleep,
  retry429 = true,
  cacheEmpty200 = true,
  preferStale = false,
} = {}) {
  const url = `${DISCORD_API_BASE}${path}`;
  const cached = cache?.get?.(path);
  if (cached) return cached;

  async function requestOnce() {
    try {
      const res = await fetchFn(url, { headers });
      if (res == null) return { status: 0, body: null, headers: null, errorCode: null };
      return {
        status: res.status,
        body: await readJsonBody(res),
        headers: res.headers || null,
        errorCode: null,
      };
    } catch (err) {
      return {
        status: 0,
        body: null,
        headers: null,
        errorCode: discordErrorCode(err),
      };
    }
  }

  const startLoad = () => {
    if (cache?.inflight?.has?.(path)) return cache.inflight.get(path);
    const load = (async () => {
      let result = await requestOnce();
      if (retry429 && result.status === 429) {
        const delayMs = retryAfterMs(result);
        if (delayMs != null && delayMs <= CHEAP_RETRY_AFTER_MS) {
          await wait(delayMs);
          result = await requestOnce();
        }
      }
      const cacheTtlMs = discordLookupCacheTtlMs(result);
      const shouldCache =
        cache &&
        cacheTtlMs !== null &&
        (cacheEmpty200 || result.status !== 200 || result.body != null);
      if (shouldCache) {
        cache.set(path, { status: result.status, body: result.body }, cacheTtlMs);
      }
      return result;
    })();
    if (cache?.inflight) {
      cache.inflight.set(path, load);
      load.finally(() => {
        if (cache.inflight.get(path) === load) cache.inflight.delete(path);
      });
    }
    return load;
  };

  if (preferStale && typeof cache?.getStale === "function") {
    const stale = cache.getStale(path);
    if (stale && (stale.value?.status === 200 || stale.value?.status === 403)) {
      if (stale.expired) {
        void startLoad().catch(() => {});
      }
      return stale.value;
    }
  }

  return startLoad();
}

function denyFromLookup(result) {
  if (!result || result.status === 0) return accessDenied("access_unverified");
  if (result.status === 429) return accessDenied("try_again");
  return null;
}

function applyPermissionOverwrites(bits, overwrites, memberId, roleIds, guildId) {
  const list = Array.isArray(overwrites) ? overwrites : [];
  const roleSet = new Set((roleIds || []).map(String));
  const everyone = list.find((ow) => String(ow?.id) === String(guildId));
  if (everyone) {
    bits &= ~asPermissionBits(everyone.deny);
    bits |= asPermissionBits(everyone.allow);
  }
  let allow = 0n;
  let deny = 0n;
  for (const ow of list) {
    const id = String(ow?.id || "");
    if (!id || id === String(guildId) || id === String(memberId)) continue;
    if (!roleSet.has(id)) continue;
    deny |= asPermissionBits(ow.deny);
    allow |= asPermissionBits(ow.allow);
  }
  bits &= ~deny;
  bits |= allow;
  const memberOverwrite = list.find((ow) => String(ow?.id) === String(memberId));
  if (memberOverwrite) {
    bits &= ~asPermissionBits(memberOverwrite.deny);
    bits |= asPermissionBits(memberOverwrite.allow);
  }
  return bits;
}

function memberChannelPermissions({
  member,
  channel,
  parent,
  roles,
  guildId,
  ownerId,
} = {}) {
  const uid = String(member?.user?.id || member?.id || "");
  if (uid && uid === String(ownerId || "")) {
    return ~0n;
  }
  const roleList = Array.isArray(roles) ? roles : [];
  const everyone = roleList.find((role) => String(role?.id) === String(guildId));
  let bits = asPermissionBits(everyone?.permissions);
  const memberRoles = Array.isArray(member?.roles) ? member.roles.map(String) : [];
  for (const role of roleList) {
    if (memberRoles.includes(String(role?.id))) {
      bits |= asPermissionBits(role.permissions);
    }
  }
  if (hasPermission(bits, PermissionFlagsBits.Administrator)) {
    return ~0n;
  }
  const overwriteChannel = parent || channel;
  return applyPermissionOverwrites(
    bits,
    overwriteChannel?.permission_overwrites,
    uid,
    memberRoles,
    guildId
  );
}

/**
 * Mutating visual-mode actions fail closed: the user must be a guild member
 * who can view the channel/thread, and the channel must belong to that guild.
 * Missing bot token, Discord errors, or incomplete replies are denials.
 */
async function requiredDiscordAccessGuard({
  fetchImpl,
  botToken,
  discordClient,
  guildId,
  channelId,
  userId,
  lookupCache,
  wait,
} = {}) {
  const token = String(botToken || discordClient?.token || "").trim();
  const gid = String(guildId || "").trim();
  const uid = String(userId || "").trim();
  const cid = String(channelId || "").trim();
  if (!token) return accessDenied("access_unverified");
  if (!gid || !uid || !cid) return accessDenied("access_unverified");

  const fetchFn = fetchImpl || fetch;
  const headers = { Authorization: `Bot ${token}` };

  async function botGet(path) {
    return discordBotGet({
      fetchFn,
      headers,
      path,
      cache: lookupCache,
      wait,
    });
  }

  const [memberRes, channelRes, rolesRes, guildRes] = await Promise.all([
    botGet(`/guilds/${encodeURIComponent(gid)}/members/${encodeURIComponent(uid)}`),
    botGet(`/channels/${encodeURIComponent(cid)}`),
    botGet(`/guilds/${encodeURIComponent(gid)}/roles`),
    botGet(`/guilds/${encodeURIComponent(gid)}`),
  ]);

  const memberDenied = denyFromLookup(memberRes);
  if (memberDenied) return memberDenied;
  if (memberRes.status === 404) return accessDenied("not_a_guild_member");
  if (memberRes.status !== 200) return accessDenied("access_unverified");
  const member = memberRes.body;
  if (!member || typeof member !== "object") return accessDenied("access_unverified");

  const channelDenied = denyFromLookup(channelRes);
  if (channelDenied) return channelDenied;
  if (channelRes.status !== 200) return accessDenied("access_unverified");
  const channel = channelRes.body;
  if (!channel || typeof channel !== "object") return accessDenied("access_unverified");

  const isThread = THREAD_CHANNEL_TYPES.has(channel.type);
  const needsParent = Boolean(isThread && channel.parent_id);
  const isPrivateThread = channel.type === ChannelType.PrivateThread;
  const [parentRes, threadMemberRes] = await Promise.all([
    needsParent
      ? botGet(`/channels/${encodeURIComponent(String(channel.parent_id))}`)
      : Promise.resolve(null),
    isPrivateThread
      ? botGet(
          `/channels/${encodeURIComponent(cid)}/thread-members/${encodeURIComponent(uid)}`
        )
      : Promise.resolve(null),
  ]);

  let parent = null;
  if (needsParent) {
    const parentDenied = denyFromLookup(parentRes);
    if (parentDenied) return parentDenied;
    if (parentRes.status !== 200) return accessDenied("access_unverified");
    parent = parentRes.body;
    if (!parent || typeof parent !== "object") return accessDenied("access_unverified");
  }

  const channelGuildId = String(
    channel.guild_id || parent?.guild_id || ""
  ).trim();
  if (!channelGuildId || channelGuildId !== gid) {
    return accessDenied("channel_mismatch");
  }

  const rolesDenied = denyFromLookup(rolesRes);
  if (rolesDenied) return rolesDenied;
  if (rolesRes.status !== 200) return accessDenied("access_unverified");
  const roles = rolesRes.body;
  if (!Array.isArray(roles)) return accessDenied("access_unverified");

  const guildDenied = denyFromLookup(guildRes);
  if (guildDenied) return guildDenied;
  if (guildRes.status !== 200) return accessDenied("access_unverified");
  const guild = guildRes.body;
  if (!guild || typeof guild !== "object") return accessDenied("access_unverified");

  const permissions = memberChannelPermissions({
    member,
    channel,
    parent,
    roles,
    guildId: gid,
    ownerId: guild.owner_id,
  });
  if (!hasPermission(permissions, PermissionFlagsBits.ViewChannel)) {
    return accessDenied("forbidden");
  }

  if (isPrivateThread) {
    const canManageThreads = hasPermission(
      permissions,
      PermissionFlagsBits.ManageThreads
    );
    const threadDenied = denyFromLookup(threadMemberRes);
    if (threadDenied) return threadDenied;
    if (threadMemberRes.status === 404 && !canManageThreads) {
      return accessDenied("forbidden");
    }
    if (threadMemberRes.status !== 200 && threadMemberRes.status !== 404) {
      return accessDenied("access_unverified");
    }
  }

  return { ok: true, member };
}

async function resolveHostBoardImages(
  data,
  {
    fetchImpl,
    botToken,
    discordClient,
    channelId,
    hostImageCache,
    wait,
    preferStale = false,
  } = {}
) {
  if (!shouldUseHostBoardImages(data) || !gameHostUserId(data)) return [];
  const cid = String(channelId || "").trim();
  const token = String(botToken || discordClient?.token || "").trim();
  if (!cid || !token) return [];
  const fetchFn = fetchImpl || fetch;
  const headers = { Authorization: `Bot ${token}` };
  return collectHostBoardImages({
    data,
    fetchPage: async ({ before, remaining } = {}) => {
      const path = hostImageMessagesPath(cid, {
        before,
        limit: Math.min(HOST_IMAGE_MESSAGE_LIMIT, remaining || HOST_IMAGE_MESSAGE_LIMIT),
      });
      if (!path) return [];
      const result = await discordBotGet({
        fetchFn,
        headers,
        path,
        cache: hostImageCache,
        wait,
        preferStale,
      });
      // 200/404/429/5xx are cached in discordBotGet. 403 is host-image-only:
      // missing Read Message History is sticky, unlike an access-guard 403.
      if (result.status === 403 && hostImageCache) {
        hostImageCache.set(path, { status: result.status, body: result.body });
      }
      if (result.status !== 200 || !Array.isArray(result.body)) return [];
      return result.body;
    },
  });
}

async function loadViewerGame({
  getGameData,
  discordClient,
  gameStore,
  guildId,
  channelId,
  userId,
  logger,
} = {}) {
  const gid = String(guildId || "").trim();
  const cid = String(channelId || "").trim();
  const uid = String(userId || "").trim();
  if (!gid) return { status: 400, body: { error: "missing_guild" } };
  if (!cid) return { status: 400, body: { error: "missing_channel" } };
  if (!uid) return { status: 401, body: { error: "unauthorized" } };

  const loader = resolveGetGameData({ getGameData, discordClient, gameStore });
  if (!loader) {
    return { status: 404, body: { error: "no_game" } };
  }

  let data = null;
  try {
    data = await loader(gid, GAME_COLLECTION, cid);
  } catch (err) {
    logger?.log?.(
      `Failed to load embedded-app snapshot: ${err.message || err}`,
      "error"
    );
    return { status: 500, body: { error: "snapshot_failed" } };
  }

  if (isMissingGame(data)) {
    return { status: 404, body: { error: "no_game" } };
  }
  if (!userIsPlayer(data, uid)) {
    return { status: 403, body: { error: "not_a_player" } };
  }

  return {
    status: 200,
    data,
    guildId: gid,
    channelId: cid,
    userId: uid,
  };
}

async function viewerSnapshotFields(loaded, opts = {}) {
  const [hostBoardImages, guildData] = await Promise.all([
    resolveHostBoardImages(loaded.data, {
      fetchImpl: opts.fetchImpl,
      botToken: opts.botToken,
      discordClient: opts.discordClient,
      channelId: loaded.channelId,
      hostImageCache: opts.hostImageCache,
      wait: opts.wait,
    }),
    loadGuildData({
      getGuildData: opts.getGuildData,
      discordClient: opts.discordClient,
      gameStore: opts.gameStore,
      guildId: loaded.guildId,
      logger: opts.logger,
    }),
  ]);
  const customDice = DiceRolls.collectCustomDiceOptions(loaded.data, guildData);
  const version = snapshotVersion(loaded.data, {
    channelId: loaded.channelId,
    guildId: loaded.guildId,
    userId: loaded.userId,
    hostBoardImages,
    customDice,
  });
  return { hostBoardImages, customDice, version };
}

async function versionGameForUser({ ifNoneMatch, ...opts } = {}) {
  const loaded = await loadViewerGame(opts);
  if (loaded.status !== 200) {
    return { status: loaded.status, body: loaded.body };
  }
  const { version } = await viewerSnapshotFields(loaded, opts);
  if (!version) {
    return { status: 500, body: { error: "snapshot_failed" } };
  }
  if (etagMatches(ifNoneMatch, version)) {
    return { status: 304, version };
  }
  return {
    status: 200,
    version,
    body: { version },
  };
}

async function deckReviewForUser({ deckName, ...opts } = {}) {
  const loaded = await loadViewerGame(opts);
  if (loaded.status !== 200) {
    return { status: loaded.status, body: loaded.body };
  }
  return deckReviewFromGameData(loaded.data, deckName);
}

async function snapshotGameForUser({ ifNoneMatch, ...opts } = {}) {
  const loaded = await loadViewerGame(opts);
  if (loaded.status !== 200) {
    return { status: loaded.status, body: loaded.body };
  }
  const { hostBoardImages, customDice, version } = await viewerSnapshotFields(
    loaded,
    opts
  );
  if (!version) {
    return { status: 500, body: { error: "snapshot_failed" } };
  }
  if (etagMatches(ifNoneMatch, version)) {
    return { status: 304, version };
  }

  const userIds = Array.isArray(loaded.data.players)
    ? loaded.data.players
        .map((player) => String(player?.userId || ""))
        .filter(Boolean)
    : [];
  const playerDisplays = await resolvePlayerDisplays({
    discordClient: opts.discordClient,
    guildId: loaded.guildId,
    userIds,
  });

  return {
    status: 200,
    version,
    body: {
      ...snapshotFromGameData(loaded.data, {
        channelId: loaded.channelId,
        guildId: loaded.guildId,
        userId: loaded.userId,
        playerDisplays,
        hostBoardImages,
        customDice,
      }),
      version,
    },
  };
}

module.exports = {
  CHEAP_RETRY_AFTER_MS,
  DISCORD_API_BASE,
  DISCORD_EPOCH_MS,
  DISCORD_ERROR_CACHE_TTL_MS,
  DISCORD_LOOKUP_TTL_MS,
  DISCORD_RETRY_AFTER_MAX_TTL_MS,
  GAME_COLLECTION,
  HISTORY_KEEP_LIMIT,
  STATUS_HISTORY_LIMIT,
  channelNameFromDiscordClient,
  copyCards,
  createdAtMs,
  createDiscordLookupCache,
  deckReviewForUser,
  deckReviewFromGameData,
  deckSummaries,
  discordSnowflakeMs,
  filterAndSortActiveGames,
  isActivePlayerGame,
  isMissingGame,
  listActiveGamesForUser,
  loadGuildData,
  memberChannelPermissions,
  optionalDiscordAccessGuard,
  requiredDiscordAccessGuard,
  parseTimestampMs,
  publicHandCount,
  resolveGetGameData,
  resolveGetGuildData,
  resolveHostBoardImages,
  resolvePlayerDisplays,
  snapshotFromGameData,
  snapshotGameForUser,
  snapshotVersion,
  sortDeckReviewCards,
  etagMatches,
  formatEtag,
  userIsPlayer,
  versionGameForUser,
};
