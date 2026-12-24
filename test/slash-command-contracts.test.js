const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const { InteractionContextType, PermissionsBitField } = require("discord.js");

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

function collectOptionNames(options = []) {
  const names = [];
  for (const option of options) {
    names.push(option.name);
    if (option.options) {
      names.push(...collectOptionNames(option.options));
    }
  }
  return names;
}

function findRequiredAfterOptional(options = [], trail = "") {
  const hits = [];
  let seenOptional = false;
  for (const option of options) {
    if (!option.required) seenOptional = true;
    else if (seenOptional) hits.push(`${trail}${option.name}`);
    if (option.options) {
      hits.push(
        ...findRequiredAfterOptional(option.options, `${trail}${option.name}.`)
      );
    }
  }
  return hits;
}

describe("slash command definition contracts", () => {
  const files = listSlashCommandFiles();
  const stubClient = { logger: { log: () => {} }, config: {} };

  // Cold require of every slash command pulls canvas/Gemini/chrono via
  // subcommand graphs; bun's default 5s budget flakes on first load.
  test("every slashcommands file exports a constructable command with toJSON()", () => {
    expect(files.length).toBeGreaterThan(10);

    const names = [];
    for (const file of files) {
      const Command = require(file);
      const command = new Command(stubClient);
      expect(command.data).toBeDefined();
      const json = command.data.toJSON();
      expect(json.name).toBe(command.help.name);
      expect(json.description).toBeTruthy();
      names.push(json.name);
    }

    expect(new Set(names).size).toBe(names.length);

    const ordering = [];
    for (const file of files) {
      const Command = require(file);
      const json = new Command(stubClient).data.toJSON();
      for (const hit of findRequiredAfterOptional(json.options, `${json.name}.`)) {
        ordering.push(hit);
      }
    }
    expect(ordering).toEqual([]);
  }, 15_000);

  test("/game registers the core table-management subcommands", () => {
    const Game = require("../slashcommands/genericgame/game");
    const json = new Game(stubClient).data.toJSON();
    const subcommands = json.options.map((option) => option.name);
    expect(subcommands).toEqual(
      expect.arrayContaining([
        "newgame",
        "next",
        "reverse",
        "status",
        "delete",
        "winner",
        "history",
        "historyadd",
        "playarea",
        "pinnedstatus",
        "help",
      ])
    );

    const newgame = json.options.find((option) => option.name === "newgame");
    expect(newgame.options.find((option) => option.name === "player1").required).toBe(
      true
    );
    expect(newgame.options.find((option) => option.name === "game")).toMatchObject({
      required: false,
      autocomplete: true,
    });
    expect(newgame.options.find((option) => option.name === "customname")).toMatchObject({
      required: false,
      min_length: 1,
      max_length: 100,
    });

    const winner = json.options.find((option) => option.name === "winner");
    expect(winner.options.find((option) => option.name === "player1").required).toBe(
      true
    );
    const portrait = winner.options.find((option) => option.name === "portrait");
    expect(portrait).toMatchObject({ required: false });
    expect(portrait.type).toBe(5);
    expect(portrait.description.toLowerCase()).toContain("opt-in");
    expect(portrait.description.toLowerCase()).toContain("true");
    expect(portrait.description.toLowerCase()).toContain("default off");
    expect(portrait.description.toLowerCase()).toContain("google");
  });

  test("/cards registers deck, hand, and pile groups", () => {
    const Cards = require("../slashcommands/genericgame/cards");
    const json = new Cards(stubClient).data.toJSON();
    const groups = Object.fromEntries(json.options.map((option) => [option.name, option]));

    expect(groups.help).toBeDefined();
    expect(groups.deck.options.map((option) => option.name)).toEqual(
      expect.arrayContaining(["new", "draw", "shuffle", "pick", "addcard", "editcard"])
    );
    expect(groups.hand.options.map((option) => option.name)).toEqual(
      expect.arrayContaining(["play", "discard", "show"])
    );
    expect(groups.pile.options.map((option) => option.name)).toEqual(
      expect.arrayContaining(["create", "draw", "list"])
    );
  });

  test("/catalog exposes request for users and owner-gated management/queue subcommands", () => {
    const Catalog = require("../slashcommands/genericgame/catalog");
    const command = new Catalog(stubClient);
    expect(command.conf.permLevel).toBe("User");
    const json = command.data.toJSON();
    expect(json.name).toBe("catalog");
    expect(json.contexts).toEqual([InteractionContextType.Guild]);
    const subcommands = Object.fromEntries(
      json.options.map((option) => [option.name, option])
    );
    expect(Object.keys(subcommands)).toEqual([
      "list",
      "show",
      "disable",
      "enable",
      "publish",
      "setback",
      "request",
      "queue",
      "approve",
      "reject",
    ]);
    expect(subcommands.show.options.find((option) => option.name === "id")).toMatchObject({
      required: true,
      autocomplete: true,
    });
    expect(
      subcommands.disable.options.find((option) => option.name === "id")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.enable.options.find((option) => option.name === "id")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.publish.options.find((option) => option.name === "deck")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.publish.options.find((option) => option.name === "id").required
    ).toBe(true);
    expect(
      subcommands.publish.options.find((option) => option.name === "name").required
    ).toBe(true);
    expect(
      subcommands.setback.options.find((option) => option.name === "id")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.setback.options.find((option) => option.name === "url")
    ).toMatchObject({ required: true, max_length: 2048 });
    expect(
      subcommands.request.options.find((option) => option.name === "deck")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.request.options.find((option) => option.name === "id").required
    ).toBe(true);
    expect(
      subcommands.request.options.find((option) => option.name === "name").required
    ).toBe(true);
    expect(
      subcommands.approve.options.find((option) => option.name === "request")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.reject.options.find((option) => option.name === "request")
    ).toMatchObject({ required: true, autocomplete: true });
    expect(
      subcommands.reject.options.find((option) => option.name === "reason")
    ).toMatchObject({ required: false, max_length: 500 });
  });

  test("/players registers add, remove, score, and first", () => {
    const Players = require("../slashcommands/players/players");
    const json = new Players(stubClient).data.toJSON();
    expect(json.options.map((option) => option.name)).toEqual(
      expect.arrayContaining(["add", "remove", "first", "score", "color", "help"])
    );
  });

  test("/cards deck addcard format choices use the real display strings and note hand sorting", () => {
    const Cards = require("../slashcommands/genericgame/cards");
    const GameFormatter = require("../modules/GameFormatter");
    const json = new Cards(stubClient).data.toJSON();
    const addcard = json.options
      .find((option) => option.name === "deck")
      .options.find((option) => option.name === "addcard");
    const format = addcard.options.find((option) => option.name === "format");
    const suit = addcard.options.find((option) => option.name === "suit");
    const value = addcard.options.find((option) => option.name === "value");

    expect(format.description).toBe(GameFormatter.CARD_FORMAT_OPTION_DESCRIPTION);
    expect(format.description).toContain("suit");
    expect(format.description).toContain("value");
    expect(format.choices).toEqual(GameFormatter.CARD_FORMAT_CHOICES);
    expect(format.choices.map((choice) => choice.name)).toEqual([
      "A - {name} of {type} (sort: suit hidden, value hidden)",
      "B - {type}: {name} (sort: suit hidden, value hidden)",
      "C - {value}: {name} (sort: suit hidden, value shown)",
    ]);
    for (const choice of format.choices) {
      expect(choice.name.length).toBeLessThanOrEqual(GameFormatter.DISCORD_CHOICE_NAME_MAX);
    }
    expect(format.description.length).toBeLessThanOrEqual(GameFormatter.DISCORD_OPTION_DESCRIPTION_MAX);
    expect(format.description.toLowerCase()).toContain("suit");
    expect(format.description.toLowerCase()).toContain("value");
    expect(format.description.toLowerCase()).toContain("shown in c");
    expect(suit.description.toLowerCase()).toContain("not shown");
    expect(value.description.toLowerCase()).toContain("format c");

    const deckNew = json.options
      .find((option) => option.name === "deck")
      .options.find((option) => option.name === "new");
    const cardset = deckNew.options.find((option) => option.name === "cardset");
    expect(cardset.description.toLowerCase()).toContain("empty");
    expect(cardset.description.length).toBeLessThanOrEqual(GameFormatter.DISCORD_OPTION_DESCRIPTION_MAX);
    const backurl = deckNew.options.find((option) => option.name === "backurl");
    expect(backurl).toMatchObject({ required: false, max_length: 2048 });
    expect(backurl.description.length).toBeLessThanOrEqual(GameFormatter.DISCORD_OPTION_DESCRIPTION_MAX);

    const configure = json.options
      .find((option) => option.name === "deck")
      .options.find((option) => option.name === "configure");
    const config = configure.options.find((option) => option.name === "config");
    expect(config.choices.map((choice) => choice.value)).toEqual([
      "shufflestyle",
      "displaycardcounts",
      "deckback",
    ]);
    const configureUrl = configure.options.find((option) => option.name === "url");
    expect(configureUrl).toMatchObject({ required: false, max_length: 2048 });
    expect(configureUrl.description.length).toBeLessThanOrEqual(
      GameFormatter.DISCORD_OPTION_DESCRIPTION_MAX
    );
  });

  test("/cards deck editcard picks deck then card and has no field or copies options", () => {
    const Cards = require("../slashcommands/genericgame/cards");
    const json = new Cards(stubClient).data.toJSON();
    const editcard = json.options
      .find((option) => option.name === "deck")
      .options.find((option) => option.name === "editcard");
    expect(editcard).toBeDefined();
    expect(editcard.description.toLowerCase()).toContain("deck");
    expect(editcard.description.toLowerCase()).toContain("card");
    expect(editcard.description.toLowerCase()).toMatch(/pop-up|modal/);

    const optionNames = editcard.options.map((option) => option.name);
    expect(optionNames).toEqual(["deck", "card"]);
    expect(optionNames).not.toContain("copies");
    expect(optionNames).not.toContain("url");
    expect(optionNames).not.toContain("name");

    const card = editcard.options.find((option) => option.name === "card");
    expect(card).toMatchObject({ required: true, autocomplete: true });
    const deck = editcard.options.find((option) => option.name === "deck");
    expect(deck).toMatchObject({ required: true, autocomplete: true });
  });

  test("required and autocomplete flags stay set on high-traffic options", () => {
    const Cards = require("../slashcommands/genericgame/cards");
    const json = new Cards(stubClient).data.toJSON();
    const names = collectOptionNames(json.options);
    expect(names).toContain("cardset");

    const deckNew = json.options
      .find((option) => option.name === "deck")
      .options.find((option) => option.name === "new");
    expect(deckNew.options.find((option) => option.name === "cardset")).toMatchObject({
      required: true,
      autocomplete: true,
    });
  });

  test("/help is a top-level command with an optional autocomplete topic", () => {
    const Help = require("../slashcommands/info/help");
    const json = new Help(stubClient).data.toJSON();
    expect(json.name).toBe("help");
    expect(json.description.toLowerCase()).toContain("how-to");
    const topic = json.options.find((option) => option.name === "topic");
    expect(topic).toMatchObject({ autocomplete: true });
    expect(topic.required).toBeFalsy();
  });

  test("/config is an admin guild command that sets the LFG games parent channel", () => {
    const { ChannelType } = require("discord.js");
    const Config = require("../slashcommands/util/config");
    const command = new Config(stubClient);
    expect(command.conf.permLevel).toBe("Administrator");
    const json = command.data.toJSON();
    expect(json.name).toBe("config");
    expect(json.contexts).toEqual([InteractionContextType.Guild]);
    expect(json.default_member_permissions).toBe(
      String(PermissionsBitField.Flags.Administrator)
    );
    const subcommands = Object.fromEntries(
      json.options.map((option) => [option.name, option])
    );
    expect(Object.keys(subcommands)).toEqual([
      "games-channel",
      "winner-portraits",
      "show",
    ]);
    const portraitsEnabled = subcommands["winner-portraits"].options.find(
      (option) => option.name === "enabled"
    );
    expect(portraitsEnabled.description.toLowerCase()).toContain("portrait:true");
    expect(portraitsEnabled.description.toLowerCase()).toContain("default on");
    const channel = subcommands["games-channel"].options.find(
      (option) => option.name === "channel"
    );
    expect(channel.required).toBe(true);
    expect(channel.channel_types).toEqual([
      ChannelType.GuildText,
      ChannelType.GuildAnnouncement,
      ChannelType.GuildForum,
    ]);
  });

  test("/visual is a guild-only launch command with no options", () => {
    const Visual = require("../slashcommands/genericgame/visual");
    const command = new Visual(stubClient);
    const json = command.data.toJSON();
    expect(json.name).toBe("visual");
    expect(json.contexts).toEqual([InteractionContextType.Guild]);
    expect(json.options ?? []).toHaveLength(0);
  });

  test("/winshare gamechannel accepts text channels, threads, and forum posts", () => {
    const { ChannelType } = require("discord.js");
    const WinShare = require("../slashcommands/genericgame/winshare");
    const json = new WinShare(stubClient).data.toJSON();
    expect(json.name).toBe("winshare");
    const gamechannel = json.options.find((option) => option.name === "gamechannel");
    expect(gamechannel.required).toBe(true);
    expect(gamechannel.channel_types).toEqual([
      ChannelType.GuildText,
      ChannelType.GuildAnnouncement,
      ChannelType.PublicThread,
      ChannelType.PrivateThread,
      ChannelType.AnnouncementThread,
    ]);
    expect(gamechannel.channel_types).toContain(ChannelType.PublicThread);
    expect(gamechannel.channel_types).not.toContain(ChannelType.GuildForum);
  });

  test("/lfg keeps BGG autocomplete and adds optional customname", () => {
    const Lfg = require("../slashcommands/info/lfg");
    const json = new Lfg(stubClient).data.toJSON();
    expect(json.name).toBe("lfg");
    expect(json.description.length).toBeLessThanOrEqual(100);
    const game = json.options.find((option) => option.name === "game");
    const customname = json.options.find((option) => option.name === "customname");
    expect(game).toMatchObject({
      required: false,
      autocomplete: true,
    });
    expect(customname).toMatchObject({
      required: false,
      min_length: 1,
      max_length: 100,
    });
  });
});
