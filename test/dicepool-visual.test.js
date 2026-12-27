"use strict";

const { describe, expect, test } = require("bun:test");
const DicePools = require("../modules/gameLogic/dicePools");
const { snapshotFromGameData } = require("../modules/embeddedGames");
const {
  parseVisualActionBody,
  runVisualDicePoolAction,
  drainLockedVisualActions,
} = require("../modules/embeddedActions");
const { createMockGameSession } = require("../modules/embeddedAppMock");
const { createActiveGame, createPlayer } = require("./helpers/harness");

describe("visual mode dice pool actions and snapshots", () => {
  test("parseVisualActionBody validates dicepool_roll, dicepool_move, and dicepool_reset", () => {
    expect(parseVisualActionBody({ action: "dicepool_roll", poolId: "p1" })).toEqual({
      action: "dicepool_roll",
      poolId: "p1",
      requestId: null,
    });
    expect(parseVisualActionBody({ action: "dicepool_roll" }).error).toBe("missing_pool");

    expect(
      parseVisualActionBody({ action: "dicepool_move", poolId: "p1", dieId: "2" })
    ).toEqual({
      action: "dicepool_move",
      poolId: "p1",
      dieId: "2",
      requestId: null,
    });
    expect(
      parseVisualActionBody({
        action: "dicepool_move",
        poolId: "p1",
        dieId: "2",
        zone: "platter",
      })
    ).toEqual({
      action: "dicepool_move",
      poolId: "p1",
      dieId: "2",
      zone: "platter",
      requestId: null,
    });
    expect(
      parseVisualActionBody({ action: "dicepool_move", poolId: "p1" }).error
    ).toBe("missing_die");
    expect(
      parseVisualActionBody({
        action: "dicepool_move",
        poolId: "p1",
        dieId: "1",
        zone: "invalid",
      }).error
    ).toBe("invalid_zone");

    expect(parseVisualActionBody({ action: "dicepool_reset", poolId: "p1" })).toEqual({
      action: "dicepool_reset",
      poolId: "p1",
      requestId: null,
    });
  });

  test("snapshotFromGameData includes dicePools and runVisualDicePoolAction mutates shared state", async () => {
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });
    const { pool } = DicePools.createPool(gameData, {
      preset: "clever",
      actor: { id: "u-1", username: "alice" },
    });

    const snap = snapshotFromGameData(gameData, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "u-1",
    });
    expect(snap.dicePools).toHaveLength(1);
    expect(snap.dicePools[0].name).toBe("That's Pretty Clever");
    expect(snap.dicePools[0].dice).toHaveLength(6);

    let persisted = gameData;
    const gameStore = {
      getGameDocument: () => ({ data: persisted }),
      upsertGameData: (_g, _c, _ch, data) => {
        persisted = data;
      },
    };
    const getGameData = async () => persisted;
    const user = { id: "u-1", username: "alice", global_name: "Alice" };

    // Roll active dice
    const rolled = await runVisualDicePoolAction({
      action: "dicepool_roll",
      poolId: pool.id,
      user,
      guildId: "g-1",
      channelId: "ch-1",
      getGameData,
      gameStore,
      rng: () => 0.5,
    });
    expect(rolled.status).toBe(200);
    expect(rolled.body.rolledDice).toHaveLength(6);
    expect(rolled.body.dicePools[0].rollCount).toBe(1);

    // Move die 1 (cycles active -> kept)
    const moved = await runVisualDicePoolAction({
      action: "dicepool_move",
      poolId: pool.id,
      dieId: "1",
      user,
      guildId: "g-1",
      channelId: "ch-1",
      getGameData,
      gameStore,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.dicePools[0].dice[0].zone).toBe("kept");

    // Reroll active: only 5 active dice should roll
    const rerolled = await runVisualDicePoolAction({
      action: "dicepool_roll",
      poolId: pool.id,
      user,
      guildId: "g-1",
      channelId: "ch-1",
      getGameData,
      gameStore,
      rng: () => 0.99,
    });
    expect(rerolled.status).toBe(200);
    expect(rerolled.body.rolledDice).toHaveLength(5);
    expect(rerolled.body.dicePools[0].dice[0].value).toBe(4); // kept die unchanged
    expect(rerolled.body.dicePools[0].dice[1].value).toBe(6); // active die rerolled

    // Reset turn
    const reset = await runVisualDicePoolAction({
      action: "dicepool_reset",
      poolId: pool.id,
      user,
      guildId: "g-1",
      channelId: "ch-1",
      getGameData,
      gameStore,
    });
    expect(reset.status).toBe(200);
    expect(reset.body.dicePools[0].rollCount).toBe(0);
    expect(reset.body.dicePools[0].dice.every((d) => d.zone === "active")).toBe(true);

    await drainLockedVisualActions();
  });

  test("mock session supports dice-pool fixture and dicepool actions", async () => {
    const session = createMockGameSession();
    const snap = session.getSnapshot({ fixture: "dice-pool" });
    expect(snap.status).toBe(200);
    expect(snap.body.dicePools).toHaveLength(2);

    const moved = await session.applyAction({
      fixture: "dice-pool",
      action: "dicepool_move",
      poolId: "pool-clever",
      dieId: "1",
    });
    expect(moved.status).toBe(200);
    expect(moved.body.dicePools[0].dice[0].zone).toBe("kept");

    const rolled = await session.applyAction({
      fixture: "dice-pool",
      action: "dicepool_roll",
      poolId: "pool-clever",
    });
    expect(rolled.status).toBe(200);
    expect(Array.isArray(rolled.body.rolledDice)).toBe(true);
    expect(rolled.body.dicePools[0].rollCount).toBe(3);

    const reset = await session.applyAction({
      fixture: "dice-pool",
      action: "dicepool_reset",
      poolId: "pool-clever",
    });
    expect(reset.status).toBe(200);
    expect(reset.body.dicePools[0].rollCount).toBe(0);
  });

  test("custom-faced presets roll and serialize cleanly for visual mode Dice Pool Tray", async () => {
    const gameData = createActiveGame({
      players: [createPlayer({ userId: "u-1", name: "Alice" })],
    });
    const actor = { id: "u-1", username: "alice" };
    const { pool } = DicePools.createPool(gameData, {
      preset: "kot",
      actor,
    });
    DicePools.rollActive(gameData, {
      poolNameOrId: pool.id,
      actor,
      rng: () => 0.99,
    });

    const snap = snapshotFromGameData(gameData, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "u-1",
    });
    expect(snap.dicePools).toHaveLength(1);
    expect(snap.dicePools[0].name).toBe("King of Tokyo");
    expect(snap.dicePools[0].dice).toHaveLength(6);
    expect(snap.dicePools[0].dice.every((d) => d.kind === "custom")).toBe(true);
    expect(snap.dicePools[0].dice.every((d) => d.value === "❤️ Heart")).toBe(true);
  });
});
