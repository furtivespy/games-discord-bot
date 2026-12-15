"use strict";

const { MessageFlags } = require("discord.js");
const GameHelper = require("../../modules/GlobalGameHelper");
const Tricks = require("../../modules/gameLogic/tricks");

function guildPlayerNames(interaction, gameData) {
  const names = {};
  const cache = interaction?.guild?.members?.cache;
  if (!cache || !Array.isArray(gameData?.players)) return names;
  for (const player of gameData.players) {
    const uid = String(player?.userId || "");
    if (!uid) continue;
    const displayName = cache.get?.(uid)?.displayName;
    if (typeof displayName === "string" && displayName.trim()) {
      names[uid] = displayName.trim();
    }
  }
  return names;
}

class TrickSummary {
  async execute(interaction, client) {
    const gameData = await GameHelper.getGameData(client, interaction);
    if (gameData.isdeleted) {
      await interaction.reply({
        content: "There is no game in this channel.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const showCards = Boolean(interaction.options.getBoolean("showcards"));
    const playerNames = guildPlayerNames(interaction, gameData);
    const summary = Tricks.formatTrickSummary(gameData, {
      showCards,
      playerNames,
    });

    const chunks = Tricks.splitDiscordChunks(summary.content);
    await interaction.reply({ content: chunks[0] });
    for (let i = 1; i < chunks.length; i++) {
      await interaction.followUp({ content: chunks[i] });
    }
  }
}

module.exports = new TrickSummary();
