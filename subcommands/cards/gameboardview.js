const { MessageFlags } = require("discord.js");
const GameHelper = require('../../modules/GlobalGameHelper')
const Formatter = require('../../modules/GameFormatter')
const UserPreferences = require('../../modules/UserPreferences')

class GameBoardView {
    async execute(interaction, client) {
        const [, gameData] = await Promise.all([
            interaction.deferReply({ flags: MessageFlags.Ephemeral }),
            GameHelper.getGameData(client, interaction)
        ]);

        if (gameData.isdeleted) {
            await interaction.editReply({ content: `There is no game in this channel.`})
            return
        }

        if (!gameData.gameBoard || gameData.gameBoard.length === 0) {
            await interaction.editReply({ content: `The Game Board is empty.`})
            return
        }

        const cardRevealStyle = UserPreferences.getCardRevealStyle(client, interaction.user.id)
        const [, followup] = await Promise.all([
            interaction.editReply({ 
                content: `Game Board (${gameData.gameBoard.length} cards)`}),
            Formatter.buildMultiCardReply(
                gameData.gameBoard,
                `All Cards on Game Board`,
                { cardRevealStyle, isEphemeral: true }
            )
        ]);

        if (followup) {
            await interaction.followUp(followup)
        }
    }
}

module.exports = new GameBoardView()
