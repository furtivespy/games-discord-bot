const { MessageFlags } = require("discord.js");
const SlashCommand = require('../../base/SlashCommand.js')
const { SlashCommandBuilder } = require('@discordjs/builders');
const AddLink = require(`../../subcommands/genericgame/addlink`)
const AddImage = require(`../../subcommands/genericgame/addimage`)
const NewGamePlus = require(`../../subcommands/genericgame/newgameplus`)
const Next = require(`../../subcommands/genericgame/next`)
const Turn = require(`../../subcommands/genericgame/turn`)
const Delete = require(`../../subcommands/genericgame/delete`)
const RemoveLink = require(`../../subcommands/genericgame/removelink`)
const RemoveImage = require(`../../subcommands/genericgame/removeimage`)
const Status = require(`../../subcommands/genericgame/status`)
const Winner = require(`../../subcommands/genericgame/winner`)
const Test = require(`../../subcommands/genericgame/test`)
const Reverse = require(`../../subcommands/genericgame/reverse`)
const Help = require('../../subcommands/genericgame/help.js')
const History = require('../../subcommands/genericgame/history.js')
const HistoryAdd = require('../../subcommands/genericgame/historyadd.js')
const PlayArea = require('../../subcommands/genericgame/playarea.js') // Restoring playarea toggle
const PinnedStatus = require('../../subcommands/genericgame/pinnedstatus.js')
const Ref = require('../../subcommands/genericgame/ref.js')

class Game extends SlashCommand {
    constructor(client){
        super(client, {
            name: "game",
            description: "game",
            usage: "game",
            enabled: true,
            permLevel: "User"
          })
		  this.data = new SlashCommandBuilder()
            .setName(this.help.name)
            .setDescription("Game Stuff")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("help")
                    .setDescription("How to start a table (same as /help topic:table)")
            )
            /*
            .addSubcommand(subcommand =>
                subcommand
                    .setName("newgame")
                    .setDescription("Start a new game in channel")
                    .addUserOption(option => option.setName("player1").setDescription("first player to add").setRequired(true))
                    .addUserOption(option => option.setName("player2").setDescription("second player to add"))
                    .addUserOption(option => option.setName("player3").setDescription("third player to add"))
                    .addUserOption(option => option.setName("player4").setDescription("fourth player to add"))
                    .addUserOption(option => option.setName("player5").setDescription("fifth player to add"))
                    .addUserOption(option => option.setName("player6").setDescription("sixth player to add"))
                    .addUserOption(option => option.setName("player7").setDescription("seventh player to add"))
                    .addUserOption(option => option.setName("player8").setDescription("eighth player to add"))
                )
                */
            .addSubcommand(subcommand =>
                subcommand
                    .setName("newgame")
                    .setDescription("Start a new game in channel")
                    // Discord requires required options before optional ones, so player1 stays first.
                    .addUserOption(option => option.setName("player1").setDescription("first player to add").setRequired(true))
                    .addStringOption((option) =>
                        option
                        .setName("game")
                        .setDescription("BGG title (autocomplete). Skip this if using customname.")
                        .setAutocomplete(true)
                        .setRequired(false)
                    )
                    .addStringOption((option) =>
                        option
                        .setName("customname")
                        .setDescription("Playtest name when the game is not on BoardGameGeek")
                        .setRequired(false)
                        .setMinLength(1)
                        .setMaxLength(100)
                    )
                    .addUserOption(option => option.setName("player2").setDescription("second player to add"))
                    .addUserOption(option => option.setName("player3").setDescription("third player to add"))
                    .addUserOption(option => option.setName("player4").setDescription("fourth player to add"))
                    .addUserOption(option => option.setName("player5").setDescription("fifth player to add"))
                    .addUserOption(option => option.setName("player6").setDescription("sixth player to add"))
                    .addUserOption(option => option.setName("player7").setDescription("seventh player to add"))
                    .addUserOption(option => option.setName("player8").setDescription("eighth player to add"))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("next")
                    .setDescription("Notify the next player in turn order")
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("turn")
                    .setDescription("View, assign, or clear the active player's turn")
                    .addUserOption(option =>
                        option
                            .setName("player")
                            .setDescription("Assign this seated player as the active turn")
                            .setRequired(false)
                    )
                    .addBooleanOption(option =>
                        option
                            .setName("clear")
                            .setDescription("Clear the active turn")
                            .setRequired(false)
                    )
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("reverse")
                    .setDescription("Toggle the turn order of the game (for /game next command)")
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("status")
                    .setDescription("Get current game status, including play area details and images.")
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("delete")
                    .setDescription("Remove this channels current game")
                    .addStringOption(option => option.setName('confirm').setDescription('Type "delete" to confirm delete - cannot be undone').setRequired(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("winner")
                    .setDescription("mark someone as game winner")
                    .addUserOption(option => option.setName("player1").setDescription("The winner of this channel\'s game!").setRequired(true))
                    .addUserOption(option => option.setName("player2").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player3").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player4").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player5").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player6").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player7").setDescription("Another Winner"))
                    .addUserOption(option => option.setName("player8").setDescription("Another Winner"))
                    .addBooleanOption(option =>
                      option
                        .setName("portrait")
                        .setDescription("Crowned portrait. Opt-in (true; default off). Avatars are sent to Google.")
                        .setRequired(false)
                    )
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("addlink")
                    .setDescription("Add a useful link for a game - such as a rules file")
                    .addStringOption((option) =>
                        option
                        .setName("game")
                        .setDescription("The game being played")
                        .setAutocomplete(true)
                        .setRequired(true)
                    )
                    .addStringOption((option) => option.setName("name").setDescription("Name of the link").setRequired(true))
                    .addStringOption((option) => option.setName("url").setDescription("URL for the link").setRequired(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("addimage")
                    .setDescription("Add an image for a game - such as a helper chart or board")
                    .addStringOption((option) =>
                        option
                        .setName("game")
                        .setDescription("The game being played")
                        .setAutocomplete(true)
                        .setRequired(true)
                    )
                    .addStringOption((option) => option.setName("url").setDescription("URL for the image").setRequired(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("removelink")
                    .setDescription("Remove a useful link for a game - such as a rules file")
                    .addStringOption((option) =>
                        option
                        .setName("game")
                        .setDescription("The game being played")
                        .setAutocomplete(true)
                        .setRequired(true)
                    )
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("removeimage")
                    .setDescription("Remove an image for a game - such as a helper chart or board")
                    .addStringOption((option) =>
                        option
                        .setName("game")
                        .setDescription("The game being played")
                        .setAutocomplete(true)
                        .setRequired(true)
                    )
                )
                
            .addSubcommand(subcommand =>
                subcommand
                    .setName("history")
                    .setDescription("View game action history with filtering options 📜")
                    .addIntegerOption(option => 
                        option.setName('page')
                            .setDescription('Page number to view (default: 1)')
                            .setMinValue(1))
                    .addStringOption(option =>
                        option.setName('category')
                            .setDescription('Filter by action category')
                            .addChoices(
                                {name: '🃏 Card Actions', value: 'card'},
                                {name: '👥 Player Actions', value: 'player'}, 
                                {name: '🪙 Token Actions', value: 'token'},
                                {name: '💰 Money Actions', value: 'money'},
                                {name: '🎮 Game Actions', value: 'game'},
                                {name: '🤫 Secret Actions', value: 'secret'}
                            ))
                    .addUserOption(option =>
                        option.setName('player')
                            .setDescription('Filter by specific player'))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("historyadd")
                    .setDescription("Add a manual note to the game history 📝")
                    .addStringOption(option =>
                        option.setName('text')
                            .setDescription('The text to add to history (e.g., "end of round", "rule clarification")')
                            .setRequired(true)
                            .setMaxLength(200))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("test")        
                    .setDescription("Testing Bot stuff")
                )
                
            .addSubcommand(PlayArea.data) // Restoring playarea toggle
            .addSubcommand(PinnedStatus.data)
            .addSubcommandGroup(group =>
                group
                    .setName("ref")
                    .setDescription("View, add, or remove game reference sheets")
                    .addSubcommand(subcommand =>
                        subcommand
                            .setName("view")
                            .setDescription("Privately view a reference sheet for this game")
                            .addStringOption(option =>
                                option
                                    .setName("sheet")
                                    .setDescription("Reference sheet to view (defaults to the first sheet)")
                                    .setAutocomplete(true)
                                    .setRequired(false)
                            )
                    )
                    .addSubcommand(subcommand =>
                        subcommand
                            .setName("add")
                            .setDescription("Attach a reference sheet image URL to this game")
                            .addStringOption(option =>
                                option
                                    .setName("title")
                                    .setDescription("Short name for this reference sheet")
                                    .setRequired(true)
                                    .setMaxLength(100)
                            )
                            .addStringOption(option =>
                                option
                                    .setName("url")
                                    .setDescription("Direct http:// or https:// image URL")
                                    .setRequired(true)
                            )
                    )
                    .addSubcommand(subcommand =>
                        subcommand
                            .setName("remove")
                            .setDescription("Remove a reference sheet from this game")
                            .addStringOption(option =>
                                option
                                    .setName("sheet")
                                    .setDescription("Reference sheet to remove")
                                    .setAutocomplete(true)
                                    .setRequired(true)
                            )
                    )
            )
                
    }

    async execute(interaction) {
        try {
            const subcommandGroup = interaction.options.getSubcommandGroup(false);
            if (subcommandGroup === "ref") {
                await Ref.execute(interaction, this.client);
                return;
            }
            switch (interaction.options.getSubcommand()) {
                case "newgame":
                    await NewGamePlus.execute(interaction, this.client)
                    break
                case "newgameplus":
                    await NewGamePlus.execute(interaction, this.client)
                    break
                case "next":
                    await Next.execute(interaction, this.client)
                    break
                case "turn":
                    await Turn.execute(interaction, this.client)
                    break
                case "reverse":
                    await Reverse.execute(interaction, this.client)
                    break
                case "delete":
                    await Delete.execute(interaction, this.client)
                    break
                case "status":
                    await Status.execute(interaction, this.client)
                    break
                case "winner":
                    await Winner.execute(interaction, this.client)
                    break
                case "test":    
                    await Test.execute(interaction, this.client)
                    break
                case "addlink":
                    await AddLink.execute(interaction, this.client)
                    break
                case "addimage":
                    await AddImage.execute(interaction, this.client)
                    break
                case "removelink":
                    await RemoveLink.execute(interaction, this.client)
                    break
                case "removeimage":
                    await RemoveImage.execute(interaction, this.client)
                    break
                case "help":
                    await Help.execute(interaction, this.client)
                    break
                case "history":
                    await History.execute(interaction, this.client)
                    break
                case "historyadd":
                    await HistoryAdd.execute(interaction, this.client)
                    break
                case "playarea": // Restoring playarea toggle
                    await PlayArea.execute(interaction)
                    break
                case "pinnedstatus":
                    await PinnedStatus.execute(interaction)
                    break
                default:
                    await interaction.reply({ content: "Something Went Wrong!?!?!?", flags: MessageFlags.Ephemeral })
            }
            
            
        } catch (e) {
            this.client.logger.log(e,'error')
            try {
                const reply = { content: "Something went wrong — please try again.", flags: MessageFlags.Ephemeral };
                if (interaction.deferred || interaction.replied) await interaction.editReply(reply);
                else await interaction.reply(reply);
            } catch (_) {}
        }
    }
}

module.exports = Game