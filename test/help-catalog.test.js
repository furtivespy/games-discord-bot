const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  ButtonStyle,
  Collection,
  ComponentType,
  MessageFlags,
} = require("discord.js");
const Help = require("../slashcommands/info/help");
const {
  COMMAND_AREA,
  COMMAND_BLURBS,
  HELP_COLOR,
  HELP_JUMP_PREFIX,
  HELP_SELECT_ID,
  HOWTO_ADDLIST,
  HOWTO_DECKS,
  MAX_COLLAPSIBLE_DESCRIPTION,
  MAX_COLLAPSIBLE_ITEMS,
  MAX_COLLAPSIBLE_LABEL,
  MAX_V2_COMPONENTS,
  MAX_V2_TEXT_CHARS,
  attachHelpCollector,
  autocompleteTopics,
  componentsPlainText,
  countV2Components,
  countV2TextDisplayChars,
  helpContainsStaleCopy,
  helpPayload,
  isOwnerOnly,
  listHelpCommands,
  normalizeTopicId,
  resolveHelpView,
  selectOptions,
  topicList,
} = require("../modules/helpCatalog");
const {
  collectedReplyText,
  withHarness,
} = require("./helpers/harness");

const SLASH_ROOT = path.join(__dirname, "..", "slashcommands");

function listSlashCommandFiles(dir = SLASH_ROOT) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSlashCommandFiles(full));
    } else if (entry.name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files.sort();
}

function loadSlashCommands(client) {
  const commands = new Collection();
  for (const file of listSlashCommandFiles()) {
    const Command = require(file);
    const command = new Command(client);
    commands.set(command.help.name, command);
  }
  return commands;
}

const stubClient = { logger: { log: () => {} }, config: {} };
const slashcommands = loadSlashCommands(stubClient);

function viewText(topicId) {
  const view = resolveHelpView(slashcommands, { topicId });
  return componentsPlainText(view.components);
}

function getContainerJson(payload) {
  expect(payload.embeds).toBeUndefined();
  expect(payload.content).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const json = payload.components[0].toJSON();
  expect(json.type).toBe(ComponentType.Container);
  return json;
}

function findIntegratedSelect(containerJson) {
  for (const child of containerJson.components || []) {
    if (child.type === ComponentType.ActionRow) {
      const select = (child.components || []).find(
        (c) => c.type === ComponentType.StringSelect
      );
      if (select) return select;
    }
  }
  return null;
}

describe("help catalog (FUR-95 / FUR-399)", () => {
  test("every live slash command appears on the overview", () => {
    const overview = viewText("overview");
    const names = listHelpCommands(slashcommands).map((cmd) => cmd.help.name);
    expect(names.length).toBeGreaterThan(10);
    expect(names).toContain("help");
    expect(names).toContain("cards");
    expect(names).toContain("catalog");
    for (const name of names) {
      expect(overview).toContain(`/${name}`);
    }
    expect(helpContainsStaleCopy(overview)).toBe(false);
    expect(overview).not.toContain("newgameplus");
  });

  test("table how-to mentions winner portraits, Google, and the opt-in", () => {
    const table = viewText("table");
    expect(table).toContain("portrait:true");
    expect(table.toLowerCase()).toContain("google");
    expect(table).toContain("/config winner-portraits");
    expect(table).toContain("/winshare");
  });

  test("unmapped live commands still surface under More instead of vanishing", () => {
    const known = new Set(Object.keys(COMMAND_AREA));
    const extras = listHelpCommands(slashcommands).filter(
      (cmd) => !known.has(cmd.help.name)
    );
    expect(extras.map((cmd) => cmd.help.name)).toEqual([]);
  });

  test("create-deck how-to can be followed without asking a human", () => {
    const decks = viewText("decks");
    expect(decks).toContain("/game newgame");
    expect(decks).toContain("/cards deck new");
    expect(decks).toContain("empty");
    expect(decks).toContain("/cards deck addcard");
    expect(decks).toContain("/cards deck editcard");
    expect(decks).toContain("discard");
    expect(decks).toContain("/cards deck shuffle");
    expect(decks).toContain("/cards deck draw");
    expect(decks).toContain("/cards hand view");
    expect(decks).toContain("/cards hand show");
    expect(decks).toContain("/cards hand showall");
    expect(decks).not.toContain("/cards hand reveal");
    expect(HOWTO_DECKS).toMatch(/1\./);
    expect(HOWTO_DECKS).toMatch(/\/cards hand view` to see it \(only you\)/);
    expect(helpContainsStaleCopy(decks)).toBe(false);
  });

  test("addlist how-to mentions CSV as coming soon", () => {
    const addlist = viewText("addlist");
    expect(addlist).toContain("/cards deck addlist");
    expect(addlist.toLowerCase()).toContain("coming soon");
    expect(HOWTO_ADDLIST.toLowerCase()).toContain("csv");
  });

  test("draw and lfg how-tos match the live surface", () => {
    const draw = viewText("draw");
    expect(draw).toContain("/cards deck draw");
    expect(draw).toContain("/cards deck shuffle");
    expect(draw).toContain("/cards deck recall");
    expect(draw).toContain("/cards hand view");
    expect(draw).toContain("/cards hand show");
    expect(draw).toContain("/cards hand showall");
    expect(draw).not.toContain("/cards hand reveal");
    expect(draw).not.toMatch(/\/cards hand show[^\n]*is private/);

    const lfg = viewText("lfg");
    expect(lfg).toContain("/lfg");
    expect(lfg).toContain("Start game");
    expect(lfg).toContain("/config games-channel");
    expect(lfg.toLowerCase()).not.toContain("coming soon");
  });

  test("owner-only commands are labeled, not hidden", () => {
    const overview = viewText("overview");
    for (const name of ["migrate", "diagnostic", "settings"]) {
      const cmd = slashcommands.get(name);
      expect(isOwnerOnly(cmd)).toBe(true);
      expect(overview).toContain(`/${name}`);
      expect(overview).toMatch(new RegExp(`/${name}[^\n]*owner-only`));
    }
    const catalogCmd = slashcommands.get("catalog");
    expect(isOwnerOnly(catalogCmd)).toBe(false);
    expect(overview).toContain("/catalog");
    const catalog = viewText("catalog");
    expect(catalog.toLowerCase()).toContain("owner-only");
    expect(catalog).toContain("/catalog request");
    expect(catalog).toContain("/catalog queue");
    expect(catalog).toContain("/catalog approve");
    expect(catalog).toContain("/catalog reject");
    expect(catalog).toContain("/catalog list");
    expect(catalog).toContain("/catalog publish");
    expect(catalog).toContain("/catalog setback");
  });

  test("admin commands are labeled", () => {
    const overview = viewText("overview");
    expect(overview).toMatch(/\/config[^\n]*admin/);
    expect(overview).toMatch(/\/wrapped[^\n]*admin/);
  });

  test("topic aliases deep-link decks and unknown topics render callout inside Container", () => {
    expect(normalizeTopicId("decks")).toBe("decks");
    expect(normalizeTopicId("deck")).toBe("decks");
    expect(normalizeTopicId("addcard")).toBe("decks");
    expect(normalizeTopicId("editcard")).toBe("decks");
    expect(normalizeTopicId("/DECKS")).toBe("decks");
    expect(normalizeTopicId("view")).toBe("draw");
    expect(normalizeTopicId("show")).toBe("draw");
    expect(normalizeTopicId("showall")).toBe("draw");
    expect(normalizeTopicId("reveal")).toBe("draw");
    expect(normalizeTopicId("nope")).toBeNull();

    const view = resolveHelpView(slashcommands, { topicId: "nope" });
    expect(view.selectedId).toBe("overview");
    expect(view.note).toContain("nope");

    const payload = helpPayload(slashcommands, { topicId: "nope" });
    expect(payload.flags).toBe(
      MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
    );
    const container = getContainerJson(payload);
    expect(container.components[0].type).toBe(ComponentType.TextDisplay);
    expect(container.components[0].content).toContain("nope");

    // Hostile oversized unknown topic still stays strictly within V2 limits
    const longUnknown = "x".repeat(500);
    const longPayload = helpPayload(slashcommands, { topicId: longUnknown });
    expect(countV2TextDisplayChars(longPayload.components)).toBeLessThanOrEqual(
      MAX_V2_TEXT_CHARS
    );
    expect(countV2Components(longPayload.components)).toBeLessThanOrEqual(
      MAX_V2_COMPONENTS
    );
  });

  test("select menu and autocomplete stay within Discord limits", () => {
    const options = selectOptions("decks");
    expect(options.length).toBeGreaterThan(8);
    expect(options.length).toBeLessThanOrEqual(25);
    expect(options.filter((opt) => opt.default)).toHaveLength(1);
    expect(options.find((opt) => opt.value === "decks").default).toBe(true);
    for (const opt of options) {
      expect(opt.label.length).toBeLessThanOrEqual(100);
      expect(opt.description.length).toBeLessThanOrEqual(100);
    }

    const choices = autocompleteTopics("de");
    expect(choices.some((choice) => choice.value === "decks")).toBe(true);
    expect(choices.length).toBeLessThanOrEqual(25);
  });

  test("every topic renders valid Components V2 within 4000-char and 40-component limits", () => {
    for (const topic of topicList()) {
      const payload = helpPayload(slashcommands, { topicId: topic.id });
      expect(payload.flags).toBe(
        MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
      );
      const container = getContainerJson(payload);
      expect(container.accent_color).toBe(HELP_COLOR);

      // Header Section with quick-jump Button accessory
      const headerSection = container.components.find(
        (c) => c.type === ComponentType.Section
      );
      expect(headerSection).toBeDefined();
      expect(headerSection.accessory.type).toBe(ComponentType.Button);
      expect(headerSection.accessory.style).toBe(ButtonStyle.Secondary);
      expect(headerSection.accessory.custom_id.startsWith(HELP_JUMP_PREFIX)).toBe(
        true
      );

      // Separators present
      const separators = container.components.filter(
        (c) => c.type === ComponentType.Separator
      );
      expect(separators.length).toBeGreaterThanOrEqual(2);

      // Collapsible sections present and within Discord limits
      const collapsibles = container.components.filter(
        (c) => c.type === ComponentType.Collapsible
      );
      expect(collapsibles.length).toBeGreaterThanOrEqual(1);
      for (const collapsible of collapsibles) {
        expect(collapsible.items.length).toBeGreaterThan(0);
        expect(collapsible.items.length).toBeLessThanOrEqual(MAX_COLLAPSIBLE_ITEMS);
        for (const item of collapsible.items) {
          expect(item.label.length).toBeGreaterThan(0);
          expect(item.label.length).toBeLessThanOrEqual(MAX_COLLAPSIBLE_LABEL);
          if (item.description) {
            expect(item.description.length).toBeLessThanOrEqual(
              MAX_COLLAPSIBLE_DESCRIPTION
            );
          }
          expect(item.components.length).toBeGreaterThan(0);
        }
      }

      // Integrated StringSelectMenu inside the Container
      const select = findIntegratedSelect(container);
      expect(select).not.toBeNull();
      expect(select.custom_id).toBe(HELP_SELECT_ID);
      expect(select.options.find((opt) => opt.default)?.value).toBe(topic.id);

      // Strict V2 4,000-char and 40-component limits
      const totalChars = countV2TextDisplayChars(payload.components);
      const totalComponents = countV2Components(payload.components);
      expect(totalChars).toBeGreaterThan(0);
      expect(totalChars).toBeLessThanOrEqual(MAX_V2_TEXT_CHARS);
      expect(totalComponents).toBeLessThanOrEqual(MAX_V2_COMPONENTS);

      expect(helpContainsStaleCopy(componentsPlainText(payload.components))).toBe(
        false
      );
    }
  });

  test("how-to topics expand the recipe collapsible while collapsing command groups", () => {
    const decksPayload = helpPayload(slashcommands, { topicId: "decks" });
    const container = getContainerJson(decksPayload);
    const collapsible = container.components.find(
      (c) => c.type === ComponentType.Collapsible
    );
    expect(collapsible.items[0].label).toContain("Create a deck");
    expect(collapsible.items[0].expanded).toBe(true);
    expect(collapsible.items[1].label).toBe("/cards deck");
    expect(collapsible.items[1].expanded).toBe(false);
  });

  test("table area keeps the long session recipe collapsed for easy scanning", () => {
    const tablePayload = helpPayload(slashcommands, { topicId: "table" });
    const container = getContainerJson(tablePayload);
    const collapsible = container.components.find(
      (c) => c.type === ComponentType.Collapsible
    );
    expect(collapsible.items[0].label).toContain("Create a game session");
    expect(collapsible.items[0].expanded).toBe(false);
  });

  test("live /cards deck addcard, addlist, and editcard appear on the decks topic", () => {
    const decks = viewText("decks");
    expect(decks).toContain("/cards deck addcard");
    expect(decks).toContain("/cards deck addlist");
    expect(decks).toContain("/cards deck editcard");
    expect(decks).toContain("/cards deck new");
    expect(decks).toContain("/cards deck configure");
    expect(decks).toContain("Deck Back Image");
    expect(decks).toContain("/catalog setback");
    expect(decks).not.toContain("Not Avaialbe Yet");
    expect(decks.toLowerCase()).not.toMatch(/editcard[^\n]*coming soon/);
  });

  test("COMMAND_BLURBS covers every loaded slash command", () => {
    for (const cmd of listHelpCommands(slashcommands)) {
      expect(COMMAND_BLURBS[cmd.help.name]).toBeTruthy();
    }
  });

  test("utilities topic lists every command in COMMAND_AREA.utilities including /dicepool", () => {
    const utilities = viewText("utilities");
    const utilityCommands = listHelpCommands(slashcommands)
      .map((cmd) => cmd.help.name)
      .filter((name) => COMMAND_AREA[name] === "utilities");
    expect(utilityCommands).toContain("dicepool");
    for (const name of utilityCommands) {
      expect(utilities).toContain(`/${name}`);
    }
    expect(utilities).toContain("/dicepool create");
    expect(normalizeTopicId("dicepool")).toBe("utilities");
  });

  test("stale copy detector flags old private-hand show and removed reveal", () => {
    expect(helpContainsStaleCopy("/cards hand show to see it (only you)")).toBe(
      true
    );
    expect(helpContainsStaleCopy("`/cards hand show` is private.")).toBe(true);
    expect(helpContainsStaleCopy("/cards hand reveal")).toBe(true);
    expect(
      helpContainsStaleCopy(
        "`/cards hand view` to see it (only you). `/cards hand show` and `/cards hand showall` are public."
      )
    ).toBe(false);
  });
}, 15_000);

describe("/help slash command & interactive V2 navigation", () => {
  test("registers a topic option with autocomplete", () => {
    const json = new Help(stubClient).data.toJSON();
    expect(json.name).toBe("help");
    const topic = json.options.find((option) => option.name === "topic");
    expect(topic).toBeDefined();
    expect(topic.autocomplete).toBe(true);
    expect(topic.required).toBeFalsy();
  });

  test("replies ephemerally with a V2 Container, integrated select menu, and decks recipe", async () => {
    await withHarness(
      { options: { strings: { topic: "decks" } } },
      async (harness) => {
        harness.client.slashcommands = slashcommands;
        const command = new Help(harness.client);
        await command.execute(harness.interaction);
        const payload = harness.calls.reply[0];
        expect(payload.flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        const container = getContainerJson(payload);
        const select = findIntegratedSelect(container);
        expect(select).not.toBeNull();
        expect(select.custom_id).toBe(HELP_SELECT_ID);
        expect(select.options.find((opt) => opt.default)?.value).toBe("decks");
        const text = collectedReplyText(harness);
        expect(text).toContain("/cards deck new");
        expect(text).toContain("/cards deck addcard");
      }
    );
  });

  test("switching topics via select menu and quick-jump button updates V2 container cleanly", async () => {
    let collectorFilter = null;
    const handlers = {};
    const mockMessage = {
      createMessageComponentCollector: ({ filter }) => {
        collectorFilter = filter;
        return {
          on(event, fn) {
            handlers[event] = fn;
            return this;
          },
        };
      },
    };
    const editReplyCalls = [];
    const mockInteraction = {
      user: { id: "user-1" },
      editReply: async (payload) => {
        editReplyCalls.push(payload);
      },
    };
    const mockClient = {
      slashcommands,
      logger: { log: () => {} },
    };

    attachHelpCollector(mockInteraction, mockClient, mockMessage, "overview");

    // Filter accepts owner's select & quick-jump interactions and rejects others
    expect(collectorFilter({ user: { id: "user-1" }, customId: HELP_SELECT_ID })).toBe(
      true
    );
    expect(
      collectorFilter({ user: { id: "user-1" }, customId: `${HELP_JUMP_PREFIX}decks` })
    ).toBe(true);
    expect(collectorFilter({ user: { id: "user-2" }, customId: HELP_SELECT_ID })).toBe(
      false
    );
    expect(collectorFilter({ user: { id: "user-1" }, customId: "other:id" })).toBe(
      false
    );

    // 1. Select menu switches to `lfg`
    const selectUpdates = [];
    await handlers.collect({
      user: { id: "user-1" },
      customId: HELP_SELECT_ID,
      values: ["lfg"],
      update: async (payload) => selectUpdates.push(payload),
    });
    expect(selectUpdates).toHaveLength(1);
    const lfgContainer = getContainerJson(selectUpdates[0]);
    expect(findIntegratedSelect(lfgContainer).options.find((o) => o.default)?.value).toBe(
      "lfg"
    );
    expect(componentsPlainText(selectUpdates[0].components)).toContain(
      "Start from Gather Interest"
    );

    // 2. Quick-jump button switches to `session`
    const jumpUpdates = [];
    await handlers.collect({
      user: { id: "user-1" },
      customId: `${HELP_JUMP_PREFIX}session`,
      update: async (payload) => jumpUpdates.push(payload),
    });
    expect(jumpUpdates).toHaveLength(1);
    const sessionContainer = getContainerJson(jumpUpdates[0]);
    expect(
      findIntegratedSelect(sessionContainer).options.find((o) => o.default)?.value
    ).toBe("session");

    // 3. Collector end preserves current topic (`session`) with disabled controls
    await handlers.end();
    expect(editReplyCalls).toHaveLength(1);
    const expiredContainer = getContainerJson(editReplyCalls[0]);
    const expiredSelect = findIntegratedSelect(expiredContainer);
    expect(expiredSelect.disabled).toBe(true);
    expect(expiredSelect.options.find((o) => o.default)?.value).toBe("session");
    const expiredHeader = expiredContainer.components.find(
      (c) => c.type === ComponentType.Section
    );
    expect(expiredHeader.accessory.disabled).toBe(true);
  });

  test("autocomplete returns matching topics", async () => {
    await withHarness(
      {
        isAutocomplete: true,
        options: { focused: "deck", focusedName: "topic" },
      },
      async (harness) => {
        harness.client.slashcommands = slashcommands;
        const command = new Help(harness.client);
        await command.execute(harness.interaction);
        expect(harness.calls.respond[0].some((choice) => choice.value === "decks")).toBe(
          true
        );
      }
    );
  });
}, 15_000);

describe("area /help subcommands reuse the catalog", () => {
  test("/game help opens the table topic", async () => {
    const Game = require("../slashcommands/genericgame/game");
    await withHarness(
      { options: { subcommand: "help" } },
      async (harness) => {
        harness.client.slashcommands = slashcommands;
        await new Game(harness.client).execute(harness.interaction);
        const text = collectedReplyText(harness);
        expect(text).toContain("/game newgame");
        expect(text).toContain("Create a game session");
        expect(harness.calls.followUp).toHaveLength(0);
      }
    );
  });

  test("/cards help opens the decks how-to", async () => {
    const Cards = require("../slashcommands/genericgame/cards");
    await withHarness(
      { options: { subcommand: "help" } },
      async (harness) => {
        harness.client.slashcommands = slashcommands;
        await new Cards(harness.client).execute(harness.interaction);
        const text = collectedReplyText(harness);
        expect(text).toContain("/cards deck addcard");
        expect(text).toContain("/cards hand view");
        expect(text).not.toContain("/cards hand reveal");
        expect(text.toLowerCase()).toContain("card");
      }
    );
  });
}, 15_000);
