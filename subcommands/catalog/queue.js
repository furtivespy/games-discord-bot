const { embedsFromLines } = require("../../modules/DiscordEmbeds");
const {
  catalogUnavailableReply,
  deferCatalogReply,
  formatRequestQueueLine,
  openReadyCatalog,
  replyEphemeral,
  replyEphemeralEmbeds,
  resolveCreatorNames,
} = require("./shared.js");

class CatalogQueue {
  async execute(interaction, client) {
    if (interaction.isAutocomplete()) {
      await interaction.respond([]);
      return;
    }

    const opened = openReadyCatalog();
    const { ready, catalog } = opened;
    if (!ready) {
      return interaction.reply(catalogUnavailableReply(opened.info));
    }

    try {
      const pending = catalog.listPendingPublishRequests();
      if (pending.length === 0) {
        await replyEphemeral(
          interaction,
          "No pending catalog publish requests."
        );
        return;
      }

      await deferCatalogReply(interaction);
      const activeClient = client || interaction.client;
      const creatorNames = await resolveCreatorNames(
        activeClient,
        pending.map((request) => request.requesterId)
      );
      const nowMs = Date.now();
      const lines = pending.map((request) =>
        formatRequestQueueLine(request, {
          creatorNames,
          client: activeClient,
          nowMs,
        })
      );

      const embeds = embedsFromLines({
        title: `Pending Publish Requests (${pending.length})`,
        lines,
        emptyText: "None",
      });
      if (embeds.length > 0) {
        embeds[embeds.length - 1].setFooter({
          text: "Use /catalog approve <request> (shows full card list) or /catalog reject <request>.",
        });
      }
      await replyEphemeralEmbeds(interaction, embeds);
    } finally {
      catalog.close();
    }
  }
}

module.exports = new CatalogQueue();
