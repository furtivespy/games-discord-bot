const { MessageFlags } = require("discord.js");
const DeckCatalog = require("../../db/deckCatalog.js");
const { classifySqliteOpenError, isCatalogEnabled, isEnabled } =
  DeckCatalog;
const {
  batchEmbeds,
  textEmbed,
} = require("../../modules/DiscordEmbeds");
const GameHelper = require("../../modules/GlobalGameHelper");

const NOT_OWNER =
  "You do not have permission to use this command. (Bot Owner Only)";

const RESTORE_CATALOG_HINT =
  "Deck catalog is missing or has an empty schema. Restore a seeded `deck_catalog.sqlite` (or a production backup). `/migrate` will not recreate built-in sets.";

const SNOWFLAKE_RE = /^\d{17,20}$/;

function isBotOwner(interaction, client) {
  return interaction.user.id === client.config.botOwnerId;
}

function catalogEmbed(opts) {
  return textEmbed(opts);
}

function ephemeralEmbedPayload(embeds) {
  return {
    embeds: Array.isArray(embeds) ? embeds : [embeds],
    flags: MessageFlags.Ephemeral,
  };
}

function notOwnerReply() {
  return ephemeralEmbedPayload(catalogEmbed({ description: NOT_OWNER }));
}

function migrateHintReply() {
  return ephemeralEmbedPayload(catalogEmbed({ description: RESTORE_CATALOG_HINT }));
}

function catalogInspectErrorMessage(info) {
  if (info?.error === "locked") {
    return "Deck catalog database is locked. Try again in a moment.";
  }
  if (info?.error === "corrupt") {
    return "Deck catalog database is corrupt or not a valid sqlite file. Do not run `/migrate` — restore or replace the catalog database.";
  }
  const detail = info?.errorMessage ? ` (${info.errorMessage})` : "";
  return `Deck catalog database could not be read${detail}.`;
}

function catalogUnavailableReply(info) {
  if (info?.error) {
    return ephemeralEmbedPayload(
      catalogEmbed({ description: catalogInspectErrorMessage(info) })
    );
  }
  return migrateHintReply();
}

function openReadyCatalog() {
  const info = DeckCatalog.inspect();
  if (info.error || !info.exists || !info.hasSchema) {
    return { ready: false, catalog: null, info };
  }
  try {
    return { ready: true, catalog: new DeckCatalog() };
  } catch (error) {
    return {
      ready: false,
      catalog: null,
      info: {
        ...info,
        hasSchema: false,
        error: classifySqliteOpenError(error),
        errorMessage: String(error?.message || error),
      },
    };
  }
}

function enabledHeading(enabled) {
  return isCatalogEnabled(enabled) ? "Enabled" : "Disabled";
}

function cardViewCode(card) {
  const raw = String(card?.format || "A").trim().toUpperCase();
  return raw || "A";
}

function formatLayoutLabel(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const codes = [
    ...new Set(list.map(cardViewCode).filter(Boolean)),
  ];
  if (codes.length === 0) return "Layout A";
  if (codes.length === 1) return `Layout ${codes[0]}`;
  return `Layouts ${codes.join("/")}`;
}

function creatorFetchId(createdBy) {
  if (!createdBy || createdBy === "seed") return null;
  const id = String(createdBy);
  return SNOWFLAKE_RE.test(id) ? id : null;
}

async function resolveCreatorNames(client, createdByValues) {
  const ids = [
    ...new Set(
      (createdByValues || []).map(creatorFetchId).filter(Boolean)
    ),
  ];
  const names = new Map();
  if (!ids.length || !client?.users?.fetch) return names;
  await Promise.all(
    ids.map(async (id) => {
      try {
        const user = await client.users.fetch(id);
        const name = user.displayName || user.globalName || user.username;
        if (name) names.set(id, name);
      } catch {
        // Formatter falls back to a mention when the lookup fails.
      }
    })
  );
  return names;
}

function formatCreatorName(createdBy, creatorNames = new Map()) {
  if (!createdBy || createdBy === "seed") return null;
  const id = String(createdBy);
  if (creatorNames.has(id)) return creatorNames.get(id);
  if (SNOWFLAKE_RE.test(id)) return `<@${id}>`;
  return id;
}

function formatDeckBackLine(backUrl) {
  return backUrl ? `Deck back: ${backUrl}` : "Deck back: default";
}

function formatTemplateListLine(template, { creatorNames } = {}) {
  const creator = formatCreatorName(template.created_by, creatorNames);
  const suffix = creator ? `, by ${creator}` : "";
  if (template.cardsError) {
    return `${template.name} (${template.id}): unreadable cards${suffix}`;
  }
  const count = Array.isArray(template.cards) ? template.cards.length : 0;
  const layout = formatLayoutLabel(template.cards);
  return `${template.name} (${template.id}): ${count} cards, ${layout}${suffix}`;
}

function autocompleteMatchRank(template, q) {
  const id = String(template.id || "").toLowerCase();
  const name = String(template.name || "").toLowerCase();
  if (id === q || name === q) return 0;
  if (id.startsWith(q) || name.startsWith(q)) return 1;
  return 2;
}

function catalogAutocompleteChoiceName(focused, label) {
  return GameHelper.autocompleteChoiceName(focused, label);
}

function autocompleteTemplates(templates, focused, predicate = () => true) {
  const q = String(focused || "").toLowerCase();
  const matched = templates.filter(predicate).filter((template) => {
    if (!q) return true;
    return (
      String(template.id || "")
        .toLowerCase()
        .includes(q) ||
      String(template.name || "")
        .toLowerCase()
        .includes(q)
    );
  });
  if (q) {
    matched.sort((a, b) => {
      const rank = autocompleteMatchRank(a, q) - autocompleteMatchRank(b, q);
      if (rank !== 0) return rank;
      return String(a.name || "").localeCompare(String(b.name || ""));
    });
  }
  return matched.slice(0, 25).map((template) => {
    const prefix = isEnabled(template) ? "" : "[disabled] ";
    const label = `${prefix}${template.name} (${template.id})`;
    return {
      name: catalogAutocompleteChoiceName(focused, label),
      value: template.id,
    };
  });
}

async function deferCatalogReply(interaction) {
  if (!interaction || interaction.deferred || interaction.replied) return;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
}

async function replyEphemeralEmbeds(interaction, embeds) {
  const list = (embeds || []).filter(Boolean);
  const batches = list.length
    ? batchEmbeds(list)
    : [[catalogEmbed({ description: "\u200b" })]];
  let primarySent = false;
  try {
    for (let i = 0; i < batches.length; i++) {
      const payload = ephemeralEmbedPayload(batches[i]);
      if (i === 0) {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply(payload);
        } else {
          await interaction.reply(payload);
        }
        primarySent = true;
      } else {
        await interaction.followUp(payload);
      }
    }
  } catch (err) {
    if (primarySent) {
      err.catalogPrimarySent = true;
    }
    throw err;
  }
}

async function replyEphemeral(interaction, content) {
  await replyEphemeralEmbeds(interaction, [
    catalogEmbed({ description: content }),
  ]);
}

function parseRequestId(raw) {
  if (raw == null) return null;
  const trimmed = String(raw).trim().replace(/^#/, "");
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function requestAutocompleteMatchRank(request, q, qNoHash) {
  const idStr = String(request.id);
  const suggestedId = String(request.suggestedId || "").toLowerCase();
  const suggestedName = String(request.suggestedName || "").toLowerCase();
  if (idStr === qNoHash || suggestedId === q || suggestedName === q) return 0;
  if (
    (qNoHash && idStr.startsWith(qNoHash)) ||
    suggestedId.startsWith(q) ||
    suggestedName.startsWith(q)
  ) {
    return 1;
  }
  return 2;
}

function autocompletePendingRequests(requests, focused) {
  const q = String(focused || "").trim().toLowerCase();
  const qNoHash = q.replace(/^#/, "");
  const matched = (requests || []).filter((request) => {
    if (!q) return true;
    const idStr = String(request.id);
    return (
      idStr === qNoHash ||
      `#${idStr}`.includes(q) ||
      String(request.suggestedId || "").toLowerCase().includes(q) ||
      String(request.suggestedName || "").toLowerCase().includes(q)
    );
  });
  if (q) {
    matched.sort((a, b) => {
      const rank =
        requestAutocompleteMatchRank(a, q, qNoHash) -
        requestAutocompleteMatchRank(b, q, qNoHash);
      if (rank !== 0) return rank;
      return Number(a.id) - Number(b.id);
    });
  }
  return matched.slice(0, 25).map((request) => {
    const count = request.snapshotError
      ? "unreadable"
      : `${Array.isArray(request.cards) ? request.cards.length : 0} cards`;
    const label = `#${request.id} — ${request.suggestedName} (${request.suggestedId}) · ${count}`;
    return {
      name: catalogAutocompleteChoiceName(focused, label),
      value: String(request.id),
    };
  });
}

function parseSqlTimestampMs(sqlTimestamp) {
  if (!sqlTimestamp) return null;
  const text = String(sqlTimestamp).trim();
  if (!text) return null;
  const iso = text.includes("T") ? text : `${text.replace(" ", "T")}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function formatRelativeAge(sqlTimestamp, nowMs = Date.now()) {
  const createdMs = parseSqlTimestampMs(sqlTimestamp);
  if (createdMs == null) return "unknown age";
  const diffSec = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays}d ago`;
}

function formatRequestLocation(request, client) {
  const guild = client?.guilds?.cache?.get?.(request.guildId);
  const channel = client?.channels?.cache?.get?.(request.channelId);
  const guildPart = guild?.name ? guild.name : `guild ${request.guildId}`;
  const channelPart = channel?.name
    ? `#${channel.name}`
    : `<#${request.channelId}>`;
  return `${guildPart} / ${channelPart}`;
}

function formatRequestQueueLine(
  request,
  { creatorNames = new Map(), client = null, nowMs = Date.now() } = {}
) {
  const requester =
    formatCreatorName(request.requesterId, creatorNames) || request.requesterId;
  const location = formatRequestLocation(request, client);
  const age = formatRelativeAge(request.createdAt, nowMs);
  if (request.snapshotError) {
    return `#${request.id} · **${request.suggestedName}** (\`${request.suggestedId}\`) — unreadable snapshot, by ${requester}, in ${location}, ${age}`;
  }
  const count = Array.isArray(request.cards) ? request.cards.length : 0;
  const layout = formatLayoutLabel(request.cards);
  return `#${request.id} · **${request.suggestedName}** (\`${request.suggestedId}\`) — ${count} cards, ${layout}, by ${requester}, in ${location}, ${age}`;
}

async function notifyBotOwner(client, content) {
  const ownerId = client?.config?.botOwnerId;
  if (!ownerId || !client?.users?.fetch) return false;
  try {
    const owner = await client.users.fetch(ownerId);
    if (!owner?.send) return false;
    await owner.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    client?.logger?.warn?.(
      `Failed to DM bot owner (${ownerId}) for catalog publish request: ${err?.message || err}`
    );
    return false;
  }
}

async function notifyRequesterChannel(
  client,
  request,
  content,
  fallbackChannel = null
) {
  const channelId = request?.channelId;
  if (!channelId) return false;
  let channel = client?.channels?.cache?.get?.(channelId) || null;
  if (!channel && client?.channels?.fetch) {
    try {
      channel = await client.channels.fetch(channelId);
    } catch {
      channel = null;
    }
  }
  if (!channel && fallbackChannel?.id === channelId) {
    channel = fallbackChannel;
  }
  if (!channel?.send) return false;
  try {
    const allowedUsers = request?.requesterId
      ? [String(request.requesterId)]
      : [];
    await channel.send({
      content,
      allowedMentions: { parse: [], users: allowedUsers },
    });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  isBotOwner,
  catalogEmbed,
  notOwnerReply,
  catalogUnavailableReply,
  openReadyCatalog,
  enabledHeading,
  formatLayoutLabel,
  formatCreatorName,
  formatDeckBackLine,
  formatTemplateListLine,
  resolveCreatorNames,
  autocompleteTemplates,
  deferCatalogReply,
  replyEphemeral,
  replyEphemeralEmbeds,
  parseRequestId,
  autocompletePendingRequests,
  formatRelativeAge,
  formatRequestLocation,
  formatRequestQueueLine,
  notifyBotOwner,
  notifyRequesterChannel,
};
