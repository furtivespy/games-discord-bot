const { MessageFlags } = require("discord.js");
// Alerts the next player in turn order that it is their turn
const GameHelper = require("../../modules/GlobalGameHelper");
const Turns = require("../../modules/gameLogic/turns");
const { find } = require("lodash");

class Next {
  async execute(interaction, client) {
    const gameData = await GameHelper.getGameData(client, interaction);

    if (gameData.isdeleted) {
      await interaction.reply({
        content: `No game in progress`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const player = find(gameData.players, { userId: interaction.user.id });
    if (!player) {
      await interaction.reply({
        content: `You're not playing in this game!`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const actorDisplayName =
      interaction.member?.displayName || interaction.user.username;
    const playerNames = {};
    for (const p of gameData.players) {
      const displayName =
        interaction.guild?.members?.cache?.get(p.userId)?.displayName;
      if (displayName) {
        playerNames[String(p.userId)] = displayName;
      }
    }

    const result = Turns.advanceActivePlayer(gameData, {
      actor: interaction.user,
      actorDisplayName,
      fallbackFromUserId: interaction.user.id,
      playerNames,
    });

    if (!result.ok || !result.player) {
      await interaction.reply({
        content: `Something went wrong!`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await client.setGameDataV2(
      interaction.guildId,
      "game",
      interaction.channelId,
      gameData
    );

    await interaction.reply({
      content: result.content,
    });
  }
}

module.exports = new Next();
