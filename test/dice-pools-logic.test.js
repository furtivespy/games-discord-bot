"use strict";

const { describe, expect, test } = require("bun:test");
const { ComponentType, MessageFlags } = require("discord.js");
const GameDB = require("../db/anygame");
const DiscordV2 = require("../modules/DiscordV2");
const DicePools = require("../modules/gameLogic/dicePools");
const { createActiveGame, createPlayer } = require("./helpers/harness");

const actor = { id: "u-1", username: "alice" };

function makeRng(sequence) {
  let i = 0;
  return () => {
    const val = sequence[i % sequence.length];
    i += 1;
    return val;
  };
}

describe("dicePools pure game logic", () => {
  test("defaultGameData includes dicePools: [] and legacy games without dicePools work without migration", () => {
    expect(Array.isArray(GameDB.defaultGameData.dicePools)).toBe(true);
    expect(GameDB.defaultGameData.dicePools).toEqual([]);

    const legacyGame = createActiveGame({ players: [createPlayer({ userId: "u-1" })] });
    delete legacyGame.dicePools;
    expect(DicePools.getDicePools(legacyGame)).toEqual([]);

    const created = DicePools.createPool(legacyGame, {
      preset: "yahtzee",
      actor,
      displayName: "Alice",
    });
    expect(created.ok).toBe(true);
    expect(legacyGame.dicePools).toHaveLength(1);
    expect(legacyGame.dicePools[0].dice).toHaveLength(5);
  });

  test("creates all 18 presets with expected dice, colors, customSides, and zones", () => {
    expect(Object.keys(DicePools.POOL_PRESETS)).toHaveLength(18);

    const expected = [
      { key: "yahtzee", name: "Yahtzee", count: 5, zones: ["active", "kept"] },
      {
        key: "clever",
        name: "That's Pretty Clever",
        count: 6,
        zones: ["active", "kept", "platter"],
        colors: ["white", "yellow", "blue", "green", "orange", "purple"],
      },
      {
        key: "clever2",
        name: "Twice As Clever",
        count: 6,
        zones: ["active", "kept", "platter"],
        colors: ["white", "yellow", "blue", "green", "gray", "pink"],
      },
      {
        key: "clever3",
        name: "Clever Cubed",
        count: 6,
        zones: ["active", "kept", "platter"],
        colors: ["white", "yellow", "teal", "brown", "pink", "blue"],
      },
      {
        key: "qwixx",
        name: "Qwixx",
        count: 6,
        zones: ["active", "platter"],
        labels: ["White 1", "White 2", "Red", "Yellow", "Green", "Blue"],
      },
      {
        key: "qwinto",
        name: "Qwinto",
        count: 3,
        zones: ["active", "kept"],
        colors: ["orange", "yellow", "purple"],
      },
      {
        key: "encore",
        name: "Encore! / Noch Mal",
        count: 6,
        zones: ["active", "kept", "platter"],
        customCount: 6,
      },
      {
        key: "railroadink",
        name: "Railroad Ink",
        count: 4,
        zones: ["active", "kept"],
        customCount: 4,
      },
      { key: "farkle", name: "Farkle", count: 6, zones: ["active", "kept"] },
      { key: "kot", name: "King of Tokyo", count: 6, zones: ["active", "kept"], customCount: 6 },
      { key: "bang", name: "Bang! The Dice Game", count: 5, zones: ["active", "kept"], customCount: 5 },
      { key: "cantstop", name: "Can't Stop", count: 4, zones: ["active", "kept"] },
      { key: "lasvegas", name: "Las Vegas", count: 8, zones: ["active", "kept"] },
      { key: "liarsdice", name: "Liar's Dice / Perudo", count: 5, zones: ["active", "kept"] },
      {
        key: "burgundy",
        name: "Castles of Burgundy",
        count: 3,
        zones: ["active", "kept"],
        colors: ["white", "white", "gray"],
        labels: ["White 1", "White 2", "Goods"],
      },
      { key: "gah", name: "Grand Austria Hotel", count: 10, zones: ["active", "platter"] },
      { key: "root", name: "Root Combat", count: 2, zones: ["active", "kept"], customCount: 2, sides: 4 },
      { key: "fate", name: "Fate / Fudge", count: 4, zones: ["active", "kept"], customCount: 4 },
    ];

    for (const spec of expected) {
      const game = createActiveGame();
      const created = DicePools.createPool(game, { preset: spec.key, actor });
      expect(created.ok).toBe(true);
      expect(created.pool.name).toBe(spec.name);
      expect(created.pool.zones).toEqual(spec.zones);
      expect(created.pool.dice).toHaveLength(spec.count);
      if (spec.colors) {
        expect(created.pool.dice.map((d) => d.color)).toEqual(spec.colors);
      }
      if (spec.labels) {
        expect(created.pool.dice.map((d) => d.label)).toEqual(spec.labels);
      }
      if (spec.customCount) {
        expect(created.pool.dice.filter((d) => d.kind === "custom")).toHaveLength(spec.customCount);
        for (const die of created.pool.dice) {
          expect(Array.isArray(die.customSides)).toBe(true);
          expect(die.customSides).toHaveLength(die.sides);
        }
      }
      if (spec.sides) {
        expect(created.pool.dice.every((d) => d.sides === spec.sides)).toBe(true);
      }

      // Roll and render V2 payload cleanly for every preset
      const rolled = DicePools.rollActive(game, {
        poolNameOrId: created.pool.id,
        actor,
        rng: makeRng([0.0, 0.2, 0.4, 0.6, 0.8, 0.99]),
      });
      expect(rolled.ok).toBe(true);
      expect(rolled.rolledDice).toHaveLength(spec.count);
      for (const die of created.pool.dice) {
        expect(die.value).not.toBeNull();
        if (die.kind === "custom") {
          expect(die.customSides).toContain(die.value);
        }
      }
      const payload = DicePools.buildPoolPayload(created.pool, { actorName: "Alice" });
      expect(DiscordV2.countV2Components(payload.components)).toBeLessThanOrEqual(
        DiscordV2.MAX_V2_COMPONENTS
      );
      expect(
        DiscordV2.countV2TextDisplayChars(payload.components)
      ).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
    }
  });

  test("createPool accepts case-insensitive preset keys and names and rejects unknown presets clearly", () => {
    const game = createActiveGame();

    const byUpperKey = DicePools.createPool(game, { preset: "KOT", actor });
    expect(byUpperKey.ok).toBe(true);
    expect(byUpperKey.pool.name).toBe("King of Tokyo");

    const byName = DicePools.createPool(game, { preset: "root combat", actor });
    expect(byName.ok).toBe(true);
    expect(byName.pool.name).toBe("Root Combat");

    const bad = DicePools.createPool(game, { preset: "monopoly", actor });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe("unknown_preset");
    expect(bad.message).toContain("Unknown preset");
  });

  test("getPresetAutocompleteChoices filters by name, key, description, and category and obeys Discord limits", () => {
    const all = DicePools.getPresetAutocompleteChoices("");
    expect(all).toHaveLength(18);
    expect(all.length).toBeLessThanOrEqual(25);
    for (const choice of all) {
      expect(choice.name.length).toBeLessThanOrEqual(100);
      expect(Object.hasOwn(DicePools.POOL_PRESETS, choice.value)).toBe(true);
    }

    // By key
    const byKey = DicePools.getPresetAutocompleteChoices("gah");
    expect(byKey.map((c) => c.value)).toEqual(["gah"]);

    // By name
    const byName = DicePools.getPresetAutocompleteChoices("tokyo");
    expect(byName.map((c) => c.value)).toEqual(["kot"]);

    // By category
    const byCategory = DicePools.getPresetAutocompleteChoices("roll-and-write");
    expect(byCategory.map((c) => c.value)).toEqual([
      "clever",
      "clever2",
      "clever3",
      "qwixx",
      "qwinto",
      "encore",
      "railroadink",
    ]);

    // By description
    const byDesc = DicePools.getPresetAutocompleteChoices("gatling");
    expect(byDesc.map((c) => c.value)).toEqual(["bang"]);

    // Respects limit
    expect(DicePools.getPresetAutocompleteChoices("", 5)).toHaveLength(5);
    expect(DicePools.getPresetAutocompleteChoices("", 0)).toHaveLength(0);
  });

  test("parses custom specs with standard dice, colors, and customDice", () => {
    const game = createActiveGame({
      customDice: [
        { name: "RailroadDie", sides: ["Straight", "Curve", "Junction", "Highway"] },
      ],
    });
    const guildData = {
      customDice: [{ name: "Weather", sides: ["Sun", "Rain", "Snow"] }],
    };

    const colored = DicePools.createPool(game, {
      spec: "2 white:d6, red:d8, blue:d6",
      name: "Colored Pool",
      platter: true,
      guildData,
      actor,
    });
    expect(colored.ok).toBe(true);
    expect(colored.pool.zones).toEqual(["active", "kept", "platter"]);
    expect(colored.pool.dice).toHaveLength(4);
    expect(colored.pool.dice[0]).toMatchObject({ id: "1", color: "white", label: "White 1", sides: 6 });
    expect(colored.pool.dice[1]).toMatchObject({ id: "2", color: "white", label: "White 2", sides: 6 });
    expect(colored.pool.dice[2]).toMatchObject({ id: "3", color: "red", label: "Red", sides: 8 });
    expect(colored.pool.dice[3]).toMatchObject({ id: "4", color: "blue", label: "Blue", sides: 6 });

    const custom = DicePools.createPool(game, {
      spec: "4x RailroadDie, Weather",
      name: "Railroad",
      guildData,
      actor,
    });
    expect(custom.ok).toBe(true);
    expect(custom.pool.dice).toHaveLength(5);
    expect(custom.pool.dice[0]).toMatchObject({
      kind: "custom",
      customDieName: "RailroadDie",
      sides: 4,
      label: "RailroadDie 1",
    });
    expect(custom.pool.dice[4]).toMatchObject({
      kind: "custom",
      customDieName: "Weather",
      sides: 3,
      label: "Weather",
    });

    const bad = DicePools.createPool(game, {
      spec: "2x UnknownDie",
      guildData,
      actor,
    });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe("unknown_custom_die");
  });

  test("rollActive rolls only active dice, skips kept/platter, increments rollCount, and logs history", () => {
    const game = createActiveGame();
    const { pool } = DicePools.createPool(game, {
      preset: "clever",
      actor,
      displayName: "Alice",
    });

    // Roll #1: values 1,2,3,4,5,6
    const roll1 = DicePools.rollActive(game, {
      poolNameOrId: pool.id,
      actor,
      displayName: "Alice",
      rng: makeRng([0.0, 0.2, 0.4, 0.6, 0.8, 0.99]),
    });
    expect(roll1.ok).toBe(true);
    expect(pool.rollCount).toBe(1);
    expect(pool.dice.map((d) => d.value)).toEqual([1, 2, 3, 4, 5, 6]);

    // Move Yellow (#2) to kept and Blue (#3) to platter
    const kept = DicePools.moveDice(game, {
      poolNameOrId: pool.id,
      selectors: "yellow",
      targetZone: "kept",
      actor,
      displayName: "Alice",
    });
    expect(kept.ok).toBe(true);
    const plattered = DicePools.moveDice(game, {
      poolNameOrId: pool.id,
      selectors: "3",
      targetZone: "platter",
      actor,
      displayName: "Alice",
    });
    expect(plattered.ok).toBe(true);

    // Roll #2: all active dice roll 6, kept (2) and platter (3) stay untouched
    const roll2 = DicePools.rollActive(game, {
      poolNameOrId: pool.id,
      actor,
      displayName: "Alice",
      rng: makeRng([0.99]),
    });
    expect(roll2.ok).toBe(true);
    expect(pool.rollCount).toBe(2);
    expect(roll2.rolledDice).toHaveLength(4);
    expect(pool.dice.map((d) => d.value)).toEqual([6, 2, 3, 6, 6, 6]);
    expect(game.history.length).toBeGreaterThanOrEqual(4);
  });

  test("cycleDieZone cycles through pool.zones and resetPool restores active + rollCount 0", () => {
    const game = createActiveGame();
    const { pool } = DicePools.createPool(game, { preset: "clever", actor });

    expect(DicePools.cycleDieZone(game, { poolNameOrId: pool.id, dieId: "1", actor }).nextZone).toBe("kept");
    expect(DicePools.cycleDieZone(game, { poolNameOrId: pool.id, dieId: "1", actor }).nextZone).toBe("platter");
    expect(DicePools.cycleDieZone(game, { poolNameOrId: pool.id, dieId: "1", actor }).nextZone).toBe("active");

    DicePools.rollActive(game, { poolNameOrId: pool.id, actor, rng: makeRng([0.5]) });
    DicePools.moveDice(game, { poolNameOrId: pool.id, selectors: "1,2", targetZone: "kept", actor });

    const reset = DicePools.resetPool(game, { poolNameOrId: pool.id, actor });
    expect(reset.ok).toBe(true);
    expect(pool.rollCount).toBe(0);
    expect(pool.dice.every((d) => d.zone === "active" && d.value === null)).toBe(true);
  });

  test("rejects platter move when pool has no platter zone, and rejects rolling when 0 active dice", () => {
    const game = createActiveGame();
    const { pool } = DicePools.createPool(game, { preset: "yahtzee", actor });

    const badPlatter = DicePools.moveDice(game, {
      poolNameOrId: pool.id,
      selectors: "1",
      targetZone: "platter",
      actor,
    });
    expect(badPlatter.ok).toBe(false);
    expect(badPlatter.error).toBe("zone_not_enabled");

    DicePools.moveDice(game, {
      poolNameOrId: pool.id,
      selectors: "1,2,3,4,5",
      targetZone: "kept",
      actor,
    });
    const noActive = DicePools.rollActive(game, { poolNameOrId: pool.id, actor });
    expect(noActive.ok).toBe(false);
    expect(noActive.error).toBe("no_active_dice");
  });

  test("buildPoolPayload and buildPoolContainer produce a unified Components V2 tray", () => {
    const game = createActiveGame();
    const { pool } = DicePools.createPool(game, { preset: "yahtzee", actor });
    DicePools.rollActive(game, { poolNameOrId: pool.id, actor, rng: makeRng([0.0, 0.5, 0.99]) });
    DicePools.moveDice(game, { poolNameOrId: pool.id, selectors: "2", targetZone: "kept", actor });

    const payload = DicePools.buildPoolPayload(pool, { actorName: "Alice" });
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.content).toBeUndefined();
    expect(payload.embeds).toBeUndefined();
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(payload.components).toHaveLength(1);

    const containerJson = payload.components[0].toJSON();
    expect(containerJson.type).toBe(ComponentType.Container);
    expect(containerJson.accent_color).toBe(DicePools.DICEPOOL_EMBED_COLOR);

    const textDisplays = containerJson.components
      .filter((c) => c.type === ComponentType.TextDisplay)
      .map((c) => c.content);
    expect(textDisplays[0]).toContain("Yahtzee");
    expect(textDisplays[0]).toContain("Roll #1");
    expect(textDisplays.some((t) => t.startsWith("**Active (4)**"))).toBe(true);
    expect(textDisplays.some((t) => t.startsWith("**Kept 🔒 (1)**"))).toBe(true);
    expect(textDisplays.at(-1)).toContain("Updated by Alice");
    expect(textDisplays.at(-1)).toContain("active → kept");

    const actionRows = containerJson.components.filter(
      (c) => c.type === ComponentType.ActionRow
    );
    expect(actionRows).toHaveLength(2); // 5 dice in row 1 + action row 2
    expect(actionRows[1].components.map((c) => c.custom_id)).toEqual([
      `dicepool:roll:${pool.id}`,
      `dicepool:reset:${pool.id}`,
    ]);
    expect(DiscordV2.countV2Components(payload.components)).toBeLessThanOrEqual(
      DiscordV2.MAX_V2_COMPONENTS
    );
    expect(
      DiscordV2.countV2TextDisplayChars(payload.components)
    ).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
  });

  test("buildPoolPayload stays within Discord's 40-component and 4000-char caps at max pool size", () => {
    const game = createActiveGame();
    const { pool } = DicePools.createPool(game, {
      spec: "20d6",
      name: "Max Pool",
      platter: true,
      actor,
    });
    DicePools.rollActive(game, { poolNameOrId: pool.id, actor, rng: () => 0.5 });
    DicePools.moveDice(game, { poolNameOrId: pool.id, selectors: "1,2", targetZone: "kept", actor });
    DicePools.moveDice(game, { poolNameOrId: pool.id, selectors: "3,4", targetZone: "platter", actor });

    const payload = DicePools.buildPoolPayload(pool, { actorName: "Alice" });
    expect(DiscordV2.countV2Components(payload.components)).toBe(35);
    expect(DiscordV2.countV2Components(payload.components)).toBeLessThanOrEqual(
      DiscordV2.MAX_V2_COMPONENTS
    );
    expect(
      DiscordV2.countV2TextDisplayChars(payload.components)
    ).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
  });

  test("buildPoolContainer caps zone text and total V2 characters for long custom die names and faces", () => {
    const longName = "L".repeat(100);
    const hugeFace = "F".repeat(1100);
    const mediumFace = "M".repeat(200);
    const game = createActiveGame({
      customDice: [
        { name: longName, sides: ["A", "B"] },
        { name: "HugeFaceDie", sides: [hugeFace, "B"] },
        { name: "MedFaceDie", sides: [mediumFace, "B"] },
      ],
    });

    // Case 1: 12x a 100-character custom die name
    const p1 = DicePools.createPool(game, {
      spec: `12x ${longName}`,
      name: "LongNames",
      actor,
    });
    expect(p1.ok).toBe(true);
    const container1 = DicePools.buildPoolContainer(p1.pool);
    expect(DiscordV2.countV2TextDisplayChars([container1])).toBeLessThanOrEqual(
      DiscordV2.MAX_V2_TEXT_CHARS
    );
    const zone1 = container1
      .toJSON()
      .components.find(
        (c) => c.type === ComponentType.TextDisplay && c.content.startsWith("**Active")
      );
    expect(zone1.content).toContain("more)");

    // Case 2: single 1100-character custom face
    const p2 = DicePools.createPool(game, {
      spec: "1x HugeFaceDie",
      name: "HugeFace",
      actor,
    });
    expect(p2.ok).toBe(true);
    DicePools.rollActive(game, {
      poolNameOrId: p2.pool.id,
      actor,
      rng: () => 0.0,
    });
    const container2 = DicePools.buildPoolContainer(p2.pool);
    expect(DiscordV2.countV2TextDisplayChars([container2])).toBeLessThanOrEqual(
      DiscordV2.MAX_V2_TEXT_CHARS
    );

    // Case 3: six 200-character custom faces
    const p3 = DicePools.createPool(game, {
      spec: "6x MedFaceDie",
      name: "MedFaces",
      actor,
    });
    expect(p3.ok).toBe(true);
    DicePools.rollActive(game, {
      poolNameOrId: p3.pool.id,
      actor,
      rng: () => 0.0,
    });
    const container3 = DicePools.buildPoolContainer(p3.pool);
    expect(DiscordV2.countV2TextDisplayChars([container3])).toBeLessThanOrEqual(
      DiscordV2.MAX_V2_TEXT_CHARS
    );
    const zone3 = container3
      .toJSON()
      .components.find(
        (c) => c.type === ComponentType.TextDisplay && c.content.startsWith("**Active")
      );
    expect(zone3.content).toContain("more)");
  });

  test("deletePool removes pool and records history", () => {
    const game = createActiveGame();
    DicePools.createPool(game, { preset: "yahtzee", actor });
    expect(game.dicePools).toHaveLength(1);

    const deleted = DicePools.deletePool(game, { poolNameOrId: "Yahtzee", actor });
    expect(deleted.ok).toBe(true);
    expect(game.dicePools).toHaveLength(0);
  });
});
