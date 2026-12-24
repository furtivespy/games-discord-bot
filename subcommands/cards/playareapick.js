const GameHelper = require('../../modules/GlobalGameHelper');
const GameDB = require('../../db/anygame.js');
const Formatter = require('../../modules/GameFormatter');
const {find, findIndex, pullAt } = require('lodash');
const { EmbedBuilder, StringSelectMenuBuilder, ActionRowBuilder, MessageFlags} = require('discord.js');

module.exports = {
    // data for subcommand group is in main cards.js
    async execute(interaction, client) {
        const [, gameData] = await Promise.all([
            interaction.deferReply({ flags: MessageFlags.Ephemeral }),
            GameHelper.getGameData(client, interaction)
        ]);
        if (gameData.isdeleted) {
            return interaction.editReply({ content: "No active game found in this channel."});
        }

        const player = find(gameData.players, { userId: interaction.user.id });
        if (!player) {
            return interaction.editReply({ content: "You don't seem to be a player in the current game."});
        }

        if (!player.playArea || player.playArea.length === 0) {
            return interaction.editReply({ content: "Your play area is currently empty. Nothing to pick."});
        }

        const options = player.playArea.map((card, index) => ({
            label: Formatter.cardShortName(card).substring(0, 100),
            description: (card.description || `Card at position ${index + 1}`).substring(0, 100),
            value: card.id,
        }));

        if (options.length === 0) {
            return interaction.editReply({ content: "No cards available in your play area to select."});
        }

        // StringSelectMenu can have max 25 options.
        if (options.length > 25) {
             // Truncate for now, or could implement pagination if many cards are common.
            await interaction.editReply({ content: "Your play area has too many cards to display in a single list for now. Only the first 25 are shown."});
            // No return, allow picking from the first 25.
        }

        const selectMenu = new StringSelectMenuBuilder()
            .setCustomId('playarea_pick_select')
            .setPlaceholder('Select card(s) to pick up from your play area')
            .setMinValues(1)
            .setMaxValues(Math.max(1, Math.min(options.length, 25))) // Allow picking up to 25 or total cards if less
            .addOptions(options.slice(0, 25));

        const row = new ActionRowBuilder().addComponents(selectMenu);

        const selectionMessage = await interaction.editReply({
            content: 'Which card(s) would you like to pick up from your play area?',
            components: [row]});

        const collectorFilter = i => i.user.id === interaction.user.id && i.customId === 'playarea_pick_select';
        try {
            const selectionInteraction = await selectionMessage.awaitMessageComponent({ filter: collectorFilter, time: 120000 }); // 120 seconds for multi-select

            const selectedCardIds = selectionInteraction.values;
            const pickedCards = [];
            const cardsToKeepInPlayArea = [];

            player.playArea.forEach(card => {
                if (selectedCardIds.includes(card.id)) {
                    pickedCards.push(card);
                } else {
                    cardsToKeepInPlayArea.push(card);
                }
            });

            if (pickedCards.length === 0) {
                await selectionInteraction.update({ content: "No valid cards were selected or an error occurred.", components: []});
                return;
            }

            player.playArea = cardsToKeepInPlayArea; // Update play area

            // Add to player's main hand (hands.main is an array of cards everywhere else in this bot)
            if (!player.hands) player.hands = {};
            if (!player.hands.main) {
                player.hands.main = [];
            } else if (!Array.isArray(player.hands.main)) {
                player.hands.main = Array.isArray(player.hands.main.cards)
                    ? player.hands.main.cards
                    : [];
            }
            player.hands.main.push(...pickedCards);


            // Record history
            try {
                const actorDisplayName = interaction.member?.displayName || interaction.user.username
                const cardNames = pickedCards.map(c => Formatter.cardShortName(c)).join(', ')
                
                GameHelper.recordMove(
                    gameData,
                    interaction.user,
                    GameDB.ACTION_CATEGORIES.CARD,
                    GameDB.ACTION_TYPES.TAKE,
                    `${actorDisplayName} picked ${pickedCards.length} cards from play area to hand: ${cardNames}`,
                    {
                        cardCount: pickedCards.length,
                        cardIds: pickedCards.map(c => c.id),
                        cardNames: cardNames,
                        source: "play area",
                        destination: "hand"
                    }
                )
            } catch (error) {
                console.warn('Failed to record play area pick in history:', error)
            }

            await client.setGameDataV2(interaction.guildId, "game", interaction.channelId, gameData);

            // Ephemeral confirmation of action, public follow-up, and the hand/play-area render
            // are all independent of each other, so they can run concurrently.
            const [, , handShowReply] = await Promise.all([
                selectionInteraction.update({
                    content: `You picked up ${pickedCards.length} card(s) from your play area: ${pickedCards.map(c => Formatter.cardShortName(c)).join(', ')}. They have been added to your hand.`,
                    components: []
                }),
                interaction.followUp({
                    content: `${interaction.member.displayName} picked up ${pickedCards.length} card(s) from their play area.`}),
                Formatter.playerSecretHandAndImages(gameData, player)
            ]);

            // Display updated hand and play area to the player (ephemeral)
            await interaction.followUp({
                content: "Your updated hand and play area:",
                embeds: handShowReply.embeds,
                files: handShowReply.attachments,
                flags: MessageFlags.Ephemeral
            });

        } catch (e) {
            if (e.code === 'InteractionCollectorError') { // Timeout
                await interaction.editReply({ content: 'Card selection timed out. Please try the command again.', components: []});
            } else {
                client.logger.log(e, 'error');
                await interaction.editReply({ content: 'An error occurred during card selection for picking.', components: []});
            }
        }
    }
};
