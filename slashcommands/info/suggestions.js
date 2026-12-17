const SlashCommand = require("../../base/SlashCommand.js");
const {SlashCommandBuilder, MessageFlags} = require("discord.js");
const { cloneDeep } = require("lodash");
const {
  ADMIN_USER_ID,
  GLOBAL_SUGGESTIONS_GUILD_ID,
  STATUS_EMOJIS,
  SUGGESTION_STATUS,
  SUGGESTIONS_CHANNEL_ID,
  addGlobalSuggestion,
  defaultSuggestionsObject,
  migrateSuggestion,
  withSuggestionsLock,
} = require("../../modules/suggestions");

// Status colors for embeds (decimal values)
const STATUS_COLORS = {
  [SUGGESTION_STATUS.SUGGESTED]: 16753920,  // Orange (FFA500)
  [SUGGESTION_STATUS.IN_PROGRESS]: 3447003, // Blue (3498DB)
  [SUGGESTION_STATUS.COMPLETED]: 3066993,   // Green (2ECC71)
  [SUGGESTION_STATUS.REJECTED]: 15158332,   // Red (E74C3C)
  DEFAULT: 4130114                         // Original color
};

// Filter constants
const FILTER_OPTIONS = {
  ALL: 'ALL',
  ACTIVE: 'ACTIVE'
};

// Active statuses (for ACTIVE filter)
const ACTIVE_STATUSES = [SUGGESTION_STATUS.SUGGESTED, SUGGESTION_STATUS.IN_PROGRESS];

// Pagination
const SUGGESTIONS_PER_PAGE = 10;
const MAX_AUTOCOMPLETE_NAME_CHARS = 100;
const MAX_LIST_SUGGESTION_CHARS = 300;
const MAX_EMBED_DESCRIPTION_CHARS = 4096;

class Suggest extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "suggest",
      description: "Manage suggestions",
      usage: "suggest <add|list|vote|status>",
      enabled: true,
      permLevel: "User",
    });
    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .addSubcommand(subcommand =>
        subcommand
          .setName('add')
          .setDescription('Add a new suggestion')
          .addStringOption(option =>
            option
              .setName('suggestion')
              .setDescription('Your suggestion')
              .setRequired(true)
          )
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('list')
          .setDescription('List all current suggestions')
          .addStringOption(option =>
            option
              .setName('filter')
              .setDescription('Filter suggestions by status')
              .addChoices(
                { name: '💡🔨 Active (Suggested & In Progress)', value: FILTER_OPTIONS.ACTIVE },
                { name: 'All', value: FILTER_OPTIONS.ALL },
                { name: '💡 Suggested', value: SUGGESTION_STATUS.SUGGESTED },
                { name: '🔨 In Progress', value: SUGGESTION_STATUS.IN_PROGRESS },
                { name: '✅ Completed', value: SUGGESTION_STATUS.COMPLETED },
                { name: '❌ Rejected', value: SUGGESTION_STATUS.REJECTED }
              )
          )
          .addStringOption(option =>
            option
              .setName('sort')
              .setDescription('Sort suggestions by')
              .addChoices(
                { name: 'Most Votes', value: 'VOTES' },
                { name: 'Newest First', value: 'NEWEST' },
                { name: 'Oldest First', value: 'OLDEST' }
              )
          )
          .addIntegerOption(option =>
            option
              .setName('page')
              .setDescription('Page number to view')
              .setMinValue(1)
          )
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('vote')
          .setDescription('Vote for a suggestion')
          .addStringOption(option =>
            option
              .setName('suggestion')
              .setDescription('Choose which suggestion to vote for')
              .setAutocomplete(true)
              .setRequired(true)
          )
      )
      .addSubcommand(subcommand =>
        subcommand
          .setName('status')
          .setDescription('Update the status of a suggestion (Admin only)')
          .addStringOption(option =>
            option
              .setName('suggestion')
              .setDescription('Choose which suggestion to update')
              .setAutocomplete(true)
              .setRequired(true)
          )
          .addStringOption(option =>
            option
              .setName('status')
              .setDescription('The new status')
              .addChoices(
                { name: '💡 Suggested', value: SUGGESTION_STATUS.SUGGESTED },
                { name: '🔨 In Progress', value: SUGGESTION_STATUS.IN_PROGRESS },
                { name: '✅ Completed', value: SUGGESTION_STATUS.COMPLETED },
                { name: '❌ Rejected', value: SUGGESTION_STATUS.REJECTED }
              )
              .setRequired(true)
          )
      );
  }

  migrateSuggestion(oldSuggestion) {
    return migrateSuggestion(oldSuggestion);
  }

  sortSuggestions(suggestions, sortBy = 'VOTES') {
    return [...suggestions].sort((a, b) => {
      switch (sortBy) {
        case 'VOTES':
          return b.votes.count - a.votes.count;
        case 'NEWEST':
          return new Date(b.createdAt) - new Date(a.createdAt);
        case 'OLDEST':
          return new Date(a.createdAt) - new Date(b.createdAt);
        default:
          return b.votes.count - a.votes.count;
      }
    });
  }

  getStatusCounts(suggestions) {
    const counts = {
      [SUGGESTION_STATUS.SUGGESTED]: 0,
      [SUGGESTION_STATUS.IN_PROGRESS]: 0,
      [SUGGESTION_STATUS.COMPLETED]: 0,
      [SUGGESTION_STATUS.REJECTED]: 0,
      total: suggestions.length
    };

    suggestions.forEach(suggestion => {
      counts[suggestion.status] = (counts[suggestion.status] || 0) + 1;
    });

    return counts;
  }

  getStatusStats(counts) {
    return [
      `${STATUS_EMOJIS[SUGGESTION_STATUS.SUGGESTED]} Suggested: ${counts[SUGGESTION_STATUS.SUGGESTED]}`,
      `${STATUS_EMOJIS[SUGGESTION_STATUS.IN_PROGRESS]} In Progress: ${counts[SUGGESTION_STATUS.IN_PROGRESS]}`,
      `${STATUS_EMOJIS[SUGGESTION_STATUS.COMPLETED]} Completed: ${counts[SUGGESTION_STATUS.COMPLETED]}`,
      `${STATUS_EMOJIS[SUGGESTION_STATUS.REJECTED]} Rejected: ${counts[SUGGESTION_STATUS.REJECTED]}`
    ].join(' • ');
  }

  async execute(interaction) {
    try {
      // Handle autocomplete for vote and status commands
      if (interaction.isAutocomplete()) {
        const search = interaction.options.getString('suggestion')?.toLowerCase() || '';
        const suggestionData = Object.assign(
          {},
          cloneDeep(defaultSuggestionsObject),
          await this.client.getGameDataV2(
            GLOBAL_SUGGESTIONS_GUILD_ID,
            "suggest",
            SUGGESTIONS_CHANNEL_ID
          )
        );

        // Filter suggestions based on search term and status
        const filteredSuggestions = suggestionData.suggestions
          .filter(s => {
            // For voting, only show active suggestions
            if (interaction.options.getSubcommand() === 'vote') {
              return ACTIVE_STATUSES.includes(s.status) && 
                (search === '' || s.suggestion.toLowerCase().includes(search));
            }
            // For status updates (admin), show all suggestions
            return search === '' || 
              s.suggestion.toLowerCase().includes(search) || 
              s.id.toLowerCase().includes(search);
          })
          .slice(0, 25); // Limit to 25 results

        await interaction.respond(
          filteredSuggestions.map(s => {
            const prefix = `${STATUS_EMOJIS[s.status] || ''} `;
            const suffix = ` (${s.votes?.count ?? 0} votes)`;
            const maxTextLen = Math.max(1, MAX_AUTOCOMPLETE_NAME_CHARS - prefix.length - suffix.length);
            const singleLine = String(s.suggestion || '').replace(/\s+/g, ' ').trim();
            const clamped = singleLine.length > maxTextLen
              ? `${singleLine.slice(0, Math.max(0, maxTextLen - 3))}...`
              : singleLine;
            return {
              name: `${prefix}${clamped}${suffix}`.slice(0, MAX_AUTOCOMPLETE_NAME_CHARS),
              value: s.id
            };
          })
        );
        return;
      }

      const subcommand = interaction.options.getSubcommand();
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const loadAndMigrateSuggestions = async () => {
        const rawSuggestionData = await this.client.getGameDataV2(
          GLOBAL_SUGGESTIONS_GUILD_ID,
          "suggest",
          SUGGESTIONS_CHANNEL_ID
        );
        const data = Object.assign(
          {},
          cloneDeep(defaultSuggestionsObject),
          rawSuggestionData
        );

        // Migrate any existing suggestions that don't have all fields
        if (data.suggestions.length > 0) {
          const migratedSuggestions = data.suggestions.map(s => this.migrateSuggestion(s));
          if (JSON.stringify(migratedSuggestions) !== JSON.stringify(data.suggestions)) {
            data.suggestions = migratedSuggestions;
            await this.client.setGameDataV2(
              GLOBAL_SUGGESTIONS_GUILD_ID,
              "suggest",
              SUGGESTIONS_CHANNEL_ID,
              data
            );
            this.client.logger.log('Migrated suggestions data to new format', 'debug');
          }
        }
        return data;
      };

      let suggestionData;

      if (subcommand === 'add') {
        const suggestion = interaction.options.getString('suggestion');
        const added = await addGlobalSuggestion({
          suggestion,
          user: interaction.member.displayName,
          userId: interaction.user.id,
          discordClient: this.client,
          notifyClient: interaction.client,
          logger: this.client.logger,
        });
        suggestionData = added.suggestionData;
      } else if (subcommand === 'vote') {
        const suggestionId = interaction.options.getString('suggestion');
        const userId = interaction.user.id;
        let replyMessage = null;

        const result = await withSuggestionsLock(async () => {
          const data = await loadAndMigrateSuggestions();
          const suggestionIndex = data.suggestions.findIndex(s => s.id === suggestionId);
          if (suggestionIndex === -1) {
            return { notFound: true, data };
          }

          const suggestion = data.suggestions[suggestionIndex];
          if (suggestion.votes.voters.includes(userId)) {
            suggestion.votes.voters = suggestion.votes.voters.filter(id => id !== userId);
            suggestion.votes.count = Math.max(0, suggestion.votes.count - 1);
            suggestion.updatedAt = new Date();
            replyMessage = 'Your vote has been removed.';
          } else {
            suggestion.votes.voters.push(userId);
            suggestion.votes.count = suggestion.votes.count + 1;
            suggestion.updatedAt = new Date();
            replyMessage = 'Your vote has been added!';
          }

          data.suggestions[suggestionIndex] = suggestion;
          await this.client.setGameDataV2(
            GLOBAL_SUGGESTIONS_GUILD_ID,
            "suggest",
            SUGGESTIONS_CHANNEL_ID,
            data
          );
          return { notFound: false, data };
        });

        if (result.notFound) {
          await interaction.editReply({ content: 'Could not find that suggestion.'});
          return;
        }
        suggestionData = result.data;
        await interaction.editReply({ content: replyMessage });
      } else if (subcommand === 'status') {
        // Check if user is admin
        if (interaction.user.id !== ADMIN_USER_ID || interaction.member.permissions.level < 3) {
          await interaction.editReply({ content: 'You do not have permission to change suggestion status.'});
          return;
        }

        const suggestionId = interaction.options.getString('suggestion');
        const newStatus = interaction.options.getString('status');

        const result = await withSuggestionsLock(async () => {
          const data = await loadAndMigrateSuggestions();
          const suggestionIndex = data.suggestions.findIndex(s => s.id === suggestionId);
          if (suggestionIndex === -1) {
            return { notFound: true, data };
          }

          const suggestion = data.suggestions[suggestionIndex];
          const oldStatus = suggestion.status;
          suggestion.status = newStatus;
          suggestion.updatedAt = new Date();
          data.suggestions[suggestionIndex] = suggestion;
          await this.client.setGameDataV2(
            GLOBAL_SUGGESTIONS_GUILD_ID,
            "suggest",
            SUGGESTIONS_CHANNEL_ID,
            data
          );
          return { notFound: false, data, suggestion, oldStatus };
        });

        if (result.notFound) {
          await interaction.editReply({ content: 'Could not find that suggestion.'});
          return;
        }
        suggestionData = result.data;

        // Try to notify the original suggester
        try {
          const suggester = await interaction.client.users.fetch(result.suggestion.userId);
          await suggester.send(`Your suggestion "${result.suggestion.suggestion}" has been updated from ${STATUS_EMOJIS[result.oldStatus]} ${result.oldStatus} to ${STATUS_EMOJIS[newStatus]} ${newStatus}`);
        } catch (e) {
          this.client.logger.log('Failed to send status update notification: ' + e, 'error');
        }

        await interaction.editReply({ content: `Status updated from ${STATUS_EMOJIS[result.oldStatus]} ${result.oldStatus} to ${STATUS_EMOJIS[newStatus]} ${newStatus}`});
      } else {
        suggestionData = await withSuggestionsLock(loadAndMigrateSuggestions);
      }

      // Show suggestions list for all commands
      const statusFilter = interaction.options.getString('filter') || FILTER_OPTIONS.ACTIVE;
      const sortBy = interaction.options.getString('sort') || 'VOTES';
      const page = Math.max(1, interaction.options.getInteger('page') || 1);

      // Filter and sort suggestions
      let filteredSuggestions = suggestionData.suggestions;
      if (statusFilter === FILTER_OPTIONS.ACTIVE) {
        filteredSuggestions = filteredSuggestions.filter(s => ACTIVE_STATUSES.includes(s.status));
      } else if (statusFilter !== FILTER_OPTIONS.ALL) {
        filteredSuggestions = filteredSuggestions.filter(s => s.status === statusFilter);
      }
      
      filteredSuggestions = this.sortSuggestions(filteredSuggestions, sortBy);

      // Get status counts for all suggestions
      const counts = this.getStatusCounts(suggestionData.suggestions);

      // Calculate pagination
      const totalPages = Math.ceil(filteredSuggestions.length / SUGGESTIONS_PER_PAGE);
      const startIndex = (page - 1) * SUGGESTIONS_PER_PAGE;
      const paginatedSuggestions = filteredSuggestions.slice(startIndex, startIndex + SUGGESTIONS_PER_PAGE);

      // Build suggestions list
      let suggestions = `Global Feature Requests (Page ${page}/${totalPages || 1}):\n`;
      suggestions += paginatedSuggestions.map(suggestion => {
        const voteCount = suggestion.votes?.count || 0;
        const status = suggestion.status || SUGGESTION_STATUS.SUGGESTED;
        const singleLine = String(suggestion.suggestion || '').replace(/\r?\n+/g, ' ').trim();
        const displayText = singleLine.length > MAX_LIST_SUGGESTION_CHARS
          ? `${singleLine.slice(0, MAX_LIST_SUGGESTION_CHARS - 3)}...`
          : singleLine;
        return ` - ${STATUS_EMOJIS[status]} ${suggestion.user}: ${displayText} (👍 ${voteCount})`;
      }).join("\n");

      if (paginatedSuggestions.length === 0) {
        suggestions += "\nNo suggestions found.";
      }
      if (suggestions.length > MAX_EMBED_DESCRIPTION_CHARS) {
        suggestions = `${suggestions.slice(0, MAX_EMBED_DESCRIPTION_CHARS - 3)}...`;
      }

      let embedItem = {
        title: `Game Bot Feature Requests`,
        description: suggestions,
        color: statusFilter === FILTER_OPTIONS.ALL ? 
          STATUS_COLORS.DEFAULT : 
          statusFilter === FILTER_OPTIONS.ACTIVE ? 
            STATUS_COLORS[SUGGESTION_STATUS.IN_PROGRESS] : 
            STATUS_COLORS[statusFilter],
        fields: [
          {
            name: `Statistics (${counts.total} Total)`,
            value: this.getStatusStats(counts),
            inline: false
          }
        ],
        footer: {
          text: `Global across all servers • ${statusFilter === FILTER_OPTIONS.ALL ? 'all suggestions' : 
            statusFilter === FILTER_OPTIONS.ACTIVE ? '💡🔨 active suggestions' :
            `${STATUS_EMOJIS[statusFilter]} ${statusFilter} suggestions`} • Sorted by ${sortBy.toLowerCase()} • Page ${page}/${totalPages || 1}`
        }
      };
      
      // For vote command, we've already sent a response, so we need to follow up instead
      if (subcommand === 'vote' || subcommand === 'status') {
        await interaction.followUp({ embeds: [embedItem], flags: MessageFlags.Ephemeral });
      } else {
        await interaction.editReply({ embeds: [embedItem]});
      }
    } catch (e) { 
      this.client.logger.log(e,'error');
    }
  }
}

module.exports = Suggest
  