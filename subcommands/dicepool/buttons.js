"use strict";

const { MessageFlags } = require("discord.js");
const GameHelper = require("../../modules/GlobalGameHelper");
const { withGameDocumentLock } = require("../../modules/gameDocumentLock");
const DicePools = require("../../modules/gameLogic/dicePools");

function isDicePoolButton(customId) {
  return DicePools.isDicePoolButton(customId);
}

async function handleButton(interaction, client) {
  const parsed = DicePools.parseDicePoolButtonId(interaction?.customId);
  if (!parsed) return false;

  const guildId = interaction.guildId;
  const channelId = interaction.channelId;
  const actorName =
    interaction.member?.displayName || interaction.user?.username || "Player";

  const outcome = await withGameDocumentLock(guildId, channelId, async () => {
    const gameData = await GameHelper.getGameData(client, interaction);
    if (!gameData || gameData.isdeleted) {
      return {
        ok: false,
        message: "There is no active game in this channel.",
      };
    }

    let result;
    if (parsed.action === "toggle") {
      result = DicePools.cycleDieZone(gameData, {
        poolNameOrId: parsed.poolId,
        dieId: parsed.dieId,
        actor: interaction.user,
        displayName: actorName,
      });
    } else if (parsed.action === "roll") {
      const guildData =
        typeof client?.getGuildData === "function"
          ? await client.getGuildData(guildId)
          : null;
      result = DicePools.rollActive(gameData, {
        poolNameOrId: parsed.poolId,
        guildData,
        actor: interaction.user,
        displayName: actorName,
      });
    } else if (parsed.action === "reset") {
      result = DicePools.resetPool(gameData, {
        poolNameOrId: parsed.poolId,
        actor: interaction.user,
        displayName: actorName,
      });
    } else {
      return { ok: false, message: "Unknown dice pool action." };
    }

    if (!result.ok) {
      return result;
    }

    await client.setGameDataV2(guildId, "game", channelId, gameData);
    return result;
  });

  if (!outcome.ok) {
    await interaction.reply({
      content: outcome.message || "Could not update dice pool.",
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  const embed = DicePools.buildPoolEmbed(outcome.pool, { actorName });
  const components = DicePools.buildPoolComponents(outcome.pool);
  await interaction.update({ embeds: [embed], components });
  return true;
}

module.exports = {
  handleButton,
  isDicePoolButton,
};
