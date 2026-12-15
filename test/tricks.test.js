"use strict";

const { describe, expect, test } = require("bun:test");
const { MessageFlags } = require("discord.js");
const CardsCommand = require("../slashcommands/genericgame/cards");
const CardMoves = require("../modules/gameLogic/cardMoves");
const Tricks = require("../modules/gameLogic/tricks");
const { snapshotFromGameData } = require("../modules/embeddedGames");
const {
  parseVisualActionBody,
  runVisualCardAction,
  drainLockedVisualActions,
} = require("../modules/embeddedActions");
const { createMockGameSession } = require("../modules/embeddedAppMock");
const {
  createActiveGame,
  createCard,
  createDeck,
  createMember,
  createPlayer,
  createUser,
  withHarness,
} = require("./helpers/harness");

async function runSlashCommand(CommandClass, opts) {
  return withHarness(opts, async (harness) => {
    const cmd = new CommandClass(harness.client);
    await cmd.execute(harness.interaction);
    const saved = await harness.getSavedGame();
    return {
      replies: harness.calls.reply,
      editReplies: harness.calls.editReply,
      followUps: harness.calls.followUp,
      lastPayload: harness.lastPayload(),
      lastContent: harness.lastContent(),
      persistCount: harness.persistCalls.length,
      saved,
    };
  });
}

function makeTrickGame() {
  const c1 = createCard({ id: "c-spade-q", name: "♠Q", suit: "spades", value: "Q", origin: "Main" });
  const c2 = createCard({ id: "c-spade-k", name: "♠K", suit: "spades", value: "K", origin: "Main" });
  const c3 = createCard({ id: "c-spade-3", name: "♠3", suit: "spades", value: "3", origin: "Main" });
  const c4 = createCard({ id: "c-heart-2", name: "♥2", suit: "hearts", value: "2", origin: "Main" });
  const c5 = createCard({ id: "c-club-9", name: "♣9", suit: "clubs", value: "9", origin: "Main" });
  const taskCard = createCard({ id: "task-1", name: "Task: ♠Q", origin: "Tasks" });

  const alice = createPlayer({
    userId: "user-1",
    name: "Alex",
    order: 0,
    hands: { main: [c1], played: [], passed: [], received: [], simultaneous: [] },
    playArea: [],
  });
  const sam = createPlayer({
    userId: "user-2",
    name: "Sam",
    order: 1,
    hands: { main: [c2], played: [], passed: [], received: [], simultaneous: [] },
    playArea: [],
  });
  const jo = createPlayer({
    userId: "user-3",
    name: "Jo",
    order: 2,
    hands: { main: [c3], played: [], passed: [], received: [], simultaneous: [] },
    playArea: [],
  });
  const kim = createPlayer({
    userId: "user-4",
    name: "Kim",
    order: 3,
    hands: { main: [c4], played: [], passed: [], received: [], simultaneous: [] },
    playArea: [],
  });

  const mainDeck = createDeck({ name: "Main", draw: [c5], discard: [] });
  mainDeck.allCards = [c1, c2, c3, c4, c5];
  const taskDeck = createDeck({ name: "Tasks", draw: [], discard: [] });
  taskDeck.allCards = [taskCard];

  return createActiveGame({
    name: "The Crew",
    players: [alice, sam, jo, kim],
    decks: [mainDeck, taskDeck],
    gameBoard: [],
  });
}

describe("Tricks shared logic & slash commands (FUR-361)", () => {
  test("collects board cards into winner's pile with history attribution including unknown", async () => {
    const gameData = makeTrickGame();
    const alex = gameData.players[0];
    const sam = gameData.players[1];

    CardMoves.playFromHand(gameData, {
      player: alex,
      cardId: "c-spade-q",
      destination: "gameboard",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    CardMoves.playFromHand(gameData, {
      player: sam,
      cardId: "c-spade-k",
      destination: "gameboard",
      actor: { id: "user-2", username: "sam", displayName: "Sam" },
    });
    // Stray/unattributed card placed on board without a play history entry
    const stray = createCard({ id: "stray-1", name: "♥2", origin: "Main" });
    gameData.gameBoard.push(stray);

    const { lastContent, persistCount, saved } = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      member: createMember({ id: "user-1", username: "alex", displayName: "Alex" }),
      members: [
        createMember({ id: "user-1", username: "alex", displayName: "Alex" }),
        createMember({ id: "user-2", username: "sam", displayName: "Sam" }),
        createMember({ id: "user-3", username: "jo", displayName: "Jo" }),
        createMember({ id: "user-4", username: "kim", displayName: "Kim" }),
      ],
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "user-2", username: "sam" }) },
      },
    });

    expect(persistCount).toBeGreaterThan(0);
    expect(saved.gameBoard).toEqual([]);
    expect(Tricks.tricksWonCount(saved, "user-2")).toBe(1);
    expect(Tricks.tricksWonCount(saved, "user-1")).toBe(0);
    expect(saved.tricks.won["user-2"]).toHaveLength(1);
    expect(saved.tricks.won["user-2"][0].cards).toHaveLength(3);
    expect(saved.tricks.won["user-2"][0].cards[0].playedBy).toBe("user-1");
    expect(saved.tricks.won["user-2"][0].cards[1].playedBy).toBe("user-2");
    expect(saved.tricks.won["user-2"][0].cards[2].playedBy).toBeNull();

    const reply = lastContent || "";
    expect(reply).toContain("Alex: ♠Q");
    expect(reply).toContain("Sam: ♠K");
    expect(reply).toContain("unknown: ♥2");
    expect(reply).toContain("won by **Sam**");
    expect(reply).toContain("Sam 1");
    expect(reply).not.toContain("<@user-2>");

    const lastHistory = saved.history[saved.history.length - 1];
    expect(lastHistory.action.type).toBe(Tricks.TRICK_ACTION_TYPES.COLLECT);
    expect(lastHistory.details.trickNumber).toBe(1);
    expect(lastHistory.details.round).toBe(1);
    expect(lastHistory.details.winnerId).toBe("user-2");
    expect(lastHistory.details.cards).toEqual([
      { cardId: "c-spade-q", cardName: "♠Q", playedBy: "user-1" },
      { cardId: "c-spade-k", cardName: "♠K", playedBy: "user-2" },
      { cardId: "stray-1", cardName: "♥2", playedBy: null },
    ]);
  });

  test("source:playareas collects from every player's play area and leaves board untouched", async () => {
    const gameData = makeTrickGame();
    const strayBoard = createCard({ id: "board-keep", name: "Board Card", origin: "Main" });
    gameData.gameBoard.push(strayBoard);

    CardMoves.playFromHand(gameData, {
      player: gameData.players[0],
      cardId: "c-spade-q",
      destination: "playarea",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    CardMoves.playFromHand(gameData, {
      player: gameData.players[1],
      cardId: "c-spade-k",
      destination: "playarea",
      actor: { id: "user-2", username: "sam", displayName: "Sam" },
    });

    const { lastContent, saved } = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      member: createMember({ id: "user-1", username: "alex", displayName: "Alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "user-1", username: "alex" }) },
        strings: { source: "playareas" },
      },
    });

    expect(saved.gameBoard).toHaveLength(1);
    expect(saved.gameBoard[0].id).toBe("board-keep");
    expect(saved.players[0].playArea).toEqual([]);
    expect(saved.players[1].playArea).toEqual([]);
    expect(Tricks.tricksWonCount(saved, "user-1")).toBe(1);
    expect(lastContent).toContain("(from play areas)");

    // Undo restores cards back to each player's play area
    const undoRes = Tricks.undoLastCollect(saved, {
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    expect(undoRes.ok).toBe(true);
    expect(saved.players[0].playArea.map((c) => c.id)).toEqual(["c-spade-q"]);
    expect(saved.players[1].playArea.map((c) => c.id)).toEqual(["c-spade-k"]);
    expect(Tricks.tricksWonCount(saved, "user-1")).toBe(0);
  });

  test("empty board, non-player caller, and non-seated/removed winner fail ephemerally without mutating", async () => {
    const gameData = makeTrickGame();

    // Empty board
    const emptyRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "user-2", username: "sam" }) },
      },
    });
    expect(emptyRes.lastContent).toBe("No cards on the board to collect.");
    expect(emptyRes.lastPayload?.flags).toBe(MessageFlags.Ephemeral);
    expect(emptyRes.persistCount).toBe(0);

    // Put a card on board, test non-player caller
    gameData.gameBoard.push(createCard({ id: "b1", name: "♠A", origin: "Main" }));
    const nonPlayerRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "outsider", username: "Outsider" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "user-2", username: "sam" }) },
      },
    });
    expect(nonPlayerRes.lastPayload?.flags).toBe(MessageFlags.Ephemeral);
    expect(nonPlayerRes.persistCount).toBe(0);

    // Non-seated winner
    const badWinnerRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "removed-99", username: "Ghost" }) },
      },
    });
    expect(badWinnerRes.lastPayload?.flags).toBe(MessageFlags.Ephemeral);
    expect(badWinnerRes.persistCount).toBe(0);
  });

  test("summary hides cards by default, shows cards with showcards:true, and preserves removed player's tricks", async () => {
    const gameData = makeTrickGame();
    CardMoves.playFromHand(gameData, {
      player: gameData.players[0],
      cardId: "c-spade-q",
      destination: "gameboard",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    Tricks.collectTrick(gameData, {
      winnerUserId: "user-2",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });

    // Remove Sam from the game after winning a trick
    gameData.players = gameData.players.filter((p) => p.userId !== "user-2");

    // Summary without showcards
    const hiddenRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "summary",
      },
    });
    const hiddenText = hiddenRes.lastContent || "";
    expect(hiddenText).toContain("Sam *(removed)*");
    expect(hiddenText).toContain("1 trick");
    expect(hiddenText).not.toContain("♠Q");
    expect(hiddenRes.persistCount).toBe(0);

    // Summary with showcards:true
    const shownRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      member: createMember({ id: "user-1", username: "alex", displayName: "Alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "summary",
        booleans: { showcards: true },
      },
    });
    const shownText = shownRes.lastContent || "";
    expect(shownText).toContain("Alex: ♠Q");
    expect(shownText).toContain("Trick #1");
  });

  test("undo restores only the last collected trick and rejects a second undo", async () => {
    const gameData = makeTrickGame();
    gameData.gameBoard.push(createCard({ id: "t1-c1", name: "♠Q", origin: "Main" }));
    Tricks.collectTrick(gameData, {
      winnerUserId: "user-1",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });

    gameData.gameBoard.push(createCard({ id: "t2-c1", name: "♠K", origin: "Main" }));
    Tricks.collectTrick(gameData, {
      winnerUserId: "user-2",
      actor: { id: "user-2", username: "sam", displayName: "Sam" },
    });

    const undo1 = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: { subcommandGroup: "trick", subcommand: "undo" },
    });
    const afterUndo1 = undo1.saved;
    expect(afterUndo1.gameBoard.map((c) => c.id)).toEqual(["t2-c1"]);
    expect(Tricks.tricksWonCount(afterUndo1, "user-2")).toBe(0);
    expect(Tricks.tricksWonCount(afterUndo1, "user-1")).toBe(1);
    expect(afterUndo1.tricks.lastCollect).toBeNull();

    // Second undo is rejected ephemerally
    const undo2 = await runSlashCommand(CardsCommand, {
      gameData: afterUndo1,
      user: createUser({ id: "user-1", username: "alex" }),
      options: { subcommandGroup: "trick", subcommand: "undo" },
    });
    expect(undo2.lastPayload?.flags).toBe(MessageFlags.Ephemeral);
    expect(undo2.persistCount).toBe(0);
  });

  test("endround returns trick and board cards to origin decks across multiple decks, reshuffles, and increments round", async () => {
    const gameData = makeTrickGame();
    const taskCard = gameData.decks[1].allCards[0];
    // Put a task card in Alex's playArea — endround must NOT remove playArea cards
    const playAreaTask = createCard({ id: "pa-task", name: "My Task", origin: "Tasks" });
    gameData.players[0].playArea.push(playAreaTask);

    // Trick 1 has cards from Main and Tasks
    gameData.gameBoard.push(
      createCard({ id: "c-spade-q", name: "♠Q", origin: "Main" }),
      taskCard
    );
    Tricks.collectTrick(gameData, {
      winnerUserId: "user-1",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });

    // Stray card left on board
    gameData.gameBoard.push(createCard({ id: "c-spade-k", name: "♠K", origin: "Main" }));

    const res = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: { subcommandGroup: "trick", subcommand: "endround" },
    });

    const saved = res.saved;
    expect(saved.gameBoard).toEqual([]);
    expect(saved.tricks.round).toBe(2);
    expect(saved.tricks.won).toEqual({});
    expect(saved.tricks.lastCollect).toBeNull();
    // Main had 1 draw card (c5) + 2 returned (♠Q, ♠K) = 3
    expect(saved.decks[0].piles.draw.cards).toHaveLength(3);
    // Tasks had 0 draw cards + 1 returned (taskCard) = 1
    expect(saved.decks[1].piles.draw.cards.map((c) => c.id)).toEqual(["task-1"]);
    // Play area task survived
    expect(saved.players[0].playArea.map((c) => c.id)).toEqual(["pa-task"]);

    const reply = res.lastContent || "";
    expect(reply).toContain("Round 1 Trick Summary");
    expect(reply).toContain("Starting **Round 2**");

    const lastHistory = saved.history[saved.history.length - 1];
    expect(lastHistory.action.type).toBe(Tricks.TRICK_ACTION_TYPES.END_ROUND);
    expect(lastHistory.details.round).toBe(1);
    expect(lastHistory.details.nextRound).toBe(2);
  });

  test("setup lead:winner enables winner-leads ping on collect", async () => {
    const gameData = makeTrickGame();
    const setupRes = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "setup",
        strings: { lead: "winner" },
      },
    });
    const configured = setupRes.saved;
    expect(configured.tricks.leadWinner).toBe(true);

    configured.gameBoard.push(createCard({ id: "b1", name: "♠A", origin: "Main" }));
    const collectRes = await runSlashCommand(CardsCommand, {
      gameData: configured,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "trick",
        subcommand: "collect",
        users: { winner: createUser({ id: "user-3", username: "jo" }) },
      },
    });
    expect(collectRes.lastContent).toContain("<@user-3>, you lead next!");
  });

  test("existing games without gameData.tricks work unchanged", () => {
    const legacyGame = createActiveGame();
    delete legacyGame.tricks;

    expect(Tricks.isTricksActive(legacyGame)).toBe(false);
    expect(Tricks.tricksWonCount(legacyGame, "user-1")).toBe(0);
    expect(Tricks.readTricksState(legacyGame).round).toBe(1);
    expect(legacyGame.tricks).toBeUndefined();

    const snap = snapshotFromGameData(legacyGame, {
      channelId: "ch-1",
      guildId: "g-1",
      userId: "user-1",
    });
    expect(snap.tricks.active).toBe(false);
    expect(snap.tricks.canCollect).toBe(false);
    expect(snap.tricks.canUndo).toBe(false);
    expect(snap.otherPlayers[0].tricksWon).toBe(0);
    expect(snap.status.players[0].tricksWon).toBe(0);
  });

  test("visual actions collect_trick and undo_trick work end-to-end and serialize concurrent collects", async () => {
    expect(parseVisualActionBody({ action: "collect_trick" }).error).toBe("missing_winner");
    expect(
      parseVisualActionBody({
        action: "collect_trick",
        winnerUserId: "user-2",
        source: "board",
      })
    ).toEqual({
      action: "collect_trick",
      winnerUserId: "user-2",
      source: "board",
      requestId: null,
    });
    expect(parseVisualActionBody({ action: "undo_trick" })).toEqual({
      action: "undo_trick",
      requestId: null,
    });

    const gameData = makeTrickGame();
    CardMoves.playFromHand(gameData, {
      player: gameData.players[0],
      cardId: "c-spade-q",
      destination: "gameboard",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });

    let stored = structuredClone(gameData);
    const getGameData = async () => structuredClone(stored);
    const gameStore = {
      upsertGameData: (_g, _c, _ch, next) => {
        stored = structuredClone(next);
      },
    };

    // Concurrent collects on the same channel: one succeeds, one gets 409 empty_board
    const [r1, r2] = await Promise.all([
      runVisualCardAction({
        action: "collect_trick",
        winnerUserId: "user-2",
        user: { id: "user-1", username: "alex", global_name: "Alex" },
        guildId: "guild-1",
        channelId: "channel-concurrent-tricks",
        getGameData,
        gameStore,
      }),
      runVisualCardAction({
        action: "collect_trick",
        winnerUserId: "user-1",
        user: { id: "user-2", username: "sam", global_name: "Sam" },
        guildId: "guild-1",
        channelId: "channel-concurrent-tricks",
        getGameData,
        gameStore,
      }),
    ]);
    await drainLockedVisualActions();

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const winnerRes = r1.status === 200 ? r1 : r2;
    expect(winnerRes.body.tricks.active).toBe(true);
    expect(winnerRes.body.tricks.canUndo).toBe(true);
    expect(winnerRes.body.tricks.canCollect).toBe(false);
    // Face-down trick cards are NOT leaked in snapshot
    expect(JSON.stringify(winnerRes.body.tricks)).not.toContain("c-spade-q");

    // Undo via visual action
    const undoRes = await runVisualCardAction({
      action: "undo_trick",
      user: { id: "user-1", username: "alex", global_name: "Alex" },
      guildId: "guild-1",
      channelId: "channel-concurrent-tricks",
      getGameData,
      gameStore,
    });
    await drainLockedVisualActions();
    expect(undoRes.status).toBe(200);
    expect(undoRes.body.tricks.canUndo).toBe(false);
    expect(undoRes.body.tricks.canCollect).toBe(true);
    expect(undoRes.body.gameBoard).toHaveLength(1);
  });

  test("mock session supports collect_trick and undo_trick", async () => {
    const session = createMockGameSession();
    const before = session.getSnapshot({ fixture: "populated" });
    expect(before.status).toBe(200);
    expect(before.body.tricks.canCollect).toBe(true);

    const winnerId = before.body.otherPlayers[0].userId;
    const collected = await session.applyAction({
      fixture: "populated",
      action: "collect_trick",
      winnerUserId: winnerId,
    });
    expect(collected.status).toBe(200);
    expect(collected.body.gameBoard).toEqual([]);
    expect(collected.body.tricks.canUndo).toBe(true);
    expect(collected.body.otherPlayers[0].tricksWon).toBe(1);

    const undone = await session.applyAction({
      fixture: "populated",
      action: "undo_trick",
    });
    expect(undone.status).toBe(200);
    expect(undone.body.gameBoard.length).toBeGreaterThan(0);
    expect(undone.body.tricks.canUndo).toBe(false);
    expect(undone.body.otherPlayers[0].tricksWon).toBe(0);
  });

  test("/cards deck recall clears cards of that deck from gameBoard and tricks piles", async () => {
    const gameData = makeTrickGame();
    gameData.gameBoard.push(createCard({ id: "c-spade-q", name: "♠Q", origin: "Main" }));
    Tricks.collectTrick(gameData, {
      winnerUserId: "user-1",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    gameData.gameBoard.push(createCard({ id: "c-spade-k", name: "♠K", origin: "Main" }));

    const res = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "deck",
        subcommand: "recall",
        strings: { deck: "Main" },
      },
    });
    const saved = res.saved;
    expect(saved.gameBoard).toEqual([]);
    expect(Tricks.tricksWonCount(saved, "user-1")).toBe(0);
    expect(saved.tricks.lastCollect).toBeNull();
  });

  test("GameFormatter.GameStatusV2 includes Tricks column only when tricks are active", async () => {
    const TableRenderer = require("../modules/TableRenderer");
    const Formatter = require("../modules/GameFormatter");
    const captured = [];
    const origCalc = TableRenderer.calculateRequiredDimensions;
    const origGen = TableRenderer.prototype.generateTable;
    const origBuf = TableRenderer.prototype.renderToBuffer;
    TableRenderer.calculateRequiredDimensions = (columns, data) => {
      captured.push({ columns, data });
      return { canvasWidth: 100, canvasHeight: 100 };
    };
    TableRenderer.prototype.generateTable = async () => {};
    TableRenderer.prototype.renderToBuffer = async () => Buffer.from("png");

    try {
      const guild = { members: { cache: new Map() } };
      const gameData = makeTrickGame();
      await Formatter.GameStatusV2(gameData, guild, "bot-id");
      expect(captured[0].columns.map((c) => c.title)).not.toContain("Tricks");

      gameData.gameBoard.push(createCard({ id: "b1", name: "♠A", origin: "Main" }));
      Tricks.collectTrick(gameData, {
        winnerUserId: "user-2",
        actor: { id: "user-1", username: "alex", displayName: "Alex" },
      });

      await Formatter.GameStatusV2(gameData, guild, "bot-id");
      const cols = captured[1].columns.map((c) => c.title);
      const tricksIdx = cols.indexOf("Tricks");
      expect(tricksIdx).toBeGreaterThan(-1);
      // Player rows: Alex=0, Sam=1, Jo=0, Kim=0; Totals row=1
      expect(captured[1].data[0][tricksIdx].value).toBe("0");
      expect(captured[1].data[1][tricksIdx].value).toBe("1");
      expect(captured[1].data[4][tricksIdx].value).toBe("1");
    } finally {
      TableRenderer.calculateRequiredDimensions = origCalc;
      TableRenderer.prototype.generateTable = origGen;
      TableRenderer.prototype.renderToBuffer = origBuf;
    }
  });

  test("long /cards trick summary showcards:true (26 tricks, 4 players, long names) splits under 2000 chars", async () => {
    const players = [
      createPlayer({ userId: "p1", name: "Commander Alexandra Vance", order: 0 }),
      createPlayer({ userId: "p2", name: "Navigator Bartholomew Sterling", order: 1 }),
      createPlayer({ userId: "p3", name: "Engineer Clementine Hawthorne", order: 2 }),
      createPlayer({ userId: "p4", name: "Specialist Demetrius Kensington", order: 3 }),
    ];
    const mainDeck = createDeck({ name: "Main", draw: [], discard: [] });
    const gameData = createActiveGame({
      name: "Long Crew Stress",
      players,
      decks: [mainDeck],
      gameBoard: [],
    });

    const suits = ["Spades", "Hearts", "Diamonds", "Clubs"];
    for (let t = 1; t <= 26; t++) {
      for (let p = 0; p < 4; p++) {
        const card = createCard({
          id: `t${t}-p${p}`,
          name: `Card ${t}-${p + 1} of ${suits[(t + p) % 4]}`,
          origin: "Main",
        });
        gameData.gameBoard.push(card);
        gameData.history.push({
          id: `h-${t}-${p}`,
          timestamp: new Date().toISOString(),
          actor: {
            userId: players[p].userId,
            username: players[p].name,
            displayName: players[p].name,
          },
          action: { category: "card", type: "play" },
          summary: `${players[p].name} played ${card.name} to Game Board`,
          details: {
            cardId: card.id,
            cardName: card.name,
            destination: "Game Board",
            destinationType: "gameboard",
          },
        });
      }
      const winner = players[(t - 1) % 4];
      const collected = Tricks.collectTrick(gameData, {
        winnerUserId: winner.userId,
        actor: {
          id: players[0].userId,
          username: players[0].name,
          displayName: players[0].name,
        },
      });
      expect(collected.ok).toBe(true);
    }

    const fullSummary = Tricks.formatTrickSummary(gameData, { showCards: true });
    expect(fullSummary.content.length).toBeGreaterThan(2000);

    const res = await runSlashCommand(CardsCommand, {
      gameData,
      user: createUser({ id: "p1", username: "p1" }),
      member: createMember({ id: "p1", username: "p1", displayName: players[0].name }),
      members: players.map((p) =>
        createMember({ id: p.userId, username: p.userId, displayName: p.name })
      ),
      options: {
        subcommandGroup: "trick",
        subcommand: "summary",
        booleans: { showcards: true },
      },
    });

    expect(res.replies).toHaveLength(1);
    expect(res.followUps.length).toBeGreaterThan(0);
    const allMessages = [
      res.replies[0].content,
      ...res.followUps.map((f) => f.content),
    ];
    for (const msg of allMessages) {
      expect(msg.length).toBeGreaterThan(0);
      expect(msg.length).toBeLessThanOrEqual(2000);
    }
    const combined = allMessages.join("\n");
    expect(combined).toContain("Round 1 Trick Summary");
    expect(combined).toContain("26 tricks won");
    expect(combined).toContain("Trick #1:");
    expect(combined).toContain("Trick #26:");

    // Edge case: single line longer than maxLength still chunks safely
    const giantLine = "x".repeat(4500);
    const giantChunks = Tricks.splitDiscordChunks(giantLine, 1950);
    expect(giantChunks).toHaveLength(3);
    expect(giantChunks.every((c) => c.length <= 1950)).toBe(true);
    expect(giantChunks.join("")).toBe(giantLine);
  });

  test("board attribution matches details.cardIds from multi-card board moves/flips", () => {
    const gameData = makeTrickGame();
    const c1 = createCard({ id: "flip-1", name: "♠A", origin: "Main" });
    const c2 = createCard({ id: "flip-2", name: "♥K", origin: "Main" });
    gameData.gameBoard.push(c1, c2);
    gameData.history.push({
      id: "h-multi-1",
      timestamp: new Date().toISOString(),
      actor: { userId: "user-3", username: "jo", displayName: "Jo" },
      action: { category: "card", type: "flip" },
      summary: "Jo flipped 2 cards to Game Board",
      details: {
        cardIds: ["flip-1", "flip-2"],
        destination: "Game Board",
        destinationType: "gameboard",
      },
    });

    const preview = Tricks.previewCurrentTrick(gameData);
    expect(preview.cards).toHaveLength(2);
    expect(preview.cards[0].playedBy).toBe("user-3");
    expect(preview.cards[0].playedByName).toBe("Jo");
    expect(preview.cards[1].playedBy).toBe("user-3");
    expect(preview.cards[1].playedByName).toBe("Jo");
  });

  test("/cards deck remove and /cards deck prune clear board and trick piles for that deck", async () => {
    // /cards deck remove
    const removeGame = makeTrickGame();
    removeGame.gameBoard.push(createCard({ id: "c-spade-q", name: "♠Q", origin: "Main" }));
    Tricks.collectTrick(removeGame, {
      winnerUserId: "user-1",
      actor: { id: "user-1", username: "alex", displayName: "Alex" },
    });
    removeGame.gameBoard.push(
      createCard({ id: "c-spade-k", name: "♠K", origin: "Main" }),
      createCard({ id: "task-keep", name: "Task: ♠Q", origin: "Tasks" })
    );

    const removeRes = await runSlashCommand(CardsCommand, {
      gameData: removeGame,
      user: createUser({ id: "user-1", username: "alex" }),
      options: {
        subcommandGroup: "deck",
        subcommand: "remove",
        strings: { deckname: "Main", confirm: "delete" },
      },
    });
    expect(removeRes.saved.decks.map((d) => d.name)).toEqual(["Tasks"]);
    expect(removeRes.saved.gameBoard.map((c) => c.id)).toEqual(["task-keep"]);
    expect(Tricks.tricksWonCount(removeRes.saved, "user-1")).toBe(0);
    expect(removeRes.saved.tricks.lastCollect).toBeNull();

    // /cards deck prune
    const DeckPrune = require("../subcommands/cards/deckprune");
    const origPaginated = DeckPrune.paginatedCardSelection;
    DeckPrune.paginatedCardSelection = async () => ["c-spade-q"];
    try {
      const pruneGame = makeTrickGame();
      pruneGame.gameBoard.push(createCard({ id: "c-spade-q", name: "♠Q", origin: "Main" }));
      Tricks.collectTrick(pruneGame, {
        winnerUserId: "user-2",
        actor: { id: "user-1", username: "alex", displayName: "Alex" },
      });
      pruneGame.gameBoard.push(
        createCard({ id: "c-spade-k", name: "♠K", origin: "Main" }),
        createCard({ id: "task-keep", name: "Task: ♠Q", origin: "Tasks" })
      );

      const pruneRes = await runSlashCommand(CardsCommand, {
        gameData: pruneGame,
        user: createUser({ id: "user-1", username: "alex" }),
        member: createMember({ id: "user-1", username: "alex", displayName: "Alex" }),
        options: {
          subcommandGroup: "deck",
          subcommand: "prune",
          strings: { deck: "Main" },
        },
      });
      expect(pruneRes.saved.gameBoard.map((c) => c.id)).toEqual(["task-keep"]);
      expect(Tricks.tricksWonCount(pruneRes.saved, "user-2")).toBe(0);
      expect(pruneRes.saved.tricks.lastCollect).toBeNull();
      expect(pruneRes.saved.decks[0].allCards.some((c) => c.id === "c-spade-q")).toBe(false);
    } finally {
      DeckPrune.paginatedCardSelection = origPaginated;
    }
  });
});
