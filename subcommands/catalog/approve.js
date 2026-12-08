const Formatter = require("../../modules/GameFormatter");
const { approvePublishRequest } = require("../../db/catalogPublish.js");
const { buildCardListEmbeds } = require("../../modules/DiscordEmbeds");
const {
  autocompletePendingRequests,
  catalogUnavailableReply,
  deferCatalogReply,
  formatDeckBackLine,
  formatLayoutLabel,
  notifyRequesterChannel,
  openReadyCatalog,
  parseRequestId,
  replyEphemeral,
  replyEphemeralEmbeds,
} = require("./shared.js");

class CatalogApprove {
  async execute(interaction, client) {
    const opened = openReadyCatalog();
    const { ready, catalog } = opened;
    if (interaction.isAutocomplete()) {
      try {
        if (!ready) {
          await interaction.respond([]);
          return;
        }
        const focused = interaction.options.getFocused();
        await interaction.respond(
          autocompletePendingRequests(
            catalog.listPendingPublishRequests(),
            focused
          )
        );
      } finally {
        catalog?.close();
      }
      return;
    }

    if (!ready) {
      return interaction.reply(catalogUnavailableReply(opened.info));
    }

    const requestId = parseRequestId(interaction.options.getString("request"));
    if (requestId == null) {
      catalog.close();
      await replyEphemeral(
        interaction,
        "Invalid request id. Pick a pending request from autocomplete or pass its numeric id."
      );
      return;
    }

    let result;
    try {
      await deferCatalogReply(interaction);
      result = approvePublishRequest(catalog, {
        requestId,
        reviewedBy: interaction.user.id,
      });
    } finally {
      catalog.close();
    }

    const activeClient = client || interaction.client;

    if (!result.ok) {
      if (result.request && result.request.status === "failed") {
        try {
          await replyEphemeral(
            interaction,
            `Could not approve publish request \`#${result.request.id}\` (marked as **failed**): ${result.error}`
          );
        } finally {
          await notifyRequesterChannel(
            activeClient,
            result.request,
            `<@${result.request.requesterId}> Your catalog publish request \`#${result.request.id}\` (**${result.request.suggestedName}**, \`${result.request.suggestedId}\`) could not be approved: ${result.error} You can fix the issue and submit a new \`/catalog request\`.`,
            interaction.channel
          );
        }
        return;
      }

      await replyEphemeral(interaction, result.error);
      return;
    }

    const { template, request } = result;
    const count = template.cards.length;
    const header = [
      [
        `Approved request \`#${request.id}\``,
        `Published \`${template.id}\``,
        `${count} cards`,
        formatLayoutLabel(template.cards),
      ].join(" · "),
      formatDeckBackLine(template.backUrl),
    ].join("\n");

    try {
      await replyEphemeralEmbeds(
        interaction,
        buildCardListEmbeds({
          title: template.name,
          header,
          cardLines: template.cards.map((card) => Formatter.cardHandLine(card)),
        })
      );
    } finally {
      await notifyRequesterChannel(
        activeClient,
        request,
        `<@${request.requesterId}> Your catalog publish request \`#${request.id}\` (**${template.name}**, \`${template.id}\`) was **approved** and is now available in \`/cards deck new\`!`,
        interaction.channel
      );
    }
  }
}

module.exports = new CatalogApprove();
