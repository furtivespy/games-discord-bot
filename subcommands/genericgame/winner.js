const GameDB = require('../../db/anygame.js')
const GameHelper = require('../../modules/GlobalGameHelper')
const { cloneDeep, find } = require('lodash')
const Formatter = require('../../modules/GameFormatter')
const WinnerPortrait = require('../../modules/WinnerPortrait')

class NewGame {
    async execute(interaction, client) {
        const [, loaded] = await Promise.all([
            interaction.deferReply(),
            client.getGameDataV2(interaction.guildId, 'game', interaction.channelId)
        ])

        let gameData = Object.assign(
            {},
            cloneDeep(GameDB.defaultGameData),
            loaded
        )

        if (gameData.isdeleted) {
            await interaction.editReply({ content: `No active game in this channel` })
        } else {
            let players = [];
            const winnerUsers = {};

            for(let i=0; i<gameData.players.length; i++){
                let variable = `player${i+1}`
                const user = interaction.options.getUser(variable)
                if (user && find(gameData.players, {'userId': user.id})){
                    players.push(user.id);
                    winnerUsers[user.id] = user;
                }
            }            
            console.log(players)
            if (players.length > 0) {
                gameData.winner = players
                gameData.activePlayerId = null
                
                // Record history for game end with winners
                try {
                    const actorDisplayName = interaction.member?.displayName || interaction.user.username
                    const winnerNames = players.map(playerId => {
                        const player = find(gameData.players, {userId: playerId})
                        return interaction.guild.members.cache.get(playerId)?.displayName || player?.name || playerId
                    })
                    
                    GameHelper.recordMove(
                        gameData,
                        interaction.user,
                        GameDB.ACTION_CATEGORIES.GAME,
                        GameDB.ACTION_TYPES.NOTE,
                        `${actorDisplayName} declared game winner(s): ${winnerNames.join(', ')}`,
                        {
                            winnerUserIds: players,
                            winnerUsernames: winnerNames,
                            winnerCount: players.length,
                            declaredBy: actorDisplayName,
                            gameName: gameData.name,
                            totalPlayers: gameData.players.length
                        }
                    )
                } catch (error) {
                    console.warn('Failed to record winner declaration in history:', error)
                }
                
                //client.setGameData(`game-${interaction.channel.id}`, gameData)
                await client.setGameDataV2(interaction.guildId, "game", interaction.channelId, gameData)

                const winEmbed = await Formatter.GameWinner(gameData, interaction.guild)
                winEmbed.setFooter({text: `use /winshare to tell another channel about the win!`})

                await interaction.editReply({
                    embeds: [winEmbed]
                })

                WinnerPortrait.scheduleAfterWinnerPosted({
                    client,
                    interaction,
                    gameData,
                    winEmbed,
                    winnerIds: players,
                    winnerUsers,
                    portraitOption: interaction.options.getBoolean('portrait'),
                })
            } else {
                await interaction.editReply({ content: `I can't seem to find any of those players in this game...` })
            }

        }
    }
}


module.exports = new NewGame()