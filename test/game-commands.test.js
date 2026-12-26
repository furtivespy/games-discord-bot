const { describe, expect, test } = require("bun:test");
const Game = require("../slashcommands/genericgame/game");
const {
  collectedReplyText,
  createActiveGame,
  createUser,
  withBggStub,
  withHarness,
} = require("./helpers/harness");

async function runGame(harness) {
  const command = new Game(harness.client);
  await command.execute(harness.interaction);
}

describe("/game command handlers", () => {
  test("help replies with the table how-to from /help", async () => {
    await withHarness(
      { options: { subcommand: "help" } },
      async (harness) => {
        await runGame(harness);
        const bodies = collectedReplyText(harness);
        expect(bodies).toContain("/game newgame");
        expect(bodies).toContain("Create a game session");
        expect(harness.calls.followUp).toHaveLength(0);
      }
    );
  });

  test("next notifies the following player in turn order", async () => {
    await withHarness(
      {
        gameData: createActiveGame(),
        options: { subcommand: "next" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.calls.reply[0].content).toBe("<@user-2>, it's your turn!");
      }
    );
  });

  test("next wraps around and respects reverse order", async () => {
    await withHarness(
      {
        user: createUser({ id: "user-2", username: "Bob" }),
        gameData: createActiveGame({ reverseOrder: true }),
        options: { subcommand: "next" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.calls.reply[0].content).toBe("<@user-1>, it's your turn!");
      }
    );
  });

  test("next rejects a user who is not in the game", async () => {
    await withHarness(
      {
        user: createUser({ id: "user-99", username: "Spectator" }),
        gameData: createActiveGame(),
        options: { subcommand: "next" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("You're not playing in this game!");
      }
    );
  });

  test("reverse toggles turn order and persists history", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ reverseOrder: false }),
        options: { subcommand: "reverse" },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.reverseOrder).toBe(true);
        expect(harness.lastContent()).toContain("reversed");
        expect(saved.history.at(-1).action.type).toBe("reverse");
      }
    );
  });

  test("delete without confirm does not touch the game", async () => {
    await withHarness(
      {
        gameData: createActiveGame(),
        options: { subcommand: "delete", strings: { confirm: "nope" } },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("Nothing Deleted...");
        expect((await harness.getSavedGame()).isdeleted).toBe(false);
      }
    );
  });

  test("delete with confirm marks the game deleted", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ name: "Doomed" }),
        options: { subcommand: "delete", strings: { confirm: "delete" } },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.isdeleted).toBe(true);
        expect(harness.lastContent()).toBe("Game Deleted!?");
        expect(saved.history.some((entry) => entry.action.type === "delete")).toBe(
          true
        );
      }
    );
  });

  test("status reports no game when the channel is empty", async () => {
    await withHarness(
      { options: { subcommand: "status" } },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("No game in progress!");
      }
    );
  });

  test("status posts a game status reply for an active game", async () => {
    await withHarness(
      {
        gameData: createActiveGame(),
        options: { subcommand: "status" },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(harness.calls.deferReply).toHaveLength(1);
        expect(saved.lastStatusMessageId).toBe("chat-1");
        expect(saved.players).toHaveLength(2);
        expect(saved.isdeleted).toBe(false);
        expect(harness.persistCalls.length).toBeGreaterThanOrEqual(1);
      }
    );
  });

  test("historyadd appends a manual note", async () => {
    await withHarness(
      {
        gameData: createActiveGame(),
        options: {
          subcommand: "historyadd",
          strings: { text: "end of round 1" },
        },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(harness.lastContent()).toContain('Added to history: "end of round 1"');
        expect(saved.history.at(-1)).toMatchObject({
          action: { category: "game", type: "note" },
          summary: expect.stringContaining("end of round 1"),
        });
      }
    );
  });

  test("historyadd rejects an empty channel", async () => {
    await withHarness(
      {
        options: {
          subcommand: "historyadd",
          strings: { text: "should fail" },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("No active game");
      }
    );
  });

  test("playarea turns the personal play-area setting on", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ playToPlayArea: false }),
        options: { subcommand: "playarea", strings: { mode: "on" } },
      },
      async (harness) => {
        await runGame(harness);
        expect(await harness.getSavedGame()).toMatchObject({ playToPlayArea: true });
        expect(harness.lastContent()).toContain("ON");
      }
    );
  });

  test("winner defers before the game load finishes", async () => {
    const alice = createUser({ id: "user-1", username: "Alice" });
    await withHarness(
      {
        gameData: createActiveGame({ name: "Final Table" }),
        options: { subcommand: "winner", users: { player1: alice } },
      },
      async (harness) => {
        let releaseLoad;
        const gate = new Promise((resolve) => {
          releaseLoad = resolve;
        });
        const orig = harness.client.getGameDataV2.bind(harness.client);
        harness.client.getGameDataV2 = async (...args) => {
          await gate;
          return orig(...args);
        };

        const run = runGame(harness);
        expect(harness.interaction.deferred).toBe(true);
        expect(harness.calls.editReply).toHaveLength(0);
        expect(harness.calls.reply).toHaveLength(0);

        releaseLoad();
        await run;
        expect(harness.calls.editReply[0].embeds[0].data.title).toContain("Alice");
      }
    );
  });

  test("winner records matching players and replies with an embed", async () => {
    const alice = createUser({ id: "user-1", username: "Alice" });
    await withHarness(
      {
        gameData: createActiveGame({ name: "Final Table" }),
        options: { subcommand: "winner", users: { player1: alice } },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.winner).toEqual(["user-1"]);
        expect(harness.calls.deferReply).toHaveLength(1);
        expect(harness.calls.reply).toHaveLength(0);
        expect(harness.calls.editReply[0].embeds[0].data.title).toContain("Alice");
        expect(harness.calls.editReply[0].embeds[0].data.description).toBe(
          "For winning Final Table"
        );
      }
    );
  });

  test("newgame rejects a non-numeric game id without calling BGG", async () => {
    await withHarness(
      {
        options: {
          subcommand: "newgame",
          strings: { game: "not-an-id" },
          users: { player1: createUser() },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("Please provide a game name or ID");
        expect(await harness.getSavedGame()).toBeNull();
      }
    );
  });

  test("newgame on an existing channel only stores the BGG id", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ name: "Already Going" }),
        options: {
          subcommand: "newgame",
          strings: { game: "13" },
          users: { player1: createUser() },
        },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.bggGameId).toBe("13");
        expect(saved.players).toHaveLength(2);
        expect(harness.lastContent()).toContain("existing game");
      }
    );
  });

  test("newgame creates players and stubs BGG at the module boundary", async () => {
    await withBggStub(
      {
        CreateAndLoad: async () => ({
          embeds: [{ title: "Stubbed Catan" }],
          attachments: [],
          otherAttachments: [],
          LoadEmbeds: async () => {},
        }),
      },
      async () => {
        await withHarness(
          {
            options: {
              subcommand: "newgame",
              strings: { game: "13" },
              users: {
                player1: createUser({ id: "user-1", username: "Alice" }),
                player2: createUser({ id: "user-2", username: "Bob" }),
              },
            },
          },
          async (harness) => {
            await runGame(harness);
            const saved = await harness.getSavedGame();
            expect(saved.isdeleted).toBe(false);
            expect(saved.bggGameId).toBe("13");
            expect(saved.isCustomGame).toBe(false);
            expect(saved.players).toHaveLength(2);
            expect(saved.players.map((player) => player.userId).sort()).toEqual([
              "user-1",
              "user-2",
            ]);
            expect(harness.calls.editReply[0].content).toBe("New Game Created!");
            expect(harness.calls.editReply[0].embeds[0].title).toBe("Stubbed Catan");
          }
        );
      }
    );
  });

  test("newgame with customname creates a session without calling BGG", async () => {
    await withBggStub(
      {
        CreateAndLoad: async () => {
          throw new Error("BGG should not be called for custom games");
        },
        Search: async () => {
          throw new Error("BGG search should not run on custom newgame");
        },
      },
      async () => {
        await withHarness(
          {
            options: {
              subcommand: "newgame",
              strings: { customname: "My Prototype v3" },
              users: {
                player1: createUser({ id: "user-1", username: "Alice" }),
                player2: createUser({ id: "user-2", username: "Bob" }),
              },
            },
          },
          async (harness) => {
            await runGame(harness);
            const saved = await harness.getSavedGame();
            expect(saved.isdeleted).toBe(false);
            expect(saved.isCustomGame).toBe(true);
            expect(saved.bggGameId).toBeNull();
            expect(saved.name).toBe("My Prototype v3");
            expect(saved.players).toHaveLength(2);
            expect(harness.calls.editReply[0].content).toBe("New Game Created!");
            const embed = harness.calls.editReply[0].embeds[0];
            const data = embed.toJSON();
            expect(data.title).toBe("My Prototype v3");
            expect(data.description).toContain("Custom game");
            expect(data.description).toContain("not on BoardGameGeek");
            expect(data.url).toBeUndefined();
          }
        );
      }
    );
  });

  test("newgame refuses BGG and custom name together", async () => {
    await withBggStub(
      {
        CreateAndLoad: async () => {
          throw new Error("BGG should not be called when both options are set");
        },
      },
      async () => {
        await withHarness(
          {
            options: {
              subcommand: "newgame",
              strings: { game: "13", customname: "My Prototype v3" },
              users: { player1: createUser() },
            },
          },
          async (harness) => {
            await runGame(harness);
            expect(harness.lastContent()).toContain("not both");
            expect(await harness.getSavedGame()).toBeNull();
          }
        );
      }
    );
  });

  test("newgame refuses an empty custom name", async () => {
    await withHarness(
      {
        options: {
          subcommand: "newgame",
          strings: { customname: "   " },
          users: { player1: createUser() },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("1-100");
        expect(await harness.getSavedGame()).toBeNull();
      }
    );
  });

  test("newgame refuses when neither BGG game nor custom name is set", async () => {
    await withHarness(
      {
        options: {
          subcommand: "newgame",
          users: { player1: createUser() },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("BGG game or a custom name");
        expect(await harness.getSavedGame()).toBeNull();
      }
    );
  });

  test("newgame on an existing channel stores a custom name without a BGG id", async () => {
    await withBggStub(
      {
        CreateAndLoad: async () => {
          throw new Error("BGG should not be called for custom games");
        },
      },
      async () => {
        await withHarness(
          {
            gameData: createActiveGame({ name: "Already Going", bggGameId: "13" }),
            options: {
              subcommand: "newgame",
              strings: { customname: "My Prototype v3" },
              users: { player1: createUser() },
            },
          },
          async (harness) => {
            await runGame(harness);
            const saved = await harness.getSavedGame();
            expect(saved.isCustomGame).toBe(true);
            expect(saved.bggGameId).toBeNull();
            expect(saved.name).toBe("My Prototype v3");
            expect(saved.players).toHaveLength(2);
            expect(harness.lastContent()).toContain("custom name");
          }
        );
      }
    );
  });

  test("newgame autocomplete uses a stubbed BGG search", async () => {
    await withBggStub(
      {
        Search: async (query) => {
          expect(query).toBe("catan");
          return [{ name: "Catan (1995)", value: "13" }];
        },
      },
      async () => {
        await withHarness(
          {
            isAutocomplete: true,
            options: {
              subcommand: "newgame",
              strings: { game: "catan" },
            },
          },
          async (harness) => {
            await runGame(harness);
            expect(harness.calls.respond[0]).toEqual([
              { name: "Catan (1995)", value: "13" },
            ]);
          }
        );
      }
    );
  });

  test("reverse persists through GameStore SQLite in the temp data dir", async () => {
    await withHarness(
      {
        useGameStore: true,
        gameData: createActiveGame({ reverseOrder: false }),
        options: { subcommand: "reverse" },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.reverseOrder).toBe(true);
        expect(saved.history.at(-1).action.type).toBe("reverse");
      }
    );
  });

  test("newgame defaults activePlayerId to Player 1 (order 0)", async () => {
    const alice = createUser({ id: "user-1", username: "Alice" });
    const bob = createUser({ id: "user-2", username: "Bob" });
    await withHarness(
      {
        options: {
          subcommand: "newgame",
          strings: { customname: "Turn Test" },
          users: { player1: alice, player2: bob },
        },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        const firstPlayer = saved.players.find((p) => p.order === 0);
        expect(firstPlayer).toBeDefined();
        expect(saved.activePlayerId).toBe(firstPlayer.userId);
      }
    );
  });

  test("next advances and persists tracked activePlayerId regardless of caller", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    await withHarness(
      {
        user: bob,
        gameData: createActiveGame({ activePlayerId: "user-1" }),
        options: { subcommand: "next" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.calls.reply[0].content).toBe("<@user-2>, it's your turn!");
        const saved = await harness.getSavedGame();
        expect(saved.activePlayerId).toBe("user-2");
        expect(saved.history.at(-1).action).toEqual({
          category: "game",
          type: "advance",
        });
      }
    );
  });

  test("next replies before refreshing pinned status so slow pin updates do not block Discord ack", async () => {
    const GameStatusHelper = require("../modules/GameStatusHelper");
    const order = [];
    const origRefresh = GameStatusHelper.refreshPinnedStatusAfterGameSave;
    GameStatusHelper.refreshPinnedStatusAfterGameSave = async (
      _client,
      _ctx,
      _data,
      options = {}
    ) => {
      if (options?.skipPinnedRefresh) return;
      order.push("refreshPin");
    };
    try {
      await withHarness(
        {
          gameData: createActiveGame({
            activePlayerId: "user-1",
            pinnedStatusMode: "on",
          }),
          options: { subcommand: "next" },
        },
        async (harness) => {
          const origReply = harness.interaction.reply.bind(harness.interaction);
          harness.interaction.reply = async (payload) => {
            order.push("reply");
            return origReply(payload);
          };
          await runGame(harness);
          expect(order).toEqual(["reply", "refreshPin"]);
          expect(harness.calls.reply[0].content).toBe("<@user-2>, it's your turn!");
        }
      );
    } finally {
      GameStatusHelper.refreshPinnedStatusAfterGameSave = origRefresh;
    }
  });

  test("next falls back to caller when activePlayerId is unset and respects reverseOrder", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    await withHarness(
      {
        user: bob,
        gameData: createActiveGame({ activePlayerId: null, reverseOrder: true }),
        options: { subcommand: "next" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.calls.reply[0].content).toBe("<@user-1>, it's your turn!");
        const saved = await harness.getSavedGame();
        expect(saved.activePlayerId).toBe("user-1");
      }
    );
  });

  test("turn views current active player, assigns a seated player, and clears active turn", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    const outsider = createUser({ id: "user-99", username: "Outsider" });

    // View when unset
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: null }),
        options: { subcommand: "turn" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("No active turn is currently set.");
      }
    );

    // View when set
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-2" }),
        options: { subcommand: "turn" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("It's currently <@user-2>'s turn.");
      }
    );

    // Assign seated player
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-1" }),
        options: { subcommand: "turn", users: { player: bob } },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.activePlayerId).toBe("user-2");
        expect(harness.lastContent()).toContain("<@user-2>, it's your turn!");
      }
    );

    // Reject non-seated target
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-1" }),
        options: { subcommand: "turn", users: { player: outsider } },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("is not in this game");
      }
    );

    // Clear active turn
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-2" }),
        options: { subcommand: "turn", booleans: { clear: true } },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.activePlayerId).toBeNull();
        expect(harness.lastContent()).toContain("Active turn cleared.");
      }
    );

    // Reject both player and clear
    await withHarness(
      {
        gameData: createActiveGame({ activePlayerId: "user-1" }),
        options: {
          subcommand: "turn",
          users: { player: bob },
          booleans: { clear: true },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("not both");
      }
    );
  });

  test("winner clears activePlayerId when game ends", async () => {
    const alice = createUser({ id: "user-1", username: "Alice" });
    await withHarness(
      {
        gameData: createActiveGame({ name: "Final Table", activePlayerId: "user-1" }),
        options: { subcommand: "winner", users: { player1: alice } },
      },
      async (harness) => {
        await runGame(harness);
        const saved = await harness.getSavedGame();
        expect(saved.winner).toEqual(["user-1"]);
        expect(saved.activePlayerId).toBeNull();
      }
    );
  });
});
