const SlashCommand = require('../../base/SlashCommand.js')
const {SlashCommandBuilder, MessageFlags} = require('discord.js');
const GameDB = require('../../db/anygame.js')
const GameFormatter = require('../../modules/GameFormatter')
const DeckBack = require('../../modules/DeckBack')
const BuildNew = require('../../subcommands/cards/buildernew')
const BuildAdd = require('../../subcommands/cards/builderadd')
const BuildRemove = require('../../subcommands/cards/builderremove')
const Check = require('../../subcommands/cards/check')
const Configure = require('../../subcommands/cards/configuredeck')
const Deal = require('../../subcommands/cards/deal')
const Discard = require(`../../subcommands/cards/discard`)
const DiscardAll = require('../../subcommands/cards/discardall')
const DraftDeal = require(`../../subcommands/cards/draftdeal`)
const DraftPass = require(`../../subcommands/cards/draftpass`)
const DraftTake = require(`../../subcommands/cards/drafttake`)
const DraftReturn = require(`../../subcommands/cards/draftreturn`)
const Draw = require(`../../subcommands/cards/draw`)
const DrawMulti = require(`../../subcommands/cards/drawmulti`)
const Flip = require(`../../subcommands/cards/flip`)
const FlipMulti = require(`../../subcommands/cards/flipmulti`)
const NewDeck = require(`../../subcommands/cards/newdeck`)
const Pick = require(`../../subcommands/cards/pick`)
const Play = require(`../../subcommands/cards/play`)
const PlayMulti = require(`../../subcommands/cards/playmulti`)
const PlaySimultaneous = require(`../../subcommands/cards/playsimultaneous`)
const Recall = require(`../../subcommands/cards/recall`)
const Review = require(`../../subcommands/cards/review`)
const Rturn = require(`../../subcommands/cards/return`)
const Show = require(`../../subcommands/cards/show`)
const ShowAll = require(`../../subcommands/cards/showall`)
const View = require(`../../subcommands/cards/view`)
const Shuffle = require(`../../subcommands/cards/shuffle`)
const SimultaneousReveal = require(`../../subcommands/cards/simultaneousreveal`)
const Steal = require('../../subcommands/cards/steal')
const Help = require('../../subcommands/cards/help')
const PlayAreaDiscard = require('../../subcommands/cards/playareadiscard') // Restoring
const PlayAreaPick = require('../../subcommands/cards/playareapick') // Restoring
const PlayAreaTake = require('../../subcommands/cards/playareatake') // Restoring
const PlayAreaGive = require('../../subcommands/cards/playareagive') // Restoring
const PlayAreaMove = require('../../subcommands/cards/playareamove')
const PlayAreaClearAll = require('../../subcommands/cards/playareaclearall')
const Burn = require('../../subcommands/cards/burn')
const DeckPeek = require('../../subcommands/cards/deckpeek')
const DeckRemove = require('../../subcommands/cards/deckremove')
const DeckPrune = require('../../subcommands/cards/deckprune')
const DeckAddCard = require('../../subcommands/cards/deckaddcard')
const DeckAddList = require('../../subcommands/cards/deckaddlist')
const DeckEditCard = require('../../subcommands/cards/deckeditcard')
// Global Piles
const PileCreate = require('../../subcommands/cards/pilecreate')
const PileDelete = require('../../subcommands/cards/piledelete')
const PileList = require('../../subcommands/cards/pilelist')
const PileConfigure = require('../../subcommands/cards/pileconfigure')
const PilePlay = require('../../subcommands/cards/pileplay')
const PileTake = require('../../subcommands/cards/piletake')
const PileMove = require('../../subcommands/cards/pilemove')
const PilePeek = require('../../subcommands/cards/pilepeek')
const PileView = require('../../subcommands/cards/pileview')
const PileShuffle = require('../../subcommands/cards/pileshuffle')
const PileDraw = require('../../subcommands/cards/piledraw')
const PileDrawMultiple = require('../../subcommands/cards/piledrawmultiple')
const PileFlip = require('../../subcommands/cards/pileflip')
const PileFlipMultiple = require('../../subcommands/cards/pileflipmultiple')
// Game Board
const GameBoardTake = require('../../subcommands/cards/gameboardtake')
const GameBoardDiscard = require('../../subcommands/cards/gameboarddiscard')
const GameBoardMove = require('../../subcommands/cards/gameboardmove')
const GameBoardView = require('../../subcommands/cards/gameboardview')
const GameBoardClear = require('../../subcommands/cards/gameboardclear')
// Tricks
const TrickCollect = require('../../subcommands/cards/trickcollect')
const TrickSummary = require('../../subcommands/cards/tricksummary')
const TrickEndRound = require('../../subcommands/cards/trickendround')
const TrickUndo = require('../../subcommands/cards/trickundo')
const TrickSetup = require('../../subcommands/cards/tricksetup')

class Cards extends SlashCommand {
    constructor(client){
        super(client, {
            name: "cards",
            description: "cards",
            usage: "cards",
            enabled: true,
            permLevel: "User"
          })
        this.data = new SlashCommandBuilder()
            .setName(this.help.name)
            .setDescription("Card Stuff")
        this.data.addSubcommand(subcommand =>
            subcommand
                .setName("help")
                .setDescription("How to create a deck and add a card (same as /help topic:decks)")
            )
        this.data.addSubcommandGroup(group => {
            return group.setName("deck").setDescription("Manage decks of cards")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("new")
                    .setDescription("Add a new deck of cards to the channel")
                    .addStringOption(option => option.setName('name').setDescription('Name of the deck').setRequired(true))
                    .addStringOption(option => option.setName('cardset').setDescription('What set of cards to use. Choose empty to start from scratch.').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('customlist').setDescription('Comma-separated card names (omit with custom-csv to upload a .csv file)'))
                    .addStringOption(option => option.setName('backurl').setDescription('https image for the deck back. Leave empty for the default.').setMaxLength(DeckBack.IMAGE_URL_MAX))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("check")
                    .setDescription("Check the cards in the discard pile")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to check').setAutocomplete(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("draw")
                    .setDescription("Draw a card")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to draw from').setAutocomplete(true))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("drawmultiple")
                    .setDescription("Draw a number of cards")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to draw').setRequired(true))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to draw from').setAutocomplete(true))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("configure")
                    .setDescription("Configure a deck (rules etc.)")
                    .addStringOption(option => option.setName('config').setDescription('Option to configure').setRequired(true)
                        .addChoices( {name: "Deck Shuffle Style", value: "shufflestyle"},
                            {name: "Display Card Counts", value: "displaycardcounts"},
                            {name: "Deck Back Image", value: "deckback"},
                        )   
                    )
                    .addStringOption(option => option.setName('deck').setDescription('Deck to configure').setAutocomplete(true))
                    .addStringOption(option => option.setName('url').setDescription('Deck back image URL. Use clear to restore the default.').setMaxLength(DeckBack.IMAGE_URL_MAX))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("flipcard")
                    .setDescription("Flip the top card of the deck")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to flip from').setAutocomplete(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to flip the card').setAutocomplete(true))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("flipmultiple")
                    .setDescription("Flip multiple cards from the top of the deck at once")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to flip').setRequired(true).setMinValue(1))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to flip from').setAutocomplete(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to flip the cards').setAutocomplete(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("peek")
                    .setDescription("Privately peek at the top card (or a card deeper in the deck) without removing it.")
                    .addIntegerOption(option => option.setName('depth').setDescription('How deep to peek (1 = top card)').setRequired(false).setMinValue(1))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to peek at').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("deal")
                    .setDescription("Deal cards to all players")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to deal each player').setRequired(true))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to deal from').setAutocomplete(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("recall")
                    .setDescription("Recall all cards from this deck to start anew")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to recall').setAutocomplete(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("shuffle")
                    .setDescription("Shuffle a deck")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to shuffle').setAutocomplete(true))
                ) 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("review")
                    .setDescription("Review all the cards available in a deck")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to review').setAutocomplete(true))
                )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("pick")
                    .setDescription("Pick a card (or cards) from the discard pile")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to pick from').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("burn")
                    .setDescription("Move a specified number of cards from the top of a deck to a destination without revealing them.")
                    .addIntegerOption(option =>
                        option.setName('count')
                              .setDescription('Number of cards to burn.')
                              .setRequired(true)
                              .setMinValue(1))
                    .addStringOption(option =>
                        option.setName('deck')
                              .setDescription('Deck to burn from.')
                              .setAutocomplete(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to burn the cards').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("remove")
                    .setDescription("Remove a deck from the game entirely.")
                    .addStringOption(option => option.setName('deckname').setDescription('Name of the deck to remove').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('confirm').setDescription("Type 'delete' to confirm").setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("prune")
                    .setDescription("Remove specific cards from a deck's complete card list and reshuffle.")
                    .addStringOption(option => option.setName('deck').setDescription('Deck to prune').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("addcard")
                    .setDescription("Add a card to an in-game deck recipe (goes to discard, not draw)")
                    .addStringOption(option => option.setName('name').setDescription('Name of the card').setRequired(true))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to add to').setAutocomplete(true))
                    .addStringOption(option => option.setName('url').setDescription('Image URL for the card'))
                    .addStringOption(option => option.setName('type').setDescription('Card type (shown in formats A and B)'))
                    .addStringOption(option => option.setName('suit').setDescription('Suit — used to sort hands; not shown on the card'))
                    .addStringOption(option => option.setName('value').setDescription('Value — used to sort hands; shown only with format C'))
                    .addStringOption(option => option.setName('description').setDescription('Card description'))
                    .addIntegerOption(option => option.setName('copies').setDescription('Number of copies to add (default 1)').setMinValue(1).setMaxValue(50))
                    .addStringOption(option => option.setName('format').setDescription(GameFormatter.CARD_FORMAT_OPTION_DESCRIPTION).addChoices(
                        ...GameFormatter.CARD_FORMAT_CHOICES
                    ))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("addlist")
                    .setDescription("Bulk-add cards from a comma list or uploaded .csv file (goes to discard)")
                    .addStringOption(option => option.setName('customlist').setDescription('Comma-separated card names (omit to upload a .csv file)'))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to add to').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("editcard")
                    .setDescription("Edit a card: pick deck, then card, then a pop-up with current fields")
                    .addStringOption(option => option.setName('deck').setDescription('Deck that contains the card').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('card').setDescription('Card to edit (name · short id) — pick a deck first').setRequired(true).setAutocomplete(true))
            );
        });
        this.data.addSubcommandGroup(group =>
            group.setName("hand").setDescription("Manage cards in your hand")
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("discard")
                        .setDescription("discard a card (not shown to everyone)")
                        .addStringOption(option => option.setName('card').setDescription('Card to discard').setAutocomplete(true).setRequired(true))
                        .addStringOption(option => option.setName('destination').setDescription('Where to discard the card').setAutocomplete(true))
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("discardall")
                        .setDescription("Discards all cards from your hand.")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("view")
                        .setDescription("View your current hand and play area, including card images.")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("show")
                        .setDescription("Show a card from your hand to other players. The card stays in your hand.")
                        .addStringOption(option => option.setName('card').setDescription('Card to show').setAutocomplete(true).setRequired(true))
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("showall")
                        .setDescription("Show all cards from your hand to other players. Cards stay in your hand.")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("play")
                        .setDescription("Play a card from your hand.")
                        .addStringOption(option => option.setName('card').setDescription('Card to play').setAutocomplete(true).setRequired(true))
                        .addStringOption(option => option.setName('destination').setDescription('Where to play the card').setAutocomplete(true))
                )
                .addSubcommand(subcommand =>
                    subcommand  
                        .setName("playmultiple")
                        .setDescription("Play multiple cards from your hand (to discard or your play area).")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("playsimultaneous")
                        .setDescription("Select card(s) for simultaneous play.")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("simultaneousreveal")
                        .setDescription("Reveal all simultaneous cards")
                )
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("return")
                        .setDescription("return a card from your hand to the top of a deck or pile")
                        .addStringOption(option => option.setName('card').setDescription('Card to return').setAutocomplete(true).setRequired(true))
                        .addStringOption(option => option.setName('destination').setDescription('Where to return the card').setAutocomplete(true))
                )    
                .addSubcommand(subcommand =>
                    subcommand
                        .setName("pass")
                        .setDescription("Pass one or more cards from your hand to another player")
                        .addUserOption(option => option.setName('target').setDescription('Player to pass cards to').setRequired(true))
                )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("player").setDescription("Manage cards of other players")
            .addSubcommand(subcommand => 
                subcommand
                    .setName("steal")
                    .setDescription("Steal a random card from another player")
                    .addUserOption(option => option.setName('target').setDescription('Target Player of your steal').setRequired(true))
                )    
        );
        this.data.addSubcommandGroup(group =>
            group.setName("draft").setDescription("Manage a card draft")           
            .addSubcommand(subcommand =>
                subcommand
                    .setName("deal")
                    .setDescription("deal cards to the draft")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to deal each player to draft from').setRequired(true))
                    .addStringOption(option => option.setName('deck').setDescription('Deck to deal from').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("take")
                    .setDescription("take a card from the draft")
                    .addStringOption(option => option.setName('card').setDescription('Card to take').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("pass")
                    .setDescription("pass the draft cards to the next player (for all players!!)")
                    .addStringOption(option => option.setName('direction').setDescription('Which direction to pass ALL cards for ALL players').setRequired(true)
                    .addChoices({name: "Clockwise (in turn order)", value: "asc"},{name: "Counterclockwise (reverse turn order)", value: "desc"}))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("return")
                    .setDescription("return a card to the draft (aka un-draft a card)")
                    .addStringOption(option => option.setName('card').setDescription('Card to un-draft').setAutocomplete(true).setRequired(true))
            )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("builder").setDescription("Manage a deckbuilder game") 
            .addSubcommand(subcommand =>
                subcommand
                    .setName("new")               
                    .setDescription("Create decks for each player in a deckbuilder")
                    .addStringOption(option => option.setName('basecardset').setDescription('Base set of cards for each player').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('supplyset').setDescription('General set of cards for add/remove').setRequired(true).setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("add")
                    .setDescription("Add a card to your deck")
                    .addStringOption(option => option.setName('card').setDescription('Card to add').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("remove")
                    .setDescription("Remove a card from your deck")
                    .addStringOption(option => option.setName('card').setDescription('Card to remove').setAutocomplete(true).setRequired(true))
            )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("playarea").setDescription("Manage cards in your play area")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("discard")
                    .setDescription("Discard one or more cards from your play area.") // Updated description
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("pick")
                    .setDescription("Pick up one or more cards from your play area into your hand.") // Updated description
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("take")
                    .setDescription("Take one or more cards from another player's play area into yours.") // Updated description
                    .addUserOption(option => option.setName('target').setDescription('The player to take cards from').setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("give")
                    .setDescription("Give one or more cards from your play area to another player.") // Updated description
                    .addUserOption(option => option.setName('target').setDescription('The player to give cards to').setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("move")
                    .setDescription("Move cards from any player's play area to a specific destination.")
                    .addUserOption(option => option.setName('source').setDescription('The player whose play area to take cards from').setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to move the cards').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('destinationplayer').setDescription('Which player\'s play area (if destination is Play Area)').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("clearall")
                    .setDescription("Move all cards from all play areas to the discard pile(s).")
            )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("pile").setDescription("Manage global card piles")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("create")
                    .setDescription("Create a new global pile")
                    .addStringOption(option => option.setName('name').setDescription('Name of the pile').setRequired(true))
                    .addBooleanOption(option => option.setName('secret').setDescription('Make this pile secret (cards hidden)'))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("delete")
                    .setDescription("Delete a global pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to delete').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('confirm').setDescription("Type 'delete' to confirm").setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("list")
                    .setDescription("List all global piles")
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("configure")
                    .setDescription("Configure a pile's settings")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to configure').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('config').setDescription('Setting to configure').setRequired(true)
                        .addChoices(
                            {name: "Secret (hide cards)", value: "secret"},
                            {name: "Show Top Card", value: "showtopcard"}
                        ))
                    .addBooleanOption(option => option.setName('value').setDescription('True or False').setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("play")
                    .setDescription("Play a card from your hand to a pile")
                    .addStringOption(option => option.setName('card').setDescription('Card to play').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('pile').setDescription('Pile to play to').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("take")
                    .setDescription("Take cards from a pile to your hand")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to take from').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("move")
                    .setDescription("Move cards from a pile to a specific destination")
                    .addStringOption(option => option.setName('sourcepile').setDescription('Pile to move cards from').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to move the cards').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('destinationplayer').setDescription('Which player\'s play area (if destination is Play Area)').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("peek")
                    .setDescription("Privately view cards in a pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to peek at').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("view")
                    .setDescription("Publicly view cards in a pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to view').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("shuffle")
                    .setDescription("Shuffle a pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to shuffle').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("draw")
                    .setDescription("Draw top card from a pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to draw from').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("drawmultiple")
                    .setDescription("Draw multiple cards from a pile")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to draw').setRequired(true).setMinValue(1))
                    .addStringOption(option => option.setName('pile').setDescription('Pile to draw from').setAutocomplete(true).setRequired(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("flip")
                    .setDescription("Flip top card from a pile")
                    .addStringOption(option => option.setName('pile').setDescription('Pile to flip from').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to send the flipped card (default: Game Board)').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("flipmultiple")
                    .setDescription("Flip multiple cards from the top of a pile at once")
                    .addIntegerOption(option => option.setName('count').setDescription('Number of cards to flip').setRequired(true).setMinValue(1))
                    .addStringOption(option => option.setName('pile').setDescription('Pile to flip from').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to send the flipped cards (default: Game Board)').setAutocomplete(true))
            )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("gameboard").setDescription("Manage the shared game board")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("take")
                    .setDescription("Take a card from the game board")
                    .addStringOption(option => option.setName('card').setDescription('Card to take').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to take the card').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("discard")
                    .setDescription("Discard a card from the game board")
                    .addStringOption(option => option.setName('card').setDescription('Card to discard').setAutocomplete(true).setRequired(true))
                    .addStringOption(option => option.setName('destination').setDescription('Where to discard the card').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("move")
                    .setDescription("Move cards from the game board to a specific destination")
                    .addStringOption(option => option.setName('destination').setDescription('Where to move the cards').setRequired(true).setAutocomplete(true))
                    .addStringOption(option => option.setName('destinationplayer').setDescription('Which player\'s play area (if destination is Play Area)').setAutocomplete(true))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("view")
                    .setDescription("View all cards on the game board")
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("clear")
                    .setDescription("Clear all cards from the game board to discard piles")
            )
        );
        this.data.addSubcommandGroup(group =>
            group.setName("trick").setDescription("Collect and track tricks for trick-taking games")
            .addSubcommand(subcommand =>
                subcommand
                    .setName("collect")
                    .setDescription("Collect all cards from the board (or play areas) into a player's tricks pile")
                    .addUserOption(option => option.setName('winner').setDescription('Player who won the trick').setRequired(true))
                    .addStringOption(option => option.setName('source').setDescription('Where to collect trick cards from')
                        .addChoices(
                            { name: "Game Board", value: "board" },
                            { name: "Play Areas", value: "playareas" }
                        ))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("summary")
                    .setDescription("Show tricks won per player this round")
                    .addBooleanOption(option => option.setName('showcards').setDescription("Show the cards in each player's tricks"))
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("endround")
                    .setDescription("Post round summary, return trick cards to decks, reshuffle, and start the next round")
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("undo")
                    .setDescription("Undo the last collected trick and restore its cards")
            )
            .addSubcommand(subcommand =>
                subcommand
                    .setName("setup")
                    .setDescription("Configure trick-taking options (winner-leads ping and default source)")
                    .addStringOption(option => option.setName('lead').setDescription('Ping the trick winner to lead next')
                        .addChoices(
                            { name: "Winner leads", value: "winner" },
                            { name: "Off", value: "off" }
                        ))
                    .addStringOption(option => option.setName('source').setDescription('Default source for collecting tricks')
                        .addChoices(
                            { name: "Game Board", value: "board" },
                            { name: "Play Areas", value: "playareas" }
                        ))
            )
        );
    }

    async execute(interaction) {
        try {
            switch (interaction.options.getSubcommandGroup(false)) { // Added false to allow non-grouped commands like help
                case "deck":
                    switch (interaction.options.getSubcommand()) {
                        case "check":
                            await Check.execute(interaction, this.client)
                            break
                        case "configure":
                            await Configure.execute(interaction, this.client)
                            break
                        case "deal":
                            await Deal.execute(interaction, this.client)
                            break
                        case "draw":
                            await Draw.execute(interaction, this.client)
                            break
                        case "drawmultiple":
                            await DrawMulti.execute(interaction, this.client)
                            break
                        case "flipcard":
                            await Flip.execute(interaction, this.client)
                            break
                        case "flipmultiple":
                            await FlipMulti.execute(interaction, this.client)
                            break
                        case "new":
                            await NewDeck.execute(interaction, this.client)
                            break
                        case "pick":
                            await Pick.execute(interaction, this.client)
                            break
                        case "recall":
                            await Recall.execute(interaction, this.client)
                            break
                        case "review":
                            await Review.execute(interaction, this.client)
                            break
                        case "shuffle":
                            await Shuffle.execute(interaction, this.client)
                            break
                        case "burn":
                            await Burn.execute(interaction, this.client)
                            break
                        case "peek":
                            await DeckPeek.execute(interaction, this.client)
                            break
                        case "remove":
                            await DeckRemove.execute(interaction, this.client)
                            break
                        case "prune":
                            await DeckPrune.execute(interaction, this.client)
                            break
                        case "addcard":
                            await DeckAddCard.execute(interaction, this.client)
                            break
                        case "addlist":
                            await DeckAddList.execute(interaction, this.client)
                            break
                        case "editcard":
                            await DeckEditCard.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Command not fully written yet :(", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "draft":
                    switch (interaction.options.getSubcommand()) {
                        case "deal":
                            await DraftDeal.execute(interaction, this.client)
                            break
                        case "pass":
                            await DraftPass.execute(interaction, this.client)
                            break
                        case "take":
                            await DraftTake.execute(interaction, this.client)
                            break
                        case "return":
                            await DraftReturn.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Command not fully written yet :(", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "player":
                    switch (interaction.options.getSubcommand()) {
                        case "steal":
                            await Steal.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Command not fully written yet :(", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "builder":
                    switch (interaction.options.getSubcommand()) {
                        case "new":
                            await BuildNew.execute(interaction, this.client)
                            break
                        case "add":
                            await BuildAdd.execute(interaction, this.client)
                            break
                        case "remove":
                            await BuildRemove.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Command not fully written yet :(", flags: MessageFlags.Ephemeral })
                    }
                    break
                // Restoring playarea group handling
                case "playarea":
                    switch (interaction.options.getSubcommand()) {
                        case "discard":
                            await PlayAreaDiscard.execute(interaction, this.client)
                            break
                        case "pick":
                            await PlayAreaPick.execute(interaction, this.client)
                            break
                        case "take":
                            await PlayAreaTake.execute(interaction, this.client)
                            break
                        case "give":
                            await PlayAreaGive.execute(interaction, this.client)
                            break
                        case "move":
                            await PlayAreaMove.execute(interaction, this.client)
                            break
                        case "clearall":
                            await PlayAreaClearAll.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Unknown playarea command.", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "hand":
                    switch (interaction.options.getSubcommand()) {
                        case "discard":
                            await Discard.execute(interaction, this.client)
                            break
                        case "discardall":
                            await DiscardAll.execute(interaction, this.client)
                            break
                        case "view":
                            await View.execute(interaction, this.client)
                            break
                        case "show":
                            await Show.execute(interaction, this.client)
                            break
                        case "showall":
                            await ShowAll.execute(interaction, this.client)
                            break
                        case "play":
                            await Play.execute(interaction, this.client)
                            break
                        case "playmultiple":
                            await PlayMulti.execute(interaction, this.client)
                            break
                        case "playsimultaneous":
                            await PlaySimultaneous.execute(interaction, this.client)
                            break
                        case "simultaneousreveal":
                            await SimultaneousReveal.execute(interaction, this.client)
                            break
                        case "return":
                            await Rturn.execute(interaction, this.client)
                            break
                        case "pass": {
                            const Pass = require('../../subcommands/cards/pass')
                            await Pass.execute(interaction, this.client)
                            break
                        }
                        default:
                            await interaction.reply({ content: "Command not fully written yet :(", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "pile":
                    switch (interaction.options.getSubcommand()) {
                        case "create":
                            await PileCreate.execute(interaction, this.client)
                            break
                        case "delete":
                            await PileDelete.execute(interaction, this.client)
                            break
                        case "list":
                            await PileList.execute(interaction, this.client)
                            break
                        case "configure":
                            await PileConfigure.execute(interaction, this.client)
                            break
                        case "play":
                            await PilePlay.execute(interaction, this.client)
                            break
                        case "take":
                            await PileTake.execute(interaction, this.client)
                            break
                        case "move":
                            await PileMove.execute(interaction, this.client)
                            break
                        case "peek":
                            await PilePeek.execute(interaction, this.client)
                            break
                        case "view":
                            await PileView.execute(interaction, this.client)
                            break
                        case "shuffle":
                            await PileShuffle.execute(interaction, this.client)
                            break
                        case "draw":
                            await PileDraw.execute(interaction, this.client)
                            break
                        case "drawmultiple":
                            await PileDrawMultiple.execute(interaction, this.client)
                            break
                        case "flip":
                            await PileFlip.execute(interaction, this.client)
                            break
                        case "flipmultiple":
                            await PileFlipMultiple.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Unknown pile command.", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "gameboard":
                    switch (interaction.options.getSubcommand()) {
                        case "take":
                            await GameBoardTake.execute(interaction, this.client)
                            break
                        case "discard":
                            await GameBoardDiscard.execute(interaction, this.client)
                            break
                        case "move":
                            await GameBoardMove.execute(interaction, this.client)
                            break
                        case "view":
                            await GameBoardView.execute(interaction, this.client)
                            break
                        case "clear":
                            await GameBoardClear.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Unknown gameboard command.", flags: MessageFlags.Ephemeral })
                    }
                    break
                case "trick":
                    switch (interaction.options.getSubcommand()) {
                        case "collect":
                            await TrickCollect.execute(interaction, this.client)
                            break
                        case "summary":
                            await TrickSummary.execute(interaction, this.client)
                            break
                        case "endround":
                            await TrickEndRound.execute(interaction, this.client)
                            break
                        case "undo":
                            await TrickUndo.execute(interaction, this.client)
                            break
                        case "setup":
                            await TrickSetup.execute(interaction, this.client)
                            break
                        default:
                            await interaction.reply({ content: "Unknown trick command.", flags: MessageFlags.Ephemeral })
                    }
                    break
                default: // Handles commands without a group, like /cards help
                    switch (interaction.options.getSubcommand()) {
                        case "help":
                            await Help.execute(interaction, this.client)
                            break
                        default:
                            // This case should ideally not be reached if getSubcommandGroup() is null for non-grouped commands
                            // However, if a command has no group and is not 'help', it might fall here.
                            // Or if getSubcommandGroup(false) returns null and it's not 'help'.
                            await interaction.reply({ content: "This command structure is not recognized or the command is incomplete.", flags: MessageFlags.Ephemeral })
                    }
                    break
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

module.exports = Cards