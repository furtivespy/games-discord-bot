const GameHelper = require("../../modules/GlobalGameHelper");
const { find } = require("lodash");
const { createPublishRequest } = require("../../db/catalogPublish.js");
const {
  catalogUnavailableReply,
  formatDeckBackLine,
  formatLayoutLabel,
  notifyBotOwner,
  openReadyCatalog,
  replyEphemeral,
} = require("./shared.js");

class CatalogRequest {
  async execute(interaction, client) {
    if (interaction.isAutocomplete()) {
      const gameData = await GameHelper.getGameData(client, interaction);
      await GameHelper.getDeckAutocomplete(gameData, interaction);
      return;
    }

    const opened = openReadyCatalog();
    const { ready, catalog } = opened;
    if (!ready) {
      return interaction.reply(catalogUnavailableReply(opened.info));
    }

    let request = null;
    try {
      const gameData = await GameHelper.getGameData(client, interaction);
      if (gameData.isdeleted) {
        await replyEphemeral(
          interaction,
          "There is no game in this channel. Start one with `/game newgame` before requesting a catalog publish."
        );
        return;
      }

      const deckName = interaction.options.getString("deck");
      const deck = find(gameData.decks, { name: deckName });
      if (!deck) {
        await replyEphemeral(
          interaction,
          deckName
            ? `No deck named "${deckName}" in this channel.`
            : "No such deck in this channel."
        );
        return;
      }

      const result = createPublishRequest(catalog, {
        id: interaction.options.getString("id"),
        name: interaction.options.getString("name"),
        allCards: deck.allCards,
        deck,
        players: gameData.players,
        requesterId: interaction.user.id,
        guildId: interaction.guildId,
        channelId: interaction.channelId,
      });

      if (!result.ok) {
        await replyEphemeral(interaction, result.error);
        return;
      }

      request = result.request;
    } finally {
      catalog.close();
    }

    const count = request.cards.length;
    await replyEphemeral(
      interaction,
      [
        `Queued publish request \`#${request.id}\` for owner review: **${request.suggestedName}** (\`${request.suggestedId}\`, ${count} cards, ${formatLayoutLabel(request.cards)}).`,
        formatDeckBackLine(request.backUrl),
      ].join("\n")
    );

    const requesterLabel =
      interaction.user?.username ||
      interaction.user?.displayName ||
      `<@${request.requesterId}>`;
    const guildName = interaction.guild?.name || `guild ${request.guildId}`;
    const channelLabel = interaction.channel?.name
      ? `#${interaction.channel.name} (<#${request.channelId}>)`
      : `<#${request.channelId}>`;
    await notifyBotOwner(
      client || interaction.client,
      `New catalog publish request \`#${request.id}\`: **${request.suggestedName}** (\`${request.suggestedId}\`, ${count} cards) requested by ${requesterLabel} in ${guildName} / ${channelLabel}. Run \`/catalog queue\` or \`/catalog approve\`.`
    );
  }
}

module.exports = new CatalogRequest();
