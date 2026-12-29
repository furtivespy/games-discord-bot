const { MessageFlags } = require("discord.js");
const GameHelper = require('../../modules/GlobalGameHelper')
const { sortBy, find, filter } = require('lodash')
const Formatter = require('../../modules/GameFormatter')
const GameStatusHelper = require('../../modules/GameStatusHelper')
const Draft = require('../../modules/gameLogic/draft')
const { withGameDocumentLock } = require('../../modules/gameDocumentLock')

class Take {
    async execute(interaction, client) {
        if (interaction.isAutocomplete()) {
            let gameData = await GameHelper.getGameData(client, interaction)
            let ddplayer = find(gameData.players, {userId: interaction.user.id})
            if (gameData.isdeleted || !ddplayer || !ddplayer.hands.draft) {
                await interaction.respond([]);
                return
            }

            await interaction.respond(
                sortBy(
                    filter(ddplayer.hands.draft,
                        crd => Formatter.cardShortName(crd).toLowerCase()
                            .includes(interaction.options.getString('card').toLowerCase())
                        ), ['suit', 'value', 'name']).map(crd =>
                    ({name: Formatter.cardShortName(crd), value: crd.id}))
            )
            return
        }

        await interaction.deferReply()

        const outcome = await withGameDocumentLock(interaction.guildId, interaction.channelId, async () => {
            const gameData = await GameHelper.getGameData(client, interaction)
            if (gameData.isdeleted) {
                return { kind: 'no_game' }
            }

            const cardid = interaction.options.getString('card')
            const player = find(gameData.players, { userId: interaction.user.id })
            const result = Draft.takeDraftCard(gameData, {
                player,
                cardId: cardid,
                actor: {
                    id: interaction.user.id,
                    username: interaction.user.username,
                    displayName: interaction.member?.displayName || interaction.user.username,
                },
            })

            if (!result.ok) {
                return { kind: 'failed', result }
            }

            await client.setGameDataV2(interaction.guildId, 'game', interaction.channelId, gameData)
            return { kind: 'ok', gameData, player, result }
        })

        if (outcome.kind === 'no_game') {
            await interaction.editReply({ content: 'There is no game in this channel.' })
            return
        }
        if (outcome.kind === 'failed') {
            await interaction.editReply({ content: outcome.result.content })
            return
        }

        const { gameData, player, result } = outcome
        const theCard = result.card

        const [, handInfo] = await Promise.all([
            interaction.editReply({ content: result.content }),
            Formatter.playerSecretHandAndImages(gameData, player)
        ])

        if (result.readyToPass) {
            await GameStatusHelper.sendPublicStatusUpdate(interaction, client, gameData, {
                content: `It's probably time to pass!`
            })
        }

        if (handInfo.attachments.length > 0) {
            await interaction.followUp({
                content: 'You drafted:',
                embeds: [Formatter.oneCard(theCard), ...handInfo.embeds],
                files: [...handInfo.attachments],
                flags: MessageFlags.Ephemeral
            })
        } else {
            await interaction.followUp({
                content: 'You drafted:',
                embeds: [Formatter.oneCard(theCard), ...handInfo.embeds],
                flags: MessageFlags.Ephemeral
            })
        }
    }
}

module.exports = new Take()
