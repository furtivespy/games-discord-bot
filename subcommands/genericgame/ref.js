"use strict";

const {
  ActionRowBuilder,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} = require("discord.js");
const DiscordV2 = require("../../modules/DiscordV2");
const GameHelper = require("../../modules/GlobalGameHelper");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");
const ReferenceSheets = require("../../modules/gameLogic/referenceSheets");

const REF_SELECT_ID = "game-ref:select";
const REF_ACCENT_COLOR = 0x3498db;
const COLLECTOR_MS = 180_000;

function buildSelectOptions(sheets, selectedId) {
  const total = sheets.length;
  return sheets.slice(0, 25).map((sheet, index) => ({
    label: DiscordV2.truncateText(sheet.title, 100),
    value: sheet.id,
    description: `Sheet ${index + 1} of ${total}`,
    default: sheet.id === selectedId,
  }));
}

function buildViewPayload(sheets, selectedId, { expired = false } = {}) {
  const list = Array.isArray(sheets) ? sheets : [];
  if (list.length === 0) return null;

  let selectedIndex = list.findIndex((sheet) => sheet.id === selectedId);
  if (selectedIndex < 0) selectedIndex = 0;
  const sheet = list[selectedIndex];

  const subtitle =
    list.length > 1
      ? `-# Sheet ${selectedIndex + 1} of ${list.length} · Only visible to you`
      : "-# Reference sheet · Only visible to you";
  const headerText = `## 📖 ${sheet.title}\n${subtitle}`;

  const container = new ContainerBuilder()
    .setAccentColor(REF_ACCENT_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder()
          .setURL(sheet.url)
          .setDescription(DiscordV2.truncateText(sheet.title, 1024))
      )
    );

  if (list.length > 1) {
    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addActionRowComponents(
        new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(REF_SELECT_ID)
            .setPlaceholder(
              expired
                ? "Session expired — run /game ref view again"
                : "Switch reference sheet"
            )
            .setDisabled(Boolean(expired))
            .addOptions(buildSelectOptions(list, sheet.id))
        )
      );
  }

  return {
    selectedId: sheet.id,
    components: [container],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

function attachViewCollector(interaction, client, message, initialSheets, initialSelectedId) {
  if (!message || typeof message.createMessageComponentCollector !== "function") {
    return;
  }
  let currentSheets = initialSheets;
  let currentSelectedId = initialSelectedId;

  const collector = message.createMessageComponentCollector({
    filter: (i) =>
      i.user?.id === interaction.user?.id && i.customId === REF_SELECT_ID,
    time: COLLECTOR_MS,
  });

  collector.on("collect", async (component) => {
    try {
      const chosenId = component.values?.[0];
      const latestGame = await GameHelper.getGameData(client, interaction);
      const latestSheets =
        latestGame && !latestGame.isdeleted
          ? ReferenceSheets.listReferenceSheets(latestGame)
          : [];
      currentSheets = latestSheets;

      const next = buildViewPayload(currentSheets, chosenId);
      if (!next) {
        await component.update({
          components: [
            new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                "No reference sheets are available for this game."
              )
            ),
          ],
          allowedMentions: { parse: [] },
        });
        if (typeof collector.stop === "function") {
          collector.stop("empty");
        }
        return;
      }

      currentSelectedId = next.selectedId;
      await component.update({
        components: next.components,
        allowedMentions: next.allowedMentions,
      });
    } catch (error) {
      client.logger?.log?.(error, "error");
      try {
        const failReply = {
          content: "Could not switch reference sheet — please try again.",
          flags: MessageFlags.Ephemeral,
        };
        if (component.deferred || component.replied) {
          if (typeof component.followUp === "function") {
            await component.followUp(failReply);
          }
        } else if (typeof component.reply === "function") {
          await component.reply(failReply);
        }
      } catch {
        // Ignore if the component interaction already expired.
      }
    }
  });

  collector.on("end", async (_collected, reason) => {
    if (reason === "empty" || currentSheets.length === 0) return;
    try {
      const disabled = buildViewPayload(currentSheets, currentSelectedId, {
        expired: true,
      });
      if (!disabled) return;
      await interaction.editReply({
        components: disabled.components,
        allowedMentions: disabled.allowedMentions,
      });
    } catch {
      // Ephemeral interaction token may already be expired.
    }
  });
}

class Ref {
  async handleAutocomplete(interaction, client) {
    try {
      const gameData = await GameHelper.getGameData(client, interaction);
      if (!gameData || gameData.isdeleted) {
        await interaction.respond([]);
        return;
      }
      const sheets = ReferenceSheets.listReferenceSheets(gameData);
      let focused = "";
      try {
        focused = interaction.options.getFocused() ?? "";
      } catch {
        focused = "";
      }
      const term = String(focused).toLowerCase();
      const matches = sheets.filter(
        (sheet) => !term || sheet.title.toLowerCase().includes(term)
      );
      await interaction.respond(
        matches.slice(0, 25).map((sheet) => ({
          name: GameHelper.autocompleteChoiceName(focused, sheet.title),
          value: sheet.id,
        }))
      );
    } catch {
      try {
        await interaction.respond([]);
      } catch {
        // Ignore late autocomplete failure.
      }
    }
  }

  async handleView(interaction, client) {
    const gameData = await GameHelper.getGameData(client, interaction);
    if (!gameData || gameData.isdeleted) {
      await interaction.reply({
        content: "No active game found in this channel. Start a new game first!",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const sheets = ReferenceSheets.listReferenceSheets(gameData);
    if (sheets.length === 0) {
      await interaction.reply({
        content:
          "No reference sheets have been added to this game yet. Use `/game ref add` to attach an image URL.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const requested = interaction.options.getString("sheet");
    let selected = sheets[0];
    if (requested && requested.trim()) {
      const found = ReferenceSheets.findReferenceSheet(gameData, requested);
      if (!found) {
        const safeRequested = DiscordV2.truncateText(
          requested.trim(),
          ReferenceSheets.MAX_REFERENCE_SHEET_TITLE_LENGTH
        );
        const available = DiscordV2.truncateText(
          sheets.map((s) => `**${s.title}**`).join(", "),
          1500
        );
        await interaction.reply({
          content: `Reference sheet "${safeRequested}" was not found in this game. Available sheets: ${available}.`,
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
        });
        return;
      }
      selected = found;
    }

    const payload = buildViewPayload(sheets, selected.id);
    await interaction.reply({
      components: payload.components,
      flags: payload.flags,
      allowedMentions: payload.allowedMentions,
    });

    if (sheets.length > 1) {
      let message = null;
      if (typeof interaction.fetchReply === "function") {
        try {
          message = await interaction.fetchReply();
        } catch {
          message = null;
        }
      }
      attachViewCollector(interaction, client, message, sheets, payload.selectedId);
    }
  }

  async handleAdd(interaction, client) {
    await interaction.deferReply();

    const title = interaction.options.getString("title");
    const url = interaction.options.getString("url");
    const actorDisplayName =
      interaction.member?.displayName || interaction.user.username;

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(client, interaction);
        const result = ReferenceSheets.addReferenceSheet(gameData, {
          title,
          url,
          actor: interaction.user,
          actorDisplayName,
        });
        if (!result.ok) {
          return result;
        }
        await client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      await interaction.editReply({
        content: outcome.message,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const withLink = `Added reference sheet **${outcome.sheet.title}** ([image](<${outcome.sheet.url}>)). View it privately anytime with \`/game ref view\`.`;
    const confirmation =
      withLink.length <= 2000
        ? withLink
        : `Added reference sheet **${outcome.sheet.title}**. View it privately anytime with \`/game ref view\`.`;

    await interaction.editReply({
      content: confirmation,
      allowedMentions: { parse: [] },
    });
  }

  async handleRemove(interaction, client) {
    await interaction.deferReply();

    const sheetQuery = interaction.options.getString("sheet");
    const actorDisplayName =
      interaction.member?.displayName || interaction.user.username;

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(client, interaction);
        const result = ReferenceSheets.removeReferenceSheet(gameData, {
          idOrTitle: sheetQuery,
          actor: interaction.user,
          actorDisplayName,
        });
        if (!result.ok) {
          return result;
        }
        await client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return result;
      }
    );

    if (!outcome.ok) {
      await interaction.editReply({
        content: outcome.message,
        allowedMentions: { parse: [] },
      });
      return;
    }

    await interaction.editReply({
      content: `Removed reference sheet **${outcome.removed.title}**.`,
      allowedMentions: { parse: [] },
    });
  }

  async execute(interaction, client) {
    if (interaction.isAutocomplete()) {
      await this.handleAutocomplete(interaction, client);
      return;
    }

    switch (interaction.options.getSubcommand()) {
      case "view":
        await this.handleView(interaction, client);
        break;
      case "add":
        await this.handleAdd(interaction, client);
        break;
      case "remove":
        await this.handleRemove(interaction, client);
        break;
      default:
        await interaction.reply({
          content: "Unknown `/game ref` subcommand.",
          flags: MessageFlags.Ephemeral,
        });
    }
  }
}

const instance = new Ref();
instance.REF_SELECT_ID = REF_SELECT_ID;
instance.buildViewPayload = buildViewPayload;
module.exports = instance;
