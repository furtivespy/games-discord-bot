const { afterEach, describe, expect, test } = require("bun:test");
const { MessageFlags } = require("discord.js");
const GameDB = require("../db/anygame");
const Draft = require("../modules/gameLogic/draft");
const DraftDeal = require("../subcommands/cards/draftdeal");
const DraftTake = require("../subcommands/cards/drafttake");
const DraftReturn = require("../subcommands/cards/draftreturn");
const DraftPass = require("../subcommands/cards/draftpass");
const {
  parseVisualActionBody,
  runVisualCardAction,
  drainLockedVisualActions,
  createActionIdempotencyCache,
} = require("../modules/embeddedActions");
const {
  snapshotFromGameData,
  snapshotVersion,
} = require("../modules/embeddedGames");
const {
  deriveImageProxyKey,
  proxySnapshotImages,
} = require("../modules/embeddedImageProxy");
const {
  createActiveGame,
  createCard,
  createDeck,
  createHarness,
  createPlayer,
} = require("./helpers/harness");
const {
  applyOptimisticDraftTake,
  applyOptimisticDraftReturn,
} = require("../embedded-client/src/optimisticState.ts");
const {
  hasUnevenDraftPacks,
  draftBadgeText,
  draftPassConfirmCopy,
} = require("../embedded-client/src/tableLayout.ts");

const openHarnesses = [];

afterEach(async () => {
  await drainLockedVisualActions();
  while (openHarnesses.length > 0) {
    openHarnesses.pop().cleanup();
  }
});

function makeDraftGame() {
  const cards = Array.from({ length: 10 }, (_, i) =>
    createCard({
      id: `c-${i + 1}`,
      name: `Card ${i + 1}`,
      origin: "Main",
      url: `https://cards.example.com/c-${i + 1}.png`,
    })
  );
  const deck = createDeck({ name: "Main", draw: cards, discard: [] });
  const p1 = createPlayer({ userId: "p1", name: "Alice", order: 0 });
  const p2 = createPlayer({ userId: "p2", name: "Bob", order: 1 });
  const p3 = createPlayer({ userId: "p3", name: "Carol", order: 2 });
  return {
    game: createActiveGame({ players: [p1, p2, p3], decks: [deck] }),
    deck,
    p1,
    p2,
    p3,
  };
}

describe("modules/gameLogic/draft", () => {
  test("dealDraft deals round-robin, auto-shuffles discard, records history, and guards against overwriting active draft", () => {
    const draw = [
      createCard({ id: "d1", name: "Draw 1", origin: "Main" }),
      createCard({ id: "d2", name: "Draw 2", origin: "Main" }),
    ];
    const discard = [
      createCard({ id: "x1", name: "Discard 1", origin: "Main" }),
      createCard({ id: "x2", name: "Discard 2", origin: "Main" }),
      createCard({ id: "x3", name: "Discard 3", origin: "Main" }),
      createCard({ id: "x4", name: "Discard 4", origin: "Main" }),
    ];
    const deck = createDeck({ name: "Main", draw, discard });
    const p1 = createPlayer({ userId: "p1", name: "Alice", order: 0 });
    const p2 = createPlayer({ userId: "p2", name: "Bob", order: 1 });
    delete p1.hands.draft;
    delete p2.hands.draft;
    const game = createActiveGame({ players: [p1, p2], decks: [deck] });

    const res = Draft.dealDraft(game, {
      deck,
      count: 3,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    expect(res.ok).toBe(true);
    expect(res.dealCount).toBe(6);
    expect(res.wasShuffled).toBe(true);
    expect(p1.hands.draft).toHaveLength(3);
    expect(p2.hands.draft).toHaveLength(3);
    expect(game.history).toHaveLength(1);
    expect(game.history[0].action).toEqual({
      category: GameDB.ACTION_CATEGORIES.CARD,
      type: GameDB.ACTION_TYPES.DEAL,
    });
    expect(game.history[0].summary).toContain("Alice dealt 6 cards for drafting");

    // Guard against silently overwriting leftover draft cards
    const second = Draft.dealDraft(game, {
      deck,
      count: 1,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    expect(second.ok).toBe(false);
    expect(second.error).toBe("draft_already_active");
    expect(p1.hands.draft).toHaveLength(3);
  });

  test("takeDraftCard moves card, computes readyToPass, and fixes 0-card draftComplete quirk", () => {
    const { game, deck, p1, p2, p3 } = makeDraftGame();
    Draft.dealDraft(game, {
      deck,
      count: 2,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });

    const t1 = Draft.takeDraftCard(game, {
      player: p1,
      cardId: p1.hands.draft[0].id,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    expect(t1.ok).toBe(true);
    expect(t1.readyToPass).toBe(false);
    expect(t1.draftComplete).toBe(false);
    expect(p1.hands.main).toHaveLength(1);
    expect(p1.hands.draft).toHaveLength(1);
    // Privacy-safe history never names the card
    const takeHistory = game.history[game.history.length - 1];
    expect(takeHistory.action.type).toBe(GameDB.ACTION_TYPES.TAKE);
    expect(takeHistory.summary).toBe("Alice drafted a card.");
    expect(takeHistory.summary).not.toContain(t1.card.name);

    const t2 = Draft.takeDraftCard(game, {
      player: p2,
      cardId: p2.hands.draft[0].id,
      actor: { id: "p2", username: "bob", displayName: "Bob" },
    });
    expect(t2.ok).toBe(true);
    expect(t2.readyToPass).toBe(false);

    const t3 = Draft.takeDraftCard(game, {
      player: p3,
      cardId: p3.hands.draft[0].id,
      actor: { id: "p3", username: "carol", displayName: "Carol" },
    });
    expect(t3.ok).toBe(true);
    expect(t3.readyToPass).toBe(true);
    expect(t3.draftComplete).toBe(false);

    // Now everyone takes their last card -> draftComplete = true, readyToPass = false!
    Draft.takeDraftCard(game, {
      player: p1,
      cardId: p1.hands.draft[0].id,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    Draft.takeDraftCard(game, {
      player: p2,
      cardId: p2.hands.draft[0].id,
      actor: { id: "p2", username: "bob", displayName: "Bob" },
    });
    const last = Draft.takeDraftCard(game, {
      player: p3,
      cardId: p3.hands.draft[0].id,
      actor: { id: "p3", username: "carol", displayName: "Carol" },
    });
    expect(last.ok).toBe(true);
    expect(last.draftComplete).toBe(true);
    expect(last.readyToPass).toBe(false);
  });

  test("returnDraftCard moves main -> draft safely and records privacy-safe history", () => {
    const { game, p1 } = makeDraftGame();
    const secretCard = createCard({ id: "secret-1", name: "Secret Crown", origin: "Main" });
    p1.hands.main = [secretCard];
    delete p1.hands.draft;

    const res = Draft.returnDraftCard(game, {
      player: p1,
      cardId: "secret-1",
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    expect(res.ok).toBe(true);
    expect(res.content).toBe("Alice returned a card to the draft pack");
    expect(res.content).not.toContain("Secret Crown");
    expect(p1.hands.main).toHaveLength(0);
    expect(p1.hands.draft).toHaveLength(1);
    expect(p1.hands.draft[0].id).toBe("secret-1");

    const entry = game.history[game.history.length - 1];
    expect(entry.action.type).toBe(GameDB.ACTION_TYPES.RETURN);
    expect(JSON.stringify(entry)).not.toContain("Secret Crown");
  });

  test("passDraftHands rotates packs asc/desc by player.order, validates direction, and records history", () => {
    const { game, deck, p1, p2, p3 } = makeDraftGame();
    Draft.dealDraft(game, {
      deck,
      count: 2,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    const p1Orig = p1.hands.draft.map((c) => c.id);
    const p2Orig = p2.hands.draft.map((c) => c.id);
    const p3Orig = p3.hands.draft.map((c) => c.id);

    expect(Draft.passDraftHands(game, { direction: "sideways" }).error).toBe(
      "invalid_direction"
    );

    const cw = Draft.passDraftHands(game, {
      direction: "asc",
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });
    expect(cw.ok).toBe(true);
    expect(cw.content).toContain("Clockwise");
    expect(cw.content).toContain("<@p1>");
    expect(cw.content).toContain("<@p2>");
    expect(cw.content).toContain("<@p3>");
    expect(p2.hands.draft.map((c) => c.id)).toEqual(p1Orig);
    expect(p3.hands.draft.map((c) => c.id)).toEqual(p2Orig);
    expect(p1.hands.draft.map((c) => c.id)).toEqual(p3Orig);
    expect(game.draft.lastDirection).toBe("asc");

    // Passing counter-clockwise restores original packs
    const ccw = Draft.passDraftHands(game, {
      direction: "desc",
      actor: { id: "p2", username: "bob", displayName: "Bob" },
    });
    expect(ccw.ok).toBe(true);
    expect(ccw.content).toContain("Counter-Clockwise");
    expect(p1.hands.draft.map((c) => c.id)).toEqual(p1Orig);
    expect(p2.hands.draft.map((c) => c.id)).toEqual(p2Orig);
    expect(p3.hands.draft.map((c) => c.id)).toEqual(p3Orig);
    expect(game.draft.lastDirection).toBe("desc");

    const passHistory = game.history[game.history.length - 1];
    expect(passHistory.action.type).toBe(GameDB.ACTION_TYPES.PASS);
  });

  test("summarizeDraft enforces viewer secrecy and does not leak other players' draft cards into snapshotVersion", () => {
    const { game, deck, p1, p2 } = makeDraftGame();
    Draft.dealDraft(game, {
      deck,
      count: 2,
      actor: { id: "p1", username: "alice", displayName: "Alice" },
    });

    const p1Summary = Draft.summarizeDraft(game, "p1");
    expect(p1Summary.active).toBe(true);
    expect(p1Summary.cards.map((c) => c.id)).toEqual(p1.hands.draft.map((c) => c.id));
    expect(p1Summary.readyToPass).toBe(false);
    expect(p1Summary.players).toEqual([
      { userId: "p1", draftCount: 2, status: "waiting" },
      { userId: "p2", draftCount: 2, status: "waiting" },
      { userId: "p3", draftCount: 2, status: "waiting" },
    ]);

    // Spectator sees active draft counts/badges but NO cards
    const spectatorSummary = Draft.summarizeDraft(game, "spectator-99");
    expect(spectatorSummary.active).toBe(true);
    expect(spectatorSummary.cards).toEqual([]);

    // Snapshot & ETag secrecy: mutating p2's secret draft card name/id (same count) must NOT change p1's snapshot or ETag
    const key = deriveImageProxyKey("test-secret");
    const snapBefore = proxySnapshotImages(
      snapshotFromGameData(game, { channelId: "ch", guildId: "g", userId: "p1" }),
      key
    );
    const verBefore = snapshotVersion(game, { channelId: "ch", guildId: "g", userId: "p1" });
    expect(snapBefore.draft.cards[0].imageUrl).toContain("/api/card-image?");
    expect(snapBefore.draft.cards[0].url).toBeUndefined();
    expect(JSON.stringify(snapBefore)).not.toContain(p2.hands.draft[0].name);

    p2.hands.draft[0] = createCard({ id: "mutated-secret", name: "Ultra Secret", origin: "Main" });
    const verAfter = snapshotVersion(game, { channelId: "ch", guildId: "g", userId: "p1" });
    expect(verAfter).toBe(verBefore);

    // Count > 1000 rejected in dealDraft; removed player's stale pick doesn't trigger readyToPass
    const { game: g2, deck: d2 } = makeDraftGame();
    expect(Draft.dealDraft(g2, { deck: d2, count: 1001, actor: { id: "p1", username: "a" } }).error).toBe(
      "invalid_count"
    );
    Draft.dealDraft(g2, { deck: d2, count: 2, actor: { id: "p1", username: "a" } });
    g2.draft.picksThisRound["removed-player"] = 1;
    expect(Draft.summarizeDraft(g2, "p1").readyToPass).toBe(false);
  });
});

describe("hybrid Discord slash + visual draft interoperability", () => {
  test("deal in Discord -> take/return in visual -> pass in Discord", async () => {
    const { game } = makeDraftGame();
    const harness = createHarness({
      gameData: game,
      user: { id: "p1", username: "alice" },
      member: { displayName: "Alice" },
      options: { integers: { count: 2 }, strings: { deck: "Main" } },
      stubFormatter: true,
    });
    openHarnesses.push(harness);

    // 1. Deal via Discord slash command
    await DraftDeal.execute(harness.interaction, harness.client);
    const afterDeal = await harness.getSavedGame();
    expect(afterDeal.players[0].hands.draft).toHaveLength(2);
    const p1CardId = afterDeal.players[0].hands.draft[0].id;

    // 2. Take via visual action
    const idempotency = createActionIdempotencyCache();
    const takeRes = await runVisualCardAction({
      action: "draft_take",
      cardId: p1CardId,
      user: { id: "p1", username: "alice", global_name: "Alice" },
      guildId: harness.interaction.guildId,
      channelId: harness.interaction.channelId,
      discordClient: harness.client,
      requestId: "req-draft-take-1",
      idempotency,
    });
    expect(takeRes.status).toBe(200);
    expect(takeRes.body.draft.cards).toHaveLength(1);
    expect(takeRes.body.hand).toHaveLength(1);
    expect(takeRes.body.draft.players[0].status).toBe("picked");

    // 3. Return via visual action (public message never reveals card name)
    const retRes = await runVisualCardAction({
      action: "draft_return",
      cardId: p1CardId,
      user: { id: "p1", username: "alice", global_name: "Alice" },
      guildId: harness.interaction.guildId,
      channelId: harness.interaction.channelId,
      discordClient: harness.client,
      requestId: "req-draft-return-1",
      idempotency,
    });
    expect(retRes.status).toBe(200);
    expect(retRes.body.draft.cards).toHaveLength(2);
    expect(retRes.body.hand).toHaveLength(0);
    expect(retRes.body.message).toBe("Alice returned a card to the draft pack");

    // 4. Pass via Discord slash command
    const passHarness = createHarness({
      gameData: await harness.getSavedGame(),
      user: { id: "p2", username: "bob" },
      member: { displayName: "Bob" },
      options: { strings: { direction: "asc" } },
      stubFormatter: true,
    });
    openHarnesses.push(passHarness);
    await DraftPass.execute(passHarness.interaction, passHarness.client);
    const savedAfterPass = await passHarness.getSavedGame();
    expect(savedAfterPass.draft.lastDirection).toBe("asc");

    // 5. DraftReturn via Discord posts public privacy-safe message + ephemeral followUp
    const cardToTake = savedAfterPass.players[0].hands.draft[0];
    const takeHarness = createHarness({
      gameData: savedAfterPass,
      user: { id: "p1", username: "alice" },
      member: { displayName: "Alice" },
      options: { strings: { card: cardToTake.id } },
      stubFormatter: true,
    });
    openHarnesses.push(takeHarness);
    await DraftTake.execute(takeHarness.interaction, takeHarness.client);

    const returnHarness = createHarness({
      gameData: await takeHarness.getSavedGame(),
      user: { id: "p1", username: "alice" },
      member: { displayName: "Alice" },
      options: { strings: { card: cardToTake.id } },
      stubFormatter: true,
    });
    openHarnesses.push(returnHarness);
    await DraftReturn.execute(returnHarness.interaction, returnHarness.client);
    expect(returnHarness.calls.deferReply[0]?.flags).toBeUndefined();
    expect(returnHarness.calls.editReply[0].content).toBe(
      "Alice returned a card to the draft pack"
    );
    expect(returnHarness.calls.editReply[0].content).not.toContain(cardToTake.name);
    expect(returnHarness.calls.followUp[0].flags).toBe(MessageFlags.Ephemeral);
  });

  test("parseVisualActionBody validates draft actions cleanly", () => {
    expect(parseVisualActionBody({ action: "draft_deal", deck: "Main", count: 4 })).toEqual({
      action: "draft_deal",
      deckName: "Main",
      count: 4,
      requestId: null,
    });
    expect(parseVisualActionBody({ action: "draft_take", cardId: "c1" })).toEqual({
      action: "draft_take",
      cardId: "c1",
      requestId: null,
    });
    expect(parseVisualActionBody({ action: "draft_return" }).error).toBe("missing_card");
    expect(parseVisualActionBody({ action: "draft_pass", direction: "asc" })).toEqual({
      action: "draft_pass",
      direction: "asc",
      requestId: null,
    });
    expect(parseVisualActionBody({ action: "draft_pass", direction: "up" }).error).toBe(
      "invalid_direction"
    );
  });
});

describe("optimistic draft projections and UI helpers", () => {
  const baseSnapshot = {
    channelId: "ch-1",
    hand: [{ id: "h1", name: "Existing Hand Card" }],
    otherPlayers: [
      { userId: "u1", name: "You", handCount: 1, isYou: true },
      { userId: "u2", name: "Riley", handCount: 2, isYou: false },
    ],
    status: {
      players: [
        { userId: "u1", name: "You", handCount: 1, isYou: true },
        { userId: "u2", name: "Riley", handCount: 2, isYou: false },
      ],
    },
    draft: {
      active: true,
      readyToPass: false,
      lastDirection: "asc",
      cards: [
        { id: "d1", name: "Sanctuary" },
        { id: "d2", name: "Festival" },
      ],
      players: [
        { userId: "u1", draftCount: 2, status: "waiting" },
        { userId: "u2", draftCount: 1, status: "picked" },
      ],
    },
  };

  test("applyOptimisticDraftTake moves card without mutating base and computes readyToPass", () => {
    const next = applyOptimisticDraftTake(baseSnapshot, "d1");
    expect(next).not.toBeNull();
    expect(next.draft.cards.map((c) => c.id)).toEqual(["d2"]);
    expect(next.hand.map((c) => c.id)).toEqual(["h1", "d1"]);
    expect(next.draft.readyToPass).toBe(true);
    expect(next.draft.players[0]).toEqual({ userId: "u1", draftCount: 1, status: "picked" });
    expect(next.otherPlayers[0].handCount).toBe(2);
    // Base is untouched for rollback
    expect(baseSnapshot.draft.cards).toHaveLength(2);
    expect(baseSnapshot.hand).toHaveLength(1);
  });

  test("applyOptimisticDraftReturn moves card back to draft without mutating base", () => {
    const next = applyOptimisticDraftReturn(baseSnapshot, "h1");
    expect(next).not.toBeNull();
    expect(next.hand).toHaveLength(0);
    expect(next.draft.cards.map((c) => c.id)).toEqual(["d1", "d2", "h1"]);
    expect(next.draft.players[0]).toEqual({ userId: "u1", draftCount: 3, status: "waiting" });
    expect(next.otherPlayers[0].handCount).toBe(0);
    expect(baseSnapshot.hand).toHaveLength(1);
  });

  test("hasUnevenDraftPacks and draftBadgeText format draft UI state", () => {
    expect(hasUnevenDraftPacks(baseSnapshot.draft)).toBe(true);
    expect(
      hasUnevenDraftPacks({
        active: true,
        players: [
          { userId: "u1", draftCount: 2, status: "picked" },
          { userId: "u2", draftCount: 2, status: "picked" },
        ],
      })
    ).toBe(false);
    expect(draftBadgeText({ userId: "u1", draftCount: 2, status: "picked" })).toBe("✓ 2");
    expect(draftBadgeText({ userId: "u2", draftCount: 3, status: "waiting" })).toBe("… 3");
  });

  test("draftPassConfirmCopy always warns that passing rotates draft hands for all players", () => {
    const seated = [
      { userId: "u1", name: "Alice" },
      { userId: "u2", name: "Bob" },
    ];

    // Even packs, everyone has picked (readyToPass: true)
    expect(
      draftPassConfirmCopy(
        "asc",
        {
          active: true,
          readyToPass: true,
          players: [
            { userId: "u1", draftCount: 3, status: "picked" },
            { userId: "u2", draftCount: 3, status: "picked" },
          ],
        },
        seated
      )
    ).toEqual({
      title: "Pass draft hands?",
      message: "This will pass draft hands Clockwise for all players. Continue?",
      confirmLabel: "Pass hands",
    });

    expect(
      draftPassConfirmCopy(
        "desc",
        {
          active: true,
          readyToPass: true,
          players: [
            { userId: "u1", draftCount: 3, status: "picked" },
            { userId: "u2", draftCount: 3, status: "picked" },
          ],
        },
        seated
      )
    ).toEqual({
      title: "Pass draft hands?",
      message: "This will pass draft hands Counter-Clockwise for all players. Continue?",
      confirmLabel: "Pass hands",
    });

    // Uneven packs
    expect(
      draftPassConfirmCopy(
        "asc",
        {
          active: true,
          readyToPass: false,
          players: [
            { userId: "u1", draftCount: 3, status: "picked" },
            { userId: "u2", draftCount: 4, status: "waiting" },
          ],
        },
        seated
      )
    ).toEqual({
      title: "Uneven draft packs",
      message:
        "Players currently have uneven draft packs (Alice: 3 · Bob: 4). Pass draft hands Clockwise for all players anyway?",
      confirmLabel: "Pass anyway",
    });

    // Even packs, nobody has picked yet (readyToPass: false)
    expect(
      draftPassConfirmCopy(
        "desc",
        {
          active: true,
          readyToPass: false,
          players: [
            { userId: "u1", draftCount: 4, status: "waiting" },
            { userId: "u2", draftCount: 4, status: "waiting" },
          ],
        },
        seated
      )
    ).toEqual({
      title: "No cards drafted yet",
      message:
        "No one has drafted a card yet this round (Alice: 4 · Bob: 4). Pass draft hands Counter-Clockwise for all players anyway?",
      confirmLabel: "Pass anyway",
    });

    // Fallback when draft snapshot is missing or inactive
    expect(draftPassConfirmCopy("asc", null, seated)).toEqual({
      title: "Pass draft hands?",
      message: "This will pass draft hands Clockwise for all players. Continue?",
      confirmLabel: "Pass hands",
    });
  });
});
