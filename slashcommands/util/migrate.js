const SlashCommand = require("../../base/SlashCommand.js");
const { InteractionContextType, SlashCommandBuilder, MessageFlags } = require("discord.js");
const { formatNameNocaseIndexSkip } = require("../../db/deckCatalog.js");
const { migrateInisDecks } = require("../../scripts/migrate-inis-decks.js");

// /migrate is intentionally single-purpose: one Bot Owner job at a time.
// Do not add a job picker or unrelated migrations here unless explicitly
// specified; use a dedicated command or script for one-off recovery work.

class Migrate extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "migrate",
      description:
        "Add base-game INIS decks to deck_catalog.sqlite (idempotent; skips existing)",
      permLevel: "Bot Owner",
    });
    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .setContexts(InteractionContextType.Guild);
  }

  async execute(interaction) {
    if (interaction.user.id !== this.client.config.botOwnerId) {
      return interaction.reply({
        content: "You do not have permission to use this command. (Bot Owner Only)",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (this.client._deckCatalogMigrationRunning) {
      return interaction.reply({
        content: "A migration is already running.",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    this.client._deckCatalogMigrationRunning = true;

    try {
      const result = migrateInisDecks();
      const lines = [
        "INIS base decks migration complete.",
        `Templates inserted (${result.inserted.length}): ${result.inserted.join(", ") || "none"}`,
        `Templates skipped (already present) (${result.skipped.length}): ${result.skipped.join(", ") || "none"}`,
        `Total rows: ${result.total}`,
      ];
      if (result.nameIndex?.status === "skipped") {
        lines.push(formatNameNocaseIndexSkip(result.nameIndex.collisions));
      }
      await interaction.editReply({
        content: lines.join("\n"),
      });
    } catch (error) {
      this.client.logger.log(error, "error");
      await interaction.editReply({
        content: `Migration failed: ${error.message}`,
      });
    } finally {
      this.client._deckCatalogMigrationRunning = false;
    }
  }
}

module.exports = Migrate;
