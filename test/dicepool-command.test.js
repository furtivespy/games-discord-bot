"use strict";

const { describe, expect, test } = require("bun:test");
const { ComponentType, MessageFlags } = require("discord.js");
const DiscordV2 = require("../modules/DiscordV2");
const DicePoolCommand = require("../slashcommands/games/dicepool");
const DicePoolButtons = require("../subcommands/dicepool/buttons");
const { createActiveGame, createPlayer, withHarness } = require("./helpers/harness");

function expectV2TrayPayload(payload) {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.content).toBeUndefined();
  expect(payload.embeds).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const container = payload.components[0].toJSON();
  expect(container.type).toBe(ComponentType.Container);
  const actionRows = container.components.filter(
    (c) => c.type === ComponentType.ActionRow
  );
  expect(actionRows.length).toBeGreaterThanOrEqual(2);
  expect(DiscordV2.countV2Components(payload.components)).toBeLessThanOrEqual(
    DiscordV2.MAX_V2_COMPONENTS
  );
  expect(
    DiscordV2.countV2TextDisplayChars(payload.components)
  ).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
}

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
    expectV2TrayPayload(created.lastPayload);
    gameData = created.saved;

    // 2. List pools
    const listed = await runDicePool({ gameData, subcommand: "list" });
    expect(listed.lastPayload.embeds[0].toJSON().title).toContain("Active Dice Pools");

    // 3. Roll active dice
    const rolled = await runDicePool({ gameData, subcommand: "roll" });
    expect(rolled.persistCount).toBe(1);
    expect(rolled.saved.dicePools[0].rollCount).toBe(1);
    expect(rolled.saved.dicePools[0].dice.every((d) => d.value != null)).toBe(true);
    expectV2TrayPayload(rolled.lastPayload);
    gameData = rolled.saved;

    // 4. Keep by label ("yellow, blue")
    const kept = await runDicePool({
      gameData,
      subcommand: "keep",
      strings: { dice: "yellow, blue" },
    });
    expect(kept.saved.dicePools[0].dice[1].zone).toBe("kept");
    expect(kept.saved.dicePools[0].dice[2].zone).toBe("kept");
    expectV2TrayPayload(kept.lastPayload);
    gameData = kept.saved;

    // 5. Unkeep by index ("2")
    const unkept = await runDicePool({
      gameData,
      subcommand: "unkeep",
      strings: { dice: "2" },
    });
    expect(unkept.saved.dicePools[0].dice[1].zone).toBe("active");
    expectV2TrayPayload(unkept.lastPayload);
    gameData = unkept.saved;

    // 6. Platter by index ("4,6")
    const plattered = await runDicePool({
      gameData,
      subcommand: "platter",
      strings: { dice: "4,6" },
    });
    expect(plattered.saved.dicePools[0].dice[3].zone).toBe("platter");
    expect(plattered.saved.dicePools[0].dice[5].zone).toBe("platter");
    expectV2TrayPayload(plattered.lastPayload);
    gameData = plattered.saved;

    // 7. Status re-posts tray without mutating
    const status = await runDicePool({ gameData, subcommand: "status" });
    expect(status.persistCount).toBe(0);
    expectV2TrayPayload(status.lastPayload);

    // 8. Reset
    const reset = await runDicePool({ gameData, subcommand: "reset" });
    expect(reset.saved.dicePools[0].rollCount).toBe(0);
    expect(reset.saved.dicePools[0].dice.every((d) => d.zone === "active")).toBe(true);
    expectV2TrayPayload(reset.lastPayload);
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
      expectV2TrayPayload(updates[0]);
      let saved = await harness.getSavedGame();
      expect(saved.dicePools[0].rollCount).toBe(1);

      // Toggle die 1 to kept
      await DicePoolButtons.handleButton(
        makeButtonInteraction(`dicepool:toggle:${poolId}:1`),
        harness.client
      );
      expect(updates).toHaveLength(2);
      expectV2TrayPayload(updates[1]);
      saved = await harness.getSavedGame();
      expect(saved.dicePools[0].dice[0].zone).toBe("kept");

      // Reset via button
      await DicePoolButtons.handleButton(
        makeButtonInteraction(`dicepool:reset:${poolId}`),
        harness.client
      );
      expect(updates).toHaveLength(3);
      expectV2TrayPayload(updates[2]);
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

  test("preset option uses autocomplete and filters presets by name, key, category, and description", async () => {
    await withHarness({}, async (harness) => {
      const cmd = new DicePoolCommand(harness.client);
      const createSub = cmd.data
        .toJSON()
        .options.find((opt) => opt.name === "create");
      const presetOpt = createSub.options.find((opt) => opt.name === "preset");
      expect(presetOpt.autocomplete).toBe(true);
      expect(presetOpt.choices).toBeUndefined();

      const runAuto = async (value) => {
        let responded = null;
        await cmd.execute({
          guildId: harness.interaction.guildId,
          channelId: harness.interaction.channelId,
          isAutocomplete: () => true,
          options: {
            getFocused: () => ({ name: "preset", value }),
          },
          respond: async (choices) => {
            responded = choices;
          },
        });
        return responded;
      };

      const allChoices = await runAuto("");
      expect(allChoices).toHaveLength(18);
      expect(allChoices.every((c) => c.name.length <= 100)).toBe(true);

      const cleverChoices = await runAuto("clever");
      expect(cleverChoices.map((c) => c.value)).toEqual([
        "clever",
        "clever2",
        "clever3",
      ]);

      const euroChoices = await runAuto("euro");
      expect(euroChoices.map((c) => c.value)).toEqual([
        "burgundy",
        "gah",
        "root",
        "fate",
      ]);

      const unknownChoices = await runAuto("nonexistent-game-xyz");
      expect(unknownChoices).toEqual([]);
    });
  });

  test("create rejects manually typed unknown preset with a clear ephemeral error", async () => {
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });
    const res = await runDicePool({
      gameData,
      subcommand: "create",
      strings: { preset: "not-a-preset" },
    });
    expect(res.persistCount).toBe(0);
    expect(res.lastPayload.flags).toBe(MessageFlags.Ephemeral);
    expect(res.lastContent).toContain("Unknown preset");
  });
});
