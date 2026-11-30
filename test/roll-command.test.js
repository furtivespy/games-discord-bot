const { describe, expect, test } = require("bun:test");
const Roll = require("../slashcommands/games/roll");
const RollCust = require("../slashcommands/games/rollcust");
const Game = require("../slashcommands/genericgame/game");
const GameDB = require("../db/anygame");
const Formatter = require("../modules/GameFormatter");
const DiceRolls = require("../modules/gameLogic/diceRolls");
const GoogleSearch = require("../modules/GoogleSearch");
const { createActiveGame, createMember, withHarness } = require("./helpers/harness");

describe("dice roll history formatting", () => {
  test("formats standard rolls including multiple dice, modifiers, and nested groups", () => {
    expect(
      DiceRolls.formatStandardRollSummary({
        displayName: "Will",
        expression: "4d6",
        rolled: [2, 4, 3, 6],
        result: 15,
      })
    ).toBe("Will rolled 4d6: 2, 4, 3, 6 (15)");

    expect(
      DiceRolls.formatStandardRollSummary({
        displayName: "Will",
        expression: "1d6",
        rolled: [4],
        result: 4,
      })
    ).toBe("Will rolled 1d6: 4");

    expect(
      DiceRolls.formatStandardRollSummary({
        displayName: "Will",
        expression: "d20+5",
        rolled: [20],
        result: 25,
      })
    ).toBe("Will rolled d20+5: 20 (25)");

    expect(
      DiceRolls.formatStandardRollSummary({
        displayName: "Will",
        expression: "2d6+1d4",
        rolled: [[2, 6], [1]],
        result: 9,
      })
    ).toBe("Will rolled 2d6+1d4: 2, 6, 1 (9)");
  });

  test("formats custom die rolls for single, multiple, and numeric results", () => {
    expect(
      DiceRolls.formatCustomRollSummary({
        displayName: "Will",
        count: 1,
        dieName: "Element",
        results: ["fire"],
      })
    ).toBe("Will rolled 1 Element: fire");

    expect(
      DiceRolls.formatCustomRollSummary({
        displayName: "Will",
        count: 3,
        dieName: "Element",
        results: ["fire", "water", "earth"],
      })
    ).toBe("Will rolled 3 Element: fire, water, earth");

    expect(
      DiceRolls.formatCustomRollSummary({
        displayName: "Will",
        count: 3,
        dieName: "Fate",
        results: ["1", "0", "1"],
        total: 2,
      })
    ).toBe("Will rolled 3 Fate: 1, 0, 1 (2)");

    expect(
      DiceRolls.formatCustomRollSummary({
        displayName: "Will",
        count: 1,
        dieName: "Fate",
        results: ["1"],
        total: 1,
      })
    ).toBe("Will rolled 1 Fate: 1");
  });

  test("truncates oversized standard and custom rolls so 25 entries fit in Discord history embeds", () => {
    const hugeStandard = Array.from({ length: 2000 }, () => 6);
    const stdSummary = DiceRolls.formatStandardRollSummary({
      displayName: "Will",
      expression: "2000d6",
      rolled: hugeStandard,
      result: 12000,
    });
    expect(stdSummary.length).toBeLessThanOrEqual(DiceRolls.MAX_ROLL_SUMMARY_LENGTH);
    expect(stdSummary).toStartWith("Will rolled 2000d6: ");
    expect(stdSummary).toEndWith("(12000)");
    expect(stdSummary).toContain("more)");

    const longSides = Array.from(
      { length: 100 },
      (_, idx) => `ElementalFaceNameNumber${idx + 1}`
    );
    const custSummary = DiceRolls.formatCustomRollSummary({
      displayName: "Will",
      count: 100,
      dieName: "Elemental",
      results: longSides,
    });
    expect(custSummary.length).toBeLessThanOrEqual(DiceRolls.MAX_ROLL_SUMMARY_LENGTH);
    expect(custSummary).toStartWith("Will rolled 100 Elemental: ");
    expect(custSummary).toContain("more)");

    const gameData = createActiveGame();
    for (let i = 0; i < 25; i += 1) {
      if (i % 2 === 0) {
        DiceRolls.recordStandardRoll(gameData, {
          actor: { id: "user-1", username: "will" },
          displayName: "Will",
          expression: "2000d6",
          rolled: hugeStandard,
          result: 12000,
        });
      } else {
        DiceRolls.recordCustomRoll(gameData, {
          actor: { id: "user-1", username: "will" },
          displayName: "Will",
          count: 100,
          dieName: "Elemental",
          results: longSides,
        });
      }
    }
    const embed = Formatter.createHistoryEmbed(gameData, { limit: 25 });
    expect(embed).not.toBeNull();
    expect(embed.data.description.length).toBeLessThanOrEqual(4096);
  });
});

describe("/roll", () => {
  test("rejects an invalid dice expression", async () => {
    await withHarness(
      { options: { strings: { dice: "not-dice" } } },
      async (harness) => {
        const command = new Roll(harness.client);
        await command.execute(harness.interaction);
        expect(harness.lastContent()).toContain("I don't know how to roll");
      }
    );
  });

  test("rolls a valid expression and stubs Google image lookup without creating a game", async () => {
    await withHarness({ options: { strings: { dice: "1d6" } } }, async (harness) => {
      harness.client.googleClient.getRandomGoogleImg = async (query) => {
        expect(query).toMatch(/^number /);
        return { link: "https://example.test/stub.png" };
      };
      const command = new Roll(harness.client);
      await command.execute(harness.interaction);
      const embed = harness.calls.reply[0].embeds[0];
      expect(embed.title).toBe("1d6");
      expect(embed.description).toContain("Total rolled:");
      expect(embed.thumbnail.url).toBe("https://example.test/stub.png");
      expect(harness.persistCalls).toHaveLength(0);
    });
  });

  test("replies without thumbnail or error log when GoogleSearch has no CSE key", async () => {
    await withHarness({ options: { strings: { dice: "1d6" } } }, async (harness) => {
      const warnings = [];
      const errors = [];
      harness.client.logger = {
        log: (msg, level) => {
          if (level === "error") errors.push(msg);
          if (level === "warn") warnings.push(msg);
        },
        warn: (msg) => warnings.push(msg),
        error: (msg) => errors.push(msg),
      };
      harness.client.googleClient = new GoogleSearch({
        key: "",
        cx: "",
        logger: harness.client.logger,
      });

      const command = new Roll(harness.client);
      await command.execute(harness.interaction);

      const embed = harness.calls.reply[0].embeds[0];
      expect(embed.title).toBe("1d6");
      expect(embed.description).toContain("Total rolled:");
      expect(embed.thumbnail).toBeUndefined();
      expect(errors).toHaveLength(0);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("not configured");
    });
  });

  test("records /roll in active game history and shows it in /game history", async () => {
    const member = createMember({
      id: "user-1",
      username: "will_u",
      displayName: "Will",
    });
    let savedGame;
    let expectedSummary;
    await withHarness(
      {
        gameData: createActiveGame(),
        user: member.user,
        member,
        members: [member],
        options: { strings: { dice: "4d6" } },
      },
      async (harness) => {
        const command = new Roll(harness.client);
        await command.execute(harness.interaction);

        const embed = harness.calls.reply[0].embeds[0];
        const rolledNums = embed.footer.text
          .replace("Individual rolled dice: ", "")
          .split(",")
          .map((n) => Number(n.trim()));
        const total = rolledNums.reduce((a, b) => a + b, 0);
        expectedSummary = `Will rolled 4d6: ${rolledNums.join(", ")} (${total})`;

        savedGame = await harness.getSavedGame();
        expect(savedGame.history).toHaveLength(1);
        expect(savedGame.history[0].actor.userId).toBe("user-1");
        expect(savedGame.history[0].actor.displayName).toBe("Will");
        expect(savedGame.history[0].action).toEqual({
          category: GameDB.ACTION_CATEGORIES.GAME,
          type: DiceRolls.ROLL_ACTION_TYPE,
        });
        expect(savedGame.history[0].summary).toBe(expectedSummary);
      }
    );

    await withHarness(
      {
        gameData: savedGame,
        user: member.user,
        member,
        members: [member],
        options: { subcommand: "history" },
      },
      async (harness) => {
        const gameCommand = new Game(harness.client);
        await gameCommand.execute(harness.interaction);
        const historyEmbed = harness.calls.editReply[0].embeds[0];
        expect(historyEmbed.data.description).toContain(expectedSummary);
      }
    );
  });

  test("does not record /roll when the channel game is deleted", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ isdeleted: true }),
        options: { strings: { dice: "2d6" } },
      },
      async (harness) => {
        const command = new Roll(harness.client);
        await command.execute(harness.interaction);
        expect(harness.calls.reply).toHaveLength(1);
        expect(harness.persistCalls).toHaveLength(0);
      }
    );
  });
});

describe("/rollcust", () => {
  test("records custom game die rolls in active game history", async () => {
    const member = createMember({
      id: "user-1",
      username: "will_u",
      displayName: "Will",
    });
    await withHarness(
      {
        gameData: createActiveGame({
          customDice: [{ name: "Element", sides: ["fire", "fire"] }],
        }),
        user: member.user,
        member,
        members: [member],
        clientExtras: {
          getGuildData: async () => ({ customDice: [] }),
        },
        options: { strings: { name: "Element" }, integers: { count: 1 } },
      },
      async (harness) => {
        const command = new RollCust(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.reply).toHaveLength(1);
        const saved = await harness.getSavedGame();
        expect(saved.history).toHaveLength(1);
        expect(saved.history[0].action).toEqual({
          category: GameDB.ACTION_CATEGORIES.GAME,
          type: DiceRolls.ROLL_ACTION_TYPE,
        });
        expect(saved.history[0].summary).toBe("Will rolled 1 Element: fire");
      }
    );
  });

  test("records server custom die rolls when an active game exists and includes numeric total for multiple dice", async () => {
    const member = createMember({
      id: "user-1",
      username: "will_u",
      displayName: "Will",
    });
    await withHarness(
      {
        gameData: createActiveGame(),
        user: member.user,
        member,
        members: [member],
        clientExtras: {
          getGuildData: async () => ({
            customDice: [{ name: "TwoDie", sides: ["2", "2"] }],
          }),
        },
        options: { strings: { name: "TwoDie" }, integers: { count: 3 } },
      },
      async (harness) => {
        const command = new RollCust(harness.client);
        await command.execute(harness.interaction);

        const saved = await harness.getSavedGame();
        expect(saved.history).toHaveLength(1);
        expect(saved.history[0].summary).toBe("Will rolled 3 TwoDie: 2, 2, 2 (6)");
      }
    );
  });

  test("does not save game data when rolling a server custom die with no active game", async () => {
    await withHarness(
      {
        clientExtras: {
          getGuildData: async () => ({
            customDice: [{ name: "Element", sides: ["fire", "water"] }],
          }),
        },
        options: { strings: { name: "Element" } },
      },
      async (harness) => {
        const command = new RollCust(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.reply).toHaveLength(1);
        expect(harness.persistCalls).toHaveLength(0);
      }
    );
  });
});
