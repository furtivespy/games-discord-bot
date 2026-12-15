const GameHelper = require('../../modules/GlobalGameHelper')
const GameDB = require('../../db/anygame.js')
const { remove, cloneDeep, shuffle } = require('lodash')
const GameStatusHelper = require('../../modules/GameStatusHelper')
const Tricks = require('../../modules/gameLogic/tricks')

class Recall {
    async execute(interaction, client) {
        if (interaction.isAutocomplete()) {
            let gameData = await GameHelper.getGameData(client, interaction)
            if (gameData.isdeleted || gameData.decks.length < 1){
                await interaction.respond([])
                return
            }
            await interaction.respond(gameData.decks.map(d => ({name: d.name, value: d.name})))
            return
        }

        const [, gameData] = await Promise.all([
            interaction.deferReply(),
            GameHelper.getGameData(client, interaction)
        ])

        if (gameData.isdeleted) {
            await interaction.editReply({ content: `There is no game in this channel.`})
            return
        }

        const deckResult = GameHelper.resolveDeckOption(gameData, interaction.options.getString('deck'))
        if (await GameHelper.replyIfUnspecifiedDeck(interaction, deckResult)) {
            return
        }
        const deck = deckResult.deck
        if (!deck){
            await interaction.editReply({ content: `No Deck`})
            return
        } 

        gameData.players.forEach(player => {
            // Helper function to safely remove cards by origin
            const removeCardsFromLocation = (locationArray) => {
                if (Array.isArray(locationArray)) {
                    remove(locationArray, card => card.origin === deck.name);
                }
            };

            if (player.hands) {
                removeCardsFromLocation(player.hands.main);
                removeCardsFromLocation(player.hands.draft);
                removeCardsFromLocation(player.hands.played);
                removeCardsFromLocation(player.hands.passed);
                removeCardsFromLocation(player.hands.received);
                removeCardsFromLocation(player.hands.simultaneous);
            }

            if (player.playArea) { // playArea is directly on player object
                removeCardsFromLocation(player.playArea);
            }
        });

        if (Array.isArray(gameData.gameBoard)) {
            remove(gameData.gameBoard, card => card.origin === deck.name);
        }
        Tricks.removeDeckCardsFromTricks(gameData, deck.name);

        deck.piles.discard.cards = []
        deck.piles.draw.cards = cloneDeep(shuffle(deck.allCards))

        // Record history - major game state change affecting all players
        try {
            const actorDisplayName = interaction.member?.displayName || interaction.user.username
            
            GameHelper.recordMove(
                gameData,
                interaction.user,
                GameDB.ACTION_CATEGORIES.CARD,
                GameDB.ACTION_TYPES.RECALL,
                `${actorDisplayName} recalled all cards from ${deck.name} and reshuffled deck`,
                {
                    deckName: deck.name,
                    totalCards: deck.allCards.length,
                    action: "deck recall and reshuffle"
                }
            )
        } catch (error) {
            console.warn('Failed to record deck recall in history:', error)
        }

        await client.setGameDataV2(interaction.guildId, "game", interaction.channelId, gameData)
        await GameStatusHelper.sendGameStatus(interaction, client, gameData,
          { content: `All cards recalled to ${deck.name}` }
        );
    }
}

module.exports = new Recall()