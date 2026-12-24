const {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionsBitField,
  SlashCommandBuilder,
} = require("discord.js");
const moment = require("moment-timezone");
const SlashCommand = require("../../base/SlashCommand.js");
const {
  DEFAULT_PROMPT_TIME,
  DEFAULT_TIMEZONE,
} = require("../../db/wordleStore");
const { isQaUnlockAdminCommands } = require("../../modules/qaUnlock");
const {
  ACTIVE_POOL_DAYS,
  LEADERBOARD_PERIODS,
  buildDailyRecap,
  computeLeaderboard,
  computeNextPromptMoment,
  computePlayerStats,
  formatPuzzleDate,
  getActivePoolCutoffDate,
  getPeriodCutoffDate,
  normalizePromptTime,
  pickNextPlayer,
} = require("../../modules/wordle/stats");
const { isBackfillRunning, runBackfill } = require("../../modules/wordle/backfill");
const {
  buildWeeklyRecapPayload,
  computeWeeklyRecap,
} = require("../../modules/wordle/weeklyRecap");
const {
  DEFAULT_SCORE_REACTIONS,
  formatReactionsCompact,
  formatReactionsList,
  normalizeScoreKey,
  resolveReactionEmoji,
} = require("../../modules/wordle/reactions");

const WORDLE_COLOR = 0x538d4e;

function hasWordleAdminPermission(interaction) {
  if (isQaUnlockAdminCommands()) return true;
  const perms = interaction.memberPermissions;
  if (!perms) return false;
  return Boolean(
    perms.has(PermissionsBitField.Flags.ManageChannels) ||
      perms.has(PermissionsBitField.Flags.ManageGuild) ||
      perms.has(PermissionsBitField.Flags.Administrator)
  );
}

function resolveMemberName(interaction, userId) {
  const member = interaction.guild?.members?.cache?.get?.(userId);
  if (member?.displayName) return member.displayName;
  if (member?.user?.username) return member.user.username;
  if (interaction.user?.id === userId) {
    return interaction.member?.displayName || interaction.user.username;
  }
  return `User ${userId}`;
}

function resolveRecapName(interaction, userId) {
  const member = interaction.guild?.members?.cache?.get?.(userId);
  if (member?.displayName) return member.displayName;
  if (member?.user?.username) return member.user.username;
  if (interaction.user?.id === userId) {
    return interaction.member?.displayName || interaction.user.username;
  }
  return `<@${userId}>`;
}

function formatDistribution(distribution, played) {
  const keys = ["1", "2", "3", "4", "5", "6", "X"];
  const maxCount = Math.max(1, ...keys.map((k) => distribution[k] || 0));
  return keys
    .map((key) => {
      const count = distribution[key] || 0;
      const barLen = count > 0 ? Math.max(1, Math.round((count / maxCount) * 10)) : 0;
      const bar = barLen > 0 ? "🟩".repeat(barLen) : "▫️";
      const pct = played > 0 ? Math.round((count / played) * 100) : 0;
      return `\`${key}\` ${bar} **${count}** (${pct}%)`;
    })
    .join("\n");
}

class Wordle extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "wordle",
      description:
        "Daily Wordle picker, result tracking, stats, leaderboard, and weekly recap",
      usage:
        "/wordle <setup|status|reactions|pick|stats|leaderboard|recap|backfill>",
      enabled: true,
      permLevel: "User",
    });

    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .setContexts(InteractionContextType.Guild)
      .addSubcommand((sub) =>
        sub
          .setName("setup")
          .setDescription("Configure the Wordle channel and daily recap schedule (admin)")
          .addChannelOption((opt) =>
            opt
              .setName("channel")
              .setDescription("Channel where players post Wordle/Scoredle results")
              .addChannelTypes(
                ChannelType.GuildText,
                ChannelType.GuildAnnouncement,
                ChannelType.PublicThread,
                ChannelType.PrivateThread
              )
              .setRequired(true)
          )
          .addStringOption((opt) =>
            opt
              .setName("time")
              .setDescription("Daily post time in 24-hour HH:MM format (default 20:00)")
              .setRequired(false)
          )
          .addStringOption((opt) =>
            opt
              .setName("timezone")
              .setDescription("IANA timezone (default America/New_York)")
              .setRequired(false)
          )
          .addBooleanOption((opt) =>
            opt
              .setName("enabled")
              .setDescription("Enable or disable daily posts and tracking (default true)")
              .setRequired(false)
          )
      )
      .addSubcommand((sub) =>
        sub
          .setName("status")
          .setDescription("Show Wordle config, next prompt time, active pool, and last picker")
      )
      .addSubcommand((sub) =>
        sub
          .setName("reactions")
          .setDescription(
            "View or customize score-based Wordle reactions (admin to edit)"
          )
          .addStringOption((opt) =>
            opt
              .setName("score")
              .setDescription(
                "Score bucket to customize or reset (1/6 through X/6)"
              )
              .setRequired(false)
              .addChoices(
                { name: "1/6", value: "1" },
                { name: "2/6", value: "2" },
                { name: "3/6", value: "3" },
                { name: "4/6", value: "4" },
                { name: "5/6", value: "5" },
                { name: "6/6", value: "6" },
                { name: "X/6 (loss)", value: "X" }
              )
          )
          .addStringOption((opt) =>
            opt
              .setName("emoji")
              .setDescription(
                "Standard emoji or server custom emoji (e.g. 🔥, <:name:id>, or :name:)"
              )
              .setRequired(false)
          )
          .addBooleanOption((opt) =>
            opt
              .setName("reset")
              .setDescription(
                "Reset this score (or all scores if score is omitted) back to default"
              )
              .setRequired(false)
          )
      )
      .addSubcommand((sub) =>
        sub
          .setName("pick")
          .setDescription("Post today's recap and pick tomorrow's starting-word player right now")
      )
      .addSubcommand((sub) =>
        sub
          .setName("stats")
          .setDescription("View Wordle stats for yourself or another player")
          .addUserOption((opt) =>
            opt
              .setName("user")
              .setDescription("Player to inspect (defaults to you)")
              .setRequired(false)
          )
      )
      .addSubcommand((sub) =>
        sub
          .setName("leaderboard")
          .setDescription("View the Wordle leaderboard ranked by average guesses")
          .addStringOption((opt) =>
            opt
              .setName("period")
              .setDescription("Time period (default all)")
              .setRequired(false)
              .addChoices(
                { name: "Week (last 7 days, min 3 games)", value: "week" },
                { name: "Month (last 30 days, min 8 games)", value: "month" },
                { name: "All time (min 15 games)", value: "all" }
              )
          )
          .addBooleanOption((opt) =>
            opt
              .setName("public")
              .setDescription("Post the leaderboard publicly in this channel (default false)")
              .setRequired(false)
          )
      )
      .addSubcommand((sub) =>
        sub
          .setName("recap")
          .setDescription(
            "Preview this week's group-friendly Wordle recap (ephemeral)"
          )
      )
      .addSubcommand((sub) =>
        sub
          .setName("backfill")
          .setDescription("Import past Wordle/Scoredle results from channel history")
          .addIntegerOption((opt) =>
            opt
              .setName("days")
              .setDescription("Optional limit on how many days back to scan (default: all history)")
              .setMinValue(1)
              .setRequired(false)
          )
      );
  }

  async execute(interaction) {
    try {
      if (!interaction.guildId) {
        await interaction.reply({
          content: "Use `/wordle` in a server.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (!this.client?.wordleStore) {
        await interaction.reply({
          content: "Wordle storage is not available right now.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      const subcommand = interaction.options.getSubcommand();
      switch (subcommand) {
        case "setup":
          await this.handleSetup(interaction);
          return;
        case "status":
          await this.handleStatus(interaction);
          return;
        case "reactions":
          await this.handleReactions(interaction);
          return;
        case "pick":
          await this.handlePick(interaction);
          return;
        case "stats":
          await this.handleStats(interaction);
          return;
        case "leaderboard":
          await this.handleLeaderboard(interaction);
          return;
        case "recap":
          await this.handleRecap(interaction);
          return;
        case "backfill":
          await this.handleBackfill(interaction);
          return;
        default:
          await interaction.reply({
            content: "Unknown `/wordle` subcommand.",
            flags: MessageFlags.Ephemeral,
          });
      }
    } catch (error) {
      this.client?.logger?.error?.(error);
      const reply = {
        content: "Something went wrong running `/wordle`. Please try again.",
        flags: MessageFlags.Ephemeral,
      };
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: reply.content }).catch(() => {});
      } else {
        await interaction.reply(reply).catch(() => {});
      }
    }
  }

  async handleSetup(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (!hasWordleAdminPermission(interaction)) {
      await interaction.editReply({
        content: "You need Manage Channels permission to run `/wordle setup`.",
      });
      return;
    }

    const existing = this.client.wordleStore.getConfig(interaction.guildId);
    const channel = interaction.options.getChannel("channel");
    const rawTime = interaction.options.getString("time");
    const rawTimezone = interaction.options.getString("timezone");
    const rawEnabled = interaction.options.getBoolean("enabled");

    let time = existing?.time || DEFAULT_PROMPT_TIME;
    if (rawTime !== null) {
      const normalized = normalizePromptTime(rawTime);
      if (!normalized) {
        await interaction.editReply({
          content: `Invalid time "${rawTime}". Use 24-hour \`HH:MM\` format (for example \`20:00\`).`,
        });
        return;
      }
      time = normalized;
    }

    let timezone = existing?.timezone || DEFAULT_TIMEZONE;
    if (rawTimezone !== null) {
      if (!moment.tz.zone(rawTimezone)) {
        await interaction.editReply({
          content: `Invalid timezone "${rawTimezone}". Use an IANA timezone such as \`America/New_York\` or \`Europe/London\`.`,
        });
        return;
      }
      timezone = rawTimezone;
    }

    const enabled = rawEnabled !== null ? rawEnabled : existing?.enabled ?? true;

    const saved = this.client.wordleStore.upsertConfig({
      guildId: interaction.guildId,
      channelId: channel.id,
      time,
      timezone,
      enabled,
    });

    const lines = [
      "**Wordle settings saved**",
      `• Channel: <#${saved.channelId}>`,
      `• Daily post: \`${saved.time}\` (${saved.timezone})`,
      `• Status: ${saved.enabled ? "Enabled" : "Disabled"}`,
      "",
      "Tip: run `/wordle backfill` to import past results from this channel so stats, the leaderboard, and the 14-day active pool don't start from zero.",
    ];

    await interaction.editReply({ content: lines.join("\n") });
  }

  async handleStatus(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    if (!config) {
      await interaction.editReply({
        content:
          "Wordle is not configured for this server yet. An admin can set it up with `/wordle setup`.",
      });
      return;
    }

    const nowMs = Date.now();
    const cutoff = getActivePoolCutoffDate(nowMs, config.timezone);
    const activeIds = this.client.wordleStore.getActiveUserIds(
      interaction.guildId,
      cutoff
    );
    const activeNames = activeIds.map((id) => resolveMemberName(interaction, id));
    const nextMoment = computeNextPromptMoment(config, nowMs);
    const nextLine = nextMoment
      ? `<t:${Math.floor(nextMoment.valueOf() / 1000)}:F> (<t:${Math.floor(nextMoment.valueOf() / 1000)}:R>)`
      : "Disabled";
    const lastPickerLine = config.lastPickerId
      ? resolveMemberName(interaction, config.lastPickerId)
      : "None yet";

    const embed = new EmbedBuilder()
      .setTitle("Wordle Status")
      .setColor(WORDLE_COLOR)
      .addFields(
        {
          name: "Configuration",
          value: [
            `Channel: <#${config.channelId}>`,
            `Schedule: \`${config.time}\` (${config.timezone})`,
            `Enabled: ${config.enabled ? "Yes" : "No"}`,
          ].join("\n"),
        },
        {
          name: "Next Daily Post",
          value: nextLine,
          inline: true,
        },
        {
          name: "Last Picker",
          value: lastPickerLine,
          inline: true,
        },
        {
          name: `Active Pool (${activeIds.length} in last ${ACTIVE_POOL_DAYS} days)`,
          value:
            activeNames.length > 0
              ? activeNames.join(", ").slice(0, 1024)
              : "No active players yet.",
        },
        {
          name: "Score Reactions",
          value: formatReactionsCompact(config.reactions).slice(0, 1024),
        }
      );

    await interaction.editReply({ embeds: [embed] });
  }

  async handleReactions(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    if (!config) {
      await interaction.editReply({
        content:
          "Wordle is not configured for this server yet. An admin can set it up with `/wordle setup`.",
      });
      return;
    }

    const rawScore = interaction.options.getString("score");
    const rawEmoji = interaction.options.getString("emoji");
    const reset = interaction.options.getBoolean("reset");

    const score = rawScore !== null ? normalizeScoreKey(rawScore) : null;
    if (rawScore !== null && !score) {
      await interaction.editReply({
        content:
          "Invalid score. Choose a score from `1/6` through `6/6` or `X/6`.",
      });
      return;
    }

    if (score === null && rawEmoji === null && reset !== true) {
      const embed = new EmbedBuilder()
        .setTitle("Wordle Score Reactions")
        .setColor(WORDLE_COLOR)
        .setDescription(formatReactionsList(config.reactions))
        .setFooter({
          text: "Admins can customize with /wordle reactions score:<1-6|X> emoji:<emoji> or reset with reset:true.",
        });
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    if (!hasWordleAdminPermission(interaction)) {
      await interaction.editReply({
        content:
          "You need Manage Channels permission to customize Wordle reactions.",
      });
      return;
    }

    if (reset === true) {
      if (rawEmoji !== null) {
        await interaction.editReply({
          content: "Provide either `emoji` or `reset: true`, not both.",
        });
        return;
      }

      const saved =
        score !== null
          ? this.client.wordleStore.resetReactions(interaction.guildId, score)
          : this.client.wordleStore.resetReactions(interaction.guildId);

      const summary =
        score !== null
          ? `Reset \`${score}/6\` reaction back to default (${DEFAULT_SCORE_REACTIONS[score]}).`
          : "Reset all Wordle reactions back to defaults.";

      await interaction.editReply({
        content: `${summary}\n\n${formatReactionsList(saved.reactions)}`,
      });
      return;
    }

    if (rawEmoji !== null && score === null) {
      await interaction.editReply({
        content: "Specify which `score` (1/6 through X/6) should use that emoji.",
      });
      return;
    }

    if (score !== null && rawEmoji === null) {
      await interaction.editReply({
        content: `Provide an \`emoji\` to set for \`${score}/6\`, or set \`reset: true\` to restore the default (${DEFAULT_SCORE_REACTIONS[score]}).`,
      });
      return;
    }

    const resolved = await resolveReactionEmoji(rawEmoji, {
      guild: interaction.guild,
    });
    if (!resolved.ok) {
      await interaction.editReply({ content: resolved.error });
      return;
    }

    const saved = this.client.wordleStore.setReaction(
      interaction.guildId,
      score,
      resolved.emoji
    );

    await interaction.editReply({
      content: `Updated \`${score}/6\` reaction to ${resolved.emoji}.\n\n${formatReactionsList(saved.reactions)}`,
    });
  }

  async handlePick(interaction) {
    const config = this.client.wordleStore.getConfig(interaction.guildId);
    if (!config) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply({
        content: "Wordle is not configured yet. Run `/wordle setup` first.",
      });
      return;
    }

    const nowMs = Date.now();
    const cutoff = getActivePoolCutoffDate(nowMs, config.timezone);
    const activeIds = this.client.wordleStore.getActiveUserIds(
      interaction.guildId,
      cutoff
    );
    const pickerId = pickNextPlayer(activeIds, config.lastPickerId);

    if (!pickerId) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply({
        content: `No one is in the ${ACTIVE_POOL_DAYS}-day active pool yet. Post a result or run \`/wordle backfill\`.`,
      });
      return;
    }

    const today = formatPuzzleDate(nowMs, config.timezone);
    const todayResults = this.client.wordleStore.getResultsForDate(
      interaction.guildId,
      today
    );
    const payload = buildDailyRecap(todayResults, pickerId, {
      resolveName: (userId) => resolveRecapName(interaction, userId),
    });

    if (interaction.channelId === config.channelId) {
      await interaction.deferReply();
      await interaction.editReply(payload);
      this.client.wordleStore.recordManualPick(interaction.guildId, pickerId);
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const targetChannel = await this.client.channels
      ?.fetch?.(config.channelId)
      .catch(() => null);
    if (!targetChannel || typeof targetChannel.send !== "function") {
      await interaction.editReply({
        content: `Could not reach the configured Wordle channel (<#${config.channelId}>). Check bot permissions and try again.`,
      });
      return;
    }

    try {
      await targetChannel.send(payload);
    } catch (err) {
      this.client?.logger?.error?.(err);
      await interaction.editReply({
        content: `Could not post to <#${config.channelId}>. Check bot permissions and try again.`,
      });
      return;
    }

    this.client.wordleStore.recordManualPick(interaction.guildId, pickerId);
    await interaction.editReply({
      content: `Picked ${resolveMemberName(interaction, pickerId)} and posted today's recap to <#${config.channelId}>.`,
    });
  }

  async handleStats(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    const timezone = config?.timezone || DEFAULT_TIMEZONE;
    const targetUser = interaction.options.getUser("user") || interaction.user;
    const results = this.client.wordleStore.getResultsForUser(
      interaction.guildId,
      targetUser.id
    );

    if (results.length === 0) {
      const name = resolveMemberName(interaction, targetUser.id);
      await interaction.editReply({
        content: `No Wordle results recorded yet for **${name}**.`,
      });
      return;
    }

    const today = formatPuzzleDate(Date.now(), timezone);
    const stats = computePlayerStats(results, { today });
    const name = resolveMemberName(interaction, targetUser.id);

    const avgRemainingText =
      stats.avgRemainingAfterGuess1 !== null
        ? `${stats.avgRemainingAfterGuess1.toFixed(1)} (${stats.scoredleRemainingCount} Scoredle)`
        : "N/A";
    const avgRemaining2Text =
      stats.avgRemainingAfterGuess2 !== null
        ? `${stats.avgRemainingAfterGuess2.toFixed(1)} (${stats.scoredleRemainingGuess2Count} Scoredle)`
        : "N/A";

    const embed = new EmbedBuilder()
      .setTitle(`Wordle Stats — ${name}`)
      .setColor(WORDLE_COLOR)
      .addFields(
        { name: "Played", value: String(stats.played), inline: true },
        { name: "Win %", value: `${stats.winPct.toFixed(1)}%`, inline: true },
        {
          name: "Avg Guesses",
          value: stats.avgGuesses.toFixed(2),
          inline: true,
        },
        {
          name: "Hard Mode %",
          value: `${stats.hardModePct.toFixed(1)}%`,
          inline: true,
        },
        {
          name: "Current Streak",
          value: String(stats.currentStreak),
          inline: true,
        },
        {
          name: "Best Streak",
          value: String(stats.bestStreak),
          inline: true,
        },
        {
          name: "Avg Words Left After Guess 1",
          value: avgRemainingText,
          inline: true,
        },
        {
          name: "Avg Words Left After Guess 2",
          value: avgRemaining2Text,
          inline: true,
        },
        {
          name: "Guess Distribution",
          value: formatDistribution(stats.distribution, stats.played),
        }
      )
      .setFooter({ text: "Losses (X/6) count as 7 for average guesses." });

    await interaction.editReply({ embeds: [embed] });
  }

  async handleLeaderboard(interaction) {
    const isPublic = interaction.options.getBoolean("public") === true;
    await interaction.deferReply(
      isPublic ? {} : { flags: MessageFlags.Ephemeral }
    );

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    const timezone = config?.timezone || DEFAULT_TIMEZONE;
    const periodKey = interaction.options.getString("period") || "all";
    const periodSpec = LEADERBOARD_PERIODS[periodKey] || LEADERBOARD_PERIODS.all;

    const today = formatPuzzleDate(Date.now(), timezone);
    const cutoff = getPeriodCutoffDate(today, periodSpec.key);
    const periodResults = this.client.wordleStore.getResultsSince(
      interaction.guildId,
      cutoff
    );
    const board = computeLeaderboard(periodResults, {
      period: periodSpec.key,
      today,
    });

    if (board.entries.length === 0) {
      await interaction.editReply({
        content: `No players qualify for the **${periodSpec.label}** leaderboard yet (minimum ${periodSpec.minGames} games).`,
        allowedMentions: { parse: [] },
      });
      return;
    }

    const lines = board.entries.slice(0, 20).map((entry, idx) => {
      const name = resolveMemberName(interaction, entry.userId);
      return `${idx + 1}. **${name}** — ${entry.avgGuesses.toFixed(2)} avg · ${entry.played} games · ${entry.winPct.toFixed(1)}% win`;
    });

    const embed = new EmbedBuilder()
      .setTitle(`Wordle Leaderboard — ${periodSpec.label}`)
      .setColor(WORDLE_COLOR)
      .setDescription(lines.join("\n"))
      .setFooter({
        text: `Minimum ${periodSpec.minGames} games · Losses (X/6) count as 7`,
      });

    await interaction.editReply({
      embeds: [embed],
      allowedMentions: { parse: [] },
    });
  }

  async handleRecap(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    const timezone = config?.timezone || DEFAULT_TIMEZONE;
    const today = formatPuzzleDate(Date.now(), timezone);
    const allResults = this.client.wordleStore.getResultsSince(
      interaction.guildId,
      null
    );
    const recap = computeWeeklyRecap(allResults, { weekEndDate: today });

    if (recap.shouldSkip) {
      await interaction.editReply({
        content:
          "Not enough activity for a weekly recap yet — fewer than 2 players submitted in the past 7 days (the scheduled Sunday post is skipped on quiet weeks).",
        allowedMentions: { parse: [] },
      });
      return;
    }

    const payload = buildWeeklyRecapPayload(recap, {
      resolveName: (userId) => resolveRecapName(interaction, userId),
    });
    await interaction.editReply(payload);
  }

  async handleBackfill(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = this.client.wordleStore.getConfig(interaction.guildId);
    if (!config) {
      await interaction.editReply({
        content: "Wordle is not configured yet. Run `/wordle setup` first.",
      });
      return;
    }

    if (config.allTimeBackfillAt) {
      await interaction.editReply({
        content: `An all-time Wordle backfill has already been completed for <#${config.channelId}>, so it won't be run again. New results are tracked automatically.`,
      });
      return;
    }

    if (isBackfillRunning(interaction.guildId)) {
      await interaction.editReply({
        content: "A Wordle backfill is already running for this server.",
      });
      return;
    }

    const channel = await this.client.channels
      ?.fetch?.(config.channelId)
      .catch(() => null);
    if (!channel || !channel.messages || typeof channel.messages.fetch !== "function") {
      await interaction.editReply({
        content: `Could not read message history for <#${config.channelId}>. Check bot permissions.`,
      });
      return;
    }

    const freshConfig = this.client.wordleStore.getConfig(interaction.guildId);
    if (!freshConfig || freshConfig.channelId !== config.channelId) {
      await interaction.editReply({
        content: "Wordle channel configuration changed before backfill started. Please try again.",
      });
      return;
    }
    if (freshConfig.allTimeBackfillAt) {
      await interaction.editReply({
        content: `An all-time Wordle backfill has already been completed for <#${freshConfig.channelId}>, so it won't be run again. New results are tracked automatically.`,
      });
      return;
    }

    const days = interaction.options.getInteger("days");
    const summary = await runBackfill({
      store: this.client.wordleStore,
      guildId: interaction.guildId,
      channel,
      config: freshConfig,
      days,
      onProgress: async (progress) => {
        await interaction
          .editReply({
            content: `Backfilling <#${freshConfig.channelId}>… scanned ${progress.scanned} messages (${progress.imported} imported so far).`,
          })
          .catch(() => {});
      },
    });

    if (summary.alreadyRunning) {
      await interaction.editReply({
        content: "A Wordle backfill is already running for this server.",
      });
      return;
    }

    if (days === null) {
      this.client.wordleStore.recordAllTimeBackfill(
        interaction.guildId,
        new Date().toISOString(),
        freshConfig.channelId
      );
    }

    const dateRange =
      summary.earliestDate && summary.latestDate
        ? `${summary.earliestDate} to ${summary.latestDate}`
        : "none";

    const lines = [
      `**Wordle backfill complete** (<#${config.channelId}>)`,
      `• Messages scanned: **${summary.scanned}**`,
      `• Results imported: **${summary.imported}**`,
      `• Duplicates skipped: **${summary.duplicatesSkipped}**`,
      `• Parse failures: **${summary.parseFailures}**`,
      `• Date range covered: **${dateRange}**`,
    ];

    await interaction.editReply({ content: lines.join("\n") }).catch((err) => {
      this.client?.logger?.log?.(
        `Wordle backfill finished for guild ${interaction.guildId}, but final reply failed (likely expired interaction token): ${err.message}`,
        "debug"
      );
    });
  }
}

module.exports = Wordle;
