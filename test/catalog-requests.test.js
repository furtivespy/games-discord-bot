const { describe, expect, test } = require("bun:test");
const { MessageFlags } = require("discord.js");
const Catalog = require("../slashcommands/genericgame/catalog");
const DeckCatalog = require("../db/deckCatalog.js");
const {
  MAX_PENDING_PER_USER,
  approvePublishRequest,
  createPublishRequest,
  publishToCatalog,
  rejectPublishRequest,
} = require("../db/catalogPublish.js");
const { insertSeededCatalogFixtures } = require("./helpers/catalogFixtures");
const {
  collectedReplyText,
  createActiveGame,
  createCard,
  createDeck,
  createPlayer,
  createUser,
  withHarness,
} = require("./helpers/harness");

const OWNER = createUser({ id: "owner-1", username: "Will" });
const PLAYER = createUser({ id: "123456789012345678", username: "Alice" });
const OTHER_PLAYER = createUser({ id: "234567890123456789", username: "Bob" });

async function runCatalog(harness) {
  const command = new Catalog(harness.client);
  await command.execute(harness.interaction);
}

function sampleDeck(name = "Custom Deck", extra = {}) {
  const deck = createDeck({
    name,
    draw: [
      createCard({
        id: "runtime-1",
        name: "Secret Card Alpha",
        description: "Do not dump in queue",
        origin: name,
        format: "A",
      }),
      createCard({
        id: "runtime-2",
        name: "Secret Card Beta",
        description: "Also private to approve",
        origin: name,
        format: "A",
      }),
    ],
    discard: [],
  });
  return Object.assign(deck, extra);
}

function gameWithDecks(decks) {
  return createActiveGame({
    players: [
      createPlayer({ userId: PLAYER.id, name: PLAYER.username, order: 0 }),
    ],
    decks,
  });
}

describe("catalog publish request DB & logic (FUR-80)", () => {
  test("createPublishRequest snapshots stripped cards + backUrl and enforces limits", async () => {
    await withHarness({}, async (harness) => {
      insertSeededCatalogFixtures();
      const catalog = new DeckCatalog({ dataDir: harness.dataDir });
      try {
        const backUrl = "https://example.test/custom-back.png";
        const deck1 = sampleDeck("Deck One", { backUrl });
        const created1 = createPublishRequest(catalog, {
          id: "deck-one",
          name: "Deck One",
          allCards: deck1.allCards,
          deck: deck1,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });

        expect(created1.ok).toBe(true);
        expect(created1.request.status).toBe("pending");
        expect(created1.request.backUrl).toBe(backUrl);
        expect(created1.request.cards).toHaveLength(2);
        // Runtime id/origin stripped by buildPublishPayload
        expect(created1.request.cards[0].id).toBeUndefined();
        expect(created1.request.cards[0].origin).toBeUndefined();
        // Not inserted into deck_templates
        expect(catalog.hasId("deck-one")).toBe(false);

        // Max 1 pending request per deck (case-insensitive deck name in same channel)
        const dupDeck = createPublishRequest(catalog, {
          id: "deck-one-again",
          name: "Deck One Again",
          allCards: deck1.allCards,
          deck: { ...deck1, name: "deck one" },
          players: [],
          requesterId: OTHER_PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });
        expect(dupDeck.ok).toBe(false);
        expect(dupDeck.code).toBe("pending_deck_limit");

        // Max 3 pending requests per user across different decks
        const deck2 = sampleDeck("Deck Two");
        const deck3 = sampleDeck("Deck Three");
        const deck4 = sampleDeck("Deck Four");
        expect(
          createPublishRequest(catalog, {
            id: "deck-two",
            name: "Deck Two",
            allCards: deck2.allCards,
            deck: deck2,
            players: [],
            requesterId: PLAYER.id,
            guildId: "guild-1",
            channelId: "chan-1",
          }).ok
        ).toBe(true);
        expect(
          createPublishRequest(catalog, {
            id: "deck-three",
            name: "Deck Three",
            allCards: deck3.allCards,
            deck: deck3,
            players: [],
            requesterId: PLAYER.id,
            guildId: "guild-1",
            channelId: "chan-1",
          }).ok
        ).toBe(true);
        expect(catalog.countPendingPublishRequestsForUser(PLAYER.id)).toBe(
          MAX_PENDING_PER_USER
        );

        const fourth = createPublishRequest(catalog, {
          id: "deck-four",
          name: "Deck Four",
          allCards: deck4.allCards,
          deck: deck4,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });
        expect(fourth.ok).toBe(false);
        expect(fourth.code).toBe("pending_user_limit");
      } finally {
        catalog.close();
      }
    });
  });

  test("approvePublishRequest publishes with backUrl, and duplicate on approve marks failed", async () => {
    await withHarness({}, async (harness) => {
      insertSeededCatalogFixtures();
      const catalog = new DeckCatalog({ dataDir: harness.dataDir });
      try {
        const backUrl = "https://example.test/back.png";
        const deck = sampleDeck("Hero Deck", { backUrl });

        const req1 = createPublishRequest(catalog, {
          id: "hero-deck",
          name: "Hero Deck",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });
        expect(req1.ok).toBe(true);

        // Second user in another channel requests the same suggested id/name
        const req2 = createPublishRequest(catalog, {
          id: "hero-deck",
          name: "Hero Deck",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: OTHER_PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-2",
        });
        expect(req2.ok).toBe(true);

        // Approve req1 -> succeeds
        const approved = approvePublishRequest(catalog, {
          requestId: req1.request.id,
          reviewedBy: OWNER.id,
        });
        expect(approved.ok).toBe(true);
        expect(approved.request.status).toBe("approved");
        expect(approved.request.reviewedBy).toBe(OWNER.id);
        expect(approved.template.id).toBe("hero-deck");
        expect(approved.template.name).toBe("Hero Deck");
        expect(approved.template.backUrl).toBe(backUrl);
        expect(approved.template.created_by).toBe(PLAYER.id);
        expect(approved.template.cards).toHaveLength(2);

        // Approving req1 again -> not_pending
        const doubleApprove = approvePublishRequest(catalog, {
          requestId: req1.request.id,
          reviewedBy: OWNER.id,
        });
        expect(doubleApprove.ok).toBe(false);
        expect(doubleApprove.code).toBe("not_pending");

        // Approve req2 -> fails due to duplicate_id and marks request failed
        const failed = approvePublishRequest(catalog, {
          requestId: req2.request.id,
          reviewedBy: OWNER.id,
        });
        expect(failed.ok).toBe(false);
        expect(failed.code).toBe("duplicate_id");
        expect(failed.request.status).toBe("failed");
        expect(failed.request.reason).toMatch(/already exists/i);

        // Requester can now submit a new request for that deck with a new id/name
        const retry = createPublishRequest(catalog, {
          id: "hero-deck-v2",
          name: "Hero Deck V2",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: OTHER_PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-2",
        });
        expect(retry.ok).toBe(true);
      } finally {
        catalog.close();
      }
    });
  });

  test("approvePublishRequest marks failed on duplicate name (case-insensitive) and corrupt snapshot", async () => {
    await withHarness({}, async (harness) => {
      insertSeededCatalogFixtures();
      const catalog = new DeckCatalog({ dataDir: harness.dataDir });
      try {
        const deck = sampleDeck("Shadow Deck");
        const req = createPublishRequest(catalog, {
          id: "shadow-one",
          name: "Shadow Deck",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });
        expect(req.ok).toBe(true);

        // Publish a different id with same display name (different case) before approval
        const direct = publishToCatalog(catalog, {
          id: "shadow-existing",
          name: "shadow deck",
          allCards: deck.allCards,
          deck,
          players: [],
          createdBy: OWNER.id,
        });
        expect(direct.ok).toBe(true);

        const failed = approvePublishRequest(catalog, {
          requestId: req.request.id,
          reviewedBy: OWNER.id,
        });
        expect(failed.ok).toBe(false);
        expect(failed.code).toBe("duplicate_name");
        expect(failed.request.status).toBe("failed");
        expect(catalog.hasId("shadow-one")).toBe(false);

        // Corrupt snapshot row -> marks failed without throwing
        const reqCorrupt = createPublishRequest(catalog, {
          id: "corrupt-test",
          name: "Corrupt Test",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });
        catalog.db
          .query(`UPDATE deck_publish_requests SET snapshot = ? WHERE id = ?`)
          .run("{bad-json", reqCorrupt.request.id);

        const corruptResult = approvePublishRequest(catalog, {
          requestId: reqCorrupt.request.id,
          reviewedBy: OWNER.id,
        });
        expect(corruptResult.ok).toBe(false);
        expect(corruptResult.code).toBe("invalid_snapshot");
        expect(corruptResult.request.status).toBe("failed");
      } finally {
        catalog.close();
      }
    });
  });

  test("rejectPublishRequest marks rejected with optional reason", async () => {
    await withHarness({}, async (harness) => {
      insertSeededCatalogFixtures();
      const catalog = new DeckCatalog({ dataDir: harness.dataDir });
      try {
        const deck = sampleDeck("Reject Me");
        const created = createPublishRequest(catalog, {
          id: "reject-me",
          name: "Reject Me",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-1",
        });

        const rejected = rejectPublishRequest(catalog, {
          requestId: created.request.id,
          reviewedBy: OWNER.id,
          reason: "Needs better card descriptions",
        });
        expect(rejected.ok).toBe(true);
        expect(rejected.request.status).toBe("rejected");
        expect(rejected.request.reason).toBe("Needs better card descriptions");
        expect(catalog.hasId("reject-me")).toBe(false);
      } finally {
        catalog.close();
      }
    });
  });
});

describe("/catalog request, queue, approve, reject commands (FUR-80)", () => {
  test("non-owner can use /catalog request (and autocomplete) but is blocked from all owner subcommands", async () => {
    const ownerSubcommands = [
      "list",
      "show",
      "disable",
      "enable",
      "publish",
      "setback",
      "queue",
      "approve",
      "reject",
    ];
    for (const subcommand of ownerSubcommands) {
      await withHarness(
        { user: PLAYER, options: { subcommand } },
        async (harness) => {
          await runCatalog(harness);
          expect(harness.lastContent()).toBe(
            "You do not have permission to use this command. (Bot Owner Only)"
          );
        }
      );
      await withHarness(
        {
          user: PLAYER,
          isAutocomplete: true,
          options: { subcommand, focused: "" },
        },
        async (harness) => {
          await runCatalog(harness);
          expect(harness.calls.respond[0]).toEqual([]);
        }
      );
    }

    // Non-owner autocomplete for /catalog request returns channel decks
    await withHarness(
      {
        user: PLAYER,
        isAutocomplete: true,
        gameData: gameWithDecks([sampleDeck("My Custom Deck")]),
        options: { subcommand: "request", focused: "Custom" },
      },
      async (harness) => {
        await runCatalog(harness);
        expect(harness.calls.respond[0]).toHaveLength(1);
        expect(harness.calls.respond[0][0].value).toBe("My Custom Deck");
        expect(harness.calls.respond[0][0].name).toContain("My Custom Deck");
      }
    );
  });

  test("full flow: player requests -> owner DMed -> owner views queue (no card dump) -> owner approves -> requester channel notified", async () => {
    const ownerDms = [];
    const channelMessages = [];
    const originChannel = {
      id: "chan-origin",
      name: "table-alpha",
      send: async (msg) => {
        channelMessages.push(msg);
      },
    };
    const fakeChannels = {
      cache: new Map([["chan-origin", originChannel]]),
      fetch: async (id) => (id === "chan-origin" ? originChannel : null),
    };
    const fakeGuilds = {
      cache: new Map([["guild-1", { id: "guild-1", name: "Game Night" }]]),
    };
    const fakeUsers = {
      fetch: async (id) => ({
        id,
        username: id === PLAYER.id ? "Alice" : "Will",
        send: async (msg) => {
          ownerDms.push({ to: id, msg });
        },
      }),
    };

    const backUrl = "https://example.test/dragon-back.png";
    const deck = sampleDeck("Dragon Deck", { backUrl });

    await withHarness(
      {
        user: PLAYER,
        guildId: "guild-1",
        channelId: "chan-origin",
        channelName: "table-alpha",
        gameData: gameWithDecks([deck]),
        options: {
          subcommand: "request",
          strings: {
            deck: "Dragon Deck",
            id: "dragon-deck",
            name: "Dragon Deck",
          },
        },
        clientExtras: {
          users: fakeUsers,
          channels: fakeChannels,
          guilds: fakeGuilds,
        },
      },
      async (harness) => {
        insertSeededCatalogFixtures();

        // 1. Player submits request
        await runCatalog(harness);
        const requestReply = collectedReplyText(harness);
        expect(requestReply).toContain("Queued publish request `#1`");
        expect(requestReply).toContain("Dragon Deck");
        expect(requestReply).toContain("dragon-deck");
        expect(requestReply).toContain(backUrl);
        expect(harness.calls.reply[0].flags).toBe(MessageFlags.Ephemeral);

        // Owner received a one-line DM with mentions disabled
        expect(ownerDms).toHaveLength(1);
        expect(ownerDms[0].to).toBe(OWNER.id);
        expect(ownerDms[0].msg.content).toContain("#1");
        expect(ownerDms[0].msg.content).toContain("Dragon Deck");
        expect(ownerDms[0].msg.allowedMentions).toEqual({ parse: [] });

        // Still not in deck_templates
        const catalogCheck = new DeckCatalog({ dataDir: harness.dataDir });
        expect(catalogCheck.hasId("dragon-deck")).toBe(false);
        catalogCheck.close();

        // 2. Owner views /catalog queue — summary only, resolves snowflake display name, no card dump
        const queueInteraction = Object.assign({}, harness.interaction, {
          user: OWNER,
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "queue",
          },
        });
        harness.calls.reply.length = 0;
        harness.calls.editReply.length = 0;
        harness.calls.deferReply.length = 0;
        const cmd = new Catalog(harness.client);
        await cmd.execute(queueInteraction);

        const queueText = collectedReplyText(harness);
        expect(queueText).toContain("Pending Publish Requests (1)");
        expect(queueText).toContain("#1");
        expect(queueText).toContain("Dragon Deck");
        expect(queueText).toContain("dragon-deck");
        expect(queueText).toContain("2 cards");
        expect(queueText).toContain("by Alice");
        expect(queueText).toContain("Game Night / #table-alpha");
        expect(queueText).not.toContain("Secret Card Alpha");
        expect(queueText).not.toContain("Do not dump in queue");
        const queuePayload =
          harness.calls.editReply[0] || harness.calls.reply[0];
        const queueEmbed = queuePayload.embeds.at(-1);
        expect(queueEmbed.data.footer.text).toContain("/catalog approve");

        // 3. Owner autocomplete for /catalog approve sees request #1
        harness.calls.respond.length = 0;
        const autoInteraction = Object.assign({}, harness.interaction, {
          user: OWNER,
          isAutocomplete: () => true,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getFocused: () => "dragon",
          },
        });
        await cmd.execute(autoInteraction);
        expect(harness.calls.respond[0]).toHaveLength(1);
        expect(harness.calls.respond[0][0].value).toBe("1");
        expect(harness.calls.respond[0][0].name).toContain("Dragon Deck");

        // 4. Owner runs /catalog approve (defers reply)
        harness.calls.reply.length = 0;
        harness.calls.editReply.length = 0;
        harness.calls.deferReply.length = 0;
        const approveInteraction = Object.assign({}, harness.interaction, {
          user: OWNER,
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getString: (name) => (name === "request" ? "1" : null),
          },
        });
        await cmd.execute(approveInteraction);
        expect(harness.calls.deferReply).toHaveLength(1);

        const approveText = collectedReplyText(harness);
        expect(approveText).toContain("Approved request `#1`");
        expect(approveText).toContain("Published `dragon-deck`");
        expect(approveText).toContain(backUrl);
        expect(approveText).toContain("Secret Card Alpha");

        // Template is now in catalog with backUrl
        const catalogAfter = new DeckCatalog({ dataDir: harness.dataDir });
        const tpl = catalogAfter.getTemplate("dragon-deck");
        expect(tpl).not.toBeNull();
        expect(tpl.backUrl).toBe(backUrl);
        expect(tpl.created_by).toBe(PLAYER.id);
        expect(catalogAfter.listPendingPublishRequests()).toHaveLength(0);
        catalogAfter.close();

        // Requester was notified in the original channel with restricted allowedMentions
        expect(channelMessages).toHaveLength(1);
        expect(channelMessages[0].content).toContain(`<@${PLAYER.id}>`);
        expect(channelMessages[0].content).toContain("approved");
        expect(channelMessages[0].content).toContain("dragon-deck");
        expect(channelMessages[0].allowedMentions).toEqual({
          parse: [],
          users: [PLAYER.id],
        });
      }
    );
  });

  test("request still succeeds if owner DM throws, and reject notifies requester (and silently ignores missing channel)", async () => {
    const channelMessages = [];
    const originChannel = {
      id: "chan-origin",
      name: "table-beta",
      send: async (msg) => {
        channelMessages.push(msg);
      },
    };
    let channelExists = true;
    const fakeChannels = {
      cache: {
        get: (id) =>
          channelExists && id === "chan-origin" ? originChannel : undefined,
      },
      fetch: async () => {
        throw new Error("Unknown Channel");
      },
    };

    const deck = sampleDeck("Beta Deck");
    await withHarness(
      {
        user: PLAYER,
        guildId: "guild-1",
        channelId: "chan-origin",
        gameData: gameWithDecks([deck]),
        options: {
          subcommand: "request",
          strings: {
            deck: "Beta Deck",
            id: "beta-deck",
            name: "Beta Deck",
          },
        },
        clientExtras: {
          users: {
            fetch: async () => ({
              send: async () => {
                throw new Error("Cannot send messages to this user");
              },
            }),
          },
          channels: fakeChannels,
        },
      },
      async (harness) => {
        insertSeededCatalogFixtures();
        const cmd = new Catalog(harness.client);

        const warnings = [];
        harness.client.logger.warn = (msg) => warnings.push(msg);

        // Request succeeds despite DM failure and logs a warning
        await cmd.execute(harness.interaction);
        expect(collectedReplyText(harness)).toContain(
          "Queued publish request `#1`"
        );
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/Failed to DM bot owner/i);

        // Reject with reason -> notifies original channel with restricted allowedMentions
        harness.calls.reply.length = 0;
        const rejectInteraction = Object.assign({}, harness.interaction, {
          user: OWNER,
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "reject",
            getString: (name) => {
              if (name === "request") return "#1";
              if (name === "reason") return "Duplicate of existing set";
              return null;
            },
          },
        });
        await cmd.execute(rejectInteraction);

        const rejectText = collectedReplyText(harness);
        expect(rejectText).toContain("Rejected publish request `#1`");
        expect(rejectText).toContain("Duplicate of existing set");
        expect(channelMessages).toHaveLength(1);
        expect(channelMessages[0].content).toContain(`<@${PLAYER.id}>`);
        expect(channelMessages[0].content).toContain("rejected");
        expect(channelMessages[0].content).toContain("Duplicate of existing set");
        expect(channelMessages[0].allowedMentions).toEqual({
          parse: [],
          users: [PLAYER.id],
        });

        // Re-request same deck (allowed now that #1 is rejected), then delete channel before rejecting #2
        harness.calls.reply.length = 0;
        harness.interaction.replied = false;
        await cmd.execute(harness.interaction);
        expect(collectedReplyText(harness)).toContain(
          "Queued publish request `#2`"
        );

        channelExists = false;
        harness.calls.reply.length = 0;
        const rejectMissingChannel = Object.assign({}, harness.interaction, {
          user: OWNER,
          channelId: "other-channel",
          channel: { id: "other-channel", send: async () => {} },
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "reject",
            getString: (name) => (name === "request" ? "2" : null),
          },
        });
        await cmd.execute(rejectMissingChannel);
        expect(collectedReplyText(harness)).toContain(
          "Rejected publish request `#2`"
        );
        // No second channel message was sent and no error was thrown
        expect(channelMessages).toHaveLength(1);
      }
    );
  });

  test("approve failure on duplicate id shows clear error to owner, marks failed, and does not overwrite", async () => {
    const channelMessages = [];
    const originChannel = {
      id: "chan-origin",
      send: async (msg) => {
        channelMessages.push(msg);
      },
    };
    const deck = sampleDeck("Clash Deck");

    await withHarness(
      {
        user: PLAYER,
        guildId: "guild-1",
        channelId: "chan-origin",
        gameData: gameWithDecks([deck]),
        options: {
          subcommand: "request",
          strings: {
            deck: "Clash Deck",
            id: "clash-deck",
            name: "Clash Deck",
          },
        },
        clientExtras: {
          channels: {
            cache: new Map([["chan-origin", originChannel]]),
          },
        },
      },
      async (harness) => {
        insertSeededCatalogFixtures();
        const cmd = new Catalog(harness.client);

        await cmd.execute(harness.interaction);
        expect(collectedReplyText(harness)).toContain(
          "Queued publish request `#1`"
        );

        // Meanwhile owner directly publishes the same id
        const catalog = new DeckCatalog({ dataDir: harness.dataDir });
        publishToCatalog(catalog, {
          id: "clash-deck",
          name: "Existing Clash",
          allCards: deck.allCards,
          deck,
          players: [],
          createdBy: OWNER.id,
        });
        catalog.close();

        // Owner tries to approve #1
        harness.calls.reply.length = 0;
        const approveInteraction = Object.assign({}, harness.interaction, {
          user: OWNER,
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getString: (name) => (name === "request" ? "1" : null),
          },
        });
        await cmd.execute(approveInteraction);

        const text = collectedReplyText(harness);
        expect(text).toContain("Could not approve publish request `#1`");
        expect(text).toContain("failed");
        expect(text).toMatch(/already exists/i);

        const catalogCheck = new DeckCatalog({ dataDir: harness.dataDir });
        expect(catalogCheck.getPublishRequest(1).status).toBe("failed");
        expect(catalogCheck.getTemplate("clash-deck").name).toBe(
          "Existing Clash"
        );
        catalogCheck.close();

        expect(channelMessages).toHaveLength(1);
        expect(channelMessages[0].content).toContain(`<@${PLAYER.id}>`);
        expect(channelMessages[0].content).toContain("could not be approved");
        expect(channelMessages[0].allowedMentions).toEqual({
          parse: [],
          users: [PLAYER.id],
        });
      }
    );
  });

  test("empty queue, invalid/missing/already-processed request IDs, and @everyone mention protection", async () => {
    const channelMessages = [];
    const originChannel = {
      id: "chan-origin",
      send: async (msg) => {
        channelMessages.push(msg);
      },
    };

    await withHarness(
      {
        user: OWNER,
        channelId: "chan-origin",
        channel: originChannel,
        options: { subcommand: "queue" },
      },
      async (harness) => {
        insertSeededCatalogFixtures();
        const cmd = new Catalog(harness.client);

        // Empty queue
        await cmd.execute(harness.interaction);
        expect(collectedReplyText(harness)).toContain(
          "No pending catalog publish requests."
        );

        // Invalid request id on approve and reject
        for (const sub of ["approve", "reject"]) {
          harness.calls.reply.length = 0;
          harness.calls.editReply.length = 0;
          const badIdInteraction = Object.assign({}, harness.interaction, {
            deferred: false,
            replied: false,
            options: {
              ...harness.interaction.options,
              getSubcommand: () => sub,
              getString: (name) => (name === "request" ? "abc" : null),
            },
          });
          await cmd.execute(badIdInteraction);
          expect(collectedReplyText(harness)).toMatch(/Invalid request id/i);
        }

        // Missing request id on approve and reject
        for (const sub of ["approve", "reject"]) {
          harness.calls.reply.length = 0;
          harness.calls.editReply.length = 0;
          const missingInteraction = Object.assign({}, harness.interaction, {
            deferred: false,
            replied: false,
            options: {
              ...harness.interaction.options,
              getSubcommand: () => sub,
              getString: (name) => (name === "request" ? "999" : null),
            },
          });
          await cmd.execute(missingInteraction);
          expect(collectedReplyText(harness)).toMatch(
            /No publish request #999/i
          );
        }

        // @everyone in suggestedName + fallbackChannel when channels.fetch throws
        const catalog = new DeckCatalog({ dataDir: harness.dataDir });
        const deck = sampleDeck("Ping Deck");
        const created = createPublishRequest(catalog, {
          id: "ping-deck",
          name: "@everyone Free Cards <@&123456789012345678>",
          allCards: deck.allCards,
          deck,
          players: [],
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-origin",
        });
        catalog.close();
        expect(created.ok).toBe(true);

        // channels.fetch throws, so notifyRequesterChannel must fall back to interaction.channel
        harness.client.channels = {
          cache: new Map(),
          fetch: async () => {
            throw new Error("Transient fetch error");
          },
        };
        harness.calls.reply.length = 0;
        harness.calls.editReply.length = 0;
        const approveInteraction = Object.assign({}, harness.interaction, {
          channel: originChannel,
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getString: (name) =>
              name === "request" ? String(created.request.id) : null,
          },
        });
        await cmd.execute(approveInteraction);

        expect(channelMessages).toHaveLength(1);
        expect(channelMessages[0].allowedMentions).toEqual({
          parse: [],
          users: [PLAYER.id],
        });

        // Already-approved request on reject
        harness.calls.reply.length = 0;
        harness.calls.editReply.length = 0;
        const rejectAlreadyDone = Object.assign({}, harness.interaction, {
          deferred: false,
          replied: false,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "reject",
            getString: (name) =>
              name === "request" ? String(created.request.id) : null,
          },
        });
        await cmd.execute(rejectAlreadyDone);
        expect(collectedReplyText(harness)).toMatch(/already approved/i);
      }
    );
  });

  test("approve still notifies requester channel if followUp fails after DB commit, and autocomplete ranks exact/prefix matches first", async () => {
    const channelMessages = [];
    const originChannel = {
      id: "chan-origin",
      send: async (msg) => {
        channelMessages.push(msg);
      },
    };

    await withHarness(
      {
        user: OWNER,
        channelId: "chan-origin",
        clientExtras: {
          channels: {
            cache: new Map([["chan-origin", originChannel]]),
          },
        },
      },
      async (harness) => {
        insertSeededCatalogFixtures();
        const catalog = new DeckCatalog({ dataDir: harness.dataDir });
        const deck = sampleDeck("Big Deck");

        // Create 26 requests so request #26 ("exact-match") would be truncated without ranking
        for (let i = 1; i <= 25; i++) {
          catalog.insertPublishRequest({
            suggestedId: `zzz-exact-match-sub-${i}`,
            suggestedName: `Other exact-match ${i}`,
            sourceDeckName: `Deck ${i}`,
            cards: deck.allCards,
            backUrl: null,
            requesterId: `1000000000000000${String(i).padStart(2, "0")}`,
            guildId: "guild-1",
            channelId: "chan-origin",
          });
        }
        const targetReq = catalog.insertPublishRequest({
          suggestedId: "exact-match",
          suggestedName: "Exact Match",
          sourceDeckName: "Deck 26",
          cards: deck.allCards,
          backUrl: null,
          requesterId: PLAYER.id,
          guildId: "guild-1",
          channelId: "chan-origin",
        });
        catalog.close();

        const cmd = new Catalog(harness.client);

        // Autocomplete ranks exact match first even though it is #26
        const autoInteraction = Object.assign({}, harness.interaction, {
          isAutocomplete: () => true,
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getFocused: () => "exact-match",
          },
        });
        await cmd.execute(autoInteraction);
        expect(harness.calls.respond[0]).toHaveLength(25);
        expect(harness.calls.respond[0][0].value).toBe(String(targetReq.id));

        // Simulate editReply failing after DB commit -> requester channel still notified
        const failingApprove = Object.assign({}, harness.interaction, {
          deferred: false,
          replied: false,
          editReply: async () => {
            throw new Error("Discord 500");
          },
          options: {
            ...harness.interaction.options,
            getSubcommand: () => "approve",
            getString: (name) =>
              name === "request" ? String(targetReq.id) : null,
          },
        });
        await cmd.execute(failingApprove);
        expect(channelMessages).toHaveLength(1);
        expect(channelMessages[0].content).toContain(`<@${PLAYER.id}>`);
        expect(channelMessages[0].content).toContain("exact-match");
      }
    );
  });
});
