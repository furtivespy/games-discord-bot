const GameDB = require('../../db/anygame.js')
const { find } = require('lodash')
const Formatter = require('../../modules/GameFormatter')
const UserPreferences = require('../../modules/UserPreferences')
const GameHelper = require('../../modules/GlobalGameHelper')

class ShowAll {
    async execute(interaction, client) {
        const [, gameData] = await Promise.all([
            interaction.deferReply(),
            GameHelper.getGameData(client, interaction)
        ]);

        if (gameData.isdeleted) {
            await interaction.editReply({ content: `There is no game in this channel.`})
            return
        }

        let player = find(gameData.players, {userId: interaction.user.id})
        if (!player){
            await interaction.editReply({ content: "Something is broken!?"})
            return
        }

        const cardsInHand = player.hands?.main || []
        if (cardsInHand.length < 1) {
            await interaction.editReply({ content: "You have no cards in your hand to show."})
            return
        }

        const cardsToShow = Formatter.cardSort(cardsInHand)

        try {
            const actorDisplayName = interaction.member?.displayName || interaction.user.username
            const cardNames = cardsToShow.map(card => Formatter.cardShortName(card))

            GameHelper.recordMove(
                gameData,
                interaction.user,
                GameDB.ACTION_CATEGORIES.CARD,
                GameDB.ACTION_TYPES.REVEAL,
                `${actorDisplayName} revealed all ${cardsToShow.length} cards from hand`,
                {
                    cardCount: cardsToShow.length,
                    cardNames: cardNames,
                    cardIds: cardsToShow.map(card => card.id),
                    source: "hand",
                    action: "public reveal all"
                }
            )
        } catch (error) {
            console.warn('Failed to record card show all in history:', error)
        }

        await client.setGameDataV2(interaction.guildId, "game", interaction.channelId, gameData)

        const cardRevealStyle = UserPreferences.getCardRevealStyle(client, interaction.user.id)
        const [publicReply, handInfo] = await Promise.all([
            Formatter.buildMultiCardReply(
                cardsToShow,
                `All cards in ${interaction.member?.displayName || interaction.user.username}'s hand`,
                {
                    cardRevealStyle,
                    headerText: "Showing all cards in hand:",
                }
            ),
            Formatter.playerSecretHandAndImages(gameData, player, { cardRevealStyle })
        ]);

        await interaction.editReply(publicReply)
        await interaction.followUp(
            Formatter.handInfoToReplyPayload(handInfo, { isEphemeral: true })
        )
    }
}

module.exports = new ShowAll()
