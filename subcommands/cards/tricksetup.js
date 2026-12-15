"use strict";

const { MessageFlags } = require("discord.js");
const GameHelper = require("../../modules/GlobalGameHelper");
const Tricks = require("../../modules/gameLogic/tricks");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");

class TrickSetup {
  async execute(interaction, client) {
    const lead = interaction.options.getString("lead");
    const source = interaction.options.getString("source");

    const outcome = await withGameDocumentLock(
      interaction.guildId,
      interaction.channelId,
      async () => {
        const gameData = await GameHelper.getGameData(client, interaction);
        if (gameData.isdeleted) {
          return {
            ok: false,
            content: "There is no game in this channel.",
          };
        }

        const isSeated = Array.isArray(gameData.players)
          && gameData.players.some(
            (p) => String(p?.userId) === String(interaction.user?.id || "")
          );
        if (!isSeated) {
          return {
            ok: false,
            content: "You're not a player in this game.",
          };
        }

        const result = Tricks.configureTricks(gameData, { lead, source });
        await client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );
        return { ok: true, content: result.content };
      }
    );

    if (!outcome.ok) {
      await interaction.reply({
        content: outcome.content,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({ content: outcome.content });
  }
}

module.exports = new TrickSetup();
