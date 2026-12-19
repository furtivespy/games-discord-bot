const { EmbedBuilder } = require("discord.js");
const moment = require("moment-timezone");
const { DEFAULT_TIMEZONE } = require("../db/wordleStore");
const {
  EMBED_TOTAL_CHAR_LIMIT,
  embedCharCount,
} = require("./DiscordEmbeds");
const { ROLL_ACTION_TYPE } = require("./gameLogic/diceRolls");
const { diffCalendarDays, scoreToNumeric } = require("./wordle/stats");

const WRAPPED_COLORS = Object.freeze({
  overview: 0xd97706, // warm amber
  games: 0x2563eb, // royal blue
  crowns: 0xeab308, // gold
  players: 0x7c3aed, // purple
  wordle: 0x538d4e, // wordle green
});

const FIELD_VALUE_MAX = 1024;
const EMBED_MAX_FIELDS = 25;
const DESCRIPTION_MAX = 4096;
const PREVIEW_FOOTER = "Ephemeral preview · run /wrapped post to publish";
const WORDLE_AVG_FOOTNOTE = "Fails (X/6) count as 7 for averaging.";
const DISCORD_EPOCH_MS = 1420070400000n;
const MAX_UINT64 = 0xffffffffffffffffn;

function resolveWrappedTimezone(rawTimezone) {
  if (typeof rawTimezone === "string" && rawTimezone.trim()) {
    const trimmed = rawTimezone.trim();
    if (moment.tz.zone(trimmed)) return trimmed;
  }
  return DEFAULT_TIMEZONE;
}

function parseTimestampMs(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  const text = String(raw).trim();
  if (!text) return null;
  // SQLite datetime('now') produces "YYYY-MM-DD HH:MM:SS" in UTC without Z.
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)
    ? `${text.replace(" ", "T")}Z`
    : text;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function formatCardShortName(card) {
  if (!card || typeof card !== "object") return null;
  const name = typeof card.name === "string" ? card.name.trim() : "";
  if (!name) return null;
  const type = typeof card.type === "string" ? card.type.trim() : "";
  const suit = typeof card.suit === "string" ? card.suit.trim() : "";
  const value = card.value != null ? String(card.value).trim() : "";
  const format = typeof card.format === "string" ? card.format.trim() : "A";

  if (format === "B") {
    return type ? `${type}: ${name}` : name;
  }
  if (format === "C" && value) {
    return `${value}: ${name}`;
  }
  if (type) return `${name} of ${type}`;
  if (suit) return `${name} of ${suit}`;
  return name;
}

function collectCardsFromPile(pile, out) {
  if (Array.isArray(pile)) {
    for (const card of pile) {
      if (card && typeof card === "object") out.push(card);
    }
    return;
  }
  if (pile && Array.isArray(pile.cards)) {
    for (const card of pile.cards) {
      if (card && typeof card === "object") out.push(card);
    }
  }
}

function buildCardLookup(gameData, deckTemplateByName) {
  const byId = new Map();
  const register = (card, fallbackDeckName = "") => {
    if (!card || typeof card !== "object" || !card.id) return;
    const id = String(card.id);
    if (byId.has(id)) return;
    const displayName = formatCardShortName(card);
    if (!displayName) return;
    const origin =
      typeof card.origin === "string" && card.origin.trim()
        ? card.origin.trim()
        : fallbackDeckName;
    const deckTemplate =
      deckTemplateByName.get(origin.toLowerCase()) || origin || "";
    byId.set(id, { displayName, deckTemplate, deckName: origin });
  };

  // 1. Primary: decks[].allCards
  const decks = Array.isArray(gameData?.decks) ? gameData.decks : [];
  for (const deck of decks) {
    const deckName = typeof deck?.name === "string" ? deck.name.trim() : "";
    for (const card of deck?.allCards || []) {
      register(card, deckName);
    }
  }

  // 2. Fallback: deck piles (draw, discard, any custom piles)
  for (const deck of decks) {
    const deckName = typeof deck?.name === "string" ? deck.name.trim() : "";
    const piles = deck?.piles;
    if (!piles || typeof piles !== "object") continue;
    for (const pile of Object.values(piles)) {
      const cards = [];
      collectCardsFromPile(pile, cards);
      for (const card of cards) {
        register(card, deckName);
      }
    }
  }

  // 3. Fallback: player hands and play areas
  const players = Array.isArray(gameData?.players) ? gameData.players : [];
  for (const player of players) {
    const hands = player?.hands;
    if (hands && typeof hands === "object") {
      for (const hand of Object.values(hands)) {
        const cards = [];
        collectCardsFromPile(hand, cards);
        for (const card of cards) {
          register(card);
        }
      }
    }
    const playAreaCards = [];
    collectCardsFromPile(player?.playArea, playAreaCards);
    for (const card of playAreaCards) {
      register(card);
    }
  }

  // 4. Fallback: gameBoard and globalPiles
  const boardCards = [];
  collectCardsFromPile(gameData?.gameBoard, boardCards);
  for (const card of boardCards) {
    register(card);
  }
  const globalPiles = Array.isArray(gameData?.globalPiles)
    ? gameData.globalPiles
    : [];
  for (const pile of globalPiles) {
    const cards = [];
    collectCardsFromPile(pile, cards);
    for (const card of cards) {
      register(card);
    }
  }

  // 5. Second fallback: later plays/draws in history that recorded cardName
  const history = Array.isArray(gameData?.history) ? gameData.history : [];
  for (const entry of history) {
    const details = entry?.details;
    if (!details || typeof details !== "object") continue;
    if (details.cardId && typeof details.cardName === "string") {
      const id = String(details.cardId);
      const displayName = details.cardName.trim();
      if (displayName && !byId.has(id)) {
        const deckName =
          typeof details.origin === "string" && details.origin.trim()
            ? details.origin.trim()
            : typeof details.deckName === "string"
              ? details.deckName.trim()
              : "";
        const deckTemplate =
          deckTemplateByName.get(deckName.toLowerCase()) || deckName || "";
        byId.set(id, { displayName, deckTemplate, deckName });
      }
    }
  }

  return byId;
}

function normalizeId(value) {
  if (value == null) return "";
  return String(value).trim();
}

function extractWinnerIds(gameData) {
  const fromField = gameData?.winner;
  if (Array.isArray(fromField) && fromField.length > 0) {
    return [...new Set(fromField.map(normalizeId).filter(Boolean))];
  }
  if (typeof fromField === "string" && fromField.trim()) {
    return [fromField.trim()];
  }

  const history = Array.isArray(gameData?.history) ? gameData.history : [];
  let latestWinners = [];
  for (const entry of history) {
    if (
      entry?.action?.category === "game" &&
      entry?.action?.type === "note" &&
      Array.isArray(entry?.details?.winnerUserIds) &&
      entry.details.winnerUserIds.length > 0
    ) {
      latestWinners = entry.details.winnerUserIds
        .map(normalizeId)
        .filter(Boolean);
    }
  }
  return [...new Set(latestWinners)];
}

function parseDiscordSnowflakeMs(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!/^[1-9]\d{16,19}$/.test(text)) return null;
  try {
    const id = BigInt(text);
    if (id > MAX_UINT64) return null;
    const ms = Number((id >> 22n) + DISCORD_EPOCH_MS);
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

function isAbortedDeletedGame(gameData) {
  if (gameData?.isdeleted !== true) return false;
  if (extractWinnerIds(gameData).length > 0) return false;

  const rawPlayers = Array.isArray(gameData?.players) ? gameData.players : [];
  const hasPlayers = rawPlayers.some((p) => Boolean(normalizeId(p?.userId)));
  if (!hasPlayers) return true;

  const history = Array.isArray(gameData?.history) ? gameData.history : [];
  const hasGameplayHistory = history.some((entry) => {
    const category = entry?.action?.category;
    const type = entry?.action?.type;
    if (typeof category !== "string" || typeof type !== "string") return false;
    if (!category || !type) return false;
    return !(category === "game" && (type === "create" || type === "delete"));
  });

  return !hasGameplayHistory;
}

function extractGameTimestamps(gameData, updatedAt, { channelId, gather } = {}) {
  const history = Array.isArray(gameData?.history) ? gameData.history : [];
  let createMs = null;
  let firstHistoryMs = null;
  let winnerMs = null;
  let deleteMs = null;
  let lastHistoryMs = null;

  for (const entry of history) {
    const ms = parseTimestampMs(entry?.timestamp);
    if (ms == null) continue;
    if (firstHistoryMs == null || ms < firstHistoryMs) {
      firstHistoryMs = ms;
    }
    if (lastHistoryMs == null || ms > lastHistoryMs) {
      lastHistoryMs = ms;
    }
    const category = entry?.action?.category;
    const type = entry?.action?.type;
    if (category === "game" && type === "create") {
      if (createMs == null || ms < createMs) {
        createMs = ms;
      }
    } else if (
      category === "game" &&
      type === "note" &&
      Array.isArray(entry?.details?.winnerUserIds) &&
      entry.details.winnerUserIds.length > 0
    ) {
      if (winnerMs == null || ms > winnerMs) {
        winnerMs = ms;
      }
    } else if (category === "game" && type === "delete") {
      if (deleteMs == null || ms > deleteMs) {
        deleteMs = ms;
      }
    }
  }

  const gatherMs =
    parseTimestampMs(gather?.startedAt) ?? parseTimestampMs(gather?.createdAt);
  const snowflakeMs = parseDiscordSnowflakeMs(channelId);
  const updatedMs = parseTimestampMs(updatedAt);
  const startMs =
    createMs ?? firstHistoryMs ?? gatherMs ?? snowflakeMs ?? updatedMs;
  const endMs =
    createMs != null ? (winnerMs ?? deleteMs ?? lastHistoryMs) : null;
  const durationMs =
    createMs != null && endMs != null && endMs > createMs
      ? endMs - createMs
      : null;

  return { startMs, createMs, endMs, durationMs };
}

function resolveGameIdentityInfo(gameData, channelId, gatherByThreadId, gatherNameByBggId) {
  const isCustom = Boolean(gameData?.isCustomGame);
  const rawBggId =
    gameData?.bggGameId != null && String(gameData.bggGameId).trim() !== ""
      ? String(gameData.bggGameId).trim()
      : null;
  const rawName =
    typeof gameData?.name === "string" ? gameData.name.trim() : "";
  const matchedGather = gatherByThreadId.get(String(channelId)) || null;
  const gatherGameName =
    typeof matchedGather?.game?.name === "string"
      ? matchedGather.game.name.trim()
      : "";

  if (isCustom || !rawBggId) {
    const displayName = rawName || gatherGameName || "Custom Game";
    return {
      key: `custom:${displayName.toLowerCase()}`,
      displayName,
      isCustom: true,
      bggGameId: null,
    };
  }

  const displayName =
    gatherGameName ||
    gatherNameByBggId.get(rawBggId) ||
    rawName ||
    `BGG #${rawBggId}`;

  return {
    key: `bgg:${rawBggId}`,
    displayName,
    isCustom: false,
    bggGameId: rawBggId,
  };
}

function collectStoredPlayerNames(gameDocs, gatherDocs) {
  const names = new Map();
  const setName = (userId, candidate) => {
    const id = String(userId ?? "").trim();
    const label = typeof candidate === "string" ? candidate.trim() : "";
    if (!id || !label) return;
    if (!names.has(id)) {
      names.set(id, label);
    }
  };

  for (const doc of gameDocs || []) {
    const data = doc?.data;
    if (!data || typeof data !== "object") continue;
    for (const player of data.players || []) {
      setName(player?.userId, player?.name);
    }
    for (const entry of data.history || []) {
      setName(
        entry?.actor?.userId,
        entry?.actor?.displayName || entry?.actor?.username
      );
      for (const p of entry?.details?.playerList || []) {
        setName(p?.userId, p?.username || p?.name);
      }
      if (
        Array.isArray(entry?.details?.winnerUserIds) &&
        Array.isArray(entry?.details?.winnerUsernames)
      ) {
        entry.details.winnerUserIds.forEach((uid, idx) => {
          setName(uid, entry.details.winnerUsernames[idx]);
        });
      }
    }
  }

  for (const doc of gatherDocs || []) {
    const gather = doc?.data;
    if (!gather || typeof gather !== "object") continue;
    setName(gather.hostUserId, gather.hostDisplayName);
    if (gather.interest && typeof gather.interest === "object") {
      for (const [uid, info] of Object.entries(gather.interest)) {
        setName(uid, info?.displayName);
      }
    }
  }

  return names;
}

function isUserOptedOut(userId, optedOutIds) {
  if (!optedOutIds) return false;
  return optedOutIds.has(String(userId));
}

function computeWordleWrapped(wordleResults, { year }) {
  const yearPrefix = `${year}-`;
  const prevYearPrefix = `${year - 1}-`;
  const inYear = [];
  const inPrevYear = [];

  for (const row of wordleResults || []) {
    const date = typeof row?.puzzleDate === "string" ? row.puzzleDate : "";
    if (date.startsWith(yearPrefix)) {
      inYear.push(row);
    } else if (date.startsWith(prevYearPrefix)) {
      inPrevYear.push(row);
    }
  }

  if (inYear.length === 0) return null;

  let scoreSum = 0;
  const byDate = new Map();
  const activeUsersByMonth = new Map();

  for (const row of inYear) {
    const date = String(row.puzzleDate);
    const uid = String(row.userId);
    const numeric = scoreToNumeric(row.score);
    scoreSum += numeric;

    if (!byDate.has(date)) {
      byDate.set(date, {
        puzzleDate: date,
        scoreSum: 0,
        count: 0,
        userIds: new Set(),
        nytCounts: new Map(),
      });
    }
    const day = byDate.get(date);
    day.scoreSum += numeric;
    day.count += 1;
    day.userIds.add(uid);
    if (Number.isInteger(row.nytNumber) && row.nytNumber > 0) {
      day.nytCounts.set(row.nytNumber, (day.nytCounts.get(row.nytNumber) || 0) + 1);
    }

    const monthKey = date.slice(0, 7);
    if (!activeUsersByMonth.has(monthKey)) {
      activeUsersByMonth.set(monthKey, new Set());
    }
    activeUsersByMonth.get(monthKey).add(uid);
  }

  const groupAverage = scoreSum / inYear.length;
  let prevYearAverage = null;
  if (inPrevYear.length > 0) {
    const prevSum = inPrevYear.reduce(
      (acc, row) => acc + scoreToNumeric(row.score),
      0
    );
    prevYearAverage = prevSum / inPrevYear.length;
  }

  // Toughest day (highest group average; tie-break: more submissions, latest date)
  const daySummaries = [];
  for (const day of byDate.values()) {
    let nytNumber = null;
    if (day.nytCounts.size > 0) {
      const sortedNyt = [...day.nytCounts.entries()].sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        return a[0] - b[0];
      });
      nytNumber = sortedNyt[0][0];
    }
    daySummaries.push({
      puzzleDate: day.puzzleDate,
      nytNumber,
      avg: day.scoreSum / day.count,
      count: day.count,
      userCount: day.userIds.size,
    });
  }

  daySummaries.sort((a, b) => {
    if (b.avg !== a.avg) return b.avg - a.avg;
    if (b.count !== a.count) return b.count - a.count;
    return b.puzzleDate.localeCompare(a.puzzleDate);
  });
  const toughestDay = daySummaries[0] || null;

  // Longest shared streak of consecutive puzzle dates with any group submission
  const sortedDates = [...byDate.keys()].sort();
  let longestSharedStreak = 0;
  let currentStreak = 0;
  let prevDate = null;
  for (const date of sortedDates) {
    if (prevDate && diffCalendarDays(prevDate, date) === 1) {
      currentStreak += 1;
    } else {
      currentStreak = 1;
    }
    if (currentStreak > longestSharedStreak) {
      longestSharedStreak = currentStreak;
    }
    prevDate = date;
  }

  // Full-table days: dates where every player active that month submitted
  let fullTableDays = 0;
  for (const day of byDate.values()) {
    const monthKey = day.puzzleDate.slice(0, 7);
    const activeInMonth = activeUsersByMonth.get(monthKey);
    if (!activeInMonth || activeInMonth.size === 0) continue;
    let allSubmitted = true;
    for (const uid of activeInMonth) {
      if (!day.userIds.has(uid)) {
        allSubmitted = false;
        break;
      }
    }
    if (allSubmitted) fullTableDays += 1;
  }

  return {
    puzzlesPlayed: byDate.size,
    totalSubmissions: inYear.length,
    groupAverage,
    prevYearAverage,
    toughestDay,
    longestSharedStreak,
    fullTableDays,
  };
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const totalMinutes = Math.round(ms / 60000);
  if (totalMinutes < 60) {
    return `${Math.max(1, totalMinutes)}m`;
  }
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours < 48) {
    const remMin = totalMinutes % 60;
    return remMin > 0 ? `${totalHours}h ${remMin}m` : `${totalHours}h`;
  }
  const days = Math.round(totalHours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

function formatMonthLabel(monthKey) {
  return moment.utc(`${monthKey}-01`, "YYYY-MM-DD").format("MMMM");
}

function formatDateLabel(dateKey) {
  return moment.utc(dateKey, "YYYY-MM-DD").format("MMM D");
}

function joinItemsWithinLimit(items, separator, maxLen) {
  if (!items || items.length === 0) return "";
  const kept = [];
  for (let i = 0; i < items.length; i += 1) {
    const remaining = items.length - i - 1;
    const candidate = [...kept, items[i]].join(separator);
    const suffix = remaining > 0 ? `, +${remaining} more` : "";
    if (candidate.length + suffix.length <= maxLen) {
      kept.push(items[i]);
    } else {
      const dropped = items.length - kept.length;
      if (kept.length === 0) {
        return `${String(items[0]).slice(0, Math.max(0, maxLen - 1))}…`;
      }
      return `${kept.join(separator)}, +${dropped} more`;
    }
  }
  return kept.join(separator);
}

function chunkItemsWithinLimit(items, separator, maxLen = FIELD_VALUE_MAX) {
  if (!items || items.length === 0) return [];
  const chunks = [];
  let current = [];
  let currentLen = 0;

  for (const raw of items) {
    const text = String(raw);
    const item =
      text.length > maxLen
        ? `${text.slice(0, Math.max(0, maxLen - 1))}…`
        : text;
    const extra =
      current.length === 0 ? item.length : separator.length + item.length;
    if (current.length > 0 && currentLen + extra > maxLen) {
      chunks.push(current.join(separator));
      current = [item];
      currentLen = item.length;
    } else {
      current.push(item);
      currentLen += extra;
    }
  }

  if (current.length > 0) {
    chunks.push(current.join(separator));
  }
  return chunks;
}

function canAddFieldToEmbed(embed, field, maxChars = EMBED_TOTAL_CHAR_LIMIT) {
  const fields = embed.data?.fields || [];
  if (fields.length >= EMBED_MAX_FIELDS) return false;
  const currentChars = embedCharCount(embed);
  const addedChars =
    (currentChars > 0 ? 1 : 0) + field.name.length + 1 + field.value.length;
  return currentChars + addedChars <= maxChars;
}

function appendFieldsWithContinuation(
  embed,
  fields,
  { title, color, maxChars = EMBED_TOTAL_CHAR_LIMIT }
) {
  const out = [embed];
  let current = embed;

  for (const field of fields) {
    if (!canAddFieldToEmbed(current, field, maxChars)) {
      current = new EmbedBuilder()
        .setTitle(`${title} (cont.)`)
        .setColor(color);
      out.push(current);
    }
    current.addFields(field);
  }

  return out;
}

function formatNameList(names) {
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function topTiedEntries(countMap) {
  let maxCount = 0;
  for (const count of countMap.values()) {
    if (count > maxCount) maxCount = count;
  }
  if (maxCount === 0) return { count: 0, keys: [] };
  const keys = [];
  for (const [key, count] of countMap.entries()) {
    if (count === maxCount) keys.push(key);
  }
  keys.sort((a, b) => String(a).localeCompare(String(b)));
  return { count: maxCount, keys };
}

function computeWrappedStats({
  guildId,
  year,
  timezone = DEFAULT_TIMEZONE,
  nowMs = Date.now(),
  gameDocs = [],
  gatherDocs = [],
  wordleResults = [],
  catalogTemplates = [],
  approvedPublishRequests = [],
  optedOutIds = new Set(),
} = {}) {
  const tz = resolveWrappedTimezone(timezone);
  const currentMoment = moment.tz(nowMs, tz);
  const targetYear = Number.isInteger(year) ? year : currentMoment.year();
  const isYearToDate =
    targetYear === currentMoment.year() &&
    currentMoment.format("MM-DD") !== "12-31";

  const storedNames = collectStoredPlayerNames(gameDocs, gatherDocs);

  // Build gather lookup maps (across all gathers for game naming)
  const gatherByThreadId = new Map();
  const gatherNameByBggId = new Map();
  const gathersInYear = [];
  const monthActivity = new Map();
  const dateActivity = new Map();

  const bumpDateActivity = (ms) => {
    const m = moment.tz(ms, tz);
    const monthKey = m.format("YYYY-MM");
    const dateKey = m.format("YYYY-MM-DD");
    monthActivity.set(monthKey, (monthActivity.get(monthKey) || 0) + 1);
    dateActivity.set(dateKey, (dateActivity.get(dateKey) || 0) + 1);
  };

  for (const doc of gatherDocs || []) {
    const gather = doc?.data;
    if (!gather || typeof gather !== "object") continue;
    if (gather.startedGameId) {
      gatherByThreadId.set(String(gather.startedGameId), gather);
    }
    if (gather.startedThreadId) {
      gatherByThreadId.set(String(gather.startedThreadId), gather);
    }
    if (
      gather.game?.bggId != null &&
      typeof gather.game?.name === "string" &&
      gather.game.name.trim()
    ) {
      const bggKey = String(gather.game.bggId).trim();
      if (!gatherNameByBggId.has(bggKey)) {
        gatherNameByBggId.set(bggKey, gather.game.name.trim());
      }
    }

    if (gather.status === "started") {
      const startedMs = parseTimestampMs(gather.startedAt);
      if (startedMs != null && moment.tz(startedMs, tz).year() === targetYear) {
        gathersInYear.push(gather);
        bumpDateActivity(startedMs);
      }
    }
  }

  let totalSeatedInGathers = 0;
  for (const gather of gathersInYear) {
    if (Array.isArray(gather.seatedUserIds)) {
      totalSeatedInGathers += gather.seatedUserIds.length;
    }
  }

  // Filter games in targetYear
  const gamesInYear = [];
  const distinctPlayers = new Set();
  const gameCounts = new Map(); // gameKey -> { key, displayName, count, winnersByUser: Map }
  const playerGames = new Map(); // userId -> { gamesPlayed, byGame: Map<gameKey, { displayName, count }>, crowns }
  const pairCounts = new Map(); // "u1::u2" -> { users: [u1, u2], count }
  const crownsByUser = new Map(); // userId -> count
  let totalCrowns = 0;

  let totalCardsDrawn = 0;
  let totalCardsPlayed = 0;
  let namedCardDraws = 0;
  const deckTemplateCounts = new Map(); // templateDisplay -> count
  const drawnCardCounts = new Map(); // key -> { displayName, deckTemplate, count }
  let diceRolls = 0;

  let biggestTableCount = 0;
  let biggestTableGames = [];
  let longestGameDurationMs = 0;
  let longestGameInfo = null;

  for (const doc of gameDocs || []) {
    const data = doc?.data;
    if (!data || typeof data !== "object") continue;
    if (isAbortedDeletedGame(data)) continue;

    const matchedGather =
      doc.channelId != null
        ? gatherByThreadId.get(String(doc.channelId)) || null
        : null;
    const { startMs, durationMs } = extractGameTimestamps(data, doc.updatedAt, {
      channelId: doc.channelId,
      gather: matchedGather,
    });
    if (startMs == null) continue;
    if (moment.tz(startMs, tz).year() !== targetYear) continue;

    bumpDateActivity(startMs);
    const identity = resolveGameIdentityInfo(
      data,
      doc.channelId,
      gatherByThreadId,
      gatherNameByBggId
    );
    gamesInYear.push({ channelId: doc.channelId, data, identity, startMs, durationMs });

    if (!gameCounts.has(identity.key)) {
      gameCounts.set(identity.key, {
        key: identity.key,
        displayName: identity.displayName,
        count: 0,
        winnersByUser: new Map(),
      });
    }
    const gameEntry = gameCounts.get(identity.key);
    gameEntry.count += 1;
    // Prefer a non-BGG-# display name if a later game had a better name
    if (
      gameEntry.displayName.startsWith("BGG #") &&
      !identity.displayName.startsWith("BGG #")
    ) {
      gameEntry.displayName = identity.displayName;
    }

    // Players at the table
    const rawPlayers = Array.isArray(data.players) ? data.players : [];
    const gamePlayerIds = [
      ...new Set(rawPlayers.map((p) => normalizeId(p?.userId)).filter(Boolean)),
    ];

    if (gamePlayerIds.length > biggestTableCount) {
      biggestTableCount = gamePlayerIds.length;
      biggestTableGames = [identity.displayName];
    } else if (
      gamePlayerIds.length > 0 &&
      gamePlayerIds.length === biggestTableCount &&
      !biggestTableGames.includes(identity.displayName)
    ) {
      biggestTableGames.push(identity.displayName);
    }

    if (durationMs != null && durationMs > longestGameDurationMs) {
      longestGameDurationMs = durationMs;
      longestGameInfo = {
        displayName: identity.displayName,
        durationMs,
      };
    }

    for (const uid of gamePlayerIds) {
      distinctPlayers.add(uid);
      if (!playerGames.has(uid)) {
        playerGames.set(uid, {
          userId: uid,
          gamesPlayed: 0,
          byGame: new Map(),
          crowns: 0,
        });
      }
      const pStat = playerGames.get(uid);
      pStat.gamesPlayed += 1;
      const existing = pStat.byGame.get(identity.key) || {
        key: identity.key,
        displayName: identity.displayName,
        count: 0,
      };
      existing.count += 1;
      pStat.byGame.set(identity.key, existing);
    }

    // Tablemate pairs (only non-opted-out players)
    const visiblePlayers = gamePlayerIds
      .filter((uid) => !isUserOptedOut(uid, optedOutIds))
      .sort();
    for (let i = 0; i < visiblePlayers.length; i += 1) {
      for (let j = i + 1; j < visiblePlayers.length; j += 1) {
        const pairKey = `${visiblePlayers[i]}::${visiblePlayers[j]}`;
        const existing = pairCounts.get(pairKey) || {
          users: [visiblePlayers[i], visiblePlayers[j]],
          count: 0,
        };
        existing.count += 1;
        pairCounts.set(pairKey, existing);
      }
    }

    // Winners / crowns
    const winnerIds = extractWinnerIds(data);
    for (const uid of winnerIds) {
      totalCrowns += 1;
      crownsByUser.set(uid, (crownsByUser.get(uid) || 0) + 1);
      gameEntry.winnersByUser.set(
        uid,
        (gameEntry.winnersByUser.get(uid) || 0) + 1
      );
      if (!playerGames.has(uid)) {
        playerGames.set(uid, {
          userId: uid,
          gamesPlayed: 0,
          byGame: new Map(),
          crowns: 0,
        });
      }
      playerGames.get(uid).crowns += 1;
    }

    // History: decks, cards, dice
    const history = Array.isArray(data.history) ? data.history : [];
    const deckTemplateByName = new Map();
    for (const entry of history) {
      if (
        entry?.action?.category === "card" &&
        entry?.action?.type === "create"
      ) {
        const details = entry.details || {};
        const templateLabel = String(
          details.cardSetDisplay || details.cardSetType || ""
        ).trim();
        const deckName = String(details.deckName || "").trim();
        if (templateLabel) {
          deckTemplateCounts.set(
            templateLabel,
            (deckTemplateCounts.get(templateLabel) || 0) + 1
          );
          if (deckName) {
            deckTemplateByName.set(deckName.toLowerCase(), templateLabel);
          }
        }
      }
    }

    const cardLookup = buildCardLookup(data, deckTemplateByName);

    const recordNamedDraw = (displayName, deckTemplate) => {
      if (!displayName) return;
      namedCardDraws += 1;
      const groupKey = `${String(deckTemplate || "").toLowerCase()}::${displayName.toLowerCase()}`;
      const existing = drawnCardCounts.get(groupKey) || {
        displayName,
        deckTemplate: deckTemplate || "",
        count: 0,
      };
      existing.count += 1;
      drawnCardCounts.set(groupKey, existing);
    };

    for (const entry of history) {
      const category = entry?.action?.category;
      const type = entry?.action?.type;
      const details = entry?.details || {};

      if (type === ROLL_ACTION_TYPE) {
        diceRolls += 1;
        continue;
      }

      if (category !== "card") continue;

      if (type === "draw" || type === "deal") {
        if (Number.isInteger(details.cardCount) && details.cardCount > 0) {
          totalCardsDrawn += details.cardCount;
        } else if (
          Number.isInteger(details.totalCardsDealt) &&
          details.totalCardsDealt > 0
        ) {
          totalCardsDrawn += details.totalCardsDealt;
        } else if (Array.isArray(details.cardIds) && details.cardIds.length > 0) {
          totalCardsDrawn += details.cardIds.length;
        } else {
          totalCardsDrawn += 1;
        }

        if (type === "draw" && details.isSecret !== true) {
          const deckName = String(details.deckName || "").trim();
          const fallbackTemplate =
            deckTemplateByName.get(deckName.toLowerCase()) || deckName || "";
          if (details.cardId) {
            const resolved = cardLookup.get(String(details.cardId));
            if (resolved) {
              recordNamedDraw(
                resolved.displayName,
                resolved.deckTemplate || fallbackTemplate
              );
            } else if (
              typeof details.cardName === "string" &&
              details.cardName.trim()
            ) {
              recordNamedDraw(details.cardName.trim(), fallbackTemplate);
            }
          } else if (Array.isArray(details.cardIds)) {
            for (const cid of details.cardIds) {
              const resolved = cardLookup.get(String(cid));
              if (resolved) {
                recordNamedDraw(
                  resolved.displayName,
                  resolved.deckTemplate || fallbackTemplate
                );
              }
            }
          }
        }
      } else if (type === "play") {
        if (Number.isInteger(details.cardCount) && details.cardCount > 0) {
          totalCardsPlayed += details.cardCount;
        } else {
          totalCardsPlayed += 1;
        }
      }
    }
  }

  // Busiest month & busiest game nights (top 1-3 dates, ties included)
  const busiestMonth = topTiedEntries(monthActivity);
  const sortedDatesDesc = [...dateActivity.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });
  let busiestDates = [];
  if (sortedDatesDesc.length > 0) {
    const cutoffIdx = Math.min(2, sortedDatesDesc.length - 1);
    const cutoffCount = sortedDatesDesc[cutoffIdx][1];
    busiestDates = sortedDatesDesc
      .filter(([, count]) => count >= cutoffCount)
      .map(([dateKey, count]) => ({ dateKey, count }));
  }

  // Most-used deck template
  const mostUsedDeckTemplate = topTiedEntries(deckTemplateCounts);

  // Most-drawn card
  let mostDrawnCards = [];
  let mostDrawnCardCount = 0;
  for (const item of drawnCardCounts.values()) {
    if (item.count > mostDrawnCardCount) {
      mostDrawnCardCount = item.count;
      mostDrawnCards = [item];
    } else if (item.count > 0 && item.count === mostDrawnCardCount) {
      mostDrawnCards.push(item);
    }
  }
  mostDrawnCards.sort((a, b) => a.displayName.localeCompare(b.displayName));

  // Most-played games (top 5)
  const sortedGames = [...gameCounts.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.displayName.localeCompare(b.displayName);
  });
  const topGames = sortedGames.slice(0, 5);

  // New decks added to catalog in targetYear (bot-wide)
  const newCatalogDecks = [];
  for (const tpl of catalogTemplates || []) {
    if (!tpl || tpl.created_by === "seed") continue;
    const createdMs = parseTimestampMs(tpl.created_at);
    if (createdMs == null) continue;
    if (moment.tz(createdMs, tz).year() !== targetYear) continue;
    newCatalogDecks.push({
      id: tpl.id,
      name: tpl.name,
      createdBy: tpl.created_by,
    });
  }
  newCatalogDecks.sort((a, b) => String(a.name).localeCompare(String(b.name)));

  const approvedGuildRequesters = new Set();
  for (const req of approvedPublishRequests || []) {
    if (String(req?.guildId) !== String(guildId)) continue;
    if (req?.status !== "approved") continue;
    const tsMs = parseTimestampMs(req.reviewedAt || req.createdAt);
    if (tsMs == null || moment.tz(tsMs, tz).year() !== targetYear) continue;
    if (req.requesterId && !isUserOptedOut(req.requesterId, optedOutIds)) {
      approvedGuildRequesters.add(String(req.requesterId));
    }
  }

  // Crowns & champions (compute true top including opted-out players so opt-out never promotes a runner-up)
  const trueMostCrowns = topTiedEntries(crownsByUser);
  const visibleTopCrownKeys = trueMostCrowns.keys.filter(
    (uid) => !isUserOptedOut(uid, optedOutIds)
  );
  const mostCrowns =
    visibleTopCrownKeys.length > 0
      ? { count: trueMostCrowns.count, keys: visibleTopCrownKeys }
      : { count: 0, keys: [] };

  const championsByGame = [];
  for (const game of topGames) {
    const trueTop = topTiedEntries(game.winnersByUser);
    if (trueTop.count <= 0) continue;
    const visibleWinners = trueTop.keys.filter(
      (uid) => !isUserOptedOut(uid, optedOutIds)
    );
    if (visibleWinners.length > 0) {
      championsByGame.push({
        gameKey: game.key,
        displayName: game.displayName,
        wins: trueTop.count,
        winnerIds: visibleWinners,
      });
    }
  }

  // Everyone who won something (visible, sorted later by resolved display name)
  const allWinnerIds = [...crownsByUser.entries()]
    .filter(([uid, count]) => count > 0 && !isUserOptedOut(uid, optedOutIds))
    .map(([uid]) => uid);

  // Tablemate pairs (top 1-3 pairs; prefer pairs with >= 2 games together, else >= 1)
  const sortedPairs = [...pairCounts.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return `${a.users[0]}::${a.users[1]}`.localeCompare(
      `${b.users[0]}::${b.users[1]}`
    );
  });
  const multiGamePairs = sortedPairs.filter((p) => p.count >= 2);
  const candidatePairs = multiGamePairs.length > 0 ? multiGamePairs : sortedPairs;
  let topTablemates = [];
  if (candidatePairs.length > 0) {
    const cutoffIdx = Math.min(2, candidatePairs.length - 1);
    const cutoffCount = candidatePairs[cutoffIdx].count;
    topTablemates = candidatePairs.filter((p) => p.count >= cutoffCount);
  }

  // Per-player summaries (visible players with >= 1 game played)
  const playerSummaries = [];
  for (const pStat of playerGames.values()) {
    if (pStat.gamesPlayed <= 0) continue;
    if (isUserOptedOut(pStat.userId, optedOutIds)) continue;
    const favList = [...pStat.byGame.values()].sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.displayName.localeCompare(b.displayName);
    });
    const maxFav = favList[0]?.count || 0;
    const favorites = favList.filter((g) => g.count === maxFav);
    playerSummaries.push({
      userId: pStat.userId,
      gamesPlayed: pStat.gamesPlayed,
      favorites,
      crowns: pStat.crowns,
    });
  }

  const wordle = computeWordleWrapped(wordleResults, { year: targetYear });

  const hasAnyData = gamesInYear.length > 0 || wordle !== null;

  return {
    guildId: String(guildId ?? ""),
    year: targetYear,
    timezone: tz,
    isYearToDate,
    hasAnyData,
    storedNames,
    overview: {
      totalGames: gamesInYear.length,
      distinctGames: gameCounts.size,
      distinctPlayers: distinctPlayers.size,
      gathersStarted: gathersInYear.length,
      playersSeatedInGathers: totalSeatedInGathers,
      busiestMonth,
      busiestDates,
      totalCardsDrawn,
      totalCardsPlayed,
      namedCardDraws,
      mostUsedDeckTemplate,
      mostDrawnCards,
      mostDrawnCardCount,
      diceRolls,
    },
    games: {
      topGames: topGames.map((g) => ({
        key: g.key,
        displayName: g.displayName,
        count: g.count,
      })),
      biggestTable:
        biggestTableCount > 0
          ? { count: biggestTableCount, games: biggestTableGames }
          : null,
      longestGame: longestGameInfo,
      newCatalogDecks,
      approvedGuildRequesters: [...approvedGuildRequesters],
    },
    crowns: {
      totalCrowns,
      mostCrowns,
      championsByGame,
      allWinnerIds,
    },
    players: {
      summaries: playerSummaries,
      topTablemates,
    },
    wordle,
  };
}

function buildWrappedEmbeds(stats, { guildName = "Server", resolveName, isPreview = false } = {}) {
  const nameOf = (userId) => {
    if (typeof resolveName === "function") {
      const resolved = resolveName(userId);
      if (resolved) return resolved;
    }
    return stats.storedNames?.get?.(String(userId)) || `User ${userId}`;
  };

  const embeds = [];
  const ytdSuffix = stats.isYearToDate ? " (Year to Date)" : "";
  const maxEmbedChars =
    EMBED_TOTAL_CHAR_LIMIT - (isPreview ? PREVIEW_FOOTER.length + 1 : 0);

  // Card 1: The gaming year in numbers
  const ov = stats.overview;
  if (ov.totalGames > 0 || ov.gathersStarted > 0) {
    const card1 = new EmbedBuilder()
      .setTitle(`${guildName} Game Wrapped ${stats.year}${ytdSuffix}`)
      .setColor(WRAPPED_COLORS.overview);

    const overviewLines = [];
    if (ov.totalGames > 0) {
      overviewLines.push(
        `**${ov.totalGames}** ${ov.totalGames === 1 ? "game" : "games"} played across **${ov.distinctGames}** distinct ${ov.distinctGames === 1 ? "title" : "titles"} with **${ov.distinctPlayers}** ${ov.distinctPlayers === 1 ? "player" : "players"} at the table.`
      );
    }
    if (ov.gathersStarted > 0) {
      overviewLines.push(
        `**${ov.gathersStarted}** game ${ov.gathersStarted === 1 ? "night" : "nights"} launched via LFG (**${ov.playersSeatedInGathers}** seats filled).`
      );
    }
    if (overviewLines.length > 0) {
      card1.setDescription(overviewLines.join("\n"));
    }

    if (ov.busiestMonth.count > 0) {
      const months = ov.busiestMonth.keys.map(formatMonthLabel);
      const monthLine = `${formatNameList(months)} (${ov.busiestMonth.count} ${ov.busiestMonth.count === 1 ? "session" : "sessions"})`;
      const dateItems = ov.busiestDates.map(
        (d) => `${formatDateLabel(d.dateKey)} (${d.count})`
      );
      const peakLines = [`**Busiest month:** ${monthLine}`];
      if (dateItems.length > 0) {
        peakLines.push(
          `**Busiest game nights:** ${joinItemsWithinLimit(dateItems, ", ", 500)}`
        );
      }
      card1.addFields({
        name: "Peak Game Nights",
        value: peakLines.join("\n").slice(0, FIELD_VALUE_MAX),
      });
    }

    const cardLines = [];
    if (ov.totalCardsDrawn > 0 || ov.totalCardsPlayed > 0) {
      cardLines.push(
        `**${ov.totalCardsDrawn.toLocaleString("en-US")}** cards drawn · **${ov.totalCardsPlayed.toLocaleString("en-US")}** cards played`
      );
    }
    if (ov.mostUsedDeckTemplate.count > 0) {
      cardLines.push(
        `**Most-used deck template:** ${formatNameList(ov.mostUsedDeckTemplate.keys)} (${ov.mostUsedDeckTemplate.count}×)`
      );
    }
    if (ov.mostDrawnCards.length > 0) {
      const cardLabels = ov.mostDrawnCards.map((c) =>
        c.deckTemplate ? `**${c.displayName}** (${c.deckTemplate})` : `**${c.displayName}**`
      );
      cardLines.push(
        `**Most-drawn card:** ${joinItemsWithinLimit(cardLabels, ", ", 500)} (${ov.mostDrawnCardCount}×)`
      );
    }
    if (ov.diceRolls > 0) {
      cardLines.push(
        `**Dice rolled in active games:** ${ov.diceRolls.toLocaleString("en-US")}`
      );
    }
    if (cardLines.length > 0) {
      card1.addFields({
        name: "Cards & Dice",
        value: cardLines.join("\n").slice(0, FIELD_VALUE_MAX),
      });
    }

    embeds.push(card1);
  }

  // Card 2: Games of the year
  const gm = stats.games;
  if (gm.topGames.length > 0 || gm.newCatalogDecks.length > 0) {
    const card2 = new EmbedBuilder()
      .setTitle(`Games of ${stats.year}`)
      .setColor(WRAPPED_COLORS.games);

    if (gm.topGames.length > 0) {
      const lines = gm.topGames.map(
        (g, idx) =>
          `${idx + 1}. **${g.displayName}** — ${g.count} ${g.count === 1 ? "game" : "games"}`
      );
      card2.addFields({
        name: "Most-Played Games",
        value: joinItemsWithinLimit(lines, "\n", FIELD_VALUE_MAX),
      });
    }

    const notableLines = [];
    if (gm.biggestTable) {
      notableLines.push(
        `**Biggest table:** ${gm.biggestTable.count} players (${joinItemsWithinLimit(gm.biggestTable.games, ", ", 400)})`
      );
    }
    if (gm.longestGame) {
      const dur = formatDuration(gm.longestGame.durationMs);
      if (dur) {
        notableLines.push(
          `**Longest game:** ${gm.longestGame.displayName} (${dur})`
        );
      }
    }
    if (notableLines.length > 0) {
      card2.addFields({
        name: "Table Highlights",
        value: notableLines.join("\n").slice(0, FIELD_VALUE_MAX),
      });
    }

    if (gm.newCatalogDecks.length > 0) {
      const deckNames = gm.newCatalogDecks.map((d) => d.name);
      const count = deckNames.length;
      const parts = [
        `**${count}** new ${count === 1 ? "deck" : "decks"} added to the bot-wide catalog: ${joinItemsWithinLimit(deckNames, ", ", 700)}`,
      ];
      if (gm.approvedGuildRequesters.length > 0) {
        const requesterNames = gm.approvedGuildRequesters
          .map(nameOf)
          .sort((a, b) => a.localeCompare(b));
        parts.push(
          `Approved submissions from this server: ${formatNameList(requesterNames)}`
        );
      }
      card2.addFields({
        name: "New Decks in the Catalog",
        value: parts.join("\n").slice(0, FIELD_VALUE_MAX),
      });
    }

    embeds.push(card2);
  }

  // Card 3: Crowns and champions
  const cr = stats.crowns;
  if (cr.totalCrowns > 0) {
    const card3 = new EmbedBuilder()
      .setTitle("Crowns & Champions")
      .setColor(WRAPPED_COLORS.crowns);

    const introParts = [
      `**${cr.totalCrowns}** ${cr.totalCrowns === 1 ? "crown" : "crowns"} awarded this year 👑`,
    ];
    if (cr.mostCrowns.count > 0 && cr.mostCrowns.keys.length > 0) {
      const topNames = cr.mostCrowns.keys
        .map(nameOf)
        .sort((a, b) => a.localeCompare(b));
      const formatted =
        topNames.length <= 5
          ? formatNameList(topNames.map((n) => `**${n}**`))
          : joinItemsWithinLimit(
              topNames.map((n) => `**${n}**`),
              ", ",
              500
            );
      introParts.push(
        `${formatted} collected the most crowns this year (${cr.mostCrowns.count}) 👑`
      );
    }
    card3.setDescription(introParts.join("\n").slice(0, DESCRIPTION_MAX));

    if (cr.championsByGame.length > 0) {
      const champLines = cr.championsByGame.map((item) => {
        const names = item.winnerIds
          .map(nameOf)
          .sort((a, b) => a.localeCompare(b));
        return `**${item.displayName}** champion: ${formatNameList(names)} 👑`;
      });
      card3.addFields({
        name: "Champions by Game",
        value: joinItemsWithinLimit(champLines, "\n", FIELD_VALUE_MAX),
      });
    }

    const winnerFields =
      cr.allWinnerIds.length > 0
        ? chunkItemsWithinLimit(
            cr.allWinnerIds.map(nameOf).sort((a, b) => a.localeCompare(b)),
            ", ",
            FIELD_VALUE_MAX
          ).map((value, idx) => ({
            name:
              idx === 0
                ? "Everyone Who Won Something"
                : "Everyone Who Won Something (cont.)",
            value,
          }))
        : [];

    embeds.push(
      ...appendFieldsWithContinuation(card3, winnerFields, {
        title: "Crowns & Champions",
        color: WRAPPED_COLORS.crowns,
        maxChars: maxEmbedChars,
      })
    );
  }

  // Card 4: Players and game-night regulars
  const pl = stats.players;
  if (pl.summaries.length > 0) {
    const card4 = new EmbedBuilder()
      .setTitle("Players & Game-Night Regulars")
      .setColor(WRAPPED_COLORS.players);

    const playerLines = pl.summaries
      .map((p) => {
        const displayName = nameOf(p.userId);
        const favNames = p.favorites.map((f) => f.displayName);
        const favCount = p.favorites[0]?.count || 0;
        const favPart =
          favNames.length > 0
            ? `, favorite ${joinItemsWithinLimit(favNames, " / ", 200)} (${favCount})`
            : "";
        const crownPart =
          p.crowns > 0
            ? ` · crowned ${p.crowns} ${p.crowns === 1 ? "time" : "times"}`
            : "";
        return {
          sortKey: displayName,
          line: `**${displayName}**: ${p.gamesPlayed} ${p.gamesPlayed === 1 ? "game" : "games"}${favPart}${crownPart}`,
        };
      })
      .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
      .map((item) => item.line);

    const playerFields = chunkItemsWithinLimit(
      playerLines,
      "\n",
      FIELD_VALUE_MAX
    ).map((value, idx) => ({
      name: idx === 0 ? "Each Player's Year" : "Each Player's Year (cont.)",
      value,
    }));

    if (pl.topTablemates.length > 0) {
      const pairLines = pl.topTablemates.map((pair) => {
        const pairNames = pair.users
          .map(nameOf)
          .sort((a, b) => a.localeCompare(b));
        return `**${pairNames[0]}** and **${pairNames[1]}** shared the table ${pair.count} ${pair.count === 1 ? "time" : "times"}`;
      });
      playerFields.push({
        name: "Most Frequent Tablemates",
        value: joinItemsWithinLimit(pairLines, "\n", FIELD_VALUE_MAX),
      });
    }

    embeds.push(
      ...appendFieldsWithContinuation(card4, playerFields, {
        title: "Players & Game-Night Regulars",
        color: WRAPPED_COLORS.players,
        maxChars: maxEmbedChars,
      })
    );
  }

  // Card 5: Wordle, together (strictly group-level)
  const wl = stats.wordle;
  if (wl) {
    const wordleTitle =
      embeds.length === 0
        ? `${guildName} Game Wrapped ${stats.year}${ytdSuffix} — Wordle, Together`
        : "Wordle, Together";
    const card5 = new EmbedBuilder()
      .setTitle(wordleTitle)
      .setColor(WRAPPED_COLORS.wordle);

    const avgStr = wl.groupAverage.toFixed(2);
    let avgLine = `Group average: **${avgStr}**`;
    if (wl.prevYearAverage != null) {
      const prevStr = wl.prevYearAverage.toFixed(2);
      avgLine += ` *(vs **${prevStr}** in ${stats.year - 1})*`;
    }

    const lines = [
      `**${wl.puzzlesPlayed}** puzzles played together (**${wl.totalSubmissions.toLocaleString("en-US")}** results submitted)`,
      avgLine,
    ];

    if (wl.toughestDay) {
      const dateStr = formatDateLabel(wl.toughestDay.puzzleDate);
      const nytPart =
        wl.toughestDay.nytNumber != null
          ? ` (#${wl.toughestDay.nytNumber.toLocaleString("en-US")})`
          : "";
      lines.push(
        `Toughest day: **${dateStr}${nytPart}** — group avg **${wl.toughestDay.avg.toFixed(2)}**`
      );
    }

    const streakParts = [
      `Longest shared streak: **${wl.longestSharedStreak}** ${wl.longestSharedStreak === 1 ? "day" : "days"}`,
    ];
    if (wl.fullTableDays > 0) {
      streakParts.push(
        `**${wl.fullTableDays}** full-table ${wl.fullTableDays === 1 ? "day" : "days"}`
      );
    }
    lines.push(streakParts.join(" · "));

    card5.setDescription(lines.join("\n"));
    card5.setFooter({ text: WORDLE_AVG_FOOTNOTE });
    embeds.push(card5);
  }

  if (isPreview && embeds.length > 0) {
    const last = embeds[embeds.length - 1];
    const existingFooter = last.data?.footer?.text;
    const footerText = existingFooter
      ? `${existingFooter} · ${PREVIEW_FOOTER}`
      : PREVIEW_FOOTER;
    last.setFooter({ text: footerText });
  }

  return embeds;
}

module.exports = {
  PREVIEW_FOOTER,
  WORDLE_AVG_FOOTNOTE,
  WRAPPED_COLORS,
  buildCardLookup,
  buildWrappedEmbeds,
  computeWordleWrapped,
  computeWrappedStats,
  extractGameTimestamps,
  extractWinnerIds,
  formatCardShortName,
  formatDuration,
  isAbortedDeletedGame,
  parseDiscordSnowflakeMs,
  parseTimestampMs,
  resolveWrappedTimezone,
};
