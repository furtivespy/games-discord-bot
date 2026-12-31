const { MessageFlags } = require('discord.js')
const GameHelper = require('../../modules/GlobalGameHelper')
const GameDB = require('../../db/anygame.js')
const DeckRecipeHelper = require('../../modules/DeckRecipeHelper')
const DeckCsvUploadModal = require('../../modules/DeckCsvUploadModal')

class DeckAddList {
    async execute(interaction, client) {
        if (interaction.isAutocomplete()) {
            let gameData = await GameHelper.getGameData(client, interaction)
            await GameHelper.getDeckAutocomplete(gameData, interaction)
            return
        }

        const customlist = interaction.options.getString('customlist')
        if (!customlist || customlist.trim().length === 0) {
            const gameData = await GameHelper.getGameData(client, interaction)
            if (gameData.isdeleted) {
                await interaction.reply({
                    content: `There is no game in this channel.`,
                    flags: MessageFlags.Ephemeral,
                })
                return
            }

            const deckResult = GameHelper.resolveDeckOption(gameData, interaction.options.getString('deck'))
            if (deckResult?.unspecified) {
                await interaction.reply({
                    content: GameHelper.SPECIFY_DECK_MESSAGE,
                    flags: MessageFlags.Ephemeral,
                })
                return
            }
            if (!deckResult?.deck) {
                await interaction.reply({
                    content: `No Deck Found`,
                    flags: MessageFlags.Ephemeral,
                })
                return
            }

            await DeckCsvUploadModal.openAddListModal(interaction, { deckName: deckResult.deck.name })
            return
        }

        const [, gameData] = await Promise.all([
            interaction.deferReply(),
            GameHelper.getGameData(client, interaction)
        ])

        if (gameData.isdeleted) {
            await interaction.editReply({ content: `There is no game in this channel.` })
            return
        }

        const deckResult = GameHelper.resolveDeckOption(gameData, interaction.options.getString('deck'))
        if (await GameHelper.replyIfUnspecifiedDeck(interaction, deckResult)) {
            return
        }
        const deck = deckResult.deck
        if (!deck) {
            await interaction.editReply({ content: `No Deck Found` })
            return
        }

        const names = DeckRecipeHelper.parseNameList(customlist)
        if (names.length < 1) {
            await interaction.editReply({ content: `No card names found in the list. Use comma-separated names, same as /cards deck new custom-csv.` })
            return
        }

        const added = DeckRecipeHelper.addCardsFromNameList(deck, customlist)

        try {
            const actorDisplayName = interaction.member?.displayName || interaction.user.username
            const historyNames = DeckRecipeHelper.formatAddListContent(actorDisplayName, deck.name, names)

            GameHelper.recordMove(
                gameData,
                interaction.user,
                GameDB.ACTION_CATEGORIES.CARD,
                GameDB.ACTION_TYPES.ADD,
                historyNames,
                {
                    deckName: deck.name,
                    cardIds: added.map(card => card.id),
                    cardCount: added.length,
                    newDeckSize: deck.allCards.length,
                    action: "add list to in-game deck recipe"
                }
            )
        } catch (error) {
            console.warn('Failed to record deck addlist in history:', error)
        }

        await client.setGameDataV2(interaction.guildId, "game", interaction.channelId, gameData)

        const actorDisplayName = interaction.member?.displayName || interaction.user.username
        await DeckRecipeHelper.editReplyAfterSave(interaction, {
            content: DeckRecipeHelper.formatAddListContent(actorDisplayName, deck.name, names),
            embeds: DeckRecipeHelper.buildAddCardEmbeds(gameData),
        })
    }
}

module.exports = new DeckAddList()
