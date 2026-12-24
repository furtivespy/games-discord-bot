const { describe, expect, test } = require("bun:test");
const GameDB = require("../db/anygame");
const Turns = require("../modules/gameLogic/turns");
const { createActiveGame, createPlayer } = require("./helpers/harness");

function threePlayerGame(overrides = {}) {
  return createActiveGame({
    players: [
      createPlayer({ userId: "u1", name: "Alice", order: 0 }),
      createPlayer({ userId: "u2", name: "Bob", order: 1 }),
      createPlayer({ userId: "u3", name: "Cara", order: 2 }),
    ],
    ...overrides,
  });
}

describe("modules/gameLogic/turns", () => {
  test("getActivePlayerId returns seated player id or null when unset or stale", () => {
    const game = threePlayerGame({ activePlayerId: "u2" });
    expect(Turns.getActivePlayerId(game)).toBe("u2");
    expect(Turns.getActivePlayer(game)?.userId).toBe("u2");

    game.activePlayerId = "not-seated";
    expect(Turns.getActivePlayerId(game)).toBeNull();
    expect(Turns.getActivePlayer(game)).toBeNull();

    game.activePlayerId = null;
    expect(Turns.getActivePlayerId(game)).toBeNull();
  });

  test("initializeActivePlayer defaults to seat with order 0 and preserves valid active player", () => {
    const game = threePlayerGame({ activePlayerId: null });
    expect(Turns.initializeActivePlayer(game)).toBe("u1");
    expect(game.activePlayerId).toBe("u1");

    // Re-running does not clobber a valid active player
    game.activePlayerId = "u3";
    expect(Turns.initializeActivePlayer(game)).toBe("u3");
    expect(game.activePlayerId).toBe("u3");

    // Empty players list yields null
    const emptyGame = createActiveGame({ players: [] });
    expect(Turns.initializeActivePlayer(emptyGame)).toBeNull();
    expect(emptyGame.activePlayerId).toBeNull();
  });

  test("setActivePlayer validates seating, updates activePlayerId, and records history", () => {
    const game = threePlayerGame({ activePlayerId: "u1" });
    const actor = { id: "u1", username: "Alice" };

    const bad = Turns.setActivePlayer(game, {
      targetUserId: "u99",
      actor,
      actorDisplayName: "Alice",
    });
    expect(bad.ok).toBe(false);
    expect(bad.error).toBe("not_a_player");
    expect(game.activePlayerId).toBe("u1");

    const ok = Turns.setActivePlayer(game, {
      targetUserId: "u3",
      actor,
      actorDisplayName: "Alice",
      targetDisplayName: "Cara",
    });
    expect(ok.ok).toBe(true);
    expect(ok.activePlayerId).toBe("u3");
    expect(ok.previousActivePlayerId).toBe("u1");
    expect(ok.content).toBe("<@u3>, it's your turn!");
    expect(game.activePlayerId).toBe("u3");
    expect(game.history.at(-1)).toMatchObject({
      action: {
        category: GameDB.ACTION_CATEGORIES.GAME,
        type: GameDB.ACTION_TYPES.ADVANCE,
      },
      summary: "Alice set active turn to Cara",
    });
  });

  test("clearActivePlayer clears activePlayerId and records history", () => {
    const game = threePlayerGame({ activePlayerId: "u2" });
    const actor = { id: "u1", username: "Alice" };

    const res = Turns.clearActivePlayer(game, {
      actor,
      actorDisplayName: "Alice",
    });
    expect(res.ok).toBe(true);
    expect(res.changed).toBe(true);
    expect(res.previousActivePlayerId).toBe("u2");
    expect(res.activePlayerId).toBeNull();
    expect(game.activePlayerId).toBeNull();
    expect(game.history.at(-1)).toMatchObject({
      action: {
        category: GameDB.ACTION_CATEGORIES.GAME,
        type: GameDB.ACTION_TYPES.ADVANCE,
      },
      summary: "Alice cleared the active turn",
    });

    const second = Turns.clearActivePlayer(game, { actor });
    expect(second.changed).toBe(false);
  });

  test("advanceActivePlayer advances in turn order, wraps, and respects reverseOrder", () => {
    const game = threePlayerGame({ activePlayerId: "u1", reverseOrder: false });
    const actor = { id: "u1", username: "Alice" };

    let res = Turns.advanceActivePlayer(game, { actor });
    expect(res.ok).toBe(true);
    expect(res.activePlayerId).toBe("u2");
    expect(res.content).toBe("<@u2>, it's your turn!");

    res = Turns.advanceActivePlayer(game, { actor });
    expect(res.activePlayerId).toBe("u3");

    // Wraps around from last seat to first seat
    res = Turns.advanceActivePlayer(game, { actor });
    expect(res.activePlayerId).toBe("u1");

    // Reverse order wraps backward from u1 -> u3 -> u2
    game.reverseOrder = true;
    res = Turns.advanceActivePlayer(game, { actor });
    expect(res.activePlayerId).toBe("u3");
    res = Turns.advanceActivePlayer(game, { actor });
    expect(res.activePlayerId).toBe("u2");
  });

  test("advanceActivePlayer falls back to fallbackFromUserId when activePlayerId is unset", () => {
    const game = threePlayerGame({ activePlayerId: null, reverseOrder: false });
    const res = Turns.advanceActivePlayer(game, {
      actor: { id: "u2", username: "Bob" },
      fallbackFromUserId: "u2",
    });
    expect(res.ok).toBe(true);
    expect(res.activePlayerId).toBe("u3");
  });

  test("handlePlayerRemoved clears activePlayerId only when the active player leaves", () => {
    const game = threePlayerGame({ activePlayerId: "u2" });
    expect(Turns.handlePlayerRemoved(game, "u3")).toBe(false);
    expect(game.activePlayerId).toBe("u2");

    expect(Turns.handlePlayerRemoved(game, "u2")).toBe(true);
    expect(game.activePlayerId).toBeNull();
  });
});
