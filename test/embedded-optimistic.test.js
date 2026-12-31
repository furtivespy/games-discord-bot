const { describe, expect, test } = require("bun:test");
const {
  OPTIMISTIC_DRAW_ID_PREFIX,
  applyOptimisticDeckAction,
  applyOptimisticHandAction,
} = require("../embedded-client/src/optimisticState.ts");
const {
  submitHandCardAction,
} = require("../embedded-client/src/submitHandCardAction.ts");

function sampleSnapshot() {
  return {
    channelId: "thread-1",
    guildId: "guild-1",
    version: "v1",
    hand: [
      { id: "c1", name: "Copper" },
      { id: "c2", name: "Silver" },
    ],
    playArea: [{ id: "p1", name: "Village" }],
    gameBoard: [],
    hostBoardImages: [{ id: "host-image:m1:a1", name: "Board Photo" }],
    otherPlayers: [
      { userId: "u1", name: "Will", handCount: 2, isYou: true },
      { userId: "u2", name: "Riley", handCount: 3, isYou: false },
    ],
    decks: [{ name: "Main", remaining: 10, total: 20, discard: 2 }],
    status: {
      players: [
        { userId: "u1", name: "Will", handCount: 2, playAreaCount: 1, isYou: true },
        { userId: "u2", name: "Riley", handCount: 3, playAreaCount: 0, isYou: false },
      ],
    },
  };
}

describe("applyOptimisticHandAction", () => {
  test("play to gameboard removes from hand, keeps hostBoardImages intact, and does not mutate base", () => {
    const base = sampleSnapshot();
    const next = applyOptimisticHandAction(base, {
      action: "play",
      cardId: "c1",
      destination: "gameboard",
    });

    expect(next).not.toBeNull();
    expect(next.hand.map((c) => c.id)).toEqual(["c2"]);
    expect(next.gameBoard.map((c) => c.id)).toEqual(["c1"]);
    expect(next.hostBoardImages.map((c) => c.id)).toEqual(["host-image:m1:a1"]);
    expect(next.otherPlayers[0].handCount).toBe(1);
    expect(next.status.players[0].handCount).toBe(1);
    // Base snapshot is untouched for clean rollback.
    expect(base.hand.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(base.gameBoard).toEqual([]);
    expect(base.hostBoardImages.map((c) => c.id)).toEqual(["host-image:m1:a1"]);
  });

  test("play to playarea moves card to playArea and increments playAreaCount", () => {
    const base = sampleSnapshot();
    const next = applyOptimisticHandAction(base, {
      action: "play",
      cardId: "c2",
      destination: "playarea",
    });

    expect(next.hand.map((c) => c.id)).toEqual(["c1"]);
    expect(next.playArea.map((c) => c.id)).toEqual(["p1", "c2"]);
    expect(next.status.players[0].playAreaCount).toBe(2);
    expect(next.status.players[0].handCount).toBe(1);
  });

  test("pass moves count from self to target and preserves hidden '?' counts", () => {
    const base = sampleSnapshot();
    const next = applyOptimisticHandAction(base, {
      action: "pass",
      cardId: "c1",
      targetUserId: "u2",
    });
    expect(next.hand.map((c) => c.id)).toEqual(["c2"]);
    expect(next.otherPlayers[0].handCount).toBe(1);
    expect(next.otherPlayers[1].handCount).toBe(4);
    expect(next.status.players[1].handCount).toBe(4);

    base.otherPlayers[1].handCount = "?";
    const hiddenNext = applyOptimisticHandAction(base, {
      action: "pass",
      cardId: "c1",
      targetUserId: "u2",
    });
    expect(hiddenNext.otherPlayers[1].handCount).toBe("?");
  });

  test("discard and return remove card from hand; show returns null", () => {
    const base = sampleSnapshot();
    expect(
      applyOptimisticHandAction(base, { action: "discard", cardId: "c1" }).hand.map(
        (c) => c.id
      )
    ).toEqual(["c2"]);
    expect(
      applyOptimisticHandAction(base, { action: "return", cardId: "c1" }).hand.map(
        (c) => c.id
      )
    ).toEqual(["c2"]);
    expect(applyOptimisticHandAction(base, { action: "show", cardId: "c1" })).toBeNull();
    expect(
      applyOptimisticHandAction(base, { action: "play", cardId: "missing" })
    ).toBeNull();
  });
});

describe("applyOptimisticDeckAction", () => {
  test("draw decrements deck remaining and appends pending placeholders to hand", () => {
    const base = sampleSnapshot();
    const next = applyOptimisticDeckAction(base, {
      action: "draw",
      deckName: "Main",
      count: 2,
    });

    expect(next.decks[0].remaining).toBe(8);
    expect(next.hand).toHaveLength(4);
    expect(next.hand[2]).toMatchObject({
      id: `${OPTIMISTIC_DRAW_ID_PREFIX}0`,
      pending: true,
    });
    expect(next.hand[3]).toMatchObject({
      id: `${OPTIMISTIC_DRAW_ID_PREFIX}1`,
      pending: true,
    });
    expect(next.otherPlayers[0].handCount).toBe(4);
    expect(next.otherPlayers[1].handCount).toBe(3);
  });

  test("deal decrements deck by count * player count and updates all numeric hands", () => {
    const base = sampleSnapshot();
    const next = applyOptimisticDeckAction(base, {
      action: "deal",
      deckName: "main",
      count: 2,
    });
    expect(next.decks[0].remaining).toBe(6);
    expect(next.otherPlayers[0].handCount).toBe(4);
    expect(next.otherPlayers[1].handCount).toBe(5);
    expect(next.hand).toHaveLength(4);
  });
});

describe("submitHandCardAction optimistic lifecycle", () => {
  test("applies optimistic update before fetch settles and rolls back on error", async () => {
    const events = [];
    let resolveFetch;
    const fetchPromise = new Promise((resolve) => {
      resolveFetch = resolve;
    });

    const pending = submitHandCardAction(
      "play",
      { id: "c1" },
      {
        getSession: () => ({
          config: { apiHost: "", mock: true, channelId: "thread-1", guildId: "guild-1" },
          accessToken: "tok",
          guildId: "guild-1",
        }),
        isActionInFlight: () => false,
        selectedChannelId: (id) => id,
        setDeckActionsLocked: () => {},
        setInspectActionError: () => {},
        setActionNotice: (msg) => events.push(["notice", msg]),
        closeInspectAfterFailedAction: () => {},
        closeCardInspect: () => {},
        flushDeferredSnapshot: () => {},
        applySnapshot: () => events.push(["snapshot"]),
        applyOptimistic: (kind, card, extras) => {
          events.push(["optimistic", kind, card.id, extras.destination]);
          return true;
        },
        rollbackOptimistic: () => events.push(["rollback"]),
        fetchImpl: () => {
          events.push(["fetch"]);
          return fetchPromise;
        },
      },
      { destination: "gameboard" }
    );

    // Optimistic update must run synchronously before fetch resolves.
    expect(events).toEqual([
      ["optimistic", "play", "c1", "gameboard"],
      ["fetch"],
    ]);

    resolveFetch({
      ok: false,
      status: 409,
      text: async () => JSON.stringify({ error: "card_not_in_hand" }),
    });
    await pending;

    expect(events).toContainEqual(["rollback"]);
    expect(events.some(([type]) => type === "snapshot")).toBe(false);
  });
});
