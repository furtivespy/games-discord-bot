const fs = require("fs");
const path = require("path");
const { describe, expect, test } = require("bun:test");
const DiceRolls = require("../modules/gameLogic/diceRolls");
const {
  createActionIdempotencyCache,
  drainLockedVisualActions,
  parseVisualActionBody,
  runVisualRollAction,
} = require("../modules/embeddedActions");
const {
  createEmbeddedApp,
  startEmbeddedAppServer,
} = require("../modules/embeddedApp");
const {
  DEFAULT_MOCK_CHANNEL_ID,
  DEFAULT_MOCK_GUILD_ID,
  MOCK_ACCESS_TOKEN,
} = require("../modules/embeddedAppMock");
const {
  MAX_ANIMATED_DICE,
  STANDARD_DIE_SIDES,
  buildMappedFaceLabels,
  getPolyhedronSpec,
  preSimulateDiceRoll,
  preSimulateDieRoll,
  shouldUnderlineFaceLabel,
} = require("../embedded-client/src/dicePhysics.ts");
const {
  DEFAULT_DICE_MULTIPLIER,
  DICE_MULTIPLIER_MAX,
  DICE_MULTIPLIER_MIN,
  dieButtonRollRequest,
  dieSidesFromDataset,
  formatVisualRollSummary,
  invalidDiceControlForError,
  parseDiceMultiplier,
  readVisualRollResponse,
  sanitizeDiceMultiplierInput,
  visualRollActionBody,
  visualRollDiceRequests,
} = require("../embedded-client/src/visualActions.ts");
const {
  parseCustomDiceOptions,
  syncCustomDiceSelect,
} = require("../embedded-client/src/tableLayout.ts");
const {
  snapshotGameForUser,
  snapshotVersion,
} = require("../modules/embeddedGames");

function makeSeededRng(seed = 123456) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeGameData(userId = "player-1") {
  return {
    name: "Dice Test Game",
    isdeleted: false,
    players: [
      {
        userId,
        name: "Alice",
        order: 0,
        score: "0",
        hands: { main: [] },
        playArea: [],
      },
    ],
    decks: [],
    gameBoard: [],
    history: [],
  };
}

describe("modules/gameLogic/diceRolls", () => {
  test("parseStandardDieSides accepts only standard polyhedral dice", () => {
    for (const sides of [4, 6, 8, 10, 12, 20]) {
      expect(DiceRolls.parseStandardDieSides(sides)).toBe(sides);
      expect(DiceRolls.parseStandardDieSides(String(sides))).toBe(sides);
    }
    for (const bad of [0, 1, 2, 3, 5, 7, 100, "d6", "", null, undefined, NaN]) {
      expect(DiceRolls.parseStandardDieSides(bad)).toBeNull();
    }
  });

  test("rollStandardDie returns bounded result, faces, and landedFaceIndex", () => {
    const rng = makeSeededRng(42);
    for (const sides of DiceRolls.STANDARD_DIE_SIDES) {
      const rolled = DiceRolls.rollStandardDie(sides, rng);
      expect(rolled.sides).toBe(sides);
      expect(rolled.expression).toBe(`1d${sides}`);
      expect(rolled.result).toBeGreaterThanOrEqual(1);
      expect(rolled.result).toBeLessThanOrEqual(sides);
      expect(rolled.rolled).toEqual([rolled.result]);
      expect(rolled.faces).toHaveLength(sides);
      expect(rolled.landedFaceIndex).toBe(rolled.result - 1);
      expect(rolled.faces[rolled.landedFaceIndex]).toBe(String(rolled.result));
    }
  });

  test("buildRollEmbed matches /roll format including d6 emojis", () => {
    const d6 = DiceRolls.buildRollEmbed({
      expression: "1d6",
      result: 4,
      rolled: [4],
      sides: 6,
      rollerName: "Alice",
    });
    expect(d6.title).toBe("1d6");
    expect(d6.color).toBe(4130114);
    expect(d6.author).toEqual({ name: "Alice" });
    expect(d6.description).toContain("Total rolled: **4**");
    expect(d6.description).toContain(DiceRolls.D6_SIDE_EMOJIS[3]);
    expect(d6.footer).toEqual({ text: "Individual rolled dice: 4" });

    const d20 = DiceRolls.buildRollEmbed({
      expression: "1d20",
      result: 17,
      rolled: [17],
      sides: 20,
      rollerName: "Bob",
    });
    expect(d20.title).toBe("1d20");
    expect(d20.description).toBe("Total rolled: **17**");
    expect(d20.footer).toEqual({ text: "Individual rolled dice: 17" });

    const mixed = DiceRolls.buildRollEmbed({
      expression: "1d20+1d6",
      result: 18,
      rolled: [15, 3],
      sides: null,
      rollerName: "Alice",
    });
    expect(mixed.description).toBe("Total rolled: **18**");
  });

  test("parseRollExpression normalizes valid expressions and rejects unsafe or invalid ones", () => {
    expect(DiceRolls.parseRollExpression("4d6")).toBe("4d6");
    expect(DiceRolls.parseRollExpression("  4D6 + 2  ")).toBe("4d6+2");
    expect(DiceRolls.parseRollExpression("d20+5")).toBe("d20+5");
    expect(DiceRolls.parseRollExpression("2d6+1d4")).toBe("2d6+1d4");
    expect(DiceRolls.parseRollExpression("4d6b3")).toBe("4d6b3");
    expect(DiceRolls.parseRollExpression("d%")).toBe("d%");

    for (const bad of [
      "",
      "   ",
      "not-dice",
      "0d6",
      "1d0",
      "101d6",
      "60d6+50d6",
      "1d10001",
      "1d6/0",
      "1d6/00",
      "1d6/d6b0",
      "4d6+" + "1".repeat(64),
      null,
      undefined,
      42,
    ]) {
      expect(DiceRolls.parseRollExpression(bad)).toBeNull();
    }
  });

  test("rollExpression rolls multi-die, modified, compound, and single standard dice", () => {
    const rng = makeSeededRng(99);
    const fourD6 = DiceRolls.rollExpression("4d6", rng);
    expect(fourD6.expression).toBe("4d6");
    expect(fourD6.sides).toBeNull();
    expect(fourD6.rolled).toHaveLength(4);
    expect(fourD6.result).toBe(fourD6.rolled.reduce((a, b) => a + b, 0));
    expect(fourD6.faces).toBeUndefined();

    const mod = DiceRolls.rollExpression("d20+5", () => 0.5);
    expect(mod.expression).toBe("d20+5");
    expect(mod.sides).toBeNull();
    expect(mod.rolled).toEqual([11]);
    expect(mod.result).toBe(16);

    const compound = DiceRolls.rollExpression("2d6+1d4", rng);
    expect(compound.expression).toBe("2d6+1d4");
    expect(compound.sides).toBeNull();
    expect(compound.rolled).toHaveLength(3);
    expect(compound.result).toBe(compound.rolled.reduce((a, b) => a + b, 0));

    const singleStd = DiceRolls.rollExpression("d20", () => 0.5);
    expect(singleStd.expression).toBe("d20");
    expect(singleStd.sides).toBe(20);
    expect(singleStd.result).toBe(11);
    expect(singleStd.faces).toHaveLength(20);
    expect(singleStd.landedFaceIndex).toBe(10);
    expect(singleStd.dice).toEqual([{ sides: 20, landedFaceIndex: 10 }]);
  });

  test("rollExpression populates animatable standard dice metadata for custom rolls", () => {
    const fiveD6 = DiceRolls.rollExpression("5d6", makeSeededRng(7));
    expect(fiveD6.dice).toHaveLength(5);
    expect(fiveD6.dice.map((d) => d.sides)).toEqual([6, 6, 6, 6, 6]);
    expect(fiveD6.dice.map((d) => d.landedFaceIndex + 1)).toEqual(fiveD6.rolled);

    const mod = DiceRolls.rollExpression("d20+5", () => 0.5);
    expect(mod.dice).toEqual([{ sides: 20, landedFaceIndex: 10 }]);

    const compound = DiceRolls.rollExpression("2d6+1d4", () => 0.5);
    expect(compound.dice).toEqual([
      { sides: 6, landedFaceIndex: 3 },
      { sides: 6, landedFaceIndex: 3 },
      { sides: 4, landedFaceIndex: 2 },
    ]);

    const keepBest = DiceRolls.rollExpression("4d6b3", makeSeededRng(11));
    expect(keepBest.dice).toHaveLength(4);
    expect(keepBest.dice.map((d) => d.landedFaceIndex + 1)).toEqual(
      keepBest.rolled
    );

    const mixedStdAndNonStd = DiceRolls.rollExpression("1d20+1d3", () => 0.5);
    expect(mixedStdAndNonStd.dice).toEqual([{ sides: 20, landedFaceIndex: 10 }]);

    const mulEdge = DiceRolls.rollExpression("1d6+2d4*1d8", () => 0.5);
    expect(mulEdge.dice).toEqual([
      { sides: 6, landedFaceIndex: 3 },
      { sides: 4, landedFaceIndex: 2 },
      { sides: 4, landedFaceIndex: 2 },
    ]);

    expect(DiceRolls.rollExpression("d%", () => 0.5).dice).toEqual([]);
    expect(DiceRolls.rollExpression("2d7", () => 0.5).dice).toEqual([]);
  });
});

describe("visual roll action", () => {
  test("parseVisualActionBody parses roll and rejects unsupported sides", () => {
    const ok = parseVisualActionBody({
      action: "roll",
      sides: 20,
      requestId: "req_roll_1234",
    });
    expect(ok).toEqual({
      action: "roll",
      sides: 20,
      requestId: "req_roll_1234",
    });

    const bad = parseVisualActionBody({ action: "roll", sides: 100 });
    expect(bad.error).toBe("invalid_die");
    expect(bad.status).toBe(400);

    const exprOk = parseVisualActionBody({
      action: "roll",
      expression: " 4D6 ",
      requestId: "req_roll_expr_1",
    });
    expect(exprOk).toEqual({
      action: "roll",
      expression: "4d6",
      requestId: "req_roll_expr_1",
    });

    const exprBad = parseVisualActionBody({
      action: "roll",
      expression: "bad",
    });
    expect(exprBad.error).toBe("invalid_roll_expression");
    expect(exprBad.status).toBe(400);
  });

  test("runVisualRollAction rolls custom expressions and posts /roll-style embed", async () => {
    const sentMessages = [];
    const savedCalls = [];
    const discordClient = {
      setGameDataV2: async (guildId, collection, channelId, data, options) => {
        savedCalls.push({
          guildId,
          collection,
          channelId,
          historyLen: data.history?.length ?? 0,
          options,
        });
      },
      channels: {
        cache: new Map([
          [
            "chan-1",
            {
              send: async (payload) => {
                sentMessages.push(payload);
              },
            },
          ],
        ]),
      },
    };
    const gameData = makeGameData("player-1");
    const idempotency = createActionIdempotencyCache();

    const res = await runVisualRollAction({
      expression: "4d6",
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      discordClient,
      requestId: "req_roll_4d6_1",
      idempotency,
      rng: () => 0.5, // each d6 -> 4
    });

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.roll.expression).toBe("4d6");
    expect(res.body.roll.sides).toBeNull();
    expect(res.body.roll.rolled).toEqual([4, 4, 4, 4]);
    expect(res.body.roll.result).toBe(16);
    expect(res.body.roll.dice).toEqual([
      { sides: 6, landedFaceIndex: 3 },
      { sides: 6, landedFaceIndex: 3 },
      { sides: 6, landedFaceIndex: 3 },
      { sides: 6, landedFaceIndex: 3 },
    ]);
    expect(gameData.history).toHaveLength(1);
    expect(gameData.history[0].summary).toBe("Alice rolled 4d6: 4, 4, 4, 4 (16)");
    expect(gameData.history[0].action).toEqual({
      category: "game",
      type: DiceRolls.ROLL_ACTION_TYPE,
    });
    expect(savedCalls).toHaveLength(1);
    expect(savedCalls[0]).toEqual({
      guildId: "guild-1",
      collection: "game",
      channelId: "chan-1",
      historyLen: 1,
      options: { skipPinnedRefresh: true },
    });

    await drainLockedVisualActions();
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].content).toBe("Alice rolled 4d6");
    expect(sentMessages[0].embeds[0].title).toBe("4d6");
    expect(sentMessages[0].embeds[0].description).toContain("Total rolled: **16**");
    expect(sentMessages[0].embeds[0].description).toContain(
      DiceRolls.D6_SIDE_EMOJIS[3].repeat(4)
    );
    expect(sentMessages[0].embeds[0].footer).toEqual({
      text: "Individual rolled dice: 4,4,4,4",
    });

    for (const badExpr of ["1d6/00", "1d6/d6b0"]) {
      const badRes = await runVisualRollAction({
        expression: badExpr,
        user: { id: "player-1", username: "alice", global_name: "Alice" },
        guildId: "guild-1",
        channelId: "chan-1",
        getGameData: async () => gameData,
      });
      expect(badRes.status).toBe(400);
      expect(badRes.body.error).toBe("invalid_roll_expression");
    }
  });

  test("runVisualRollAction rolls server-side, persists history, posts to Discord channel, and honors idempotency", async () => {
    const sentMessages = [];
    const savedCalls = [];
    const discordClient = {
      setGameDataV2: async (guildId, collection, channelId, data, options) => {
        savedCalls.push({
          guildId,
          collection,
          channelId,
          historyLen: data.history?.length ?? 0,
          options,
        });
      },
      channels: {
        cache: new Map([
          [
            "chan-1",
            {
              send: async (payload) => {
                sentMessages.push(payload);
              },
            },
          ],
        ]),
      },
    };
    const gameData = makeGameData("player-1");
    const idempotency = createActionIdempotencyCache();

    const first = await runVisualRollAction({
      sides: 6,
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      discordClient,
      requestId: "req_roll_idem_1",
      idempotency,
      rng: () => 0.5, // 1d6 -> 4
    });

    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);
    expect(first.body.channelPosted).toBeUndefined();
    expect(first.body.roll.sides).toBe(6);
    expect(first.body.roll.expression).toBe("1d6");
    expect(first.body.roll.result).toBe(4);
    expect(first.body.roll.rollerName).toBe("Alice");
    expect(gameData.history).toHaveLength(1);
    expect(gameData.history[0].summary).toBe("Alice rolled 1d6: 4");
    expect(gameData.history[0].action).toEqual({
      category: "game",
      type: DiceRolls.ROLL_ACTION_TYPE,
    });
    expect(savedCalls).toHaveLength(1);
    expect(savedCalls[0]).toEqual({
      guildId: "guild-1",
      collection: "game",
      channelId: "chan-1",
      historyLen: 1,
      options: { skipPinnedRefresh: true },
    });

    await drainLockedVisualActions();
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].content).toBe("Alice rolled 1d6");
    expect(sentMessages[0].embeds[0].title).toBe("1d6");
    expect(sentMessages[0].embeds[0].description).toContain("Total rolled: **4**");
    expect(sentMessages[0].embeds[0].description).toContain(
      DiceRolls.D6_SIDE_EMOJIS[3]
    );

    // Retry with same requestId should reuse the exact result without reposting or duplicating history.
    const replay = await runVisualRollAction({
      sides: 6,
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      discordClient,
      requestId: "req_roll_idem_1",
      idempotency,
      rng: () => 0.0,
    });
    expect(replay.body.roll.result).toBe(4);
    expect(gameData.history).toHaveLength(1);
    expect(savedCalls).toHaveLength(1);
    await drainLockedVisualActions();
    expect(sentMessages).toHaveLength(1);
  });

  test("runVisualRollAction returns 500 and skips Discord post when persisting history fails", async () => {
    const sentMessages = [];
    const logged = [];
    const discordClient = {
      setGameDataV2: async () => {
        throw new Error("disk full");
      },
      channels: {
        cache: new Map([
          [
            "chan-1",
            {
              send: async (payload) => {
                sentMessages.push(payload);
              },
            },
          ],
        ]),
      },
    };
    const res = await runVisualRollAction({
      sides: 20,
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => makeGameData("player-1"),
      discordClient,
      logger: { log: (msg, level) => logged.push({ msg, level }) },
      rng: () => 0.5,
    });
    expect(res.status).toBe(500);
    expect(res.body.error).toBe("action_failed");
    await drainLockedVisualActions();
    expect(sentMessages).toHaveLength(0);
    expect(logged.some((entry) => entry.level === "error")).toBe(true);
  });

  test("runVisualRollAction rejects non-players and missing games", async () => {
    const notPlayer = await runVisualRollAction({
      sides: 20,
      user: { id: "outsider", username: "outsider" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => makeGameData("player-1"),
    });
    expect(notPlayer.status).toBe(403);
    expect(notPlayer.body.error).toBe("not_a_player");

    const noGame = await runVisualRollAction({
      sides: 20,
      user: { id: "player-1", username: "alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => null,
    });
    expect(noGame.status).toBe(404);
    expect(noGame.body.error).toBe("no_game");
  });

  test("mock HTTP /api/game/action supports action=roll", async () => {
    const app = createEmbeddedApp({ mock: true });
    const server = app.listen(0, "127.0.0.1");
    try {
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          action: "roll",
          sides: 12,
          channelId: DEFAULT_MOCK_CHANNEL_ID,
          guildId: DEFAULT_MOCK_GUILD_ID,
          requestId: "req_mock_roll_12",
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.channelPosted).toBe(true);
      expect(body.roll.sides).toBe(12);
      expect(body.roll.result).toBeGreaterThanOrEqual(1);
      expect(body.roll.result).toBeLessThanOrEqual(12);

      const badRes = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          action: "roll",
          sides: 7,
          channelId: DEFAULT_MOCK_CHANNEL_ID,
          guildId: DEFAULT_MOCK_GUILD_ID,
        }),
      });
      expect(badRes.status).toBe(400);
      const badBody = await badRes.json();
      expect(badBody.error).toBe("invalid_die");

      const exprRes = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          action: "roll",
          expression: "4d6",
          channelId: DEFAULT_MOCK_CHANNEL_ID,
          guildId: DEFAULT_MOCK_GUILD_ID,
          requestId: "req_mock_roll_4d6",
        }),
      });
      expect(exprRes.status).toBe(200);
      const exprBody = await exprRes.json();
      expect(exprBody.ok).toBe(true);
      expect(exprBody.roll.expression).toBe("4d6");
      expect(exprBody.roll.sides).toBeNull();
      expect(exprBody.roll.rolled).toHaveLength(4);
      expect(exprBody.roll.dice).toHaveLength(4);
      expect(exprBody.roll.dice.every((d) => d.sides === 6)).toBe(true);
      expect(exprBody.roll.dice.map((d) => d.landedFaceIndex + 1)).toEqual(
        exprBody.roll.rolled
      );
      expect(exprBody.roll.result).toBe(
        exprBody.roll.rolled.reduce((a, b) => a + b, 0)
      );

      for (const badExpr of ["invalid", "1d6/00", "1d6/d6b0"]) {
        const badExprRes = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
          },
          body: JSON.stringify({
            action: "roll",
            expression: badExpr,
            channelId: DEFAULT_MOCK_CHANNEL_ID,
            guildId: DEFAULT_MOCK_GUILD_ID,
          }),
        });
        expect(badExprRes.status).toBe(400);
        const badExprBody = await badExprRes.json();
        expect(badExprBody.error).toBe("invalid_roll_expression");
      }
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });
});

describe("3D dice physics & face mapping", () => {
  test("all standard polyhedra have valid geometry and settle inside tray bounds", () => {
    for (const sides of STANDARD_DIE_SIDES) {
      const spec = getPolyhedronSpec(sides);
      expect(spec.faces).toHaveLength(sides);
      expect(spec.faceNormals).toHaveLength(sides);

      for (const seedOffset of [0, 101, 202]) {
        const sim = preSimulateDieRoll(sides, {
          rng: makeSeededRng(1000 + sides * 37 + seedOffset),
          trayHalfWidth: 5.4,
          trayHalfDepth: 3.1,
        });
        expect(sim.settled).toBe(true);
        expect(sim.frames.length).toBeGreaterThan(20);
        expect(sim.landedFaceIndex).toBeGreaterThanOrEqual(0);
        expect(sim.landedFaceIndex).toBeLessThan(sides);

        const last = sim.frames[sim.frames.length - 1];
        expect(Math.abs(last.position[0])).toBeLessThanOrEqual(5.6);
        expect(Math.abs(last.position[2])).toBeLessThanOrEqual(3.3);
        expect(last.position[1]).toBeGreaterThanOrEqual(-0.2);
      }
    }
  });

  test("buildMappedFaceLabels pins server result to landedFaceIndex as a bijection", () => {
    const d20Faces = Array.from({ length: 20 }, (_, i) => String(i + 1));
    const mapped = buildMappedFaceLabels(d20Faces, 16, 3);
    expect(mapped[3]).toBe("17");
    expect([...mapped].sort()).toEqual([...d20Faces].sort());

    const customFaces = ["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"];
    const customMapped = buildMappedFaceLabels(customFaces, 2, 5);
    expect(customMapped[5]).toBe("💀");
    expect([...customMapped].sort()).toEqual([...customFaces].sort());
  });

  test("shouldUnderlineFaceLabel underlines 6 and 9 on d6 through d20", () => {
    for (const sides of [6, 8, 10, 12, 20]) {
      expect(shouldUnderlineFaceLabel(sides, "6")).toBe(true);
      expect(shouldUnderlineFaceLabel(sides, " 6 ")).toBe(true);
      expect(shouldUnderlineFaceLabel(sides, "9")).toBe(true);
      for (const other of ["1", "2", "5", "16", "19", "⚔️", ""]) {
        expect(shouldUnderlineFaceLabel(sides, other)).toBe(false);
      }
    }
    expect(shouldUnderlineFaceLabel(4, "6")).toBe(false);
    expect(shouldUnderlineFaceLabel(4, "4")).toBe(false);
  });

  test("preSimulateDiceRoll settles multi-die rolls (5d6, 8d6, mixed, max cap) on desktop and narrow trays", () => {
    const empty = preSimulateDiceRoll([]);
    expect(empty.dice).toEqual([]);
    expect(empty.scale).toBe(1);
    expect(empty.settled).toBe(true);
    expect(empty.durationSeconds).toBe(0);

    const trays = [
      { trayHalfWidth: 5.4, trayHalfDepth: 3.0 },
      { trayHalfWidth: 3.2, trayHalfDepth: 3.0 },
    ];
    const cases = [
      [6, 6, 6, 6, 6],
      Array.from({ length: 8 }, () => 6),
      [6, 6, 4, 20],
      Array.from({ length: MAX_ANIMATED_DICE }, () => 6),
      Array.from({ length: MAX_ANIMATED_DICE }, () => 20),
    ];
    for (const tray of trays) {
      for (let c = 0; c < cases.length; c += 1) {
        const sidesList = cases[c];
        for (const seedOffset of [0, 31, 79]) {
          const sim = preSimulateDiceRoll(sidesList, {
            rng: makeSeededRng(5000 + c * 97 + seedOffset),
            trayHalfWidth: tray.trayHalfWidth,
            trayHalfDepth: tray.trayHalfDepth,
          });
          expect(sim.settled).toBe(true);
          expect(sim.scale).toBeGreaterThan(0);
          expect(sim.scale).toBeLessThanOrEqual(1);
          expect(sim.dice).toHaveLength(sidesList.length);
          expect(sim.durationSeconds).toBeGreaterThan(0);
          expect(sim.durationSeconds).toBeLessThan(5);
          for (let i = 0; i < sidesList.length; i += 1) {
            const dieSim = sim.dice[i];
            expect(dieSim.sides).toBe(sidesList[i]);
            expect(dieSim.settled).toBe(true);
            expect(dieSim.frames.length).toBeGreaterThan(20);
            expect(dieSim.landedFaceIndex).toBeGreaterThanOrEqual(0);
            expect(dieSim.landedFaceIndex).toBeLessThan(sidesList[i]);
            const last = dieSim.frames[dieSim.frames.length - 1];
            expect(Math.abs(last.position[0])).toBeLessThanOrEqual(
              tray.trayHalfWidth + 0.3
            );
            expect(Math.abs(last.position[2])).toBeLessThanOrEqual(
              tray.trayHalfDepth + 0.3
            );
            expect(last.position[1]).toBeGreaterThanOrEqual(-0.2);
          }
        }
      }
    }
  });
});

describe("embedded-client visual roll helpers", () => {
  test("dieSidesFromDataset and visualRollActionBody", () => {
    expect(dieSidesFromDataset("20")).toBe(20);
    expect(dieSidesFromDataset("6")).toBe(6);
    expect(dieSidesFromDataset("7")).toBeNull();
    expect(dieSidesFromDataset(undefined)).toBeNull();

    expect(
      visualRollActionBody({
        sides: 8,
        channelId: "c1",
        guildId: "g1",
        requestId: "req_12345678",
        fixture: "populated",
      })
    ).toEqual({
      action: "roll",
      sides: 8,
      channelId: "c1",
      guildId: "g1",
      requestId: "req_12345678",
      fixture: "populated",
    });

    expect(
      visualRollActionBody({
        expression: " 4d6 ",
        channelId: "c1",
        guildId: "g1",
        requestId: "req_expr_1234",
      })
    ).toEqual({
      action: "roll",
      expression: "4d6",
      channelId: "c1",
      guildId: "g1",
      requestId: "req_expr_1234",
    });
  });

  test("invalidDiceControlForError marks only matching validation errors for the originating control", () => {
    expect(invalidDiceControlForError("expression", "invalid_roll_expression")).toBe(
      "dice-expression-input"
    );
    expect(invalidDiceControlForError("custom_die", "invalid_custom_die")).toBe(
      "dice-custom-select"
    );
    expect(invalidDiceControlForError("die_button", "invalid_dice_multiplier")).toBe(
      "dice-multiplier-input"
    );
    // Multiplier die-button rolls send `{ expression: "2d6" }` — never blame the expression textbox.
    expect(invalidDiceControlForError("die_button", "invalid_roll_expression")).toBeNull();
    // Non-validation HTTP errors must not mark inputs invalid.
    for (const err of ["unauthorized", "not_a_player", "no_game", "try_again", "action_failed", null]) {
      expect(invalidDiceControlForError("expression", err)).toBeNull();
      expect(invalidDiceControlForError("custom_die", err)).toBeNull();
      expect(invalidDiceControlForError("die_button", err)).toBeNull();
    }
  });

  test("parseDiceMultiplier, sanitizeDiceMultiplierInput, and dieButtonRollRequest enforce 1..20 whole numbers", () => {
    expect(DICE_MULTIPLIER_MIN).toBe(1);
    expect(DICE_MULTIPLIER_MAX).toBe(20);
    expect(DEFAULT_DICE_MULTIPLIER).toBe(1);

    for (let n = 1; n <= 20; n += 1) {
      expect(parseDiceMultiplier(n)).toBe(n);
      expect(parseDiceMultiplier(String(n))).toBe(n);
      expect(parseDiceMultiplier(` ${n} `)).toBe(n);
    }
    expect(parseDiceMultiplier("05")).toBe(5);

    for (const bad of [
      0,
      -1,
      21,
      100,
      1.5,
      "0",
      "-1",
      "21",
      "1.5",
      "1.0",
      "1e1",
      "+2",
      "2a",
      "",
      "   ",
      null,
      undefined,
      NaN,
      Infinity,
    ]) {
      expect(parseDiceMultiplier(bad)).toBeNull();
    }

    expect(sanitizeDiceMultiplierInput("")).toBe("");
    expect(sanitizeDiceMultiplierInput("0")).toBe("");
    expect(sanitizeDiceMultiplierInput("00")).toBe("");
    expect(sanitizeDiceMultiplierInput("1")).toBe("1");
    expect(sanitizeDiceMultiplierInput("05")).toBe("5");
    expect(sanitizeDiceMultiplierInput("20")).toBe("20");
    expect(sanitizeDiceMultiplierInput("21")).toBe("20");
    expect(sanitizeDiceMultiplierInput("99")).toBe("20");
    expect(sanitizeDiceMultiplierInput("100")).toBe("20");
    expect(sanitizeDiceMultiplierInput("9".repeat(400))).toBe("20");
    expect(sanitizeDiceMultiplierInput("3a")).toBe("3");
    expect(sanitizeDiceMultiplierInput("-4")).toBe("4");
    expect(sanitizeDiceMultiplierInput("abc")).toBe("");

    expect(dieButtonRollRequest(6, 1)).toEqual({ sides: 6 });
    expect(dieButtonRollRequest(20, 1)).toEqual({ sides: 20 });
    expect(dieButtonRollRequest(6, 4)).toEqual({ expression: "4d6" });
    expect(dieButtonRollRequest(20, 20)).toEqual({ expression: "20d20" });
    expect(dieButtonRollRequest(8, 0)).toEqual({ sides: 8 });
    expect(dieButtonRollRequest(8, 25)).toEqual({ sides: 8 });
  });

  test("formatVisualRollSummary formats single, multi-die, modified, and long rolls", () => {
    expect(
      formatVisualRollSummary({
        sides: 6,
        expression: "1d6",
        result: 4,
        rolled: [4],
      })
    ).toBe("d6 → 4");

    expect(
      formatVisualRollSummary({
        sides: null,
        expression: "4d6",
        result: 16,
        rolled: [5, 4, 5, 2],
      })
    ).toBe("4d6 → 16 (5, 4, 5, 2)");

    expect(
      formatVisualRollSummary({
        sides: null,
        expression: "d20+5",
        result: 17,
        rolled: [12],
      })
    ).toBe("d20+5 → 17 (12)");

    expect(
      formatVisualRollSummary({
        sides: null,
        expression: "1d100",
        result: 42,
        rolled: [42],
      })
    ).toBe("1d100 → 42");

    expect(
      formatVisualRollSummary({
        sides: null,
        expression: "10d6",
        result: 35,
        rolled: [1, 2, 3, 4, 5, 6, 1, 2, 5, 6],
      })
    ).toBe("10d6 → 35 (1, 2, 3, 4, 5, 6, 1, 2, …)");
  });

  test("readVisualRollResponse parses valid roll, custom expression roll, http_error, and invalid_body", async () => {
    const ok = await readVisualRollResponse({
      ok: true,
      text: async () =>
        JSON.stringify({
          ok: true,
          channelPosted: true,
          roll: {
            sides: 6,
            expression: "1d6",
            result: 5,
            rolled: [5],
            faces: ["1", "2", "3", "4", "5", "6"],
            landedFaceIndex: 4,
          },
        }),
    });
    expect(ok.kind).toBe("roll");
    if (ok.kind === "roll") {
      expect(ok.roll.result).toBe(5);
      expect(ok.channelPosted).toBe(true);
    }

    const httpErr = await readVisualRollResponse({
      ok: false,
      text: async () => JSON.stringify({ error: "invalid_die" }),
    });
    expect(httpErr.kind).toBe("http_error");

    const badBody = await readVisualRollResponse({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });
    expect(badBody.kind).toBe("invalid_body");

    const customOk = await readVisualRollResponse({
      ok: true,
      text: async () =>
        JSON.stringify({
          ok: true,
          channelPosted: true,
          roll: {
            sides: null,
            expression: "4d6",
            result: 16,
            rolled: [5, 4, 5, 2],
            dice: [
              { sides: 6, landedFaceIndex: 4 },
              { sides: 6, landedFaceIndex: 3 },
              { sides: 6, landedFaceIndex: 4 },
              { sides: 6, landedFaceIndex: 1 },
            ],
          },
        }),
    });
    expect(customOk.kind).toBe("roll");
    if (customOk.kind === "roll") {
      expect(customOk.roll.expression).toBe("4d6");
      expect(customOk.roll.result).toBe(16);
      expect(customOk.roll.rolled).toEqual([5, 4, 5, 2]);
      expect(visualRollDiceRequests(customOk.roll)).toEqual([
        { sides: 6, faces: ["1", "2", "3", "4", "5", "6"], targetFaceIndex: 4 },
        { sides: 6, faces: ["1", "2", "3", "4", "5", "6"], targetFaceIndex: 3 },
        { sides: 6, faces: ["1", "2", "3", "4", "5", "6"], targetFaceIndex: 4 },
        { sides: 6, faces: ["1", "2", "3", "4", "5", "6"], targetFaceIndex: 1 },
      ]);
    }

    const badDice = await readVisualRollResponse({
      ok: true,
      text: async () =>
        JSON.stringify({
          ok: true,
          roll: {
            sides: null,
            expression: "2d6",
            result: 7,
            rolled: [3, 4],
            dice: [{ sides: 6, landedFaceIndex: 99 }],
          },
        }),
    });
    expect(badDice.kind).toBe("invalid_body");
  });

  test("visualRollDiceRequests falls back to legacy single-die fields and handles non-standard rolls", () => {
    expect(
      visualRollDiceRequests({
        sides: 8,
        expression: "1d8",
        result: 5,
        rolled: [5],
        faces: ["1", "2", "3", "4", "5", "6", "7", "8"],
        landedFaceIndex: 4,
      })
    ).toEqual([
      {
        sides: 8,
        faces: ["1", "2", "3", "4", "5", "6", "7", "8"],
        targetFaceIndex: 4,
      },
    ]);

    expect(
      visualRollDiceRequests({
        sides: null,
        expression: "d%",
        result: 51,
        rolled: [51],
        dice: [],
      })
    ).toEqual([]);
  });
});

describe("custom dice dropdown & rolling (FUR-321)", () => {
  test("collectCustomDiceOptions and findCustomDie match /rollcust behavior", () => {
    const guildData = {
      customDice: [
        { name: "Weather", sides: ["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"] },
        { name: "Shared", sides: ["server-1", "server-2"] },
      ],
    };
    const gameData = {
      ...makeGameData("player-1"),
      customDice: [
        { name: "Combat", sides: ["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"] },
        { name: "shared", sides: ["game-1", "game-2"] },
      ],
    };

    const options = DiceRolls.collectCustomDiceOptions(gameData, guildData);
    expect(options.map((d) => d.name)).toEqual(["Weather", "shared", "Combat"]);
    expect(options[0].source).toBe("Server Die");
    expect(options[1].source).toBe("Game Die");
    expect(options[1].sides).toEqual(["game-1", "game-2"]);
    expect(options[2].source).toBe("Game Die");

    const foundGame = DiceRolls.findCustomDie("SHARED", gameData, guildData);
    expect(foundGame).toEqual({
      name: "shared",
      sides: ["game-1", "game-2"],
      source: "Game Die",
    });

    const foundServer = DiceRolls.findCustomDie("weather", gameData, guildData);
    expect(foundServer).toEqual({
      name: "Weather",
      sides: ["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"],
      source: "Server Die",
    });

    const deletedOptions = DiceRolls.collectCustomDiceOptions(
      { ...gameData, isdeleted: true },
      guildData
    );
    expect(deletedOptions.map((d) => d.name)).toEqual(["Weather", "Shared"]);
  });

  test("rollCustomDie supports 3D polyhedral and non-standard side counts plus numeric totals", () => {
    const sixSided = DiceRolls.rollCustomDie(
      { name: "Combat", sides: ["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"], source: "Game Die" },
      { rng: () => 0.5 }
    );
    expect(sixSided.rollType).toBe("custom");
    expect(sixSided.customDieName).toBe("Combat");
    expect(sixSided.sides).toBe(6);
    expect(sixSided.faces).toEqual(["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"]);
    expect(sixSided.landedFaceIndex).toBe(3);
    expect(sixSided.results).toEqual(["✨"]);
    expect(sixSided.result).toBe("✨");
    expect(sixSided.total).toBeNull();

    const threeSided = DiceRolls.rollCustomDie(
      { name: "Fate", sides: ["+", "0", "-"], source: "Game Die" },
      { rng: () => 0.1 }
    );
    expect(threeSided.sides).toBeNull();
    expect(threeSided.faces).toBeUndefined();
    expect(threeSided.results).toEqual(["+"]);
    expect(threeSided.result).toBe("+");
    expect(threeSided.total).toBeNull();

    const numericDie = DiceRolls.rollCustomDie(
      { name: "Doubles", sides: ["2", "4", "6"], source: "Server Die" },
      { rng: () => 0.5 }
    );
    expect(numericDie.sides).toBeNull();
    expect(numericDie.results).toEqual(["4"]);
    expect(numericDie.result).toBe(4);
    expect(numericDie.total).toBe(4);

    const embed = DiceRolls.buildCustomRollEmbed({
      dieName: numericDie.customDieName,
      source: numericDie.source,
      count: 1,
      results: numericDie.results,
      total: numericDie.total,
      dieSides: numericDie.dieSides,
      rollerName: "Alice",
    });
    expect(embed.title).toBe("1x Doubles (Server Die)");
    expect(embed.description).toBe("Total rolled: **4**\n\n4");
    expect(embed.footer).toEqual({ text: "Sides: [2, 4, 6]" });
    expect(embed.author).toEqual({ name: "Alice" });
  });

  test("snapshotGameForUser and snapshotVersion include server and game custom dice", async () => {
    const gameData = {
      ...makeGameData("player-1"),
      customDice: [{ name: "Combat", sides: ["⚔️", "🛡️"] }],
    };
    const guildData1 = {
      customDice: [{ name: "Weather", sides: ["☀️", "🌧️"] }],
    };
    const guildData2 = {
      customDice: [
        { name: "Weather", sides: ["☀️", "🌧️"] },
        { name: "Loot", sides: ["Gold", "Gem"] },
      ],
    };

    const snap = await snapshotGameForUser({
      guildId: "g1",
      channelId: "c1",
      userId: "player-1",
      getGameData: async () => gameData,
      getGuildData: async () => guildData1,
    });
    expect(snap.status).toBe(200);
    expect(snap.body.customDice).toEqual([
      { name: "Weather", sides: ["☀️", "🌧️"], source: "Server Die" },
      { name: "Combat", sides: ["⚔️", "🛡️"], source: "Game Die" },
    ]);

    const v1 = snapshotVersion(gameData, {
      channelId: "c1",
      guildId: "g1",
      userId: "player-1",
      guildData: guildData1,
    });
    const v2 = snapshotVersion(gameData, {
      channelId: "c1",
      guildId: "g1",
      userId: "player-1",
      guildData: guildData2,
    });
    expect(v1).not.toBe(v2);
  });

  test("parseVisualActionBody and runVisualRollAction roll game and server custom dice", async () => {
    expect(
      parseVisualActionBody({
        action: "roll",
        customDie: "  Weather  ",
        requestId: "req_custom_1",
      })
    ).toEqual({
      action: "roll",
      customDie: "Weather",
      requestId: "req_custom_1",
    });

    const blank = parseVisualActionBody({ action: "roll", customDie: "   " });
    expect(blank.error).toBe("invalid_custom_die");
    expect(blank.status).toBe(400);

    const sentMessages = [];
    const savedCalls = [];
    const discordClient = {
      setGameDataV2: async (guildId, collection, channelId, data) => {
        savedCalls.push({ guildId, collection, channelId, historyLen: data.history.length });
      },
      getGuildData: async () => ({
        customDice: [{ name: "Weather", sides: ["☀️", "🌧️", "⛈️", "❄️", "💨", "🌫️"] }],
      }),
      channels: {
        cache: new Map([
          [
            "chan-1",
            {
              send: async (payload) => {
                sentMessages.push(payload);
              },
            },
          ],
        ]),
      },
    };
    const gameData = {
      ...makeGameData("player-1"),
      customDice: [{ name: "Fate", sides: ["+", "0", "-"] }],
    };
    const idempotency = createActionIdempotencyCache();

    const serverRes = await runVisualRollAction({
      customDie: "weather",
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      discordClient,
      requestId: "req_custom_weather",
      idempotency,
      rng: () => 0.0,
    });
    expect(serverRes.status).toBe(200);
    expect(serverRes.body.roll.rollType).toBe("custom");
    expect(serverRes.body.roll.customDieName).toBe("Weather");
    expect(serverRes.body.roll.source).toBe("Server Die");
    expect(serverRes.body.roll.sides).toBe(6);
    expect(serverRes.body.roll.results).toEqual(["☀️"]);
    expect(gameData.history).toHaveLength(1);
    expect(gameData.history[0].summary).toBe("Alice rolled 1 Weather: ☀️");
    expect(savedCalls).toHaveLength(1);

    await drainLockedVisualActions();
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0].content).toBe("Alice rolled 1x Weather");
    expect(sentMessages[0].embeds[0].title).toBe("1x Weather (Server Die)");
    expect(sentMessages[0].embeds[0].description).toBe("☀️");
    expect(sentMessages[0].embeds[0].footer).toEqual({
      text: "Sides: [☀️, 🌧️, ⛈️, ❄️, 💨, 🌫️]",
    });

    const missingRes = await runVisualRollAction({
      customDie: "DoesNotExist",
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      discordClient,
    });
    expect(missingRes.status).toBe(404);
    expect(missingRes.body.error).toBe("unknown_custom_die");
  });

  test("mock HTTP endpoints expose customDice in snapshot and roll custom dice", async () => {
    const app = createEmbeddedApp({ mock: true });
    const server = app.listen(0, "127.0.0.1");
    try {
      const { port } = server.address();
      const snapRes = await fetch(
        `http://127.0.0.1:${port}/api/game/snapshot?channelId=${DEFAULT_MOCK_CHANNEL_ID}&guildId=${DEFAULT_MOCK_GUILD_ID}`,
        { headers: { Authorization: `Bearer ${MOCK_ACCESS_TOKEN}` } }
      );
      expect(snapRes.status).toBe(200);
      const snapBody = await snapRes.json();
      expect(snapBody.customDice.map((d) => d.name)).toEqual([
        "Weather",
        "Combat",
        "Fate",
      ]);

      const rollRes = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          action: "roll",
          customDie: "Combat",
          channelId: DEFAULT_MOCK_CHANNEL_ID,
          guildId: DEFAULT_MOCK_GUILD_ID,
          requestId: "req_mock_custom_1",
        }),
      });
      expect(rollRes.status).toBe(200);
      const rollBody = await rollRes.json();
      expect(rollBody.ok).toBe(true);
      expect(rollBody.roll.rollType).toBe("custom");
      expect(rollBody.roll.customDieName).toBe("Combat");
      expect(rollBody.roll.sides).toBe(6);
      expect(rollBody.roll.faces).toHaveLength(6);

      const unknownRes = await fetch(`http://127.0.0.1:${port}/api/game/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${MOCK_ACCESS_TOKEN}`,
        },
        body: JSON.stringify({
          action: "roll",
          customDie: "NoSuchDie",
          channelId: DEFAULT_MOCK_CHANNEL_ID,
          guildId: DEFAULT_MOCK_GUILD_ID,
        }),
      });
      expect(unknownRes.status).toBe(404);
      const unknownBody = await unknownRes.json();
      expect(unknownBody.error).toBe("unknown_custom_die");
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });

  test("client helpers parse customDice, build request body, format summary, and read roll response", async () => {
    expect(
      parseCustomDiceOptions([
        { name: "Weather", sides: ["☀️", "🌧️"], source: "Server Die" },
        { name: "", sides: ["x"] },
        { name: "Empty", sides: [] },
        null,
      ])
    ).toEqual([{ name: "Weather", sides: ["☀️", "🌧️"], source: "Server Die" }]);

    expect(
      visualRollActionBody({
        customDie: " Weather ",
        channelId: "c1",
        guildId: "g1",
        requestId: "req_cust_1",
      })
    ).toEqual({
      action: "roll",
      customDie: "Weather",
      channelId: "c1",
      guildId: "g1",
      requestId: "req_cust_1",
    });

    expect(
      formatVisualRollSummary({
        rollType: "custom",
        customDieName: "Combat",
        expression: "Combat",
        result: "⚔️",
        rolled: ["⚔️"],
        results: ["⚔️"],
        sides: 6,
      })
    ).toBe("Combat → ⚔️");

    const parsed = await readVisualRollResponse({
      ok: true,
      text: async () =>
        JSON.stringify({
          ok: true,
          channelPosted: true,
          roll: {
            rollType: "custom",
            customDieName: "Combat",
            source: "Game Die",
            expression: "Combat",
            result: "⚔️",
            rolled: ["⚔️"],
            results: ["⚔️"],
            sides: 6,
            faces: ["⚔️", "🛡️", "💀", "✨", "🏹", "🔥"],
            landedFaceIndex: 0,
          },
        }),
    });
    expect(parsed.kind).toBe("roll");
    if (parsed.kind === "roll") {
      expect(parsed.roll.customDieName).toBe("Combat");
      expect(parsed.roll.result).toBe("⚔️");
    }
  });

  test("custom dice name cap, numeric parsing, and Discord embed length bounds", () => {
    const overlongName = "X".repeat(DiceRolls.MAX_CUSTOM_DIE_NAME_LENGTH + 1);
    const options = DiceRolls.collectCustomDiceOptions(
      {
        ...makeGameData("player-1"),
        customDice: [
          { name: overlongName, sides: ["a", "b"] },
          { name: "Valid", sides: ["a", "b"] },
        ],
      },
      { customDice: [] }
    );
    expect(options.map((d) => d.name)).toEqual(["Valid"]);
    expect(DiceRolls.parseCustomDieName(overlongName)).toBeNull();

    // Hex/non-decimal faces must not be treated as numeric totals; "0" is numeric.
    const hexRoll = DiceRolls.rollCustomDie(
      { name: "Hex", sides: ["0x10", "0x20"], source: "Game Die" },
      { rng: () => 0.0 }
    );
    expect(hexRoll.total).toBeNull();
    expect(hexRoll.result).toBe("0x10");

    const zeroRoll = DiceRolls.rollCustomDie(
      { name: "Zero", sides: ["0", "1"], source: "Game Die" },
      { rng: () => 0.0 }
    );
    expect(zeroRoll.total).toBe(0);
    expect(zeroRoll.result).toBe(0);

    // Embed title and footer stay within Discord API limits.
    const manySides = Array.from({ length: 400 }, (_, i) => `SideLabel_${i}`);
    const bounded = DiceRolls.buildCustomRollEmbed({
      dieName: "A".repeat(300),
      source: "Server Die",
      count: 1,
      results: ["SideLabel_0"],
      total: null,
      dieSides: manySides,
      rollerName: "R".repeat(300),
    });
    expect(bounded.title.length).toBeLessThanOrEqual(256);
    expect(bounded.footer.text.length).toBeLessThanOrEqual(2048);
    expect(bounded.author.name.length).toBeLessThanOrEqual(256);
  });

  test("runVisualRollAction returns 500 when guildData load fails for a non-game custom die, but still rolls game dice", async () => {
    const gameData = {
      ...makeGameData("player-1"),
      customDice: [{ name: "Fate", sides: ["+", "0", "-"] }],
    };
    const logged = [];
    const failingGuildLoader = async () => {
      throw new Error("sqlite busy");
    };

    const serverErr = await runVisualRollAction({
      customDie: "Weather",
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      getGuildData: failingGuildLoader,
      logger: { log: (msg, level) => logged.push({ msg, level }) },
    });
    expect(serverErr.status).toBe(500);
    expect(serverErr.body.error).toBe("action_failed");
    expect(logged.some((entry) => entry.level === "error")).toBe(true);

    // Game die resolves directly from gameData without failing on guildData.
    const gameOk = await runVisualRollAction({
      customDie: "Fate",
      user: { id: "player-1", username: "alice", global_name: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => gameData,
      getGuildData: failingGuildLoader,
      rng: () => 0.0,
    });
    expect(gameOk.status).toBe(200);
    expect(gameOk.body.roll.customDieName).toBe("Fate");
    expect(gameOk.body.roll.results).toEqual(["+"]);
  });

  test("startEmbeddedAppServer forwards getGuildData to /api/game/snapshot", async () => {
    const gameData = makeGameData("user-1");
    const { app } = startEmbeddedAppServer({
      listen: false,
      env: {},
      getGameData: async () => gameData,
      getGuildData: async () => ({
        customDice: [{ name: "ServerWeather", sides: ["Sun", "Rain"] }],
      }),
      botToken: "",
    });
    // Verify startEmbeddedAppServer wired getGuildData by calling /api/game/snapshot with a stubbed fetchImpl?
    // Even simpler: verify app is created and handles /health; and verify snapshot via createEmbeddedApp with fetchImpl.
    const server = app.listen(0, "127.0.0.1");
    try {
      const { port } = server.address();
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }

    // Also verify startEmbeddedAppServer forwards getGuildData through a real snapshot request
    // by intercepting global fetch for Discord users/@me.
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes("discord.com/api/v10/users/@me")) {
        return new Response(JSON.stringify({ id: "user-1", username: "alice" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return origFetch(url, init);
    };
    const { app: wiredApp } = startEmbeddedAppServer({
      listen: false,
      env: {},
      getGameData: async () => gameData,
      getGuildData: async () => ({
        customDice: [{ name: "ServerWeather", sides: ["Sun", "Rain"] }],
      }),
    });
    const wiredServer = wiredApp.listen(0, "127.0.0.1");
    try {
      const { port } = wiredServer.address();
      const snapRes = await origFetch(
        `http://127.0.0.1:${port}/api/game/snapshot?guildId=guild-1&channelId=chan-1`,
        { headers: { Authorization: "Bearer test-token" } }
      );
      expect(snapRes.status).toBe(200);
      const snapBody = await snapRes.json();
      expect(snapBody.customDice).toEqual([
        { name: "ServerWeather", sides: ["Sun", "Rain"], source: "Server Die" },
      ]);
    } finally {
      globalThis.fetch = origFetch;
      wiredServer.closeAllConnections?.();
      wiredServer.close();
    }
  });

  test("index.html markup and syncCustomDiceSelect hide when empty, preserve selection, and reset when removed", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "index.html"),
      "utf8"
    );
    expect(html).toContain('id="dice-custom-die-form"');
    expect(html).toContain('id="dice-custom-select"');
    expect(html).toContain('id="dice-custom-submit"');

    const form = { hidden: true };
    const optionNodes = [];
    const select = {
      value: "",
      options: optionNodes,
      replaceChildren() {
        optionNodes.length = 0;
      },
      appendChild(node) {
        optionNodes.push(node);
        return node;
      },
    };
    const createOption = () => ({ value: "", textContent: "", title: "" });

    // Empty customDice keeps form hidden.
    let sig = syncCustomDiceSelect(form, select, [], "", createOption);
    expect(form.hidden).toBe(true);
    expect(optionNodes).toHaveLength(0);
    expect(sig).toBe("");

    // Populated customDice shows form and defaults to first option.
    const initialDice = [
      { name: "Weather", sides: ["☀️", "🌧️"], source: "Server Die" },
      { name: "Combat", sides: ["⚔️", "🛡️"], source: "Game Die" },
    ];
    sig = syncCustomDiceSelect(form, select, initialDice, sig, createOption);
    expect(form.hidden).toBe(false);
    expect(optionNodes.map((n) => n.value)).toEqual(["Weather", "Combat"]);
    expect(select.value).toBe("Weather");

    // User selects "Combat"; identical refresh does not disturb selection or rebuild options.
    select.value = "Combat";
    const firstNodeRef = optionNodes[0];
    sig = syncCustomDiceSelect(form, select, initialDice, sig, createOption);
    expect(select.value).toBe("Combat");
    expect(optionNodes[0]).toBe(firstNodeRef);

    // Adding a new die preserves "Combat" selection.
    sig = syncCustomDiceSelect(
      form,
      select,
      [...initialDice, { name: "Fate", sides: ["+", "0", "-"], source: "Game Die" }],
      sig,
      createOption
    );
    expect(optionNodes.map((n) => n.value)).toEqual(["Weather", "Combat", "Fate"]);
    expect(select.value).toBe("Combat");

    // Removing "Combat" falls back to the first remaining die.
    sig = syncCustomDiceSelect(
      form,
      select,
      [{ name: "Fate", sides: ["+", "0", "-"], source: "Game Die" }],
      sig,
      createOption
    );
    expect(optionNodes.map((n) => n.value)).toEqual(["Fate"]);
    expect(select.value).toBe("Fate");

    // Removing all dice hides the form again.
    sig = syncCustomDiceSelect(form, select, [], sig, createOption);
    expect(form.hidden).toBe(true);
    expect(optionNodes).toHaveLength(0);
    expect(select.value).toBe("");
  });
});
