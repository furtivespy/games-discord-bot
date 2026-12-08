const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const moment = require("moment-timezone");
const { MessageFlags, PermissionsBitField } = require("discord.js");
const Wordle = require("../slashcommands/games/wordle");
const { WordleStore } = require("../db/wordleStore");
const {
  checkWordleSchedules,
  shouldSendWeeklyRecap,
} = require("../modules/wordle/scheduler");
const { formatPuzzleDate, subtractCalendarDays } = require("../modules/wordle/stats");
const {
  buildWeeklyRecapPayload,
  computeSubmissionStreak,
  computeWeeklyRecap,
} = require("../modules/wordle/weeklyRecap");
const { collectedReplyText, withHarness } = require("./helpers/harness");

function withTempDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wordle-weekly-test-"));
  const dbPath = path.join(dir, "wordle.sqlite");
  return Promise.resolve()
    .then(() => fn({ dbPath }))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function makeFakeClient(
  store,
  sentMessages,
  members = {},
  {
    permissions = [
      PermissionsBitField.Flags.SendMessages,
      PermissionsBitField.Flags.EmbedLinks,
    ],
    errors = [],
    sendImpl = null,
  } = {}
) {
  const memberCache = new Map(
    Object.entries(members).map(([id, displayName]) => [
      id,
      { id, displayName, user: { username: displayName } },
    ])
  );
  const fakeGuild = { members: { cache: memberCache } };
  const fakeChannel = {
    id: "wordle-ch",
    guild: fakeGuild,
    permissionsFor: () => new PermissionsBitField(permissions),
    send: async (payload) => {
      if (sendImpl) {
        await sendImpl(payload);
        return;
      }
      sentMessages.push(payload);
    },
  };

  return {
    user: { id: "bot-1" },
    wordleStore: store,
    logger: { log: () => {}, error: (e) => errors.push(e) },
    guilds: { cache: new Map([["g1", fakeGuild]]) },
    channels: {
      fetch: async (id) => (id === "wordle-ch" ? fakeChannel : null),
    },
  };
}

describe("Wordle weekly recap computation & formatting (FUR-342)", () => {
  test("counts X as 7 for weekly averages, compares to last week, selects toughest day, and formats footnote", () => {
    // Week ending Sunday 2026-12-06: Mon 2026-11-30 .. Sun 2026-12-06
    // Last week: Mon 2026-11-23 .. Sun 2026-11-29
    const results = [
      // Last week: 4, 5, X(7), 4 -> total 20 / 4 = 5.00
      { userId: "u1", puzzleDate: "2026-11-25", score: 4, source: "nyt" },
      { userId: "u2", puzzleDate: "2026-11-25", score: 5, source: "nyt" },
      { userId: "u1", puzzleDate: "2026-11-26", score: "X", source: "nyt" },
      { userId: "u2", puzzleDate: "2026-11-26", score: 4, source: "nyt" },

      // This week:
      // Mon 2026-11-30: 3, 4 -> avg 3.5
      {
        userId: "u1",
        puzzleDate: "2026-11-30",
        nytNumber: 1649,
        score: 3,
        startWord: "CRANE",
        source: "scoredle",
        afterGuess2: 14,
      },
      {
        userId: "u2",
        puzzleDate: "2026-11-30",
        nytNumber: 1649,
        score: 4,
        startWord: "CRANE",
        source: "nyt",
      },
      // Tue 2026-12-01: X(7), X(7), 3 -> avg 17/3 = 5.6667, 2 fails (toughest day!)
      {
        userId: "u1",
        puzzleDate: "2026-12-01",
        nytNumber: 1650,
        score: "X",
        startWord: "GHOST",
        source: "scoredle",
        afterGuess2: 120,
      },
      {
        userId: "u2",
        puzzleDate: "2026-12-01",
        nytNumber: 1650,
        score: "X",
        startWord: "GHOST",
        source: "nyt",
      },
      {
        userId: "u3",
        puzzleDate: "2026-12-01",
        nytNumber: 1650,
        score: 3,
        startWord: "GHOST",
        source: "nyt",
      },
      // Wed 2026-12-02: 3, 4 -> avg 3.5
      {
        userId: "u1",
        puzzleDate: "2026-12-02",
        nytNumber: 1651,
        score: 3,
        startWord: "SLATE",
        source: "scoredle",
        afterGuess2: 2,
      },
      {
        userId: "u2",
        puzzleDate: "2026-12-02",
        nytNumber: 1651,
        score: 4,
        startWord: "SLATE",
        source: "nyt",
      },
    ];

    const recap = computeWeeklyRecap(results, { weekEndDate: "2026-12-06" });
    expect(recap.shouldSkip).toBe(false);
    expect(recap.playerCount).toBe(3);

    // This week: (3+4+7+7+3+3+4) / 7 = 31 / 7 = 4.42857...
    // Last week: 20 / 4 = 5.00
    // Delta: 31/7 - 5 = -0.5714... (better)
    expect(recap.groupAverage.thisWeek.avg).toBeCloseTo(31 / 7, 4);
    expect(recap.groupAverage.lastWeek.avg).toBeCloseTo(5.0, 4);
    expect(recap.groupAverage.delta).toBeCloseTo(31 / 7 - 5, 4);

    // Toughest day: Tuesday #1650 (GHOST), avg 17/3, 2 fails
    expect(recap.toughestDay).toMatchObject({
      puzzleDate: "2026-12-01",
      dayOfWeek: "Tuesday",
      nytNumber: 1650,
      startWord: "GHOST",
      fails: 2,
      count: 3,
    });
    expect(recap.toughestDay.avg).toBeCloseTo(17 / 3, 4);

    const names = { u1: "Alex", u2: "Sam", u3: "Jordan" };
    const payload = buildWeeklyRecapPayload(recap, {
      resolveName: (id) => names[id],
    });
    expect(payload.allowedMentions).toEqual({ parse: [] });
    const embed = payload.embeds[0].data;
    const fields = Object.fromEntries(embed.fields.map((f) => [f.name, f.value]));

    expect(fields["Group Average"]).toContain("4.43");
    expect(fields["Group Average"]).toContain("5.00");
    expect(fields["Group Average"]).toContain("0.57 better");
    expect(fields["Toughest Day"]).toContain("Tuesday #1,650");
    expect(fields["Toughest Day"]).toContain("(start: **GHOST**)");
    expect(fields["Toughest Day"]).toContain("5.7");
    expect(fields["Toughest Day"]).toContain("2 🪦");
    expect(embed.footer.text).toContain("count as 7");
  });

  test("toughest day omits start word when unknown", () => {
    const results = [
      { userId: "u1", puzzleDate: "2026-12-03", nytNumber: 1652, score: 5, source: "nyt" },
      { userId: "u2", puzzleDate: "2026-12-03", nytNumber: 1652, score: 6, source: "nyt" },
    ];
    const recap = computeWeeklyRecap(results, { weekEndDate: "2026-12-06" });
    const payload = buildWeeklyRecapPayload(recap, { resolveName: (id) => id });
    const toughest = payload.embeds[0].data.fields.find(
      (f) => f.name === "Toughest Day"
    ).value;
    expect(toughest).toContain("Thursday #1,652");
    expect(toughest).not.toContain("start:");
    expect(toughest).not.toContain("🪦");
  });

  test("sharpest second guess uses Scoredle results only, ignores NYT and 2/6 solves, and computes 3+ game lowest avg", () => {
    const results = [
      // NYT result with a bogus afterGuess2 must be ignored
      {
        userId: "nytOnly",
        puzzleDate: "2026-12-01",
        score: 3,
        source: "nyt",
        afterGuess2: 1,
      },
      // Scoredle 2/6 solve must be ignored (solved on guess 2)
      {
        userId: "u2",
        puzzleDate: "2026-12-01",
        score: 2,
        source: "scoredle",
        afterGuess2: 1,
      },
      // u1: 3 Scoredle pastes: 20, 10, 6 -> avg 12.0
      {
        userId: "u1",
        puzzleDate: "2026-12-01",
        score: 4,
        source: "scoredle",
        afterGuess2: 20,
      },
      {
        userId: "u1",
        puzzleDate: "2026-12-02",
        score: 3,
        source: "scoredle",
        afterGuess2: 10,
      },
      {
        userId: "u1",
        puzzleDate: "2026-12-03",
        score: 3,
        source: "scoredle",
        afterGuess2: 6,
      },
      // u2: 2 Scoredle pastes with afterGuess2: 2 (best single cut!), 5 -> only 2 games, so NOT eligible for 3+ avg
      {
        userId: "u2",
        puzzleDate: "2026-12-04",
        score: 3,
        source: "scoredle",
        afterGuess2: 2,
      },
      {
        userId: "u2",
        puzzleDate: "2026-12-05",
        score: 4,
        source: "scoredle",
        afterGuess2: 5,
      },
      // u3: 3 Scoredle pastes: 30, 20, 40 -> avg 30.0 (higher than u1)
      {
        userId: "u3",
        puzzleDate: "2026-12-01",
        score: 5,
        source: "scoredle",
        afterGuess2: 30,
      },
      {
        userId: "u3",
        puzzleDate: "2026-12-02",
        score: 4,
        source: "scoredle",
        afterGuess2: 20,
      },
      {
        userId: "u3",
        puzzleDate: "2026-12-03",
        score: 5,
        source: "scoredle",
        afterGuess2: 40,
      },
    ];

    const recap = computeWeeklyRecap(results, { weekEndDate: "2026-12-06" });
    expect(recap.sharpestSecondGuess.bestCut).toEqual({
      remaining: 2,
      entries: [
        {
          userId: "u2",
          puzzleDate: "2026-12-04",
          dayOfWeek: "Friday",
          afterGuess2: 2,
        },
      ],
    });
    expect(recap.sharpestSecondGuess.lowestAvg).toEqual({
      avg: 12,
      players: [{ userId: "u1", avg: 12, count: 3 }],
    });

    const names = { u1: "Alex", u2: "Sam", u3: "Jordan", nytOnly: "Pat" };
    const payload = buildWeeklyRecapPayload(recap, {
      resolveName: (id) => names[id],
    });
    const guess2Field = payload.embeds[0].data.fields.find(
      (f) => f.name === "Sharpest Second Guess (Scoredle)"
    ).value;
    expect(guess2Field).toContain("Sam");
    expect(guess2Field).toContain("2 words");
    expect(guess2Field).toContain("Alex");
    expect(guess2Field).toContain("12.0");
    expect(guess2Field).not.toContain("Pat");
  });

  test("streaks cross week boundaries, count fails (X) as playing, and fall back to longest current streaks when nobody played all 7 days", () => {
    const weekEnd = "2026-12-06";
    // Alex played 10 consecutive days ending 2026-12-06, with an X on 2026-12-02
    const alexResults = [];
    for (let i = 0; i < 10; i += 1) {
      const d = subtractCalendarDays(weekEnd, i);
      alexResults.push({
        userId: "alex",
        puzzleDate: d,
        score: d === "2026-12-02" ? "X" : 4,
        source: "nyt",
      });
    }
    // Sam played 9 consecutive days ending 2026-12-06
    const samResults = [];
    for (let i = 0; i < 9; i += 1) {
      samResults.push({
        userId: "sam",
        puzzleDate: subtractCalendarDays(weekEnd, i),
        score: 3,
        source: "nyt",
      });
    }
    // Jordan played 4 days this week (missed one day)
    const jordanResults = [
      { userId: "jordan", puzzleDate: "2026-12-03", score: 4, source: "nyt" },
      { userId: "jordan", puzzleDate: "2026-12-04", score: 4, source: "nyt" },
      { userId: "jordan", puzzleDate: "2026-12-05", score: 4, source: "nyt" },
      { userId: "jordan", puzzleDate: "2026-12-06", score: 4, source: "nyt" },
    ];

    const recap = computeWeeklyRecap(
      [...alexResults, ...samResults, ...jordanResults],
      { weekEndDate: weekEnd }
    );
    expect(recap.streaks.everyDayPlayers).toEqual([
      { userId: "alex", daysThisWeek: 7, currentStreak: 10 },
      { userId: "sam", daysThisWeek: 7, currentStreak: 9 },
    ]);

    const payload = buildWeeklyRecapPayload(recap, {
      resolveName: (id) => id.charAt(0).toUpperCase() + id.slice(1),
    });
    const streaksField = payload.embeds[0].data.fields.find(
      (f) => f.name === "Streaks"
    ).value;
    expect(streaksField).toContain(
      "These 2 players submitted every day this week:"
    );
    expect(streaksField).toContain("Alex (10 days), Sam (9 days)");

    // Fallback case: nobody played all 7 days -> show longest current streaks
    const partialResults = [
      // Alex played Fri, Sat, Sun (3-day streak)
      { userId: "alex", puzzleDate: "2026-12-04", score: 4, source: "nyt" },
      { userId: "alex", puzzleDate: "2026-12-05", score: "X", source: "nyt" },
      { userId: "alex", puzzleDate: "2026-12-06", score: 3, source: "nyt" },
      // Sam played Fri, Sat (2-day streak, alive on Sun)
      { userId: "sam", puzzleDate: "2026-12-04", score: 3, source: "nyt" },
      { userId: "sam", puzzleDate: "2026-12-05", score: 4, source: "nyt" },
    ];
    const fallbackRecap = computeWeeklyRecap(partialResults, {
      weekEndDate: weekEnd,
    });
    expect(fallbackRecap.streaks.everyDayPlayers).toHaveLength(0);
    expect(fallbackRecap.streaks.longestCurrentStreaks).toEqual([
      { userId: "alex", daysThisWeek: 3, currentStreak: 3 },
      { userId: "sam", daysThisWeek: 2, currentStreak: 2 },
    ]);
    const fallbackPayload = buildWeeklyRecapPayload(fallbackRecap, {
      resolveName: (id) => id.charAt(0).toUpperCase() + id.slice(1),
    });
    const fallbackStreaks = fallbackPayload.embeds[0].data.fields.find(
      (f) => f.name === "Streaks"
    ).value;
    expect(fallbackStreaks).toContain("Longest current streaks:");
    expect(fallbackStreaks).toContain("Alex (3 days), Sam (2 days)");

    // Direct streak check across broken gap
    expect(
      computeSubmissionStreak(["2026-12-01", "2026-12-02"], "2026-12-06")
    ).toBe(0);
  });

  test("marks quiet week (< 2 players) as shouldSkip", () => {
    const solo = [
      { userId: "u1", puzzleDate: "2026-12-05", score: 3, source: "nyt" },
      { userId: "u1", puzzleDate: "2026-12-06", score: 4, source: "nyt" },
    ];
    const recap = computeWeeklyRecap(solo, { weekEndDate: "2026-12-06" });
    expect(recap.playerCount).toBe(1);
    expect(recap.shouldSkip).toBe(true);
  });

  test("group average delta always agrees with rounded 2-decimal display and computeSubmissionStreak guards invalid dates", () => {
    // 49/12 = 4.0833... (4.08) vs 53/13 = 4.0769... (4.08) -> must say "same as last week"
    const sameDisplayRecap = {
      window: { weekStartDate: "2026-11-30", weekEndDate: "2026-12-06" },
      groupAverage: {
        thisWeek: { avg: 49 / 12, count: 12, fails: 0 },
        lastWeek: { avg: 53 / 13, count: 13, fails: 0 },
        delta: 49 / 12 - 53 / 13,
      },
      toughestDay: null,
      sharpestSecondGuess: { bestCut: null, lowestAvg: null },
      streaks: { everyDayPlayers: [], longestCurrentStreaks: [] },
    };
    const sameField = buildWeeklyRecapPayload(sameDisplayRecap).embeds[0].data.fields.find(
      (f) => f.name === "Group Average"
    ).value;
    expect(sameField).toContain("4.08");
    expect(sameField).toContain("same as last week");

    // 50/13 = 3.8461... (3.85) vs 73/19 = 3.8421... (3.84) -> must say "0.01 tougher"
    const diffDisplayRecap = {
      ...sameDisplayRecap,
      groupAverage: {
        thisWeek: { avg: 50 / 13, count: 13, fails: 0 },
        lastWeek: { avg: 73 / 19, count: 19, fails: 0 },
        delta: 50 / 13 - 73 / 19,
      },
    };
    const diffField = buildWeeklyRecapPayload(diffDisplayRecap).embeds[0].data.fields.find(
      (f) => f.name === "Group Average"
    ).value;
    expect(diffField).toContain("3.85");
    expect(diffField).toContain("3.84");
    expect(diffField).toContain("0.01 tougher");

    // Invalid date inputs must return 0 immediately rather than looping
    expect(computeSubmissionStreak(["Invalid date"], "Invalid date")).toBe(0);
    expect(computeSubmissionStreak(["Invalid date", "2026-12-06"], "2026-12-06")).toBe(1);
  });
});

describe("Wordle weekly recap scheduler & /wordle recap command (FUR-342)", () => {
  test("fires on Sunday at configured time before daily post, does not duplicate across restarts, and skips non-Sundays", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      let store = new WordleStore({ dbPath });
      store.upsertConfig({
        guildId: "g1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });

      // Seed 2 players in the week ending Sunday 2026-12-06
      store.upsertResult({
        guildId: "g1",
        userId: "u1",
        puzzleDate: "2026-12-05",
        nytNumber: 1654,
        score: 4,
        startWord: "GHOST",
        messageId: "m1",
        source: "scoredle",
        afterGuess2: 11,
        createdAt: 1000,
      });
      store.upsertResult({
        guildId: "g1",
        userId: "u2",
        puzzleDate: "2026-12-06",
        nytNumber: 1655,
        score: 3,
        startWord: "CRANE",
        messageId: "m2",
        source: "nyt",
        createdAt: 2000,
      });

      // Saturday 2026-12-05 20:00 -> NOT Sunday, shouldSendWeeklyRecap is false
      const saturday8pm = moment
        .tz("2026-12-05 20:00", "YYYY-MM-DD HH:mm", "America/New_York")
        .valueOf();
      expect(shouldSendWeeklyRecap(store.getConfig("g1"), saturday8pm)).toBe(
        false
      );

      // Sunday 2026-12-06 19:59 -> before 8pm, should NOT fire
      const sundayBefore = moment
        .tz("2026-12-06 19:59", "YYYY-MM-DD HH:mm", "America/New_York")
        .valueOf();
      let client = makeFakeClient(store, sent, { u1: "Alex", u2: "Sam" });
      expect(await checkWordleSchedules(client, { nowMs: sundayBefore })).toBe(
        0
      );
      expect(sent).toHaveLength(0);

      // Sunday 2026-12-06 20:00 -> fires weekly recap FIRST, then daily post
      const sundayAt8pm = moment
        .tz("2026-12-06 20:00", "YYYY-MM-DD HH:mm", "America/New_York")
        .valueOf();
      expect(
        await checkWordleSchedules(client, { nowMs: sundayAt8pm, rng: () => 0 })
      ).toBe(2);
      expect(sent).toHaveLength(2);
      expect(sent[0].embeds[0].data.title).toContain("Wordle Weekly Recap");
      expect(sent[1].content).toContain("Today's Wordle Recap");
      expect(store.getConfig("g1").lastWeeklyRecapDate).toBe("2026-12-06");

      // Reopen DB (restart) and re-run at 20:05 -> MUST NOT duplicate either post
      store.close();
      store = new WordleStore({ dbPath });
      // Also verify upsertConfig preserves lastWeeklyRecapDate
      store.upsertConfig({
        guildId: "g1",
        channelId: "wordle-ch",
        time: "20:00",
        timezone: "America/New_York",
        enabled: true,
      });
      expect(store.getConfig("g1").lastWeeklyRecapDate).toBe("2026-12-06");

      client = makeFakeClient(store, sent, { u1: "Alex", u2: "Sam" });
      const sundayAfter = moment
        .tz("2026-12-06 20:05", "YYYY-MM-DD HH:mm", "America/New_York")
        .valueOf();
      expect(await checkWordleSchedules(client, { nowMs: sundayAfter })).toBe(
        0
      );
      expect(sent).toHaveLength(2);

      store.close();
    });
  });

  test("scheduler skips weekly recap quietly on a quiet week (< 2 players), persists skip across ticks, and still sends daily post", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      const store = new WordleStore({ dbPath });
      try {
        store.upsertConfig({
          guildId: "g1",
          channelId: "wordle-ch",
          time: "20:00",
          timezone: "America/New_York",
          enabled: true,
        });
        store.upsertResult({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-06",
          score: 4,
          messageId: "m1",
          source: "nyt",
          createdAt: 1000,
        });

        const client = makeFakeClient(store, sent, { u1: "Alex" });
        const sundayAt8pm = moment
          .tz("2026-12-06 20:00", "YYYY-MM-DD HH:mm", "America/New_York")
          .valueOf();
        expect(
          await checkWordleSchedules(client, { nowMs: sundayAt8pm, rng: () => 0 })
        ).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0].content).toContain("Today's Wordle Recap");
        expect(store.getConfig("g1").lastWeeklyRecapDate).toBe("2026-12-06");

        // A late-night 2nd submitter on Sunday must NOT trigger a late weekly recap hours after 8pm
        store.upsertResult({
          guildId: "g1",
          userId: "u2",
          puzzleDate: "2026-12-06",
          score: 3,
          messageId: "m2",
          source: "nyt",
          createdAt: 2000,
        });
        const sundayLate = moment
          .tz("2026-12-06 23:30", "YYYY-MM-DD HH:mm", "America/New_York")
          .valueOf();
        expect(await checkWordleSchedules(client, { nowMs: sundayLate })).toBe(
          0
        );
        expect(sent).toHaveLength(1);
      } finally {
        store.close();
      }
    });
  });

  test("missing EmbedLinks or weekly send failure does not block Sunday daily post", async () => {
    await withTempDb(async ({ dbPath }) => {
      const sent = [];
      const errors = [];
      const store = new WordleStore({ dbPath });
      try {
        store.upsertConfig({
          guildId: "g1",
          channelId: "wordle-ch",
          time: "20:00",
          timezone: "America/New_York",
          enabled: true,
        });
        store.upsertResult({
          guildId: "g1",
          userId: "u1",
          puzzleDate: "2026-12-05",
          score: 4,
          messageId: "m1",
          source: "nyt",
          createdAt: 1000,
        });
        store.upsertResult({
          guildId: "g1",
          userId: "u2",
          puzzleDate: "2026-12-06",
          score: 3,
          messageId: "m2",
          source: "nyt",
          createdAt: 2000,
        });

        // Case 1: Missing EmbedLinks -> weekly recap skipped with logged error, daily post still sends
        const noEmbedClient = makeFakeClient(
          store,
          sent,
          { u1: "Alex", u2: "Sam" },
          {
            permissions: [PermissionsBitField.Flags.SendMessages],
            errors,
          }
        );
        const sundayAt8pm = moment
          .tz("2026-12-06 20:00", "YYYY-MM-DD HH:mm", "America/New_York")
          .valueOf();
        expect(
          await checkWordleSchedules(noEmbedClient, {
            nowMs: sundayAt8pm,
            rng: () => 0,
          })
        ).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0].content).toContain("Today's Wordle Recap");
        expect(errors).toHaveLength(1);

        // Case 2: EmbedLinks granted, but weekly send throws -> daily post still runs on a fresh Sunday
        const sent2 = [];
        const errors2 = [];
        store.recordPromptSent("g1", {
          lastPromptDate: "2026-12-05",
          lastPickerId: "u1",
        });
        let callIdx = 0;
        const throwingClient = makeFakeClient(
          store,
          sent2,
          { u1: "Alex", u2: "Sam" },
          {
            errors: errors2,
            sendImpl: async (payload) => {
              callIdx += 1;
              if (callIdx === 1) {
                throw new Error("Discord 503 on weekly embed");
              }
              sent2.push(payload);
            },
          }
        );
        expect(
          await checkWordleSchedules(throwingClient, {
            nowMs: sundayAt8pm,
            rng: () => 0,
          })
        ).toBe(1);
        expect(sent2).toHaveLength(1);
        expect(sent2[0].content).toContain("Today's Wordle Recap");
        expect(errors2.length).toBeGreaterThanOrEqual(1);
      } finally {
        store.close();
      }
    });
  });

  test("/wordle recap previews current week ephemerally and explains quiet weeks", async () => {
    await withTempDb(async ({ dbPath }) => {
      const wordleStore = new WordleStore({ dbPath });
      try {
        wordleStore.upsertConfig({
          guildId: "guild-1",
          channelId: "wordle-ch",
          timezone: "America/New_York",
        });

        const today = formatPuzzleDate(Date.now(), "America/New_York");
        // Quiet week (only 1 player) -> ephemeral explanation
        wordleStore.upsertResult({
          guildId: "guild-1",
          userId: "user-1",
          puzzleDate: today,
          score: 4,
          messageId: "m-1",
          source: "nyt",
          createdAt: Date.now(),
        });

        await withHarness(
          {
            clientExtras: { wordleStore },
            options: { subcommand: "recap" },
          },
          async (harness) => {
            await new Wordle(harness.client).execute(harness.interaction);
            expect(harness.calls.deferReply[0].flags).toBe(
              MessageFlags.Ephemeral
            );
            expect(collectedReplyText(harness)).toContain("fewer than 2 players");
          }
        );

        // Add a second player -> ephemeral recap embed with all 4 sections
        wordleStore.upsertResult({
          guildId: "guild-1",
          userId: "user-2",
          puzzleDate: today,
          nytNumber: 1655,
          score: 3,
          startWord: "SLATE",
          afterGuess2: 4,
          messageId: "m-2",
          source: "scoredle",
          createdAt: Date.now(),
        });

        await withHarness(
          {
            clientExtras: { wordleStore },
            options: { subcommand: "recap" },
          },
          async (harness) => {
            await new Wordle(harness.client).execute(harness.interaction);
            expect(harness.calls.deferReply[0].flags).toBe(
              MessageFlags.Ephemeral
            );
            const embed = harness.calls.editReply[0].embeds[0].data;
            expect(embed.title).toContain("Wordle Weekly Recap");
            expect(embed.fields.map((f) => f.name)).toEqual([
              "Group Average",
              "Toughest Day",
              "Sharpest Second Guess (Scoredle)",
              "Streaks",
            ]);
          }
        );
      } finally {
        wordleStore.close();
      }
    });
  });
});
