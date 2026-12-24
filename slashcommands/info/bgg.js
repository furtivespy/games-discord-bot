const SlashCommand = require("../../base/SlashCommand.js");
const {SlashCommandBuilder, MessageFlags} = require("discord.js");
const BoardGameGeek = require('../../modules/BoardGameGeek')

class BGG extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "bgg",
      description: "Look up a game on Board Game Geek",
      usage: "Use this command to find a game",
      enabled: true,
      permLevel: "User",
    });
    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .addStringOption((option) =>
        option
          .setName("game")
          .setDescription("The game to find")
          .setAutocomplete(true)
          .setRequired(true)
      )
      .addStringOption((option) =>
        option
          .setName("details")
          .setDescription("Amount of details to show")
          .addChoices(
            {name: "All Details (default)", value: BoardGameGeek.DetailsEnum.ALL},
            {name: "All Details And Links/Attachments", value: BoardGameGeek.DetailsEnum.ALLPLUS},
            {name: "Only Description", value: BoardGameGeek.DetailsEnum.BASIC},
            {name: "Only History", value: BoardGameGeek.DetailsEnum.HISTORY},
            {name: "Only Awards", value: BoardGameGeek.DetailsEnum.AWARDS},
            {name: "Only Links & Attachments", value: BoardGameGeek.DetailsEnum.LINKS},
            {name: "All Details (Ephemeral)", value: BoardGameGeek.DetailsEnum.ALLEPHEMERAL},
            {name: "Only Links & Attachments (Ephemeral)", value: BoardGameGeek.DetailsEnum.LINKSEPHMERAL},
          )
      );

  }

  async execute(interaction) {
    try {
      if (interaction.isAutocomplete()) {
        await BoardGameGeek.respondAutocomplete(interaction, this.client.config.BGGToken);
        return;
      }

      const search = interaction.options.getString("game");
      if (isNaN(search)){
        await interaction.reply({
          content: `Please choose from the available options`,
          flags: MessageFlags.Ephemeral
        })
        return
      }

      const details =
        interaction.options.getString("details") || BoardGameGeek.DetailsEnum.ALL;
      const ephemeral = BoardGameGeek.isEphemeral(details);
      const [, bgg] = await Promise.all([
        interaction.deferReply(
          ephemeral ? { flags: MessageFlags.Ephemeral } : {}
        ),
        BoardGameGeek.CreateAndLoad(search, this.client, interaction)
      ]);
      await bgg.LoadComponentsV2(details);

      const replyFlags = ephemeral
        ? MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        : MessageFlags.IsComponentsV2;

      await interaction.editReply({
        components: bgg.components,
        files: bgg.attachments,
        flags: replyFlags,
      });
      if (bgg.otherAttachments.length > 0) {
        await interaction.followUp({
          files: bgg.otherAttachments,
          ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
        });
      }
    } catch (e) {
      this.client.logger.log(e, "error");
      try {
        if (interaction.deferred && !interaction.replied) {
          await interaction.editReply({
            content:
              "Something went wrong looking up that game on BoardGameGeek. Please try again.",
          });
        }
      } catch (_) {
        // Interaction token may already be expired or acknowledged.
      }
    }
  }
}

module.exports = BGG;
