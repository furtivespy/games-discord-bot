const { find } = require("lodash");
const GameHelper = require("../../modules/GlobalGameHelper");
const GameStatusHelper = require("../../modules/GameStatusHelper");
const Turns = require("../../modules/gameLogic/turns");

class Turn {
  async execute(interaction, client) {
    const [, gameData] = await Promise.all([
      interaction.deferReply(),
      GameHelper.getGameData(client, interaction),
    ]);

    if (gameData.isdeleted) {
      await interaction.editReply({
        content: "No active game in this channel",
      });
      return;
    }

    const targetUser = interaction.options.getUser("player");
    const shouldClear = interaction.options.getBoolean("clear") === true;

    if (targetUser && shouldClear) {
      await interaction.editReply({
        content: "Specify either `player` or `clear`, not both.",
      });
      return;
    }

    if (!targetUser && !shouldClear) {
      const activePlayer = Turns.getActivePlayer(gameData);
      if (!activePlayer) {
        await interaction.editReply({
          content: "No active turn is currently set.",
        });
        return;
      }
      await interaction.editReply({
        content: `It's currently <@${activePlayer.userId}>'s turn.`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const caller = find(gameData.players, { userId: interaction.user.id });
    if (!caller) {
      await interaction.editReply({
        content: "You're not playing in this game!",
      });
      return;
    }

    const actorDisplayName =
      interaction.member?.displayName || interaction.user.username;

    if (shouldClear) {
      const result = Turns.clearActivePlayer(gameData, {
        actor: interaction.user,
        actorDisplayName,
      });
      await client.setGameDataV2(
        interaction.guildId,
        "game",
        interaction.channelId,
        gameData
      );
      await GameStatusHelper.sendGameStatus(interaction, client, gameData, {
        content: result.content,
      });
      return;
    }

    const targetDisplayName =
      interaction.guild?.members?.cache?.get(targetUser.id)?.displayName ||
      targetUser.username;

    const result = Turns.setActivePlayer(gameData, {
      targetUserId: targetUser.id,
      actor: interaction.user,
      actorDisplayName,
      targetDisplayName,
    });

    if (!result.ok) {
      await interaction.editReply({
        content: `${targetUser} is not in this game!`,
      });
      return;
    }

    await client.setGameDataV2(
      interaction.guildId,
      "game",
      interaction.channelId,
      gameData
    );

    await GameStatusHelper.sendGameStatus(interaction, client, gameData, {
      content: result.content,
    });
  }
}

module.exports = new Turn();
