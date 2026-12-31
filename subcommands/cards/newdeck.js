const { MessageFlags } = require('discord.js')
const GameHelper = require('../../modules/GlobalGameHelper')
const { find, cloneDeep, shuffle } = require('lodash')
const GameStatusHelper = require('../../modules/GameStatusHelper')
const GameDB = require("../../db/anygame.js")
const { materializeDeck, UNKNOWN_OR_DISABLED_CARD_SET } = require("../../db/catalogDecks.js")
const DeckBack = require("../../modules/DeckBack")
const DeckCsvUploadModal = require("../../modules/DeckCsvUploadModal")

class NewDeck {
    async execute(interaction, client) {
        if (interaction.isAutocomplete()) {
            let searchTerm = interaction.options.getString("cardset")
            try {
                searchTerm = interaction.options.getFocused()
            } catch (_) {}
            await interaction.respond(
                GameHelper.getCardLists(searchTerm)
            );
            return
        }

        const inputName = interaction.options.getString("name");
        const inputSet = interaction.options.getString("cardset");
        const inputCustom = interaction.options.getString("customlist");
        const backInput = DeckBack.parseBackUrlInput(interaction.options.getString("backurl"));

        if (inputSet === "custom-csv" && (!inputCustom || inputCustom.trim().length === 0)) {
            const gameData = await GameHelper.getGameData(client, interaction);
            if (gameData.isdeleted) {
                await interaction.reply({
                    content: `Please use "/game newgame" command to create a game. I need a game in this channel to attach the deck to.`,
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }
            if (backInput.error) {
                await interaction.reply({
                    content: backInput.error,
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }
            if (find(gameData.decks, { name: inputName })) {
                await interaction.reply({
                    content: `There is already a deck with that name...`,
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }
            await DeckCsvUploadModal.openNewDeckModal(interaction, {
                deckName: inputName,
                backUrl: backInput.present ? backInput.backUrl : null,
            });
            return;
        }

        const [, gameData] = await Promise.all([
            interaction.deferReply(),
            GameHelper.getGameData(client, interaction)
        ])

        if (gameData.isdeleted) {
            await interaction.editReply({
                content: `Please use "/game newgame" command to create a game. I need a game in this channel to attach the deck to.`});
            return
        }

        if (backInput.error) {
            await interaction.editReply({ content: backInput.error });
            return;
        }

        if (find(gameData.decks, { name: inputName })) {
            await interaction.editReply({
                content: `There is already a deck with that name...`});
            return;
        }

        let newdeck = Object.assign({}, GameDB.defaultDeck, {
            name: inputName,
        });

        const isEmptySet = GameDB.isEmptyCardSet(inputSet)
        let cardSetDisplay = inputSet
        if (inputSet != "custom-csv" && !isEmptySet) {
            const materialized = materializeDeck(inputName, inputSet);
            if (!materialized.ok) {
                await interaction.editReply({
                    content: UNKNOWN_OR_DISABLED_CARD_SET});
                return;
            }
            newdeck.allCards = materialized.cards;
            cardSetDisplay = materialized.name;
            if (materialized.backUrl) {
                DeckBack.applyBackUrl(newdeck, materialized.backUrl);
            }
        } else if (isEmptySet) {
            newdeck.allCards = [];
        } else {
            newdeck.allCards = GameDB.createCardFromStrList(inputName, inputCustom.split(',').map(card => card.trim()));
        }

        newdeck.piles.draw.cards = cloneDeep(shuffle(newdeck.allCards));
        if (backInput.present) {
            DeckBack.applyBackUrl(newdeck, backInput.backUrl);
        }
        gameData.decks.push(newdeck);

        // Record history
        try {
            const actorDisplayName = interaction.member?.displayName || interaction.user.username
            const cardSetType = inputSet === "custom-csv" ? "custom CSV" :
                               isEmptySet ? "empty deck" :
                               cardSetDisplay
            
            GameHelper.recordMove(
                gameData,
                interaction.user,
                GameDB.ACTION_CATEGORIES.CARD,
                GameDB.ACTION_TYPES.CREATE,
                `${actorDisplayName} created new deck "${inputName}" (${cardSetType}) with ${newdeck.allCards.length} cards`,
                {
                    deckName: inputName,
                    cardSetType: inputSet,
                    cardSetDisplay: cardSetType,
                    cardCount: newdeck.allCards.length,
                    isCustom: inputSet === "custom-csv" || isEmptySet,
                    customList: inputSet === "custom-csv" ? inputCustom : undefined
                }
            )
        } catch (error) {
            console.warn('Failed to record deck creation in history:', error)
        }

        await client.setGameDataV2(
            interaction.guildId,
            "game",
            interaction.channelId,
            gameData
        );

        await GameStatusHelper.sendGameStatus(interaction, client, gameData,
          { content: `Added and shuffled the new deck: ${inputName}` }
        );
    }
}

module.exports = new NewDeck();