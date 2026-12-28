const SlashCommand = require("../../base/SlashCommand.js");
const { MessageFlags, SlashCommandBuilder } = require("discord.js");
const UserPreferences = require("../../modules/UserPreferences");

class Preferences extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "preferences",
      description: "Manage your personal Game Bot display preferences",
      usage: "/preferences card-reveals | /preferences show",
      enabled: true,
      permLevel: "User",
    });

    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .addSubcommand((subcommand) =>
        subcommand
          .setName("card-reveals")
          .setDescription(
            "Choose how eligible card reveals render (Media Gallery vs. classic stitched PNG)"
          )
          .addStringOption((option) =>
            option
              .setName("style")
              .setDescription("Preferred card reveal display mode")
              .setRequired(true)
              .addChoices(
                {
                  name: "Native Media Gallery (Components V2, up to 10 cards)",
                  value: UserPreferences.CARD_REVEAL_STYLES.GALLERY,
                },
                {
                  name: "Classic Stitched Image (PNG)",
                  value: UserPreferences.CARD_REVEAL_STYLES.IMAGE,
                }
              )
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("show")
          .setDescription("Show your current personal Game Bot preferences")
      );
  }

  async execute(interaction) {
    try {
      const subcommand = interaction.options.getSubcommand();
      const userId = interaction.user.id;

      if (subcommand === "show") {
        const prefs = UserPreferences.getUserPrefs(this.client, userId);
        const style = UserPreferences.getCardRevealStyle(this.client, userId);
        const tzLine = prefs.timezone
          ? `Timezone: **${prefs.timezone}**`
          : "Timezone: **America/New_York** (default; change with `/timezone`)";

        await interaction.reply({
          content: `**Your Game Bot preferences**\n${UserPreferences.cardRevealStyleStatusLine(style)}\n${tzLine}`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (subcommand === "card-reveals") {
        const style = interaction.options.getString("style", true);
        const saved = UserPreferences.setCardRevealStyle(
          this.client,
          userId,
          style
        );
        const description =
          saved === UserPreferences.CARD_REVEAL_STYLES.GALLERY
            ? "Card reveal style set to **Native Media Gallery** (Components V2). Eligible card reveals of up to 10 URL-backed cards will render as native zoomable galleries; reveals with >10 cards or text-only cards automatically fall back to the classic stitched PNG."
            : "Card reveal style set to **Classic Stitched Image** (PNG). Card reveals will use the classic stitched image renderer.";

        await interaction.reply({
          content: description,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.reply({
        content: "Unknown preferences option.",
        flags: MessageFlags.Ephemeral,
      });
    } catch (e) {
      this.client.logger.log(e, "error");
      const reply = {
        content: "Could not process your preferences request. Please try again.",
        flags: MessageFlags.Ephemeral,
      };
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply(reply);
      } else {
        await interaction.reply(reply);
      }
    }
  }
}

module.exports = Preferences;
