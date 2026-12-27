"use strict";

const GameHelper = require("../../modules/GlobalGameHelper");
const GameStatusHelper = require("../../modules/GameStatusHelper");
const Turns = require("../../modules/gameLogic/turns");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");

const ORDER_OPTION_NAMES = [
  "first",
  "second",
  "third",
  "fourth",
  "fifth",
  "sixth",
  "seventh",
  "eighth",
];

class Order {
  async execute(interaction, client) {
    try {
      await interaction.deferReply();

      const selectedUsers = [];
      for (const name of ORDER_OPTION_NAMES) {
        const user = interaction.options.getUser(name);
        if (user) selectedUsers.push(user);
      }

      if (selectedUsers.length === 0) {
        return interaction.editReply({
          content: "Specify at least one player to set the turn order.",
        });
      }

      const orderedUserIds = selectedUsers.map((user) => user.id);

      const outcome = await withGameDocumentLock(
        interaction.guildId,
        interaction.channelId,
        async () => {
          const gameData = await GameHelper.getGameData(client, interaction);
          if (!gameData || gameData.isdeleted) {
            return {
              ok: false,
              content: "No active game in this channel.",
            };
          }

          const playerNames = {};
          for (const user of selectedUsers) {
            const member = interaction.guild?.members?.cache?.get?.(user.id);
            playerNames[user.id] = member?.displayName || user.username;
          }
          for (const player of gameData.players || []) {
            const uid = String(player?.userId || "").trim();
            if (!uid || playerNames[uid]) continue;
            const member = interaction.guild?.members?.cache?.get?.(uid);
            if (member?.displayName) {
              playerNames[uid] = member.displayName;
            } else if (player.name) {
              playerNames[uid] = player.name;
            }
          }

          const actorDisplayName =
            interaction.member?.displayName || interaction.user.username;

          const result = Turns.setPlayerOrder(gameData, orderedUserIds, {
            actor: interaction.user,
            actorDisplayName,
            playerNames,
          });

          if (!result.ok) {
            return {
              ok: false,
              content:
                result.message || "Could not update the player turn order.",
            };
          }

          await client.setGameDataV2(
            interaction.guildId,
            "game",
            interaction.channelId,
            gameData
          );

          return {
            ok: true,
            gameData,
            content: result.content,
          };
        }
      );

      if (!outcome.ok) {
        return interaction.editReply({ content: outcome.content });
      }

      await GameStatusHelper.sendGameStatus(
        interaction,
        client,
        outcome.gameData,
        { content: outcome.content }
      );
    } catch (e) {
      console.error(e);
      await interaction
        .editReply({
          content: "An error occurred while setting the player turn order.",
        })
        .catch(() => {});
    }
  }
}

module.exports = new Order();
