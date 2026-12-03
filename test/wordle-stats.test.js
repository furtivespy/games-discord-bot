const { describe, expect, test } = require("bun:test");
const moment = require("moment-timezone");
const {
  buildDailyRecap,
  computeLeaderboard,
  computeNextPromptMoment,
  computePlayerStats,
  extractAfterGuess1,
  extractAfterGuess2,
  pickNextPlayer,
} = require("../modules/wordle/stats");

describe("Wordle stats, leaderboard, picker, and recap (FUR-324)", () => {
  test("computes player stats matching hand-computed values including missed days and X/6", () => {
    const results = [
      // Consecutive 3-day win streak (Nov 25, 26, 27)
      {
        userId: "u1",
        puzzleDate: "2026-11-25",
        score: 3,
        hardMode: true,
        source: "scoredle",
        remaining: [14855, 100, 10],
      },
      {
        userId: "u1",
        puzzleDate: "2026-11-26",
        score: 4,
        hardMode: false,
        source: "scoredle",
        remaining: [14855, 200, 20, 2],
      },
      {
        userId: "u1",
        puzzleDate: "2026-11-27",
        score: 2,
        hardMode: true,
        source: "nyt",
        remaining: null,
      },
      // Missed Nov 28 -> streak breaks
      // Nov 29 loss (X/6) -> counts as 7, streak 0
      {
        userId: "u1",
        puzzleDate: "2026-11-29",
        score: "X",
        hardMode: false,
        source: "scoredle",
        remaining: [14855, 300, 50, 10, 5, 2, 1],
      },
      // Dec 1, Dec 2 -> 2-day win streak, alive on Dec 3 (yesterday)
      {
        userId: "u1",
        puzzleDate: "2026-12-01",
        score: 5,
        hardMode: false,
        source: "scoredle",
        remaining: [14855, 233, 21, 9, 2],
      },
      {
        userId: "u1",
        puzzleDate: "2026-12-02",
        score: 4,
        hardMode: true,
        source: "nyt",
        remaining: null,
      },
    ];

    const statsOnDec3 = computePlayerStats(results, { today: "2026-12-03" });
    // Played: 6, Wins: 5 (83.333%), HardMode: 3 (50%)
    // Total guesses: 3 + 4 + 2 + 7 + 5 + 4 = 25 -> avg = 25/6 = 4.1666...
    // Scoredle afterGuess1: (100 + 200 + 300 + 233) / 4 = 833 / 4 = 208.25
    // Scoredle afterGuess2: (10 + 20 + 50 + 21) / 4 = 101 / 4 = 25.25
    expect(statsOnDec3.played).toBe(6);
    expect(statsOnDec3.wins).toBe(5);
    expect(statsOnDec3.losses).toBe(1);
    expect(statsOnDec3.winPct).toBeCloseTo((5 / 6) * 100, 4);
    expect(statsOnDec3.avgGuesses).toBeCloseTo(25 / 6, 4);
    expect(statsOnDec3.hardModePct).toBeCloseTo(50, 4);
    expect(statsOnDec3.bestStreak).toBe(3);
    expect(statsOnDec3.currentStreak).toBe(2);
    expect(statsOnDec3.distribution).toEqual({
      1: 0,
      2: 1,
      3: 1,
      4: 2,
      5: 1,
      6: 0,
      X: 1,
    });
    expect(statsOnDec3.avgRemainingAfterGuess1).toBeCloseTo(208.25, 4);
    expect(statsOnDec3.avgRemainingAfterGuess2).toBeCloseTo(25.25, 4);
    expect(statsOnDec3.scoredleRemainingGuess2Count).toBe(4);

    // On Dec 4 (missed Dec 3), current streak resets to 0 while bestStreak stays 3
    const statsOnDec4 = computePlayerStats(results, { today: "2026-12-04" });
    expect(statsOnDec4.currentStreak).toBe(0);
    expect(statsOnDec4.bestStreak).toBe(3);
  });

  test("extractAfterGuess1 handles with/without starting count, missing counts, and solved-row (1)", () => {
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 5,
        remaining: [14855, 233, 21, 9, 2],
      })
    ).toBe(233);
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 5,
        remaining: [233, 21, 9, 2],
      })
    ).toBe(233);
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 4,
        remaining: [78, 12, 2, 1],
      })
    ).toBe(78);
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 4,
        remaining: [14855],
      })
    ).toBeNull();
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 1,
        remaining: [14855],
      })
    ).toBeNull();
    expect(
      extractAfterGuess1({
        source: "scoredle",
        score: 4,
        afterGuess1: 99,
        remaining: [14855, 99, 10, 1],
      })
    ).toBe(99);
  });

  test("extractAfterGuess2 handles with/without starting count, solved-row (1), X/6, and 1/6 or 2/6 solves", () => {
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 5,
        remaining: [14855, 233, 21, 9, 2],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 5,
        remaining: [233, 21, 9, 2],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 4,
        remaining: [78, 12, 2, 1],
      })
    ).toBe(12);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 4,
        remaining: [14855, 78, 12, 2, 1],
      })
    ).toBe(12);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: "X",
        remaining: [14855, 233, 21, 9, 2, 1, 1],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: "X",
        remaining: [233, 21, 9, 2, 1, 1],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 2,
        remaining: [14855, 233],
      })
    ).toBeNull();
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 1,
        remaining: [14855],
      })
    ).toBeNull();
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 3,
        remaining: [14855, 42],
      })
    ).toBeNull();
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 5,
        remaining: [14855, 233, 21],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 5,
        remaining: [14855, 233],
      })
    ).toBeNull();
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: "X",
        remaining: [14855, 233, 21],
      })
    ).toBe(21);
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: "X",
        remaining: [14855, 233],
      })
    ).toBeNull();
    expect(
      extractAfterGuess2({
        source: "scoredle",
        score: 4,
        afterGuess2: 17,
        remaining: [14855, 99, 17, 1],
      })
    ).toBe(17);
  });

  test("computeNextPromptMoment keeps scheduledToday during catch-up window and advances only after lastPromptDate === today", () => {
    const config = {
      enabled: true,
      time: "20:00",
      timezone: "America/New_York",
      lastPromptDate: "2026-12-02",
    };
    const at21pm = moment
      .tz("2026-12-03 21:00", "YYYY-MM-DD HH:mm", "America/New_York")
      .valueOf();
    expect(
      computeNextPromptMoment(config, at21pm).format("YYYY-MM-DD HH:mm")
    ).toBe("2026-12-03 20:00");

    const sentConfig = { ...config, lastPromptDate: "2026-12-03" };
    expect(
      computeNextPromptMoment(sentConfig, at21pm).format("YYYY-MM-DD HH:mm")
    ).toBe("2026-12-04 20:00");
  });

  test("computes leaderboard periods, minimum game thresholds, and X=7 averages", () => {
    const results = [
      // Alice: 3 games in past week: 3, 4, 4 -> avg 3.6667, 100% win
      { userId: "alice", puzzleDate: "2026-12-01", score: 3 },
      { userId: "alice", puzzleDate: "2026-12-02", score: 4 },
      { userId: "alice", puzzleDate: "2026-12-03", score: 4 },
      // Bob: 3 games in past week: 2, 3, X (7) -> avg 4.0, 66.7% win
      { userId: "bob", puzzleDate: "2026-12-01", score: 2 },
      { userId: "bob", puzzleDate: "2026-12-02", score: 3 },
      { userId: "bob", puzzleDate: "2026-12-03", score: "X" },
      // Carol: only 2 games -> below week minGames (3)
      { userId: "carol", puzzleDate: "2026-12-02", score: 2 },
      { userId: "carol", puzzleDate: "2026-12-03", score: 2 },
    ];

    const weekBoard = computeLeaderboard(results, {
      period: "week",
      today: "2026-12-03",
    });
    expect(weekBoard.entries.map((e) => e.userId)).toEqual(["alice", "bob"]);
    expect(weekBoard.entries[0].avgGuesses).toBeCloseTo(11 / 3, 4);
    expect(weekBoard.entries[1].avgGuesses).toBeCloseTo(12 / 3, 4);

    // Month requires 8 games -> nobody qualifies
    const monthBoard = computeLeaderboard(results, {
      period: "month",
      today: "2026-12-03",
    });
    expect(monthBoard.entries).toHaveLength(0);
  });

  test("pickNextPlayer excludes yesterday's picker when 2+ active and allows solo repeat", () => {
    expect(pickNextPlayer([], null)).toBeNull();
    expect(pickNextPlayer(["u1"], "u1")).toBe("u1");

    for (let i = 0; i < 20; i += 1) {
      const picked = pickNextPlayer(["u1", "u2", "u3"], "u2", () => (i % 2) * 0.49);
      expect(picked).not.toBe("u2");
      expect(["u1", "u3"]).toContain(picked);
    }
  });

  test("buildDailyRecap formats recap, starting word, X/6, and picker-only allowedMentions", () => {
    const todayResults = [
      { userId: "u1", score: 3, startWord: "DEVIL" },
      { userId: "u2", score: 3, startWord: "DEVIL" },
      { userId: "u3", score: "X", startWord: "CRANE" },
    ];
    const names = { u1: "Alice", u2: "Bob", u3: "Carol" };
    const recap = buildDailyRecap(todayResults, "u2", {
      resolveName: (id) => names[id],
    });

    expect(recap.content).toContain("3 players");
    expect(recap.content).toContain("Avg: **4.33**");
    expect(recap.content).toContain("Starting word: **DEVIL**");
    expect(recap.content).toContain("Best: **3/6** (Alice, Bob)");
    expect(recap.content).toContain("X/6: Carol");
    expect(recap.content).toContain("🎲 <@u2>, you're up to pick tomorrow's starting word!");
    expect(recap.allowedMentions).toEqual({ users: ["u2"] });

    const empty = buildDailyRecap([], null);
    expect(empty.content).toContain("No one posted a Wordle result today.");
    expect(empty.content).toContain("No one is active in the last 14 days");
    expect(empty.allowedMentions).toEqual({ parse: [] });
  });
});
