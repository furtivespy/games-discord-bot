const { EmbedBuilder } = require("discord.js");
const moment = require("moment-timezone");
const {
  extractAfterGuess2,
  findMostCommonStartWord,
  scoreToNumeric,
  subtractCalendarDays,
} = require("./stats");

const WORDLE_COLOR = 0x538d4e;
const MIN_WEEKLY_RECAP_PLAYERS = 2;
const MIN_SCOREDLE_WEEKLY_AVG_GAMES = 3;
const MAX_FALLBACK_STREAKS = 5;
const FIELD_VALUE_MAX = 1024;

function isFailScore(score) {
  return score === "X" || score === "x";
}

function getWeeklyRecapWindow(weekEndDate) {
  const weekStartDate = subtractCalendarDays(weekEndDate, 6);
  const prevWeekEndDate = subtractCalendarDays(weekEndDate, 7);
  const prevWeekStartDate = subtractCalendarDays(weekEndDate, 13);

  const weekDates = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    weekDates.push(subtractCalendarDays(weekEndDate, offset));
  }

  return {
    weekStartDate,
    weekEndDate,
    prevWeekStartDate,
    prevWeekEndDate,
    weekDates,
  };
}

function findMostCommonNytNumber(results) {
  const counts = new Map();
  for (const entry of results) {
    if (!Number.isInteger(entry.nytNumber) || entry.nytNumber <= 0) continue;
    counts.set(entry.nytNumber, (counts.get(entry.nytNumber) || 0) + 1);
  }
  if (counts.size === 0) return null;

  const sorted = [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0] - b[0];
  });
  return sorted[0][0];
}

function summarizeGroupScores(results) {
  if (!results || results.length === 0) {
    return { avg: null, count: 0, fails: 0 };
  }
  let total = 0;
  let fails = 0;
  for (const entry of results) {
    total += scoreToNumeric(entry.score);
    if (isFailScore(entry.score)) fails += 1;
  }
  return {
    avg: total / results.length,
    count: results.length,
    fails,
  };
}

function computeSubmissionStreak(dates, asOfDate) {
  if (
    typeof asOfDate !== "string" ||
    !moment.utc(asOfDate, "YYYY-MM-DD", true).isValid()
  ) {
    return 0;
  }
  const dateSet = new Set();
  for (const d of dates) {
    if (
      typeof d === "string" &&
      moment.utc(d, "YYYY-MM-DD", true).isValid() &&
      d <= asOfDate
    ) {
      dateSet.add(d);
    }
  }
  if (dateSet.size === 0) return 0;

  let cursor = null;
  if (dateSet.has(asOfDate)) {
    cursor = asOfDate;
  } else {
    const yesterday = subtractCalendarDays(asOfDate, 1);
    if (dateSet.has(yesterday)) {
      cursor = yesterday;
    }
  }
  if (!cursor) return 0;

  let streak = 0;
  while (dateSet.has(cursor)) {
    streak += 1;
    cursor = subtractCalendarDays(cursor, 1);
  }
  return streak;
}

function formatDayOfWeek(puzzleDate) {
  return moment.utc(puzzleDate, "YYYY-MM-DD").format("dddd");
}

function formatShortDate(puzzleDate) {
  return moment.utc(puzzleDate, "YYYY-MM-DD").format("MMM D");
}

function computeWeeklyRecap(allResults, { weekEndDate }) {
  const window = getWeeklyRecapWindow(weekEndDate);
  const { weekStartDate, prevWeekStartDate, prevWeekEndDate, weekDates } =
    window;

  const thisWeekResults = [];
  const prevWeekResults = [];
  const datesByUser = new Map();

  for (const entry of allResults || []) {
    const date = String(entry.puzzleDate);
    if (date <= weekEndDate) {
      const uid = String(entry.userId);
      if (!datesByUser.has(uid)) datesByUser.set(uid, new Set());
      datesByUser.get(uid).add(date);
    }
    if (date >= weekStartDate && date <= weekEndDate) {
      thisWeekResults.push(entry);
    } else if (date >= prevWeekStartDate && date <= prevWeekEndDate) {
      prevWeekResults.push(entry);
    }
  }

  const uniquePlayerIds = new Set(
    thisWeekResults.map((entry) => String(entry.userId))
  );
  const playerCount = uniquePlayerIds.size;
  const shouldSkip = playerCount < MIN_WEEKLY_RECAP_PLAYERS;

  const thisWeekSummary = summarizeGroupScores(thisWeekResults);
  const lastWeekSummary = summarizeGroupScores(prevWeekResults);
  const delta =
    thisWeekSummary.avg !== null && lastWeekSummary.avg !== null
      ? thisWeekSummary.avg - lastWeekSummary.avg
      : null;

  // Section 2: Toughest day
  const byDate = new Map();
  for (const entry of thisWeekResults) {
    const date = String(entry.puzzleDate);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(entry);
  }

  const daySummaries = [];
  for (const [puzzleDate, dayResults] of byDate.entries()) {
    const scores = summarizeGroupScores(dayResults);
    daySummaries.push({
      puzzleDate,
      dayOfWeek: formatDayOfWeek(puzzleDate),
      nytNumber: findMostCommonNytNumber(dayResults),
      startWord: findMostCommonStartWord(dayResults),
      avg: scores.avg,
      count: scores.count,
      fails: scores.fails,
    });
  }

  daySummaries.sort((a, b) => {
    if (b.avg !== a.avg) return b.avg - a.avg;
    if (b.fails !== a.fails) return b.fails - a.fails;
    if (b.count !== a.count) return b.count - a.count;
    return b.puzzleDate.localeCompare(a.puzzleDate);
  });
  const toughestDay = daySummaries[0] || null;

  // Section 3: Sharpest second guess (Scoredle players only)
  const scoredleGuess2Entries = [];
  const scoredleByUser = new Map();
  for (const entry of thisWeekResults) {
    const afterGuess2 = extractAfterGuess2(entry);
    if (afterGuess2 === null) continue;
    const item = {
      userId: String(entry.userId),
      puzzleDate: String(entry.puzzleDate),
      dayOfWeek: formatDayOfWeek(entry.puzzleDate),
      afterGuess2,
    };
    scoredleGuess2Entries.push(item);
    if (!scoredleByUser.has(item.userId)) scoredleByUser.set(item.userId, []);
    scoredleByUser.get(item.userId).push(item);
  }

  let bestCut = null;
  if (scoredleGuess2Entries.length > 0) {
    const minRemaining = Math.min(
      ...scoredleGuess2Entries.map((item) => item.afterGuess2)
    );
    const bestEntries = scoredleGuess2Entries
      .filter((item) => item.afterGuess2 === minRemaining)
      .sort((a, b) => {
        const dateCmp = a.puzzleDate.localeCompare(b.puzzleDate);
        if (dateCmp !== 0) return dateCmp;
        return a.userId.localeCompare(b.userId);
      });
    bestCut = {
      remaining: minRemaining,
      entries: bestEntries,
    };
  }

  let lowestAvg = null;
  const qualifyingAverages = [];
  for (const [userId, items] of scoredleByUser.entries()) {
    if (items.length < MIN_SCOREDLE_WEEKLY_AVG_GAMES) continue;
    const sum = items.reduce((acc, item) => acc + item.afterGuess2, 0);
    qualifyingAverages.push({
      userId,
      avg: sum / items.length,
      count: items.length,
    });
  }
  if (qualifyingAverages.length > 0) {
    qualifyingAverages.sort((a, b) => {
      if (a.avg !== b.avg) return a.avg - b.avg;
      if (b.count !== a.count) return b.count - a.count;
      return a.userId.localeCompare(b.userId);
    });
    const bestAvg = qualifyingAverages[0].avg;
    const tiedPlayers = qualifyingAverages.filter(
      (p) => Math.abs(p.avg - bestAvg) < 1e-9
    );
    lowestAvg = {
      avg: bestAvg,
      players: tiedPlayers,
    };
  }

  // Section 4: Streaks (consecutive puzzle dates with any result; X still counts)
  const everyDayPlayers = [];
  const activeStreakPlayers = [];

  for (const userId of uniquePlayerIds) {
    const userDates = datesByUser.get(userId) || new Set();
    const daysThisWeek = weekDates.filter((d) => userDates.has(d)).length;
    const currentStreak = computeSubmissionStreak(userDates, weekEndDate);
    const record = { userId, daysThisWeek, currentStreak };

    if (daysThisWeek === weekDates.length) {
      everyDayPlayers.push(record);
    }
    if (currentStreak > 0) {
      activeStreakPlayers.push(record);
    }
  }

  const sortByStreakDesc = (a, b) => {
    if (b.currentStreak !== a.currentStreak) {
      return b.currentStreak - a.currentStreak;
    }
    return a.userId.localeCompare(b.userId);
  };
  everyDayPlayers.sort(sortByStreakDesc);
  activeStreakPlayers.sort(sortByStreakDesc);

  let longestCurrentStreaks = [];
  if (activeStreakPlayers.length > 0) {
    if (activeStreakPlayers.length <= MAX_FALLBACK_STREAKS) {
      longestCurrentStreaks = activeStreakPlayers;
    } else {
      const cutoffStreak =
        activeStreakPlayers[MAX_FALLBACK_STREAKS - 1].currentStreak;
      longestCurrentStreaks = activeStreakPlayers.filter(
        (p) => p.currentStreak >= cutoffStreak
      );
    }
  }

  return {
    window,
    playerCount,
    shouldSkip,
    groupAverage: {
      thisWeek: thisWeekSummary,
      lastWeek: lastWeekSummary,
      delta,
    },
    toughestDay,
    sharpestSecondGuess: {
      bestCut,
      lowestAvg,
    },
    streaks: {
      everyDayPlayers,
      longestCurrentStreaks,
    },
  };
}

function joinItemsWithinLimit(items, separator, maxLen) {
  if (items.length === 0) return "";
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
        return `${items[0].slice(0, Math.max(0, maxLen - 1))}…`;
      }
      return `${kept.join(separator)}, +${dropped} more`;
    }
  }
  return kept.join(separator);
}

function formatGroupAverageField(groupAverage) {
  const { thisWeek, lastWeek, delta } = groupAverage;
  if (thisWeek.avg === null) {
    return "No results posted this week.";
  }

  const thisHundredths = Math.round(thisWeek.avg * 100);
  const thisStr = (thisHundredths / 100).toFixed(2);
  if (lastWeek.avg === null || delta === null) {
    return `Group avg **${thisStr}** this week *(no results last week)*.`;
  }

  const lastHundredths = Math.round(lastWeek.avg * 100);
  const lastStr = (lastHundredths / 100).toFixed(2);
  const diffHundredths = thisHundredths - lastHundredths;
  if (diffHundredths === 0) {
    return `Group avg **${thisStr}** this week, **${lastStr}** last week, same as last week.`;
  }

  const deltaStr = (Math.abs(diffHundredths) / 100).toFixed(2);
  const direction = diffHundredths < 0 ? "better" : "tougher";
  return `Group avg **${thisStr}** this week, **${lastStr}** last week, **${deltaStr} ${direction}**.`;
}

function formatToughestDayField(toughestDay) {
  if (!toughestDay) {
    return "No results posted this week.";
  }

  const parts = [];
  if (toughestDay.nytNumber != null) {
    parts.push(
      `**${toughestDay.dayOfWeek} #${toughestDay.nytNumber.toLocaleString("en-US")}**`
    );
  } else {
    parts.push(
      `**${toughestDay.dayOfWeek} (${formatShortDate(toughestDay.puzzleDate)})**`
    );
  }

  if (toughestDay.startWord) {
    parts.push(`(start: **${toughestDay.startWord}**)`);
  }

  let line = `${parts.join(" ")} averaged **${toughestDay.avg.toFixed(1)}**`;
  if (toughestDay.fails > 0) {
    line += `, with ${toughestDay.fails} 🪦`;
  }
  return line;
}

function formatSharpestSecondGuessField(sharpestSecondGuess, nameOf) {
  const { bestCut, lowestAvg } = sharpestSecondGuess;
  if (!bestCut) {
    return "No Scoredle guess-2 pastes this week.";
  }

  let lowestAvgLine = null;
  if (lowestAvg) {
    const avgStr = lowestAvg.avg.toFixed(1);
    if (lowestAvg.players.length === 1) {
      const p = lowestAvg.players[0];
      lowestAvgLine = `Sharpest weekly avg (3+ Scoredle): **${nameOf(p.userId)}** (**${avgStr}** words left across ${p.count} games)`;
    } else {
      const prefix = "Sharpest weekly avg (3+ Scoredle): ";
      const suffix = ` (**${avgStr}** words left)`;
      const items = lowestAvg.players.map(
        (p) => `**${nameOf(p.userId)}** (${p.count} games)`
      );
      const maxListLen = Math.max(
        40,
        Math.floor(FIELD_VALUE_MAX / 2) - prefix.length - suffix.length
      );
      lowestAvgLine = `${prefix}${joinItemsWithinLimit(items, ", ", maxListLen)}${suffix}`;
    }
  }

  const bestCutBudget = lowestAvgLine
    ? FIELD_VALUE_MAX - lowestAvgLine.length - 1
    : FIELD_VALUE_MAX;

  const wordLabel = bestCut.remaining === 1 ? "word" : "words";
  let bestCutLine;
  if (bestCut.entries.length === 1) {
    const entry = bestCut.entries[0];
    bestCutLine = `Best cut: **${nameOf(entry.userId)}** narrowed it to **${bestCut.remaining} ${wordLabel}** on ${entry.dayOfWeek}`;
  } else {
    const prefix = "Best cut: ";
    const suffix = ` narrowed it to **${bestCut.remaining} ${wordLabel}**`;
    const items = bestCut.entries.map(
      (entry) => `**${nameOf(entry.userId)}** (${entry.dayOfWeek})`
    );
    const maxListLen = Math.max(
      40,
      bestCutBudget - prefix.length - suffix.length
    );
    bestCutLine = `${prefix}${joinItemsWithinLimit(items, ", ", maxListLen)}${suffix}`;
  }

  return lowestAvgLine ? `${bestCutLine}\n${lowestAvgLine}` : bestCutLine;
}

function formatStreakList(players, nameOf, maxLen) {
  const items = players.map(
    (p) =>
      `${nameOf(p.userId)} (${p.currentStreak} ${p.currentStreak === 1 ? "day" : "days"})`
  );
  return joinItemsWithinLimit(items, ", ", maxLen);
}

function formatStreaksField(streaks, nameOf) {
  if (streaks.everyDayPlayers.length > 0) {
    const count = streaks.everyDayPlayers.length;
    const header =
      count === 1
        ? "1 player submitted every day this week:"
        : `These ${count} players submitted every day this week:`;
    const list = formatStreakList(
      streaks.everyDayPlayers,
      nameOf,
      FIELD_VALUE_MAX - header.length - 1
    );
    return `${header}\n${list}`;
  }

  if (streaks.longestCurrentStreaks.length > 0) {
    const header = "Longest current streaks:";
    const list = formatStreakList(
      streaks.longestCurrentStreaks,
      nameOf,
      FIELD_VALUE_MAX - header.length - 1
    );
    return `${header}\n${list}`;
  }

  return "No active streaks at the end of the week.";
}

function buildWeeklyRecapPayload(recap, { resolveName } = {}) {
  const nameOf = resolveName || ((userId) => `<@${userId}>`);
  const rangeLabel = `${formatShortDate(recap.window.weekStartDate)}–${formatShortDate(recap.window.weekEndDate)}`;

  const embed = new EmbedBuilder()
    .setTitle(`Wordle Weekly Recap — ${rangeLabel}`)
    .setColor(WORDLE_COLOR)
    .addFields(
      {
        name: "Group Average",
        value: formatGroupAverageField(recap.groupAverage),
      },
      {
        name: "Toughest Day",
        value: formatToughestDayField(recap.toughestDay),
      },
      {
        name: "Sharpest Second Guess (Scoredle)",
        value: formatSharpestSecondGuessField(
          recap.sharpestSecondGuess,
          nameOf
        ),
      },
      {
        name: "Streaks",
        value: formatStreaksField(recap.streaks, nameOf),
      }
    )
    .setFooter({ text: "Fails (X/6) count as 7 for averaging." });

  return {
    embeds: [embed],
    allowedMentions: { parse: [] },
  };
}

module.exports = {
  MIN_WEEKLY_RECAP_PLAYERS,
  MIN_SCOREDLE_WEEKLY_AVG_GAMES,
  getWeeklyRecapWindow,
  computeSubmissionStreak,
  computeWeeklyRecap,
  buildWeeklyRecapPayload,
};
