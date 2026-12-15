"use strict";

const { MessageFlags } = require("discord.js");
const GameHelper = require("../../modules/GlobalGameHelper");
const GameStatusHelper = require("../../modules/GameStatusHelper");
const Tricks = require("../../modules/gameLogic/tricks");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");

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

function actorFromInteraction(interaction) {
  const displayName =
    interaction.member?.displayName || interaction.user?.username || "Player";
  return {
    id: interaction.user?.id,
    username: interaction.user?.username || displayName,
    displayName,
  };
}

class TrickCollect {
  async execute(interaction, client) {
    const winner = interaction.options.getUser("winner");
    const source = interaction.options.getString("source");
    const actor = actorFromInteraction(interaction);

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

        const playerNames = guildPlayerNames(interaction, gameData);
        const result = Tricks.collectTrick(gameData, {
          winnerUserId: winner?.id,
          source,
          actor,
          playerNames,
        });
        if (!result.ok) {
          return { ok: false, content: result.content };
        }

        await client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData,
          { skipPinnedRefresh: true }
        );
        return { ok: true, gameData, content: result.content };
      }
    );

    if (!outcome.ok) {
      await interaction.reply({
        content: outcome.content,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await GameStatusHelper.sendGameStatus(
      interaction,
      client,
      outcome.gameData,
      { content: outcome.content }
    );
  }
}

module.exports = new TrickCollect();
