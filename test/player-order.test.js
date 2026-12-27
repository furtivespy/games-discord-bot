const { describe, expect, test } = require("bun:test");
const Players = require("../slashcommands/players/players");
const Turns = require("../modules/gameLogic/turns");
const {
  createActionIdempotencyCache,
  drainLockedVisualActions,
  parseVisualActionBody,
  runVisualTurnAction,
} = require("../modules/embeddedActions");
const {
  createMockGameSession,
  MOCK_USER,
} = require("../modules/embeddedAppMock");
const {
  visualSetOrderBody,
} = require("../embedded-client/src/visualActions.ts");
const {
  CANCEL_ORDER_LABEL,
  EDIT_ORDER_LABEL,
  ORDER_CANCEL_BUTTON_CLASS,
  ORDER_EDITING_CLASS,
  ORDER_EDIT_BUTTON_CLASS,
  ORDER_MOVE_DOWN_CLASS,
  ORDER_MOVE_UP_CLASS,
  SAVE_ORDER_LABEL,
  SCORE_EDIT_BUTTON_CLASS,
  TURN_NEXT_BUTTON_CLASS,
  clearOrderEditLock,
  collectPlayerOrder,
  renderPlayerScoreBlock,
} = require("../embedded-client/src/scoreEdit.ts");
const {
  isSnapshotPollBlocked,
} = require("../embedded-client/src/snapshotPoll.ts");
const {
  createActiveGame,
  createPlayer,
  createUser,
  withHarness,
} = require("./helpers/harness");

const actor = { id: "user-1", username: "alice", displayName: "Alice" };

async function runPlayers(harness) {
  const command = new Players(harness.client);
  await command.execute(harness.interaction);
}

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
      this.hidden = false;
      this.draggable = false;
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
    focus() {}
    select() {}
    remove() {}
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
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) {
        fn({ preventDefault() {}, ...event });
      }
    }
    click() {
      this.dispatch("click");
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
  const root = new FakeElement("body");
  const docListeners = new Map();
  return {
    root,
    createElement: (tag) => new FakeElement(tag),
    querySelector: (selector) => root.querySelector(selector),
    querySelectorAll: (selector) => root.querySelectorAll(selector),
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    },
    dispatch(type, event = {}) {
      for (const fn of [...(docListeners.get(type) || [])]) {
        fn({ preventDefault() {}, ...event });
      }
    },
  };
}

describe("Turns.setPlayerOrder shared logic", () => {
  test("sets full custom turn order, preserves activePlayerId, and records player modify history", () => {
    const game = createActiveGame({
      activePlayerId: "user-2",
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
        createPlayer({ userId: "user-3", name: "Charlie", order: 2 }),
      ],
    });

    const result = Turns.setPlayerOrder(
      game,
      ["user-3", "user-1", "user-2"],
      {
        actor,
        actorDisplayName: "Alice",
        playerNames: {
          "user-1": "Alice",
          "user-2": "Bob",
          "user-3": "Charlie",
        },
      }
    );

    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.newOrder).toEqual(["user-3", "user-1", "user-2"]);
    expect(game.activePlayerId).toBe("user-2");

    const byId = Object.fromEntries(
      game.players.map((p) => [p.userId, p.order])
    );
    expect(byId).toEqual({
      "user-3": 0,
      "user-1": 1,
      "user-2": 2,
    });

    const entry = game.history.at(-1);
    expect(entry.action).toEqual({ category: "player", type: "modify" });
    expect(entry.summary).toBe("Alice set turn order: Charlie, Alice, Bob");
    expect(entry.details.newOrder).toEqual(["user-3", "user-1", "user-2"]);
  });

  test("appends skipped seated players at the end in their existing relative order", () => {
    const game = createActiveGame({
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
        createPlayer({ userId: "user-3", name: "Charlie", order: 2 }),
        createPlayer({ userId: "user-4", name: "Dana", order: 3 }),
      ],
    });

    const result = Turns.setPlayerOrder(game, ["user-4", "user-2"], { actor });
    expect(result.ok).toBe(true);
    expect(result.newOrder).toEqual(["user-4", "user-2", "user-1", "user-3"]);

    const byId = Object.fromEntries(
      game.players.map((p) => [p.userId, p.order])
    );
    expect(byId).toEqual({
      "user-4": 0,
      "user-2": 1,
      "user-1": 2,
      "user-3": 3,
    });
  });

  test("rejects duplicate players without mutating order or history", () => {
    const game = createActiveGame({
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
      ],
    });

    const result = Turns.setPlayerOrder(game, ["user-2", "user-2"], { actor });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("duplicate_player");
    expect(result.duplicateUserId).toBe("user-2");
    expect(game.players.map((p) => p.order)).toEqual([0, 1]);
    expect(game.history).toEqual([]);
  });

  test("rejects non-seated users without mutating order or history", () => {
    const game = createActiveGame({
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
      ],
    });

    const result = Turns.setPlayerOrder(game, ["user-2", "user-99"], { actor });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("not_a_player");
    expect(result.invalidUserId).toBe("user-99");
    expect(game.players.map((p) => p.order)).toEqual([0, 1]);
    expect(game.history).toEqual([]);
  });

  test("rejects empty order or game with no players", () => {
    const emptyGame = createActiveGame({ players: [] });
    expect(Turns.setPlayerOrder(emptyGame, ["user-1"], { actor }).error).toBe(
      "no_players"
    );

    const active = createActiveGame();
    expect(Turns.setPlayerOrder(active, [], { actor }).error).toBe(
      "missing_order"
    );
    expect(Turns.setPlayerOrder(active, [""], { actor }).error).toBe(
      "invalid_order"
    );
  });
});

describe("/players order slash command", () => {
  test("sets partial custom order and moves skipped players to the end in relative order", async () => {
    const charlie = createUser({ id: "user-3", username: "Charlie" });
    const alice = createUser({ id: "user-1", username: "Alice" });

    await withHarness(
      {
        gameData: createActiveGame({
          players: [
            createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
            createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
            createPlayer({ userId: "user-3", name: "Charlie", order: 2 }),
            createPlayer({ userId: "user-4", name: "Dana", order: 3 }),
          ],
        }),
        options: {
          subcommand: "order",
          users: { first: charlie, second: alice },
        },
      },
      async (harness) => {
        await runPlayers(harness);
        const saved = await harness.getSavedGame();
        const byId = Object.fromEntries(
          saved.players.map((p) => [p.userId, p.order])
        );
        expect(byId).toEqual({
          "user-3": 0,
          "user-1": 1,
          "user-2": 2,
          "user-4": 3,
        });
        expect(harness.lastContent()).toContain("Turn order updated:");
        expect(harness.lastContent()).toContain("1. <@user-3>");
        expect(saved.history.at(-1).action).toEqual({
          category: "player",
          type: "modify",
        });
      }
    );
  });

  test("rejects duplicate players with a helpful error", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });

    await withHarness(
      {
        gameData: createActiveGame(),
        options: {
          subcommand: "order",
          users: { first: bob, second: bob },
        },
      },
      async (harness) => {
        await runPlayers(harness);
        expect(harness.lastContent()).toContain("Duplicate player");
        const saved = await harness.getSavedGame();
        expect(saved.players.map((p) => p.order)).toEqual([0, 1]);
      }
    );
  });

  test("rejects non-seated players with a helpful error", async () => {
    const outsider = createUser({ id: "user-99", username: "Eve" });

    await withHarness(
      {
        gameData: createActiveGame(),
        options: {
          subcommand: "order",
          users: { first: outsider },
        },
      },
      async (harness) => {
        await runPlayers(harness);
        expect(harness.lastContent()).toContain("not seated in this game");
      }
    );
  });

  test("refuses to mutate a deleted game", async () => {
    const alice = createUser({ id: "user-1", username: "Alice" });

    await withHarness(
      {
        gameData: createActiveGame({ isdeleted: true }),
        options: {
          subcommand: "order",
          users: { first: alice },
        },
      },
      async (harness) => {
        await runPlayers(harness);
        expect(harness.lastContent()).toContain("No active game");
      }
    );
  });
});

describe("Visual mode set_order action and Edit Order UI", () => {
  test("parseVisualActionBody validates set_order payloads", () => {
    expect(
      parseVisualActionBody({
        action: "set_order",
        orderedUserIds: ["user-2", "user-1"],
        requestId: "req-order-1",
      })
    ).toEqual({
      action: "set_order",
      orderedUserIds: ["user-2", "user-1"],
      requestId: "req-order-1",
    });

    expect(
      parseVisualActionBody({
        action: "set_order",
        orderedUserIds: ["user-1", "user-1"],
      })
    ).toMatchObject({ error: "duplicate_player", status: 400 });

    for (const bad of [undefined, null, [], "user-1", [123], [""]]) {
      expect(
        parseVisualActionBody({
          action: "set_order",
          orderedUserIds: bad,
        })
      ).toMatchObject({ error: "invalid_order", status: 400 });
    }
  });

  test("runVisualTurnAction persists set_order, supports idempotency, and posts channel update", async () => {
    let savedGame = createActiveGame({
      players: [
        createPlayer({ userId: "user-1", name: "Alice", order: 0 }),
        createPlayer({ userId: "user-2", name: "Bob", order: 1 }),
        createPlayer({ userId: "user-3", name: "Charlie", order: 2 }),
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
      channels: {
        cache: new Map([["chan-1", channel]]),
        fetch: async () => channel,
      },
      guilds: { cache: new Map() },
      getGameDataV2: async () => structuredClone(savedGame),
      setGameDataV2: async (_gid, _col, _cid, data) => {
        savedGame = structuredClone(data);
      },
    };
    const idempotency = createActionIdempotencyCache();

    const first = await runVisualTurnAction({
      action: "set_order",
      orderedUserIds: ["user-3", "user-2", "user-1"],
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => savedGame,
      discordClient,
      requestId: "req-set-order-1",
      idempotency,
    });
    await drainLockedVisualActions();

    expect(first.status).toBe(200);
    expect(first.body.status.players.map((p) => p.userId)).toEqual([
      "user-3",
      "user-2",
      "user-1",
    ]);
    expect(savedGame.history.at(-1).action).toEqual({
      category: "player",
      type: "modify",
    });
    expect(sentMessages.length).toBeGreaterThanOrEqual(1);

    // Replay same requestId returns cached response without duplicating history
    const replay = await runVisualTurnAction({
      action: "set_order",
      orderedUserIds: ["user-3", "user-2", "user-1"],
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => savedGame,
      discordClient,
      requestId: "req-set-order-1",
      idempotency,
    });
    expect(replay.status).toBe(200);
    expect(savedGame.history).toHaveLength(1);

    // Rejects non-seated target
    const invalidTarget = await runVisualTurnAction({
      action: "set_order",
      orderedUserIds: ["user-99"],
      user: { id: "user-1", username: "Alice" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => savedGame,
      discordClient,
    });
    expect(invalidTarget.status).toBe(400);
    expect(invalidTarget.body.error).toBe("invalid_turn_target");

    // Rejects non-player caller
    const outsider = await runVisualTurnAction({
      action: "set_order",
      orderedUserIds: ["user-1", "user-2"],
      user: { id: "user-99", username: "Eve" },
      guildId: "guild-1",
      channelId: "chan-1",
      getGameData: async () => savedGame,
      discordClient,
    });
    expect(outsider.status).toBe(403);
    expect(outsider.body.error).toBe("not_a_player");
  });

  test("mock session applies set_order and returns updated player order in snapshot", async () => {
    const session = createMockGameSession();
    const initial = session.getSnapshot({ fixture: "populated" });
    const initialIds = initial.body.status.players.map((p) => p.userId);
    expect(initialIds.length).toBeGreaterThan(1);
    const reversed = [...initialIds].reverse();

    const res = await session.applyAction({
      fixture: "populated",
      action: "set_order",
      orderedUserIds: reversed,
      requestId: "mock-order-1",
    });

    expect(res.status).toBe(200);
    expect(res.body.status.players.map((p) => p.userId)).toEqual(reversed);
    expect(res.body.otherPlayers.map((p) => p.userId)).toEqual(reversed);
    expect(
      res.body.status.players.some((p) => p.userId === MOCK_USER.id)
    ).toBe(true);
  });

  test("visualSetOrderBody constructs request payload", () => {
    expect(
      visualSetOrderBody({
        orderedUserIds: ["user-2", "user-1"],
        channelId: "chan-1",
        guildId: "guild-1",
        requestId: "req-12345678",
        fixture: "default",
      })
    ).toEqual({
      action: "set_order",
      orderedUserIds: ["user-2", "user-1"],
      channelId: "chan-1",
      guildId: "guild-1",
      requestId: "req-12345678",
      fixture: "default",
    });
  });

  test("renderPlayerScoreBlock Edit Order mode reorders, cancels, saves, and blocks snapshot polling", () => {
    const prevDocument = globalThis.document;
    const fakeDoc = createFakeDom();
    globalThis.document = fakeDoc;

    try {
      const savedOrders = [];
      const players = [
        { userId: "user-1", name: "Alice", order: 0, score: "10", isYou: true },
        { userId: "user-2", name: "Bob", order: 1, score: "5" },
        { userId: "user-3", name: "Charlie", order: 2, score: "2" },
      ];

      const block = renderPlayerScoreBlock(players, {
        onSave: () => {},
        onSaveOrder: (ids) => {
          savedOrders.push(ids);
        },
        onNextTurn: () => {},
      });
      fakeDoc.root.append(block);

      const editOrderBtn = block.querySelector(`.${ORDER_EDIT_BUTTON_CLASS}`);
      const cancelOrderBtn = block.querySelector(
        `.${ORDER_CANCEL_BUTTON_CLASS}`
      );
      const editScoresBtn = block.querySelector(`.${SCORE_EDIT_BUTTON_CLASS}`);
      const nextTurnBtn = block.querySelector(`.${TURN_NEXT_BUTTON_CLASS}`);

      expect(editOrderBtn.textContent).toBe(EDIT_ORDER_LABEL);
      expect(cancelOrderBtn.hidden).toBe(true);
      expect(isSnapshotPollBlocked(fakeDoc)).toBe(false);

      // Enter Edit Order mode
      editOrderBtn.click();
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(true);
      expect(editOrderBtn.textContent).toBe(SAVE_ORDER_LABEL);
      expect(cancelOrderBtn.hidden).toBe(false);
      expect(cancelOrderBtn.textContent).toBe(CANCEL_ORDER_LABEL);
      expect(editScoresBtn.disabled).toBe(true);
      expect(nextTurnBtn.disabled).toBe(true);
      expect(isSnapshotPollBlocked(fakeDoc)).toBe(true);

      // Move Bob (index 1) up to index 0
      const upButtons = block.querySelectorAll(`.${ORDER_MOVE_UP_CLASS}`);
      const downButtons = block.querySelectorAll(`.${ORDER_MOVE_DOWN_CLASS}`);
      expect(upButtons[0].disabled).toBe(true);
      expect(downButtons[2].disabled).toBe(true);
      upButtons[1].click();

      expect(collectPlayerOrder(block)).toEqual([
        "user-2",
        "user-1",
        "user-3",
      ]);

      // Cancel restores original order and exits edit mode
      cancelOrderBtn.click();
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(false);
      expect(editOrderBtn.textContent).toBe(EDIT_ORDER_LABEL);
      expect(cancelOrderBtn.hidden).toBe(true);
      expect(editScoresBtn.disabled).toBe(false);
      expect(collectPlayerOrder(block)).toEqual([
        "user-1",
        "user-2",
        "user-3",
      ]);
      expect(savedOrders).toEqual([]);

      // Re-enter, move Alice down, and click Save
      editOrderBtn.click();
      block.querySelectorAll(`.${ORDER_MOVE_DOWN_CLASS}`)[0].click();
      expect(collectPlayerOrder(block)).toEqual([
        "user-2",
        "user-1",
        "user-3",
      ]);
      editOrderBtn.click();
      expect(savedOrders).toEqual([["user-2", "user-1", "user-3"]]);

      // clearOrderEditLock clears the editing class
      clearOrderEditLock(fakeDoc);
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(false);
    } finally {
      globalThis.document = prevDocument;
    }
  });

  test("Edit Order recovers cleanly after setSaving(true)->setSaving(false), cancels on document Escape after move, and avoids duplicate numbering", () => {
    const prevDocument = globalThis.document;
    const fakeDoc = createFakeDom();
    globalThis.document = fakeDoc;

    try {
      const players = [
        { userId: "user-1", name: "Alice", order: 0, score: "10", isYou: true },
        { userId: "user-2", name: "Riley", order: 1, score: "5" },
        { userId: "user-3", name: "Charlie", order: 2, score: "2" },
      ];

      const block = renderPlayerScoreBlock(players, {
        onSave: () => {},
        onSaveOrder: () => {},
        onNextTurn: () => {},
      });
      fakeDoc.root.append(block);

      // Simulate snapshot applied during an in-flight turn action then unlocked
      block.setSaving(true);
      block.setSaving(false);

      const editOrderBtn = block.querySelector(`.${ORDER_EDIT_BUTTON_CLASS}`);
      const cancelOrderBtn = block.querySelector(
        `.${ORDER_CANCEL_BUTTON_CLASS}`
      );
      editOrderBtn.click();

      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(true);
      expect(editOrderBtn.disabled).toBe(false);
      expect(cancelOrderBtn.disabled).toBe(false);

      // Row names should not duplicate the "(1)" prefix alongside "1."
      const names = block
        .querySelectorAll(".status-player-name")
        .map((el) => el.textContent);
      expect(names).toEqual(["Alice", "Riley", "Charlie"]);

      // Move Riley up, then press Escape on document (focus lost from block)
      const upButtons = block.querySelectorAll(`.${ORDER_MOVE_UP_CLASS}`);
      expect(upButtons[1].disabled).toBe(false);
      upButtons[1].click();
      expect(collectPlayerOrder(block)).toEqual([
        "user-2",
        "user-1",
        "user-3",
      ]);

      fakeDoc.dispatch("keydown", { key: "Escape" });
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(false);
      expect(cancelOrderBtn.hidden).toBe(true);
      expect(collectPlayerOrder(block)).toEqual([
        "user-1",
        "user-2",
        "user-3",
      ]);

      // Drag-and-drop reorders rows and respects setSaving(true)
      editOrderBtn.click();
      const rows = block.querySelectorAll(".status-player");
      rows[2].dispatch("dragstart", {});
      rows[0].dispatch("dragover", {});
      rows[0].dispatch("drop", {});
      expect(collectPlayerOrder(block)).toEqual([
        "user-3",
        "user-1",
        "user-2",
      ]);

      block.setSaving(true);
      const lockedRows = block.querySelectorAll(".status-player");
      lockedRows[1].dispatch("drop", {
        dataTransfer: { getData: () => "user-2" },
      });
      expect(collectPlayerOrder(block)).toEqual([
        "user-3",
        "user-1",
        "user-2",
      ]);
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
