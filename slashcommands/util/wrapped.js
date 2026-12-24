const {
  ChannelType,
  InteractionContextType,
  MessageFlags,
  PermissionsBitField,
  SlashCommandBuilder,
} = require("discord.js");
const SlashCommand = require("../../base/SlashCommand.js");
const { batchEmbeds } = require("../../modules/DiscordEmbeds");
const {
  buildWrappedEmbeds,
  computeWrappedStats,
  resolveWrappedTimezone,
} = require("../../modules/wrapped");
const {
  applyAdminDefaultMemberPermissions,
  memberHasAdministrator,
} = require("../../modules/qaUnlock");
const { openReadyCatalog } = require("../../subcommands/catalog/shared.js");

const MIN_YEAR = 2020;
const MAX_YEAR = 2100;

const PERMISSION_LABELS = new Map([
  [PermissionsBitField.Flags.ViewChannel, "View Channel"],
  [PermissionsBitField.Flags.SendMessages, "Send Messages"],
  [PermissionsBitField.Flags.SendMessagesInThreads, "Send Messages in Threads"],
  [PermissionsBitField.Flags.EmbedLinks, "Embed Links"],
]);

function readCatalogData(client, guildId) {
  let templates = [];
  let approvedRequests = [];

  if (client?.deckCatalog) {
    try {
      templates = client.deckCatalog.listTemplates?.() || [];
      if (typeof client.deckCatalog.listApprovedPublishRequests === "function") {
        approvedRequests =
          client.deckCatalog.listApprovedPublishRequests(guildId) || [];
      }
    } catch {
      // Ignore optional catalog errors
    }
    return { templates, approvedRequests };
  }

  let catalog = null;
  try {
    const opened = openReadyCatalog();
    if (!opened.ready || !opened.catalog) {
      return { templates, approvedRequests };
    }
    catalog = opened.catalog;
    templates = catalog.listTemplates?.() || [];
    if (catalog.db && typeof catalog.db.query === "function") {
      try {
        const rows = catalog.db
          .query(
            `SELECT requester_id, guild_id, status, created_at, reviewed_at
             FROM deck_publish_requests
             WHERE guild_id = ? AND status = 'approved'`
          )
          .all(String(guildId));
        approvedRequests = rows.map((row) => ({
          requesterId: row.requester_id,
          guildId: row.guild_id,
          status: row.status,
          createdAt: row.created_at,
          reviewedAt: row.reviewed_at ?? null,
        }));
      } catch {
        // Older catalog DBs may not have deck_publish_requests
      }
    }
  } catch {
    // Catalog is optional for Wrapped
  } finally {
    try {
      catalog?.close?.();
    } catch {
      // Ignore close error
    }
  }

  return { templates, approvedRequests };
}

function collectOptedOutUserIds(client, gameDocs, gatherDocs, approvedRequests = []) {
  const optedOut = new Set();
  const prefs = client?.userPreferences;
  if (!prefs || typeof prefs.get !== "function") return optedOut;

  const candidateIds = new Set();
  for (const doc of gameDocs || []) {
    const data = doc?.data;
    if (!data || typeof data !== "object") continue;
    for (const p of data.players || []) {
      if (p?.userId != null && String(p.userId).trim()) {
        candidateIds.add(String(p.userId).trim());
      }
    }
    if (Array.isArray(data.winner)) {
      for (const uid of data.winner) {
        if (uid != null && String(uid).trim()) {
          candidateIds.add(String(uid).trim());
        }
      }
    } else if (typeof data.winner === "string" && data.winner.trim()) {
      candidateIds.add(data.winner.trim());
    }
    for (const entry of data.history || []) {
      if (
        entry?.action?.category === "game" &&
        entry?.action?.type === "note" &&
        Array.isArray(entry?.details?.winnerUserIds)
      ) {
        for (const uid of entry.details.winnerUserIds) {
          if (uid != null && String(uid).trim()) {
            candidateIds.add(String(uid).trim());
          }
        }
      }
    }
  }
  for (const doc of gatherDocs || []) {
    const gather = doc?.data;
    if (!gather || typeof gather !== "object") continue;
    if (gather.hostUserId != null && String(gather.hostUserId).trim()) {
      candidateIds.add(String(gather.hostUserId).trim());
    }
    for (const uid of gather.seatedUserIds || []) {
      if (uid != null && String(uid).trim()) {
        candidateIds.add(String(uid).trim());
      }
    }
  }
  for (const req of approvedRequests || []) {
    if (req?.requesterId != null && String(req.requesterId).trim()) {
      candidateIds.add(String(req.requesterId).trim());
    }
  }

  for (const uid of candidateIds) {
    try {
      const pref = prefs.get(uid);
      if (pref?.wrappedOptOut === true) {
        optedOut.add(uid);
      }
    } catch {
      // Ignore preference read errors
    }
  }
  return optedOut;
}

function getMissingChannelPermissions(channel, guild, client) {
  if (!channel || typeof channel.permissionsFor !== "function") return [];
  const botMember =
    guild?.members?.me ||
    (client?.user?.id ? guild?.members?.cache?.get?.(client.user.id) : null);
  if (!botMember) return [];

  const perms = channel.permissionsFor(botMember);
  if (!perms || typeof perms.has !== "function") return [];

  const isThread =
    typeof channel.isThread === "function"
      ? channel.isThread()
      : channel.type === ChannelType.PublicThread ||
        channel.type === ChannelType.PrivateThread;

  const required = [
    PermissionsBitField.Flags.ViewChannel,
    isThread
      ? PermissionsBitField.Flags.SendMessagesInThreads
      : PermissionsBitField.Flags.SendMessages,
    PermissionsBitField.Flags.EmbedLinks,
  ];

  const missing = [];
  for (const flag of required) {
    if (!perms.has(flag)) {
      missing.push(PERMISSION_LABELS.get(flag) || String(flag));
    }
  }
  return missing;
}

class Wrapped extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "wrapped",
      description: "Year-in-review summary for this server",
      usage: "/wrapped <preview|post>",
      enabled: true,
      permLevel: "Administrator",
    });

    this.data = applyAdminDefaultMemberPermissions(
      new SlashCommandBuilder()
        .setName(this.help.name)
        .setDescription(this.help.description)
        .setContexts(InteractionContextType.Guild)
        .addSubcommand((sub) =>
          sub
            .setName("preview")
            .setDescription("Preview this server's Game Wrapped ephemerally")
            .addIntegerOption((opt) =>
              opt
                .setName("year")
                .setDescription("Calendar year to summarize (default: current year)")
                .setMinValue(MIN_YEAR)
                .setMaxValue(MAX_YEAR)
                .setRequired(false)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName("post")
            .setDescription("Post this server's Game Wrapped publicly to a channel")
            .addChannelOption((opt) =>
              opt
                .setName("channel")
                .setDescription("Target channel (default: current channel)")
                .addChannelTypes(
                  ChannelType.GuildText,
                  ChannelType.GuildAnnouncement,
                  ChannelType.PublicThread,
                  ChannelType.PrivateThread
                )
                .setRequired(false)
            )
            .addIntegerOption((opt) =>
              opt
                .setName("year")
                .setDescription("Calendar year to summarize (default: current year)")
                .setMinValue(MIN_YEAR)
                .setMaxValue(MAX_YEAR)
                .setRequired(false)
            )
        )
    );
  }

  async execute(interaction) {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "This command can only be used in a server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!memberHasAdministrator(interaction)) {
      await interaction.reply({
        content: "Only server administrators can run /wrapped.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const subcommand = interaction.options.getSubcommand();
    const yearOption = interaction.options.getInteger("year");
    const guildId = interaction.guildId;
    const guildName = interaction.guild?.name || "Server";

    const gameDocs =
      typeof this.client.db?.listGameDocuments === "function"
        ? this.client.db.listGameDocuments(guildId, "game")
        : [];
    const gatherDocs =
      typeof this.client.db?.listGameDocuments === "function"
        ? this.client.db.listGameDocuments(guildId, "gather")
        : [];
    const wordleConfig = this.client.wordleStore?.getConfig?.(guildId) || null;
    const wordleResults =
      this.client.wordleStore?.getResultsSince?.(guildId) || [];
    const timezone = resolveWrappedTimezone(wordleConfig?.timezone);

    const { templates: catalogTemplates, approvedRequests } = readCatalogData(
      this.client,
      guildId
    );
    const optedOutIds = collectOptedOutUserIds(
      this.client,
      gameDocs,
      gatherDocs,
      approvedRequests
    );

    const stats = computeWrappedStats({
      guildId,
      year: yearOption ?? undefined,
      timezone,
      gameDocs,
      gatherDocs,
      wordleResults,
      catalogTemplates,
      approvedPublishRequests: approvedRequests,
      optedOutIds,
    });

    if (!stats.hasAnyData) {
      await interaction.editReply({
        content: `No games or Wordle results found for **${stats.year}** in this server.`,
      });
      return;
    }

    const resolveName = (userId) => {
      const member = interaction.guild?.members?.cache?.get?.(String(userId));
      if (member?.displayName) return member.displayName;
      if (member?.user?.username) return member.user.username;
      return stats.storedNames.get(String(userId)) || `User ${userId}`;
    };

    const isPreview = subcommand === "preview";
    const embeds = buildWrappedEmbeds(stats, {
      guildName,
      resolveName,
      isPreview,
    });

    if (embeds.length === 0) {
      await interaction.editReply({
        content: `No games or Wordle results found for **${stats.year}** in this server.`,
      });
      return;
    }

    const batches = batchEmbeds(embeds);

    if (isPreview) {
      await interaction.editReply({
        embeds: batches[0],
        allowedMentions: { parse: [] },
      });
      for (let i = 1; i < batches.length; i += 1) {
        await interaction.followUp({
          embeds: batches[i],
          allowedMentions: { parse: [] },
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    // subcommand === "post"
    const targetChannel =
      interaction.options.getChannel("channel") || interaction.channel;

    if (!targetChannel || typeof targetChannel.send !== "function") {
      await interaction.editReply({
        content: "I can't post in that channel — please choose a text channel or thread.",
      });
      return;
    }

    const missingPerms = getMissingChannelPermissions(
      targetChannel,
      interaction.guild,
      this.client
    );
    if (missingPerms.length > 0) {
      await interaction.editReply({
        content: `I can't post in <#${targetChannel.id}> — missing permission(s): **${missingPerms.join(", ")}**.`,
      });
      return;
    }

    let firstSent = null;
    try {
      for (let i = 0; i < batches.length; i += 1) {
        const sent = await targetChannel.send({
          embeds: batches[i],
          allowedMentions: { parse: [] },
        });
        if (i === 0) firstSent = sent;
      }
    } catch (error) {
      const code = error?.code ?? error?.rawError?.code;
      if (Number(code) === 50013 || Number(code) === 50001) {
        await interaction.editReply({
          content: `I don't have permission to post in <#${targetChannel.id}>. Check that I have View Channel, Send Messages, and Embed Links there.`,
        });
        return;
      }
      throw error;
    }

    const jumpLink =
      firstSent?.url ||
      (firstSent?.id
        ? `https://discord.com/channels/${guildId}/${targetChannel.id}/${firstSent.id}`
        : `<#${targetChannel.id}>`);

    await interaction.editReply({
      content: `Posted **${guildName} Game Wrapped ${stats.year}** to <#${targetChannel.id}>: ${jumpLink}`,
    });
  }
}

module.exports = Wrapped;
