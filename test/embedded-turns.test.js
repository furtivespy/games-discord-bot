const { describe, expect, test } = require("bun:test");
const Players = require("../slashcommands/players/players");
const { snapshotFromGameData } = require("../modules/embeddedGames");
const {
  drainLockedVisualActions,
  parseVisualActionBody,
  runVisualTurnAction,
} = require("../modules/embeddedActions");
const {
  MOCK_USER,
  createMockGameSession,
  populatedSeed,
} = require("../modules/embeddedAppMock");
const {
  visualNextTurnBody,
  visualSetTurnBody,
} = require("../embedded-client/src/visualActions.ts");
const {
  CLEAR_TURN_LABEL,
  NEXT_TURN_LABEL,
  SET_TURN_LABEL,
  TURN_BADGE_CLASS,
  TURN_NEXT_BUTTON_CLASS,
  TURN_ROW_BUTTON_CLASS,
  renderPlayerScoreBlock,
} = require("../embedded-client/src/scoreEdit.ts");
const {
  createActiveGame,
  createPlayer,
  createUser,
  withHarness,
} = require("./helpers/harness");

function createFakeDom() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.className = "";
      this.textContent = "";
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.disabled = false;
      this.type = "";
      this.value = "";
      this.maxLength = 0;
      this.autocomplete = "";
      this.listeners = new Map();
      this.attributes = new Map();
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.className = [...set].join(" ");
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this.className = [...set].join(" ");
        },
        contains: (name) =>
          this.className.split(/\s+/).filter(Boolean).includes(name),
      };
    }
    setAttribute(k, v) {
      this.attributes.set(k, v);
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    click() {
      for (const fn of this.listeners.get("click") || []) {
        fn({ preventDefault() {} });
      }
    }
    querySelectorAll(selector) {
      const cls = selector.startsWith(".") ? selector.slice(1) : null;
      const out = [];
      const walk = (node) => {
        for (const child of node.children || []) {
          if (cls && child.classList?.contains(cls)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  return {
    createElement: (tag) => new FakeElement(tag),
  };
}

describe("Turn tracker — embedded snapshots, actions, mock, UI, and player removal", () => {
  test("snapshotFromGameData exposes status.activePlayerId and player isActiveTurn flags", () => {
    const game = createActiveGame({
      activePlayerId: "user-2",
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
      ],
    });
    const snapshot = snapshotFromGameData(game, {
      channelId: "chan-1",
      guildId: "guild-1",
      userId: "user-1",
    });

    expect(snapshot.status.activePlayerId).toBe("user-2");
    expect(snapshot.otherPlayers.map((p) => [p.userId, p.isActiveTurn])).toEqual([
      ["user-1", false],
      ["user-2", true],
    ]);
    expect(snapshot.status.players.map((p) => [p.userId, p.isActiveTurn])).toEqual([
      ["user-1", false],
      ["user-2", true],
    ]);
  });

  test("parseVisualActionBody parses set_turn (assign and clear) and next_turn", () => {
    expect(
      parseVisualActionBody({
        action: "set_turn",
        targetUserId: "user-2",
        requestId: "req-turn-1",
      })
    ).toEqual({
      action: "set_turn",
      targetUserId: "user-2",
      requestId: "req-turn-1",
    });

    expect(
      parseVisualActionBody({
        action: "set_turn",
        targetUserId: null,
        requestId: "req-turn-2",
      })
    ).toEqual({
      action: "set_turn",
      targetUserId: null,
      requestId: "req-turn-2",
    });

    expect(
      parseVisualActionBody({
        action: "next_turn",
        requestId: "req-turn-3",
      })
    ).toEqual({
      action: "next_turn",
      requestId: "req-turn-3",
    });
  });

  test("runVisualTurnAction persists set_turn/next_turn, pings Discord channel, and rejects invalid target or non-player", async () => {
    let savedGame = createActiveGame({
      activePlayerId: "user-1",
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
      ],
    });
    const sentMessages = [];
    const channel = {
      id: "chan-1",
      guild: { members: { cache: new Map() } },
      send: async (payload) => {
        sentMessages.push(payload);
        return { id: `msg-${sentMessages.length}` };
      },
      messages: { fetch: async () => null },
    };
    const discordClient = {
      user: { id: "bot-1" },
      channels: { cache: new Map([["chan-1", channel]]) },
      guilds: { cache: new Map() },
      getGameDataV2: async () => structuredClone(savedGame),
      setGameDataV2: async (_g, _c, _ch, data) => {
        savedGame = structuredClone(data);
      },
    };

    // Non-player rejected
    const forbidden = await runVisualTurnAction({
      action: "next_turn",
      user: { id: "user-99", username: "Spectator" },
      guildId: "guild-1",
      channelId: "chan-1",
      discordClient,
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error).toBe("not_a_player");

    // Invalid target rejected
    const badTarget = await runVisualTurnAction({
      action: "set_turn",
      targetUserId: "user-99",
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      discordClient,
    });
    expect(badTarget.status).toBe(400);
    expect(badTarget.body.error).toBe("invalid_turn_target");

    // Advance turn -> user-2
    const nextRes = await runVisualTurnAction({
      action: "next_turn",
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      discordClient,
    });
    await drainLockedVisualActions();
    expect(nextRes.status).toBe(200);
    expect(nextRes.body.status.activePlayerId).toBe("user-2");
    expect(savedGame.activePlayerId).toBe("user-2");
    expect(sentMessages.some((m) => m.content === "<@user-2>, it's your turn!")).toBe(
      true
    );

    // Clear turn -> null
    const clearRes = await runVisualTurnAction({
      action: "set_turn",
      targetUserId: null,
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      discordClient,
    });
    await drainLockedVisualActions();
    expect(clearRes.status).toBe(200);
    expect(clearRes.body.status.activePlayerId).toBeNull();
    expect(savedGame.activePlayerId).toBeNull();
  });

  test("embeddedAppMock populatedSeed defaults to Player 1 and supports set_turn and next_turn", async () => {
    expect(populatedSeed().activePlayerId).toBe(MOCK_USER.id);
    const session = createMockGameSession();
    const initial = session.getSnapshot({ fixture: "populated" });
    expect(initial.body.status.activePlayerId).toBe(MOCK_USER.id);

    const next = await session.applyAction({
      fixture: "populated",
      action: "next_turn",
      requestId: "mock-next-1",
    });
    expect(next.status).toBe(200);
    expect(next.body.status.activePlayerId).toBe("other-player-2");

    const cleared = await session.applyAction({
      fixture: "populated",
      action: "set_turn",
      targetUserId: null,
      requestId: "mock-clear-1",
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body.status.activePlayerId).toBeNull();
  });

  test("visualActions turn body builders and scoreEdit turn controls work together", () => {
    expect(
      visualSetTurnBody({
        targetUserId: "u2",
        channelId: "c1",
        guildId: "g1",
      })
    ).toEqual({
      action: "set_turn",
      targetUserId: "u2",
      channelId: "c1",
      guildId: "g1",
    });

    expect(
      visualNextTurnBody({
        channelId: "c1",
        guildId: "g1",
      })
    ).toEqual({
      action: "next_turn",
      channelId: "c1",
      guildId: "g1",
    });

    const prevDocument = globalThis.document;
    globalThis.document = createFakeDom();
    try {
      const setCalls = [];
      let nextCalls = 0;
      const block = renderPlayerScoreBlock(
        [
          { userId: "u1", name: "Alice", order: 0, score: "10", isYou: true, isActiveTurn: true },
          { userId: "u2", name: "Bob", order: 1, score: "5", isYou: false, isActiveTurn: false },
        ],
        {
          onSave: () => {},
          onSetTurn: (target) => setCalls.push(target),
          onNextTurn: () => {
            nextCalls += 1;
          },
        }
      );

      const nextBtn = block.querySelector(`.${TURN_NEXT_BUTTON_CLASS}`);
      expect(nextBtn?.textContent).toBe(NEXT_TURN_LABEL);
      nextBtn.click();
      expect(nextCalls).toBe(1);

      const badges = block.querySelectorAll(`.${TURN_BADGE_CLASS}`);
      expect(badges).toHaveLength(1);

      const rowBtns = block.querySelectorAll(`.${TURN_ROW_BUTTON_CLASS}`);
      expect(rowBtns.map((b) => b.textContent)).toEqual([
        CLEAR_TURN_LABEL,
        SET_TURN_LABEL,
      ]);
      rowBtns[0].click();
      rowBtns[1].click();
      expect(setCalls).toEqual([null, "u2"]);
    } finally {
      globalThis.document = prevDocument;
    }
  });

  test("/players remove clears activePlayerId when removing the active player", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-2" }),
        options: { subcommand: "remove", users: { player: bob } },
      },
      async (harness) => {
        const command = new Players(harness.client);
        await command.execute(harness.interaction);
        const saved = await harness.getSavedGame();
        expect(saved.activePlayerId).toBeNull();
      }
    );
  });
});
