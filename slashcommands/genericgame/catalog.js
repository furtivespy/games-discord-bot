const SlashCommand = require("../../base/SlashCommand.js");
const { InteractionContextType, SlashCommandBuilder, MessageFlags } = require("discord.js");
const List = require("../../subcommands/catalog/list.js");
const Show = require("../../subcommands/catalog/show.js");
const Disable = require("../../subcommands/catalog/disable.js");
const Enable = require("../../subcommands/catalog/enable.js");
const Publish = require("../../subcommands/catalog/publish.js");
const SetBack = require("../../subcommands/catalog/setback.js");
const Request = require("../../subcommands/catalog/request.js");
const Queue = require("../../subcommands/catalog/queue.js");
const Approve = require("../../subcommands/catalog/approve.js");
const Reject = require("../../subcommands/catalog/reject.js");
const DeckBack = require("../../modules/DeckBack");
const {
  catalogEmbed,
  isBotOwner,
  notOwnerReply,
} = require("../../subcommands/catalog/shared.js");

const PUBLIC_SUBCOMMANDS = new Set(["request"]);

class Catalog extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "catalog",
      description: "Request or manage global deck catalog templates",
      usage: "catalog",
      enabled: true,
      permLevel: "User",
    });
    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((subcommand) =>
        subcommand
          .setName("list")
          .setDescription("List all catalog templates")
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("show")
          .setDescription("Show one catalog template and its cards")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Catalog template id")
              .setRequired(true)
              .setAutocomplete(true)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("disable")
          .setDescription("Disable a catalog template (does not delete)")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Enabled catalog template id")
              .setRequired(true)
              .setAutocomplete(true)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("enable")
          .setDescription("Re-enable a disabled catalog template")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Disabled catalog template id")
              .setRequired(true)
              .setAutocomplete(true)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("publish")
          .setDescription("Save an in-channel deck as a new catalog template")
          .addStringOption((option) =>
            option
              .setName("deck")
              .setDescription("In-game deck in this channel")
              .setRequired(true)
              .setAutocomplete(true)
          )
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("New catalog id (lowercase letters, digits, hyphens)")
              .setRequired(true)
              .setMinLength(1)
              .setMaxLength(100)
          )
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Unique display name for the new template")
              .setRequired(true)
              .setMinLength(1)
              .setMaxLength(100)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("setback")
          .setDescription("Set or clear a catalog template's deck back image")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Catalog template id")
              .setRequired(true)
              .setAutocomplete(true)
          )
          .addStringOption((option) =>
            option
              .setName("url")
              .setDescription("https image URL, or clear for the default back")
              .setRequired(true)
              .setMaxLength(DeckBack.IMAGE_URL_MAX)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("request")
          .setDescription(
            "Request that an in-channel deck be published to the global catalog"
          )
          .addStringOption((option) =>
            option
              .setName("deck")
              .setDescription("In-game deck in this channel")
              .setRequired(true)
              .setAutocomplete(true)
          )
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription(
                "Suggested catalog id (lowercase letters, digits, hyphens)"
              )
              .setRequired(true)
              .setMinLength(1)
              .setMaxLength(100)
          )
          .addStringOption((option) =>
            option
              .setName("name")
              .setDescription("Suggested unique display name for the template")
              .setRequired(true)
              .setMinLength(1)
              .setMaxLength(100)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("queue")
          .setDescription("List pending catalog publish requests (Bot Owner)")
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("approve")
          .setDescription(
            "Approve a pending catalog publish request (Bot Owner)"
          )
          .addStringOption((option) =>
            option
              .setName("request")
              .setDescription("Pending publish request id")
              .setRequired(true)
              .setAutocomplete(true)
          )
      )
      .addSubcommand((subcommand) =>
        subcommand
          .setName("reject")
          .setDescription(
            "Reject a pending catalog publish request (Bot Owner)"
          )
          .addStringOption((option) =>
            option
              .setName("request")
              .setDescription("Pending publish request id")
              .setRequired(true)
              .setAutocomplete(true)
          )
          .addStringOption((option) =>
            option
              .setName("reason")
              .setDescription("Optional reason for rejecting the request")
              .setRequired(false)
              .setMaxLength(500)
          )
      );
  }

  async execute(interaction) {
    try {
      const subcommand = interaction.options.getSubcommand();
      if (
        !PUBLIC_SUBCOMMANDS.has(subcommand) &&
        !isBotOwner(interaction, this.client)
      ) {
        if (interaction.isAutocomplete()) {
          return interaction.respond([]);
        }
        return interaction.reply(notOwnerReply());
      }

      switch (subcommand) {
        case "list":
          await List.execute(interaction, this.client);
          break;
        case "show":
          await Show.execute(interaction, this.client);
          break;
        case "disable":
          await Disable.execute(interaction, this.client);
          break;
        case "enable":
          await Enable.execute(interaction, this.client);
          break;
        case "publish":
          await Publish.execute(interaction, this.client);
          break;
        case "setback":
          await SetBack.execute(interaction, this.client);
          break;
        case "request":
          await Request.execute(interaction, this.client);
          break;
        case "queue":
          await Queue.execute(interaction, this.client);
          break;
        case "approve":
          await Approve.execute(interaction, this.client);
          break;
        case "reject":
          await Reject.execute(interaction, this.client);
          break;
        default:
          await interaction.reply({
            embeds: [
              catalogEmbed({ description: "Unknown catalog subcommand." }),
            ],
            flags: MessageFlags.Ephemeral,
          });
      }
    } catch (e) {
      this.client.logger.log(e, "error");
      try {
        if (interaction.isAutocomplete()) {
          await interaction.respond([]);
          return;
        }
        if (e?.catalogPrimarySent) {
          return;
        }
        const reply = {
          embeds: [
            catalogEmbed({
              description: "Something went wrong — please try again.",
            }),
          ],
          flags: MessageFlags.Ephemeral,
        };
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply(reply);
        } else {
          await interaction.reply(reply);
        }
      } catch (_) {}
    }
  }
}

module.exports = Catalog;
