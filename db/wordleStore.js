const path = require("path");
const { Database } = require("bun:sqlite");
const { ensureDataDir } = require("./dataDir.js");
const {
  normalizeReactionsMap,
  normalizeScoreKey,
} = require("../modules/wordle/reactions.js");

const WORDLE_DB_FILENAME = "wordle.sqlite";
const DEFAULT_PROMPT_TIME = "20:00";
const DEFAULT_TIMEZONE = "America/New_York";

function openWordleDatabase(dbPath) {
  const db = new Database(dbPath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS wordle_config (
      guild_id TEXT NOT NULL PRIMARY KEY,
      channel_id TEXT NOT NULL,
      prompt_time TEXT NOT NULL DEFAULT '20:00',
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_prompt_date TEXT,
      last_picker_id TEXT,
      last_weekly_recap_date TEXT,
      all_time_backfill_at TEXT,
      reactions_json TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS wordle_results (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      puzzle_date TEXT NOT NULL,
      nyt_number INTEGER,
      score TEXT NOT NULL,
      hard_mode INTEGER NOT NULL DEFAULT 0,
      start_word TEXT,
      remaining_counts TEXT,
      after_guess_1 INTEGER,
      after_guess_2 INTEGER,
      message_id TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id, puzzle_date)
    );

    CREATE INDEX IF NOT EXISTS idx_wordle_results_guild_date
      ON wordle_results (guild_id, puzzle_date);

    CREATE INDEX IF NOT EXISTS idx_wordle_results_guild_message
      ON wordle_results (guild_id, message_id);
  `);

  const configColumns = db
    .query("PRAGMA table_info(wordle_config)")
    .all()
    .map((c) => c.name);
  if (!configColumns.includes("all_time_backfill_at")) {
    db.exec("ALTER TABLE wordle_config ADD COLUMN all_time_backfill_at TEXT");
  }
  if (!configColumns.includes("last_weekly_recap_date")) {
    db.exec(
      "ALTER TABLE wordle_config ADD COLUMN last_weekly_recap_date TEXT"
    );
  }
  if (!configColumns.includes("reactions_json")) {
    db.exec("ALTER TABLE wordle_config ADD COLUMN reactions_json TEXT");
  }

  const columns = db
    .query("PRAGMA table_info(wordle_results)")
    .all()
    .map((c) => c.name);
  if (!columns.includes("after_guess_1")) {
    db.exec("ALTER TABLE wordle_results ADD COLUMN after_guess_1 INTEGER");
  }
  if (!columns.includes("after_guess_2")) {
    db.exec("ALTER TABLE wordle_results ADD COLUMN after_guess_2 INTEGER");
  }
  return db;
}

function mapConfigRow(row) {
  if (!row) return null;
  let reactions = {};
  if (row.reactions_json != null) {
    try {
      reactions = normalizeReactionsMap(JSON.parse(row.reactions_json));
    } catch {
      reactions = {};
    }
  }
  return {
    guildId: row.guild_id,
    channelId: row.channel_id,
    time: row.prompt_time,
    timezone: row.timezone,
    enabled: Boolean(row.enabled),
    lastPromptDate: row.last_prompt_date ?? null,
    lastPickerId: row.last_picker_id ?? null,
    lastWeeklyRecapDate: row.last_weekly_recap_date ?? null,
    allTimeBackfillAt: row.all_time_backfill_at ?? null,
    reactions,
    updatedAt: row.updated_at ?? null,
  };
}

function parseScoreValue(raw) {
  if (raw === "X" || raw === "x") return "X";
  const num = Number(raw);
  if (Number.isInteger(num) && num >= 1 && num <= 6) return num;
  return String(raw);
}

function mapResultRow(row) {
  if (!row) return null;
  let remaining = null;
  if (row.remaining_counts != null) {
    try {
      const parsed = JSON.parse(row.remaining_counts);
      if (Array.isArray(parsed)) remaining = parsed;
    } catch {
      remaining = null;
    }
  }
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    puzzleDate: row.puzzle_date,
    nytNumber: row.nyt_number ?? null,
    score: parseScoreValue(row.score),
    hardMode: Boolean(row.hard_mode),
    startWord: row.start_word ?? null,
    remaining,
    afterGuess1: row.after_guess_1 ?? null,
    afterGuess2: row.after_guess_2 ?? null,
    messageId: row.message_id,
    source: row.source,
    createdAt: row.created_at,
  };
}

class WordleStore {
  constructor(options = {}) {
    this.dbPath = WordleStore.resolvePath(options);
    this.db = openWordleDatabase(this.dbPath);
  }

  static resolvePath(options = {}) {
    if (options.dbPath) return options.dbPath;
    const dataDir = options.dataDir || ensureDataDir();
    return path.join(dataDir, WORDLE_DB_FILENAME);
  }

  close() {
    this.db?.close();
  }

  getConfig(guildId) {
    const row = this.db
      .query(
        `SELECT guild_id, channel_id, prompt_time, timezone, enabled,
                last_prompt_date, last_picker_id, last_weekly_recap_date,
                all_time_backfill_at, reactions_json, updated_at
         FROM wordle_config
         WHERE guild_id = ?`
      )
      .get(String(guildId));
    return mapConfigRow(row);
  }

  listEnabledConfigs() {
    const rows = this.db
      .query(
        `SELECT guild_id, channel_id, prompt_time, timezone, enabled,
                last_prompt_date, last_picker_id, last_weekly_recap_date,
                all_time_backfill_at, reactions_json, updated_at
         FROM wordle_config
         WHERE enabled = 1`
      )
      .all();
    return rows.map(mapConfigRow);
  }

  upsertConfig({
    guildId,
    channelId,
    time = DEFAULT_PROMPT_TIME,
    timezone = DEFAULT_TIMEZONE,
    enabled = true,
  }) {
    const existing = this.getConfig(guildId);
    const lastPromptDate = existing?.lastPromptDate ?? null;
    const lastPickerId = existing?.lastPickerId ?? null;
    const lastWeeklyRecapDate = existing?.lastWeeklyRecapDate ?? null;
    const channelChanged =
      existing != null && existing.channelId !== String(channelId);
    const allTimeBackfillAt = channelChanged
      ? null
      : (existing?.allTimeBackfillAt ?? null);

    this.db
      .query(
        `INSERT INTO wordle_config (
           guild_id, channel_id, prompt_time, timezone, enabled,
           last_prompt_date, last_picker_id, last_weekly_recap_date,
           all_time_backfill_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT (guild_id) DO UPDATE SET
           channel_id = excluded.channel_id,
           prompt_time = excluded.prompt_time,
           timezone = excluded.timezone,
           enabled = excluded.enabled,
           all_time_backfill_at = excluded.all_time_backfill_at,
           updated_at = datetime('now')`
      )
      .run(
        String(guildId),
        String(channelId),
        String(time),
        String(timezone),
        enabled ? 1 : 0,
        lastPromptDate,
        lastPickerId,
        lastWeeklyRecapDate,
        allTimeBackfillAt
      );

    return this.getConfig(guildId);
  }

  recordAllTimeBackfill(
    guildId,
    timestamp = new Date().toISOString(),
    expectedChannelId = null
  ) {
    if (expectedChannelId != null) {
      this.db
        .query(
          `UPDATE wordle_config
           SET all_time_backfill_at = ?,
               updated_at = datetime('now')
           WHERE guild_id = ? AND channel_id = ?`
        )
        .run(String(timestamp), String(guildId), String(expectedChannelId));
    } else {
      this.db
        .query(
          `UPDATE wordle_config
           SET all_time_backfill_at = ?,
               updated_at = datetime('now')
           WHERE guild_id = ?`
        )
        .run(String(timestamp), String(guildId));
    }
    return this.getConfig(guildId);
  }

  recordPromptSent(guildId, { lastPromptDate, lastPickerId }) {
    this.db
      .query(
        `UPDATE wordle_config
         SET last_prompt_date = ?,
             last_picker_id = ?,
             updated_at = datetime('now')
         WHERE guild_id = ?`
      )
      .run(
        lastPromptDate ?? null,
        lastPickerId ?? null,
        String(guildId)
      );
    return this.getConfig(guildId);
  }

  recordManualPick(guildId, pickerId) {
    this.db
      .query(
        `UPDATE wordle_config
         SET last_picker_id = ?,
             updated_at = datetime('now')
         WHERE guild_id = ?`
      )
      .run(pickerId ?? null, String(guildId));
    return this.getConfig(guildId);
  }

  recordWeeklyRecapSent(guildId, lastWeeklyRecapDate) {
    this.db
      .query(
        `UPDATE wordle_config
         SET last_weekly_recap_date = ?,
             updated_at = datetime('now')
         WHERE guild_id = ?`
      )
      .run(lastWeeklyRecapDate ?? null, String(guildId));
    return this.getConfig(guildId);
  }

  setReaction(guildId, score, emoji) {
    const key = normalizeScoreKey(score);
    if (!key) {
      throw new Error(`Invalid Wordle score key: ${score}`);
    }
    const existing = this.getConfig(guildId);
    if (!existing) return null;

    const next = { ...existing.reactions };
    if (emoji == null || String(emoji).trim() === "") {
      delete next[key];
    } else {
      next[key] = String(emoji).trim();
    }

    const reactionsJson =
      Object.keys(next).length > 0 ? JSON.stringify(next) : null;

    this.db
      .query(
        `UPDATE wordle_config
         SET reactions_json = ?,
             updated_at = datetime('now')
         WHERE guild_id = ?`
      )
      .run(reactionsJson, String(guildId));

    return this.getConfig(guildId);
  }

  resetReactions(guildId, score = null) {
    if (score != null) {
      return this.setReaction(guildId, score, null);
    }
    const existing = this.getConfig(guildId);
    if (!existing) return null;

    this.db
      .query(
        `UPDATE wordle_config
         SET reactions_json = NULL,
             updated_at = datetime('now')
         WHERE guild_id = ?`
      )
      .run(String(guildId));

    return this.getConfig(guildId);
  }

  upsertResult(entry) {
    const remainingJson =
      Array.isArray(entry.remaining) && entry.remaining.length > 0
        ? JSON.stringify(entry.remaining)
        : null;

    this.db
      .query(
        `INSERT INTO wordle_results (
           guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
           start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (guild_id, user_id, puzzle_date) DO UPDATE SET
           nyt_number = excluded.nyt_number,
           score = excluded.score,
           hard_mode = excluded.hard_mode,
           start_word = excluded.start_word,
           remaining_counts = excluded.remaining_counts,
           after_guess_1 = excluded.after_guess_1,
           after_guess_2 = excluded.after_guess_2,
           message_id = excluded.message_id,
           source = excluded.source,
           created_at = excluded.created_at`
      )
      .run(
        String(entry.guildId),
        String(entry.userId),
        String(entry.puzzleDate),
        entry.nytNumber ?? null,
        String(entry.score),
        entry.hardMode ? 1 : 0,
        entry.startWord ?? null,
        remainingJson,
        entry.afterGuess1 ?? null,
        entry.afterGuess2 ?? null,
        String(entry.messageId),
        String(entry.source),
        Number(entry.createdAt ?? Date.now())
      );
  }

  insertResultIfAbsent(entry) {
    const remainingJson =
      Array.isArray(entry.remaining) && entry.remaining.length > 0
        ? JSON.stringify(entry.remaining)
        : null;

    const info = this.db
      .query(
        `INSERT OR IGNORE INTO wordle_results (
           guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
           start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(entry.guildId),
        String(entry.userId),
        String(entry.puzzleDate),
        entry.nytNumber ?? null,
        String(entry.score),
        entry.hardMode ? 1 : 0,
        entry.startWord ?? null,
        remainingJson,
        entry.afterGuess1 ?? null,
        entry.afterGuess2 ?? null,
        String(entry.messageId),
        String(entry.source),
        Number(entry.createdAt ?? Date.now())
      );

    return Number(info?.changes ?? 0) > 0;
  }

  deleteResultByMessageId(guildId, messageId) {
    const info = this.db
      .query(
        `DELETE FROM wordle_results
         WHERE guild_id = ? AND message_id = ?`
      )
      .run(String(guildId), String(messageId));
    return Number(info?.changes ?? 0);
  }

  getResultsForDate(guildId, puzzleDate) {
    const rows = this.db
      .query(
        `SELECT guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
                start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
         FROM wordle_results
         WHERE guild_id = ? AND puzzle_date = ?
         ORDER BY created_at ASC`
      )
      .all(String(guildId), String(puzzleDate));
    return rows.map(mapResultRow);
  }

  getResultsForUser(guildId, userId) {
    const rows = this.db
      .query(
        `SELECT guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
                start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
         FROM wordle_results
         WHERE guild_id = ? AND user_id = ?
         ORDER BY puzzle_date ASC`
      )
      .all(String(guildId), String(userId));
    return rows.map(mapResultRow);
  }

  getResultsSince(guildId, sinceDate = null) {
    if (sinceDate) {
      const rows = this.db
        .query(
          `SELECT guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
                  start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
           FROM wordle_results
           WHERE guild_id = ? AND puzzle_date >= ?
           ORDER BY puzzle_date ASC`
        )
        .all(String(guildId), String(sinceDate));
      return rows.map(mapResultRow);
    }

    const rows = this.db
      .query(
        `SELECT guild_id, user_id, puzzle_date, nyt_number, score, hard_mode,
                start_word, remaining_counts, after_guess_1, after_guess_2, message_id, source, created_at
         FROM wordle_results
         WHERE guild_id = ?
         ORDER BY puzzle_date ASC`
      )
      .all(String(guildId));
    return rows.map(mapResultRow);
  }

  getActiveUserIds(guildId, sinceDate) {
    const rows = this.db
      .query(
        `SELECT DISTINCT user_id
         FROM wordle_results
         WHERE guild_id = ? AND puzzle_date >= ?
         ORDER BY user_id ASC`
      )
      .all(String(guildId), String(sinceDate));
    return rows.map((row) => row.user_id);
  }
}

module.exports = {
  WordleStore,
  WORDLE_DB_FILENAME,
  DEFAULT_PROMPT_TIME,
  DEFAULT_TIMEZONE,
  openWordleDatabase,
};
