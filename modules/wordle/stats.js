const moment = require("moment-timezone");

const ACTIVE_POOL_DAYS = 14;

const LEADERBOARD_PERIODS = {
  week: { key: "week", label: "Past 7 days", days: 7, minGames: 3 },
  month: { key: "month", label: "Past 30 days", days: 30, minGames: 8 },
  all: { key: "all", label: "All time", days: null, minGames: 15 },
};

function normalizePromptTime(raw) {
  if (typeof raw !== "string") return null;
  const match = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function formatPuzzleDate(timestampMs, timezone) {
  return moment.tz(timestampMs, timezone).format("YYYY-MM-DD");
}

function subtractCalendarDays(dateStr, days) {
  return moment.utc(dateStr, "YYYY-MM-DD").subtract(days, "days").format("YYYY-MM-DD");
}

function diffCalendarDays(earlierDateStr, laterDateStr) {
  const a = moment.utc(earlierDateStr, "YYYY-MM-DD");
  const b = moment.utc(laterDateStr, "YYYY-MM-DD");
  return b.diff(a, "days");
}

function getActivePoolCutoffDate(nowMs, timezone) {
  const today = formatPuzzleDate(nowMs, timezone);
  return subtractCalendarDays(today, ACTIVE_POOL_DAYS - 1);
}

function getPeriodCutoffDate(today, periodKey) {
  const period = LEADERBOARD_PERIODS[periodKey] || LEADERBOARD_PERIODS.all;
  if (!period.days) return null;
  return subtractCalendarDays(today, period.days - 1);
}

function scoreToNumeric(score) {
  if (score === "X" || score === "x") return 7;
  const num = Number(score);
  if (Number.isInteger(num) && num >= 1 && num <= 6) return num;
  return 7;
}

function extractAfterGuess1(result) {
  if (!result || result.source !== "scoredle") return null;
  if (result.score === 1 || result.score === "1") return null;
  if (typeof result.afterGuess1 === "number" && Number.isFinite(result.afterGuess1)) {
    return result.afterGuess1;
  }

  const remaining = result.remaining;
  if (!Array.isArray(remaining) || remaining.length === 0) return null;

  if (result.score === "X" || result.score === "x") {
    // All 6 rows have counts: with starting count -> length >= 7; without -> length <= 6.
    if (remaining.length >= 7) return remaining[1];
    if (remaining.length === 1) return null;
    return remaining[0];
  }

  const numericScore = Number(result.score);
  if (!Number.isInteger(numericScore) || numericScore <= 1) {
    // Solved on guess 1: no remaining count after guess 1.
    return null;
  }

  // Starting count alone (no row counts) has length 1 when score > 2, or is >= 2000 for score 2.
  if (remaining.length === 1) {
    if (numericScore === 2 && remaining[0] < 2000) return remaining[0];
    return null;
  }

  // Solved on guess N (2..6):
  // - length > N: starting count + all N rows (including solved row count) -> index 1.
  // - length === N: either starting count + (N-1) unsolved rows (index 1) OR
  //   no starting count + N rows including `(1)` on the solved row (index 0).
  if (remaining.length > numericScore) {
    return remaining[1] ?? null;
  }
  if (remaining.length === numericScore) {
    const looksLikeNoStartWithSolvedCount =
      remaining[remaining.length - 1] === 1 && remaining[0] < 2000;
    return looksLikeNoStartWithSolvedCount ? remaining[0] : (remaining[1] ?? null);
  }
  return remaining[0] ?? null;
}

function extractAfterGuess2(result) {
  if (!result || result.source !== "scoredle") return null;
  if (
    result.score === 1 ||
    result.score === "1" ||
    result.score === 2 ||
    result.score === "2"
  ) {
    return null;
  }
  if (
    typeof result.afterGuess2 === "number" &&
    Number.isFinite(result.afterGuess2)
  ) {
    return result.afterGuess2;
  }

  const remaining = result.remaining;
  if (!Array.isArray(remaining) || remaining.length < 2) return null;

  if (result.score === "X" || result.score === "x") {
    // All 6 rows have counts: with starting count -> length >= 7; without -> length <= 6.
    if (remaining.length >= 7) return remaining[2] ?? null;
    if (remaining.length === 2 && remaining[0] >= 2000) return null;
    return remaining[1] ?? null;
  }

  const numericScore = Number(result.score);
  if (!Number.isInteger(numericScore) || numericScore <= 2) {
    return null;
  }

  if (remaining.length > numericScore) {
    return remaining[2] ?? null;
  }
  if (remaining.length === numericScore) {
    const looksLikeNoStartWithSolvedCount =
      remaining[remaining.length - 1] === 1 && remaining[0] < 2000;
    return looksLikeNoStartWithSolvedCount
      ? (remaining[1] ?? null)
      : (remaining[2] ?? null);
  }
  if (remaining.length === 2 && remaining[0] >= 2000) {
    return null;
  }
  return remaining[1] ?? null;
}

function computePlayerStats(results, { today } = {}) {
  const sorted = [...results].sort((a, b) =>
    String(a.puzzleDate).localeCompare(String(b.puzzleDate))
  );

  const distribution = {
    1: 0,
    2: 0,
    3: 0,
    4: 0,
    5: 0,
    6: 0,
    X: 0,
  };

  let wins = 0;
  let totalGuesses = 0;
  let hardModeCount = 0;
  let remainingSum = 0;
  let remainingCount = 0;
  let remaining2Sum = 0;
  let remaining2Count = 0;

  let bestStreak = 0;
  let runningStreak = 0;
  let prevWinDate = null;

  for (const entry of sorted) {
    const isLoss = entry.score === "X" || entry.score === "x";
    const key = isLoss ? "X" : String(entry.score);
    if (Object.hasOwn(distribution, key)) {
      distribution[key] += 1;
    }

    totalGuesses += scoreToNumeric(entry.score);
    if (entry.hardMode) hardModeCount += 1;

    const after1 = extractAfterGuess1(entry);
    if (typeof after1 === "number" && Number.isFinite(after1)) {
      remainingSum += after1;
      remainingCount += 1;
    }

    const after2 = extractAfterGuess2(entry);
    if (typeof after2 === "number" && Number.isFinite(after2)) {
      remaining2Sum += after2;
      remaining2Count += 1;
    }

    if (isLoss) {
      runningStreak = 0;
      prevWinDate = null;
    } else {
      if (prevWinDate && diffCalendarDays(prevWinDate, entry.puzzleDate) === 1) {
        runningStreak += 1;
      } else {
        runningStreak = 1;
      }
      prevWinDate = entry.puzzleDate;
      if (runningStreak > bestStreak) {
        bestStreak = runningStreak;
      }
    }
  }

  let currentStreak = 0;
  if (sorted.length > 0 && runningStreak > 0 && prevWinDate) {
    const lastEntry = sorted[sorted.length - 1];
    const lastIsLoss = lastEntry.score === "X" || lastEntry.score === "x";
    if (!lastIsLoss) {
      if (!today) {
        currentStreak = runningStreak;
      } else {
        const gapFromToday = diffCalendarDays(lastEntry.puzzleDate, today);
        // Alive if they won today (0) or yesterday (1). Also tolerate future-dated test fixtures (< 0).
        if (gapFromToday <= 1) {
          currentStreak = runningStreak;
        }
      }
    }
  }

  const played = sorted.length;
  wins = played - distribution.X;

  return {
    played,
    wins,
    losses: distribution.X,
    winPct: played > 0 ? (wins / played) * 100 : 0,
    avgGuesses: played > 0 ? totalGuesses / played : 0,
    hardModeCount,
    hardModePct: played > 0 ? (hardModeCount / played) * 100 : 0,
    currentStreak,
    bestStreak,
    distribution,
    avgRemainingAfterGuess1:
      remainingCount > 0 ? remainingSum / remainingCount : null,
    scoredleRemainingCount: remainingCount,
    avgRemainingAfterGuess2:
      remaining2Count > 0 ? remaining2Sum / remaining2Count : null,
    scoredleRemainingGuess2Count: remaining2Count,
  };
}

function computeLeaderboard(results, { period = "all", today } = {}) {
  const periodSpec = LEADERBOARD_PERIODS[period] || LEADERBOARD_PERIODS.all;
  const cutoff = today ? getPeriodCutoffDate(today, periodSpec.key) : null;

  const filtered = cutoff
    ? results.filter((entry) => entry.puzzleDate >= cutoff)
    : results;

  const byUser = new Map();
  for (const entry of filtered) {
    if (!byUser.has(entry.userId)) byUser.set(entry.userId, []);
    byUser.get(entry.userId).push(entry);
  }

  const rows = [];
  for (const [userId, userResults] of byUser.entries()) {
    const stats = computePlayerStats(userResults, { today });
    if (stats.played < periodSpec.minGames) continue;
    rows.push({
      userId,
      played: stats.played,
      wins: stats.wins,
      winPct: stats.winPct,
      avgGuesses: stats.avgGuesses,
    });
  }

  rows.sort((a, b) => {
    if (a.avgGuesses !== b.avgGuesses) return a.avgGuesses - b.avgGuesses;
    if (b.winPct !== a.winPct) return b.winPct - a.winPct;
    if (b.played !== a.played) return b.played - a.played;
    return String(a.userId).localeCompare(String(b.userId));
  });

  return {
    period: periodSpec,
    cutoff,
    entries: rows,
  };
}

function pickNextPlayer(activeUserIds, lastPickerId, rng = Math.random) {
  const unique = [...new Set(activeUserIds.map(String))];
  if (unique.length === 0) return null;
  if (unique.length === 1) return unique[0];

  const eligible =
    lastPickerId != null
      ? unique.filter((id) => id !== String(lastPickerId))
      : unique;
  const pool = eligible.length > 0 ? eligible : unique;
  const index = Math.floor(rng() * pool.length);
  return pool[Math.min(index, pool.length - 1)];
}

function findMostCommonStartWord(results) {
  const counts = new Map();
  for (const entry of results) {
    if (!entry.startWord) continue;
    const word = String(entry.startWord).toUpperCase();
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  if (counts.size === 0) return null;

  const sorted = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });
  return sorted[0][0];
}

function formatPickerLine(pickerId) {
  if (!pickerId) {
    return "No one is active in the last 14 days to pick tomorrow's starting word.";
  }
  return `🎲 <@${pickerId}>, you're up to pick tomorrow's starting word!`;
}

function buildDailyRecap(todayResults, pickerId, { resolveName } = {}) {
  const nameOf = resolveName || ((userId) => `<@${userId}>`);
  const lines = [];

  if (!todayResults || todayResults.length === 0) {
    lines.push("No one posted a Wordle result today.");
  } else {
    const count = todayResults.length;
    const totalGuesses = todayResults.reduce(
      (sum, entry) => sum + scoreToNumeric(entry.score),
      0
    );
    const avg = (totalGuesses / count).toFixed(2);
    const startWord = findMostCommonStartWord(todayResults);

    const summaryParts = [
      `**Today's Wordle Recap:** ${count} ${count === 1 ? "player" : "players"}`,
      `Avg: **${avg}**`,
    ];
    if (startWord) {
      summaryParts.push(`Starting word: **${startWord}**`);
    }
    lines.push(summaryParts.join(" · "));

    const wins = todayResults.filter(
      (entry) => entry.score !== "X" && entry.score !== "x"
    );
    if (wins.length > 0) {
      const bestScore = Math.min(...wins.map((entry) => Number(entry.score)));
      const bestNames = wins
        .filter((entry) => Number(entry.score) === bestScore)
        .map((entry) => nameOf(entry.userId));
      lines.push(`Best: **${bestScore}/6** (${bestNames.join(", ")})`);
    } else {
      lines.push("No solves today.");
    }

    const losses = todayResults.filter(
      (entry) => entry.score === "X" || entry.score === "x"
    );
    if (losses.length > 0) {
      const lossNames = losses.map((entry) => nameOf(entry.userId));
      lines.push(`X/6: ${lossNames.join(", ")}`);
    }
  }

  lines.push("");
  lines.push(formatPickerLine(pickerId));

  return {
    content: lines.join("\n"),
    allowedMentions: pickerId ? { users: [String(pickerId)] } : { parse: [] },
  };
}

function computeNextPromptMoment(config, nowMs = Date.now()) {
  if (!config || !config.enabled) return null;
  const nowTz = moment.tz(nowMs, config.timezone);
  const today = nowTz.format("YYYY-MM-DD");
  const scheduledToday = moment.tz(
    `${today} ${config.time}`,
    "YYYY-MM-DD HH:mm",
    config.timezone
  );

  if (config.lastPromptDate === today) {
    const tomorrow = nowTz.clone().add(1, "day").format("YYYY-MM-DD");
    return moment.tz(
      `${tomorrow} ${config.time}`,
      "YYYY-MM-DD HH:mm",
      config.timezone
    );
  }
  return scheduledToday;
}

module.exports = {
  ACTIVE_POOL_DAYS,
  LEADERBOARD_PERIODS,
  normalizePromptTime,
  formatPuzzleDate,
  subtractCalendarDays,
  diffCalendarDays,
  getActivePoolCutoffDate,
  getPeriodCutoffDate,
  scoreToNumeric,
  extractAfterGuess1,
  extractAfterGuess2,
  computePlayerStats,
  computeLeaderboard,
  pickNextPlayer,
  findMostCommonStartWord,
  formatPickerLine,
  buildDailyRecap,
  computeNextPromptMoment,
};
