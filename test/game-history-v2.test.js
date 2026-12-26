const { describe, expect, test } = require("bun:test");
const { ButtonStyle, ComponentType, MessageFlags } = require("discord.js");
const DiscordV2 = require("../modules/DiscordV2");
const Game = require("../slashcommands/genericgame/game");
const History = require("../subcommands/genericgame/history");
const {
  createActiveGame,
  createUser,
  withHarness,
} = require("./helpers/harness");

async function runGame(harness) {
  const command = new Game(harness.client);
  await command.execute(harness.interaction);
}

function makeHistoryEntries(count, overrides = {}) {
  const baseTime = Date.parse("2026-12-25T12:00:00.000Z");
  return Array.from({ length: count }, (_, i) => {
    const idx = i + 1;
    const category =
      typeof overrides.category === "function"
        ? overrides.category(idx)
        : overrides.category || "card";
    const userId =
      typeof overrides.userId === "function"
        ? overrides.userId(idx)
        : overrides.userId || "user-1";
    const displayName =
      typeof overrides.displayName === "function"
        ? overrides.displayName(idx)
        : overrides.displayName || (userId === "user-2" ? "Bob" : "Alice");
    const summary =
      typeof overrides.summary === "function"
        ? overrides.summary(idx)
        : `${displayName} performed action #${idx}`;
    return {
      timestamp: new Date(baseTime + i * 60_000).toISOString(),
      action: { category, type: overrides.type || "play" },
      actor: { userId, displayName, username: displayName },
      summary,
    };
  });
}

function getContainerJson(payload) {
  expect(payload.embeds).toBeUndefined();
  expect(payload.content).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const container = payload.components[0].toJSON();
  expect(container.type).toBe(ComponentType.Container);
  return container;
}

function getContainerParts(container) {
  const texts = container.components.filter(
    (c) => c.type === ComponentType.TextDisplay
  );
  const actionRow = container.components.find(
    (c) => c.type === ComponentType.ActionRow
  );
  expect(texts).toHaveLength(2);
  expect(actionRow).toBeDefined();
  expect(actionRow.components).toHaveLength(2);
  const [prevBtn, nextBtn] = actionRow.components;
  return {
    header: texts[0].content,
    body: texts[1].content,
    prevBtn,
    nextBtn,
  };
}

function createButtonInteraction(harness, customId) {
  const updates = [];
  const replies = [];
  const interaction = {
    customId,
    guildId: harness.guild.id,
    channelId: harness.channel.id,
    guild: harness.guild,
    channel: harness.channel,
    user: harness.interaction.user,
    member: harness.interaction.member,
    client: harness.client,
    isButton: () => true,
    update: async (payload) => {
      updates.push(payload);
    },
    reply: async (payload) => {
      replies.push(payload);
    },
  };
  return { interaction, updates, replies };
}

describe("/game history Components V2 and pagination", () => {
  test("reports no active game or empty history cleanly", async () => {
    await withHarness(
      { options: { subcommand: "history" } },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("No active game found");
      }
    );

    await withHarness(
      {
        gameData: createActiveGame({ history: [] }),
        options: { subcommand: "history" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toContain("No history available yet");
      }
    );
  });

  test("renders single-page history in a Components V2 Container with both buttons disabled", async () => {
    const entries = makeHistoryEntries(3);
    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history" },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.calls.deferReply).toHaveLength(1);
        expect(harness.calls.editReply).toHaveLength(1);

        const payload = harness.calls.editReply[0];
        expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
        expect(payload.allowedMentions).toEqual({ parse: [] });

        const container = getContainerJson(payload);
        const { header, body, prevBtn, nextBtn } = getContainerParts(container);

        expect(header).toContain("Game History — Page 1/1");
        expect(header).toContain("3 events");
        expect(header).toContain("`All actions`");

        // Oldest entry at top, newest at bottom
        const idx1 = body.indexOf("action #1");
        const idx3 = body.indexOf("action #3");
        expect(idx1).toBeGreaterThan(-1);
        expect(idx3).toBeGreaterThan(idx1);

        expect(prevBtn.style).toBe(ButtonStyle.Secondary);
        expect(nextBtn.style).toBe(ButtonStyle.Secondary);
        expect(prevBtn.disabled).toBe(true);
        expect(nextBtn.disabled).toBe(true);
        expect(prevBtn.custom_id).not.toBe(nextBtn.custom_id);
      }
    );
  });

  test("supports direct /game history page:N jumps and disables boundary buttons appropriately", async () => {
    const entries = makeHistoryEntries(60); // 3 pages (25, 25, 10)

    // Page 1: Prev disabled, Next enabled -> page 2
    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history" },
      },
      async (harness) => {
        await runGame(harness);
        const payload = harness.calls.editReply[0];
        expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
        const { header, body, prevBtn, nextBtn } = getContainerParts(
          getContainerJson(payload)
        );
        expect(header).toContain("Page 1/3");
        expect(header).toContain("60 events");
        expect(body).toContain("action #60");
        expect(body).toContain("action #36");
        expect(body).not.toContain("action #35");
        expect(prevBtn.disabled).toBe(true);
        expect(nextBtn.disabled).toBe(false);
        expect(History.parseHistoryButtonId(nextBtn.custom_id)).toEqual({
          direction: "next",
          page: 2,
          categoryFilter: null,
          playerId: null,
        });
      }
    );

    // Page 2: both Prev and Next enabled
    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history", integers: { page: 2 } },
      },
      async (harness) => {
        await runGame(harness);
        const { header, body, prevBtn, nextBtn } = getContainerParts(
          getContainerJson(harness.calls.editReply[0])
        );
        expect(header).toContain("Page 2/3");
        expect(body).toContain("action #35");
        expect(body).toContain("action #11");
        expect(prevBtn.disabled).toBe(false);
        expect(nextBtn.disabled).toBe(false);
        expect(History.parseHistoryButtonId(prevBtn.custom_id).page).toBe(1);
        expect(History.parseHistoryButtonId(nextBtn.custom_id).page).toBe(3);
      }
    );

    // Page 3 (last page): Prev enabled, Next disabled
    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history", integers: { page: 3 } },
      },
      async (harness) => {
        await runGame(harness);
        const { header, body, prevBtn, nextBtn } = getContainerParts(
          getContainerJson(harness.calls.editReply[0])
        );
        expect(header).toContain("Page 3/3");
        expect(body).toContain("action #10");
        expect(body).toContain("action #1");
        expect(prevBtn.disabled).toBe(false);
        expect(nextBtn.disabled).toBe(true);
      }
    );

    // Out-of-bounds page
    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history", integers: { page: 4 } },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe(
          "Page 4 doesn't exist. This game has 3 pages of history."
        );
      }
    );
  });

  test("renders active filter pills and preserves filters across inline Prev/Next button clicks", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    // 30 token entries by Bob + 10 card entries by Alice
    const entries = [
      ...makeHistoryEntries(30, { category: "token", userId: "user-2", displayName: "Bob" }),
      ...makeHistoryEntries(10, { category: "card", userId: "user-1", displayName: "Alice" }),
    ];

    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: {
          subcommand: "history",
          strings: { category: "token" },
          users: { player: bob },
        },
      },
      async (harness) => {
        await runGame(harness);
        const initialPayload = harness.calls.editReply[0];
        const initial = getContainerParts(getContainerJson(initialPayload));

        expect(initial.header).toContain("Page 1/2");
        expect(initial.header).toContain("30 events");
        expect(initial.header).toContain("`Category: 🪙 Token`");
        expect(initial.header).toContain("`Player: Bob`");
        expect(initial.prevBtn.disabled).toBe(true);
        expect(initial.nextBtn.disabled).toBe(false);

        // Click Next -> Page 2/2 with filters preserved
        const nextClick = createButtonInteraction(
          harness,
          initial.nextBtn.custom_id
        );
        const handledNext = await History.handleButton(
          nextClick.interaction,
          harness.client
        );
        expect(handledNext).toBe(true);
        expect(nextClick.updates).toHaveLength(1);
        expect(nextClick.replies).toHaveLength(0);

        const page2 = getContainerParts(getContainerJson(nextClick.updates[0]));
        expect(page2.header).toContain("Page 2/2");
        expect(page2.header).toContain("`Category: 🪙 Token`");
        expect(page2.header).toContain("`Player: Bob`");
        expect(page2.body).toContain("Bob performed action #1");
        expect(page2.body).not.toContain("Alice");
        expect(page2.prevBtn.disabled).toBe(false);
        expect(page2.nextBtn.disabled).toBe(true);

        // Click Prev -> Back to Page 1/2
        const prevClick = createButtonInteraction(
          harness,
          page2.prevBtn.custom_id
        );
        const handledPrev = await History.handleButton(
          prevClick.interaction,
          harness.client
        );
        expect(handledPrev).toBe(true);
        expect(prevClick.updates).toHaveLength(1);

        const page1Again = getContainerParts(
          getContainerJson(prevClick.updates[0])
        );
        expect(page1Again.header).toContain("Page 1/2");
        expect(page1Again.prevBtn.disabled).toBe(true);
        expect(page1Again.nextBtn.disabled).toBe(false);
      }
    );
  });

  test("respects Components V2 character and component limits with whole-line truncation", async () => {
    const longSuffix = "x".repeat(220);
    const entries = makeHistoryEntries(25, {
      summary: (idx) => `Alice played card #${idx} ${longSuffix}`,
    });

    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: { subcommand: "history" },
      },
      async (harness) => {
        await runGame(harness);
        const payload = harness.calls.editReply[0];
        expect(payload.flags).toBe(MessageFlags.IsComponentsV2);

        const totalChars = DiscordV2.countV2TextDisplayChars(payload.components);
        const totalComponents = DiscordV2.countV2Components(payload.components);
        expect(totalChars).toBeLessThanOrEqual(DiscordV2.MAX_V2_TEXT_CHARS);
        expect(totalComponents).toBeLessThanOrEqual(DiscordV2.MAX_V2_COMPONENTS);

        const { body } = getContainerParts(getContainerJson(payload));
        expect(body).toStartWith("… and ");
        expect(body).toContain("card #25");
        expect(body).not.toContain("card #1 ");
        for (const line of body.split("\n")) {
          if (line.includes("<t:")) {
            expect(line).toMatch(/<t:\d+:R>/);
          }
        }
      }
    );
  });

  test("handleButton handles deleted games, invalid customIds, and out-of-range page clamping", async () => {
    // Deleted game -> ephemeral reply
    await withHarness({}, async (harness) => {
      const click = createButtonInteraction(
        harness,
        History.buildHistoryButtonId("next", 2, null, null)
      );
      const handled = await History.handleButton(
        click.interaction,
        harness.client
      );
      expect(handled).toBe(true);
      expect(click.replies).toHaveLength(1);
      expect(click.replies[0].flags).toBe(MessageFlags.Ephemeral);
      expect(click.replies[0].content).toContain("No active game");
    });

    // Unrelated customId -> returns false; malformed history:* -> ephemeral reply
    await withHarness(
      { gameData: createActiveGame({ history: makeHistoryEntries(5) }) },
      async (harness) => {
        const unrelatedClick = createButtonInteraction(
          harness,
          "other:next:2::"
        );
        expect(
          await History.handleButton(unrelatedClick.interaction, harness.client)
        ).toBe(false);
        expect(unrelatedClick.replies).toHaveLength(0);

        for (const badId of [
          "history:jump:2::",
          "history:next:0::",
          "history:next:2:invalidcat:",
          "history:next:2",
        ]) {
          const click = createButtonInteraction(harness, badId);
          expect(
            await History.handleButton(click.interaction, harness.client)
          ).toBe(true);
          expect(click.replies).toHaveLength(1);
          expect(click.replies[0].flags).toBe(MessageFlags.Ephemeral);
          expect(click.replies[0].content).toContain("invalid or expired");
        }

        // Stale page 5 when only 1 page exists -> clamps to page 1
        const staleClick = createButtonInteraction(
          harness,
          History.buildHistoryButtonId("next", 5, null, null)
        );
        expect(
          await History.handleButton(staleClick.interaction, harness.client)
        ).toBe(true);
        const { header, prevBtn, nextBtn } = getContainerParts(
          getContainerJson(staleClick.updates[0])
        );
        expect(header).toContain("Page 1/1");
        expect(prevBtn.disabled).toBe(true);
        expect(nextBtn.disabled).toBe(true);
      }
    );
  });

  test("skips malformed history entries and reports no-results when filters match nothing", async () => {
    const bob = createUser({ id: "user-2", username: "Bob" });
    const entries = [
      null,
      { timestamp: "2026-12-25T12:00:00.000Z" }, // missing action/actor/summary
      ...makeHistoryEntries(2, { category: "card", userId: "user-1" }),
    ];

    await withHarness(
      {
        gameData: createActiveGame({ history: entries }),
        options: {
          subcommand: "history",
          strings: { category: "token" },
          users: { player: bob },
        },
      },
      async (harness) => {
        await runGame(harness);
        expect(harness.lastContent()).toBe("No token actions found for Bob.");
      }
    );
  });
});
