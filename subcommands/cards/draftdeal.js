const GameHelper = require('../../modules/GlobalGameHelper')
const GameStatusHelper = require('../../modules/GameStatusHelper')
const Draft = require('../../modules/gameLogic/draft')
const { withGameDocumentLock } = require('../../modules/gameDocumentLock')

class Deal {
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

        await interaction.deferReply()

        const outcome = await withGameDocumentLock(interaction.guildId, interaction.channelId, async () => {
            const gameData = await GameHelper.getGameData(client, interaction)
            if (gameData.isdeleted) {
                return { kind: 'no_game' }
            }

            const cardCount = interaction.options.getInteger('count')
            const deckResult = GameHelper.resolveDeckOption(gameData, interaction.options.getString('deck'))
            if (deckResult.unspecified) {
                return { kind: 'unspecified_deck', deckResult }
            }

            const playerNames = {}
            for (const player of gameData.players || []) {
                const cached = interaction.guild?.members?.cache?.get?.(player.userId)?.displayName
                if (cached) playerNames[player.userId] = cached
            }

            const result = Draft.dealDraft(gameData, {
                deck: deckResult.deck,
                count: cardCount,
                actor: {
                    id: interaction.user.id,
                    username: interaction.user.username,
                    displayName: interaction.member?.displayName || interaction.user.username,
                },
                playerNames,
            })

            if (!result.ok) {
                return { kind: 'failed', result }
            }

            await client.setGameDataV2(interaction.guildId, 'game', interaction.channelId, gameData)
            return { kind: 'ok', gameData, result }
        })

        if (outcome.kind === 'no_game') {
            await interaction.editReply({ content: 'There is no game in this channel.' })
            return
        }
        if (outcome.kind === 'unspecified_deck') {
            await GameHelper.replyIfUnspecifiedDeck(interaction, outcome.deckResult)
            return
        }
        if (outcome.kind === 'failed') {
            await interaction.editReply({ content: outcome.result.content })
            return
        }

        await GameStatusHelper.sendGameStatus(interaction, client, outcome.gameData, {
            content: outcome.result.content,
        })
    }
}

module.exports = new Deal()
