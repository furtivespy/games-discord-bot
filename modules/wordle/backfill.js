const { parseWordleMessageDetailed } = require("./parser");
const { formatPuzzleDate } = require("./stats");

const PAGE_SIZE = 100;
const DEFAULT_DELAY_MS = 250;
const PROGRESS_INTERVAL_PAGES = 5;

const runningGuilds = new Set();

function isBackfillRunning(guildId) {
  return runningGuilds.has(String(guildId));
}

function waitMs(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toMessageArray(fetched) {
  if (!fetched) return [];
  if (Array.isArray(fetched)) return fetched;
  if (typeof fetched.values === "function") return Array.from(fetched.values());
  return [];
}

async function runBackfill({
  store,
  guildId,
  channel,
  config,
  days = null,
  onProgress = null,
  delayMs = DEFAULT_DELAY_MS,
  nowMs = Date.now(),
}) {
  const guildKey = String(guildId);
  if (runningGuilds.has(guildKey)) {
    return { alreadyRunning: true };
  }

  runningGuilds.add(guildKey);
  try {
    const cutoffMs =
      typeof days === "number" && days > 0
        ? nowMs - days * 24 * 60 * 60 * 1000
        : null;

    let before = undefined;
    let pages = 0;
    let scanned = 0;
    let imported = 0;
    let duplicatesSkipped = 0;
    let parseFailures = 0;
    let earliestDate = null;
    let latestDate = null;
    let reachedCutoff = false;

    while (true) {
      const fetchOptions = before
        ? { limit: PAGE_SIZE, before }
        : { limit: PAGE_SIZE };
      const fetched = await channel.messages.fetch(fetchOptions);
      const messages = toMessageArray(fetched);
      if (messages.length === 0) break;

      // Process newest to oldest within each page so latest re-paste on a day wins.
      messages.sort((a, b) => (b.createdTimestamp || 0) - (a.createdTimestamp || 0));

      pages += 1;

      for (const message of messages) {
        const timestamp = message.createdTimestamp || 0;
        if (cutoffMs !== null && timestamp < cutoffMs) {
          reachedCutoff = true;
          break;
        }

        scanned += 1;
        if (message.author?.bot) continue;

        const parsed = parseWordleMessageDetailed(message.content);
        if (!parsed.ok) {
          if (parsed.attempted) parseFailures += 1;
          continue;
        }

        const puzzleDate = formatPuzzleDate(timestamp, config.timezone);
        const inserted = store.insertResultIfAbsent({
          guildId: guildKey,
          userId: message.author.id,
          puzzleDate,
          nytNumber: parsed.result.nytNumber,
          score: parsed.result.score,
          hardMode: parsed.result.hardMode,
          startWord: parsed.result.startWord,
          remaining: parsed.result.remaining,
          afterGuess1: parsed.afterGuess1 ?? null,
          afterGuess2: parsed.afterGuess2 ?? null,
          messageId: message.id,
          source: parsed.result.source,
          createdAt: timestamp,
        });

        if (inserted) {
          imported += 1;
        } else {
          duplicatesSkipped += 1;
        }

        if (!earliestDate || puzzleDate < earliestDate) earliestDate = puzzleDate;
        if (!latestDate || puzzleDate > latestDate) latestDate = puzzleDate;
      }

      if (typeof onProgress === "function" && pages % PROGRESS_INTERVAL_PAGES === 0) {
        await onProgress({
          pages,
          scanned,
          imported,
          duplicatesSkipped,
          parseFailures,
        });
      }

      if (reachedCutoff || messages.length < PAGE_SIZE) {
        break;
      }

      before = messages[messages.length - 1].id;
      await waitMs(delayMs);
    }

    return {
      alreadyRunning: false,
      scanned,
      imported,
      duplicatesSkipped,
      parseFailures,
      earliestDate,
      latestDate,
    };
  } finally {
    runningGuilds.delete(guildKey);
  }
}

module.exports = {
  PAGE_SIZE,
  DEFAULT_DELAY_MS,
  PROGRESS_INTERVAL_PAGES,
  isBackfillRunning,
  runBackfill,
};
