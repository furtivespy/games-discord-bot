const { rejectPublishRequest } = require("../../db/catalogPublish.js");
const {
  autocompletePendingRequests,
  catalogUnavailableReply,
  notifyRequesterChannel,
  openReadyCatalog,
  parseRequestId,
  replyEphemeral,
} = require("./shared.js");

class CatalogReject {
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

    let result;
    try {
      const requestId = parseRequestId(interaction.options.getString("request"));
      if (requestId == null) {
        await replyEphemeral(
          interaction,
          "Invalid request id. Pick a pending request from autocomplete or pass its numeric id."
        );
        return;
      }

      const reason = interaction.options.getString("reason");
      result = rejectPublishRequest(catalog, {
        requestId,
        reviewedBy: interaction.user.id,
        reason,
      });
    } finally {
      catalog.close();
    }

    if (!result.ok) {
      await replyEphemeral(interaction, result.error);
      return;
    }

    const { request } = result;
    const ownerLines = [
      `Rejected publish request \`#${request.id}\` (**${request.suggestedName}**, \`${request.suggestedId}\`).`,
    ];
    if (request.reason) {
      ownerLines.push(`Reason: ${request.reason}`);
    }
    await replyEphemeral(interaction, ownerLines.join("\n"));

    const requesterNote = request.reason
      ? ` Reason: ${request.reason}`
      : "";
    await notifyRequesterChannel(
      client || interaction.client,
      request,
      `<@${request.requesterId}> Your catalog publish request \`#${request.id}\` (**${request.suggestedName}**, \`${request.suggestedId}\`) was **rejected**.${requesterNote}`,
      interaction.channel
    );
  }
}

module.exports = new CatalogReject();
