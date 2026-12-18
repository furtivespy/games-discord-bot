"use strict";

const { describe, expect, test } = require("bun:test");
const DicePoolCommand = require("../slashcommands/games/dicepool");
const DicePoolButtons = require("../subcommands/dicepool/buttons");
const { createActiveGame, createPlayer, withHarness } = require("./helpers/harness");

async function runDicePool({ gameData, clientExtras, ...options }) {
  return withHarness({ gameData, clientExtras, options }, async (harness) => {
    const cmd = new DicePoolCommand(harness.client);
    await cmd.execute(harness.interaction);
    const saved = await harness.getSavedGame();
    return {
      replies: harness.calls.reply,
      lastPayload: harness.lastPayload(),
      lastContent: harness.lastContent(),
      persistCount: harness.persistCalls.length,
      saved,
    };
  });
}

describe("/dicepool slash command and buttons", () => {
  test("create, roll, keep, unkeep, platter, reset, status, list, and delete lifecycle", async () => {
    let gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });

    // 1. Create That's Pretty Clever pool
    const created = await runDicePool({
      gameData,
      subcommand: "create",
      strings: { preset: "clever" },
    });
    expect(created.persistCount).toBe(1);
    expect(created.saved.dicePools).toHaveLength(1);
    expect(created.lastPayload.embeds).toHaveLength(1);
    expect(created.lastPayload.components.length).toBeGreaterThanOrEqual(2);
    gameData = created.saved;

    // 2. List pools
    const listed = await runDicePool({ gameData, subcommand: "list" });
    expect(listed.lastPayload.embeds[0].toJSON().title).toContain("Active Dice Pools");

    // 3. Roll active dice
    const rolled = await runDicePool({ gameData, subcommand: "roll" });
    expect(rolled.persistCount).toBe(1);
    expect(rolled.saved.dicePools[0].rollCount).toBe(1);
    expect(rolled.saved.dicePools[0].dice.every((d) => d.value != null)).toBe(true);
    gameData = rolled.saved;

    // 4. Keep by label ("yellow, blue")
    const kept = await runDicePool({
      gameData,
      subcommand: "keep",
      strings: { dice: "yellow, blue" },
    });
    expect(kept.saved.dicePools[0].dice[1].zone).toBe("kept");
    expect(kept.saved.dicePools[0].dice[2].zone).toBe("kept");
    gameData = kept.saved;

    // 5. Unkeep by index ("2")
    const unkept = await runDicePool({
      gameData,
      subcommand: "unkeep",
      strings: { dice: "2" },
    });
    expect(unkept.saved.dicePools[0].dice[1].zone).toBe("active");
    gameData = unkept.saved;

    // 6. Platter by index ("4,6")
    const plattered = await runDicePool({
      gameData,
      subcommand: "platter",
      strings: { dice: "4,6" },
    });
    expect(plattered.saved.dicePools[0].dice[3].zone).toBe("platter");
    expect(plattered.saved.dicePools[0].dice[5].zone).toBe("platter");
    gameData = plattered.saved;

    // 7. Status re-posts tray without mutating
    const status = await runDicePool({ gameData, subcommand: "status" });
    expect(status.persistCount).toBe(0);
    expect(status.lastPayload.embeds).toHaveLength(1);
    expect(status.lastPayload.components.length).toBeGreaterThanOrEqual(2);

    // 8. Reset
    const reset = await runDicePool({ gameData, subcommand: "reset" });
    expect(reset.saved.dicePools[0].rollCount).toBe(0);
    expect(reset.saved.dicePools[0].dice.every((d) => d.zone === "active")).toBe(true);
    gameData = reset.saved;

    // 9. Delete
    const deleted = await runDicePool({ gameData, subcommand: "delete" });
    expect(deleted.saved.dicePools).toHaveLength(0);
    expect(deleted.lastContent).toContain("Deleted dice pool");
  });

  test("create supports custom spec referencing guild customDice", async () => {
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });
    const res = await runDicePool({
      gameData,
      subcommand: "create",
      strings: { spec: "2x RailroadDie", name: "Rails" },
      clientExtras: {
        getGuildData: async () => ({
          customDice: [{ name: "RailroadDie", sides: ["A", "B", "C"] }],
        }),
      },
    });
    expect(res.persistCount).toBe(1);
    expect(res.saved.dicePools[0].name).toBe("Rails");
    expect(res.saved.dicePools[0].dice[0].kind).toBe("custom");
    expect(res.saved.dicePools[0].dice[0].customDieName).toBe("RailroadDie");
  });

  test("button interactions toggle die zone, reroll active, and reset in place", async () => {
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });
    const created = await runDicePool({
      gameData,
      subcommand: "create",
      strings: { preset: "yahtzee" },
    });
    const poolId = created.saved.dicePools[0].id;

    await withHarness({ gameData: created.saved }, async (harness) => {
      const updates = [];
      const makeButtonInteraction = (customId) => ({
        customId,
        guildId: harness.interaction.guildId,
        channelId: harness.interaction.channelId,
        user: harness.interaction.user,
        member: harness.interaction.member,
        update: async (payload) => {
          updates.push(payload);
        },
        reply: async (payload) => {
          harness.calls.reply.push(payload);
        },
      });

      // Roll via button
      const rollHandled = await DicePoolButtons.handleButton(
        makeButtonInteraction(`dicepool:roll:${poolId}`),
        harness.client
      );
      expect(rollHandled).toBe(true);
      expect(updates).toHaveLength(1);
      let saved = await harness.getSavedGame();
      expect(saved.dicePools[0].rollCount).toBe(1);

      // Toggle die 1 to kept
      await DicePoolButtons.handleButton(
        makeButtonInteraction(`dicepool:toggle:${poolId}:1`),
        harness.client
      );
      saved = await harness.getSavedGame();
      expect(saved.dicePools[0].dice[0].zone).toBe("kept");

      // Reset via button
      await DicePoolButtons.handleButton(
        makeButtonInteraction(`dicepool:reset:${poolId}`),
        harness.client
      );
      saved = await harness.getSavedGame();
      expect(saved.dicePools[0].rollCount).toBe(0);
      expect(saved.dicePools[0].dice[0].zone).toBe("active");
    });
  });

  test("autocomplete returns matching pool names", async () => {
    const gameData = createActiveGame({
      dicePools: [
        { id: "p1", name: "Yahtzee", rollCount: 0, zones: ["active", "kept"], dice: [] },
        { id: "p2", name: "Qwixx", rollCount: 0, zones: ["active", "platter"], dice: [] },
      ],
    });

    await withHarness({ gameData }, async (harness) => {
      const cmd = new DicePoolCommand(harness.client);
      let responded = null;
      const interaction = {
        guildId: harness.interaction.guildId,
        channelId: harness.interaction.channelId,
        isAutocomplete: () => true,
        options: {
          getFocused: () => ({ name: "pool", value: "yah" }),
        },
        respond: async (choices) => {
          responded = choices;
        },
      };
      await cmd.execute(interaction);
      expect(responded).toEqual([{ name: "Yahtzee", value: "Yahtzee" }]);
    });
  });
});
