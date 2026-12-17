"use strict";

const { ChannelType, PermissionFlagsBits } = require("discord.js");
const {
  GAME_COLLECTION,
  isMissingGame,
  resolveGetGameData,
  userIsPlayer,
} = require("./embeddedGames");
const { visualActionErrorMessage } = require("./embeddedActions");

const CHAT_MESSAGE_MAX_LENGTH = 1800;
const WEBHOOK_USERNAME_MAX_LENGTH = 80;
const GAMEBOT_WEBHOOK_NAME = "Game Bot Visual Chat";

const THREAD_CHANNEL_TYPES = new Set([
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
]);

function validateChatMessage(raw) {
  if (typeof raw !== "string") {
    return { ok: false, error: "empty_message" };
  }
  const text = raw.trim();
  if (!text) {
    return { ok: false, error: "empty_message" };
  }
  if (text.length > CHAT_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: "message_too_long" };
  }
  return { ok: true, text };
}

function chatErrorMessage(errorCode) {
  switch (String(errorCode || "")) {
    case "empty_message":
      return "Please enter a message to send.";
    case "message_too_long":
      return `Messages must be ${CHAT_MESSAGE_MAX_LENGTH} characters or fewer.`;
    case "channel_unavailable":
      return "Could not reach the game channel.";
    case "chat_send_failed":
      return "Could not send your message to chat. Please try again.";
    default:
      return visualActionErrorMessage(errorCode);
  }
}

function cdnAvatarUrl({ userId, guildId, memberAvatar, userAvatar }) {
  const uid = String(userId || "").trim();
  if (!uid) return null;
  const gid = String(guildId || "").trim();
  // Discord webhooks reject animated .gif avatar_url overrides and fall back
  // to the default avatar; always request static .png frames.
  if (gid && typeof memberAvatar === "string" && memberAvatar.trim()) {
    const hash = memberAvatar.trim();
    return `https://cdn.discordapp.com/guilds/${encodeURIComponent(gid)}/users/${encodeURIComponent(uid)}/avatars/${encodeURIComponent(hash)}.png?size=128`;
  }
  if (typeof userAvatar === "string" && userAvatar.trim()) {
    const hash = userAvatar.trim();
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(uid)}/${encodeURIComponent(hash)}.png?size=128`;
  }
  return null;
}

async function resolveGuildMember(discordClient, guildId, userId) {
  if (!guildId || !userId || !discordClient?.guilds) return null;
  try {
    let guild = discordClient.guilds.cache?.get?.(guildId) || null;
    if (!guild && typeof discordClient.guilds.fetch === "function") {
      guild = await discordClient.guilds.fetch(guildId);
    }
    if (!guild?.members) return null;
    let member = guild.members.cache?.get?.(userId) || null;
    if (!member && typeof guild.members.fetch === "function") {
      member = await guild.members.fetch(userId);
    }
    return member || null;
  } catch {
    return null;
  }
}

async function resolvePlayerChatProfile({
  discordClient,
  guildId,
  member,
  user,
}) {
  const cachedMember = await resolveGuildMember(
    discordClient,
    guildId,
    user?.id
  );
  const nameCandidates = [
    member?.nick,
    member?.displayName,
    member?.nickname,
    cachedMember?.displayName,
    member?.user?.global_name,
    user?.global_name,
    member?.user?.username,
    user?.username,
  ];
  let displayName = "Player";
  for (const candidate of nameCandidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      displayName = candidate.trim();
      break;
    }
  }

  let avatarURL = cdnAvatarUrl({
    userId: user?.id,
    guildId,
    memberAvatar: member?.avatar,
    userAvatar: user?.avatar ?? member?.user?.avatar,
  });
  if (!avatarURL && typeof cachedMember?.displayAvatarURL === "function") {
    try {
      const resolved = cachedMember.displayAvatarURL({
        extension: "png",
        forceStatic: true,
        size: 128,
      });
      if (typeof resolved === "string" && resolved.trim()) {
        avatarURL = resolved.trim();
      }
    } catch {
      // Ignore avatar lookup errors and send without avatarURL.
    }
  }

  return { displayName, avatarURL };
}

function sanitizeWebhookUsername(displayName) {
  const cleaned = String(displayName || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, WEBHOOK_USERNAME_MAX_LENGTH);
  return cleaned || "Player";
}

function formatFallbackChatContent(displayName, text) {
  const safeName = String(displayName || "Player")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .replace(/([\\*_~`|])/g, "\\$1");
  return `**${safeName || "Player"}:** ${text}`;
}

async function resolveChannel(discordClient, channelId) {
  if (!channelId || !discordClient?.channels) return null;
  let channel = discordClient.channels.cache?.get?.(channelId) || null;
  if (!channel && typeof discordClient.channels.fetch === "function") {
    try {
      channel = await discordClient.channels.fetch(channelId);
    } catch {
      return null;
    }
  }
  return channel || null;
}

function isThreadChannel(channel) {
  if (!channel) return false;
  if (typeof channel.isThread === "function") {
    return Boolean(channel.isThread());
  }
  return THREAD_CHANNEL_TYPES.has(channel.type);
}

function canManageWebhooks(channel, discordClient) {
  if (!channel || typeof channel.permissionsFor !== "function") return false;
  if (
    typeof channel.fetchWebhooks !== "function" ||
    typeof channel.createWebhook !== "function"
  ) {
    return false;
  }
  const botId = discordClient?.user?.id;
  const me =
    channel.guild?.members?.me ||
    (botId ? channel.guild?.members?.cache?.get?.(botId) : null) ||
    botId;
  if (!me) return false;
  const perms = channel.permissionsFor(me);
  return Boolean(perms?.has?.(PermissionFlagsBits.ManageWebhooks));
}

function iterableValues(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection.values === "function") {
    return Array.from(collection.values());
  }
  return [];
}

function findReusableBotWebhook(webhooks, discordClient) {
  const botId = String(discordClient?.user?.id || "").trim();
  const appId = String(
    discordClient?.application?.id || discordClient?.user?.id || ""
  ).trim();
  const candidates = iterableValues(webhooks).filter((wh) => {
    if (!wh || typeof wh.send !== "function" || !wh.token) return false;
    const ownerId = String(wh.owner?.id || "").trim();
    const webhookAppId = String(wh.applicationId || "").trim();
    if (botId && ownerId === botId) return true;
    if (appId && webhookAppId === appId) return true;
    return false;
  });
  if (!candidates.length) return null;
  return (
    candidates.find((wh) => wh.name === GAMEBOT_WEBHOOK_NAME) || candidates[0]
  );
}

async function getOrCreateBotWebhook(
  webhookChannel,
  discordClient,
  inflightWebhooks
) {
  const key = String(webhookChannel.id || "");
  if (key && inflightWebhooks?.has(key)) {
    return inflightWebhooks.get(key);
  }
  const load = (async () => {
    const existing = await webhookChannel.fetchWebhooks();
    const reusable = findReusableBotWebhook(existing, discordClient);
    if (reusable) return reusable;
    return webhookChannel.createWebhook({
      name: GAMEBOT_WEBHOOK_NAME,
      reason: "Send visual mode chat messages to game thread",
    });
  })();
  if (key && inflightWebhooks) {
    inflightWebhooks.set(key, load);
    try {
      return await load;
    } finally {
      inflightWebhooks.delete(key);
    }
  }
  return load;
}

async function sendVisualChatMessage({
  discordClient,
  gameStore,
  getGameData,
  guildId,
  channelId,
  user,
  member,
  message,
  logger,
  inflightWebhooks,
}) {
  const validation = validateChatMessage(message);
  if (!validation.ok) {
    return {
      status: 400,
      body: {
        error: validation.error,
        message: chatErrorMessage(validation.error),
      },
    };
  }

  const loadGame = resolveGetGameData({
    getGameData,
    discordClient,
    gameStore,
  });
  let gameData = null;
  if (typeof loadGame === "function") {
    try {
      gameData = await loadGame(guildId, GAME_COLLECTION, channelId);
    } catch (err) {
      logger?.log?.(
        `Visual chat game lookup failed for ${channelId}: ${err?.message || err}`,
        "error"
      );
      return {
        status: 500,
        body: {
          error: "chat_send_failed",
          message: chatErrorMessage("chat_send_failed"),
        },
      };
    }
  }
  if (isMissingGame(gameData)) {
    return {
      status: 404,
      body: {
        error: "no_game",
        message: chatErrorMessage("no_game"),
      },
    };
  }
  if (!userIsPlayer(gameData, user?.id)) {
    return {
      status: 403,
      body: {
        error: "not_a_player",
        message: chatErrorMessage("not_a_player"),
      },
    };
  }

  const channel = await resolveChannel(discordClient, channelId);
  if (!channel) {
    return {
      status: 503,
      body: {
        error: "channel_unavailable",
        message: chatErrorMessage("channel_unavailable"),
      },
    };
  }
  if (channel.guildId && String(channel.guildId) !== String(guildId)) {
    return {
      status: 403,
      body: {
        error: "channel_mismatch",
        message: chatErrorMessage("channel_mismatch"),
      },
    };
  }

  const profile = await resolvePlayerChatProfile({
    discordClient,
    guildId,
    member,
    user,
  });

  const isThread = isThreadChannel(channel);
  const webhookChannel = isThread
    ? channel.parent ||
      (channel.parentId
        ? await resolveChannel(discordClient, channel.parentId)
        : null)
    : channel;
  const threadId = isThread ? channel.id : undefined;

  if (canManageWebhooks(webhookChannel, discordClient)) {
    try {
      const webhook = await getOrCreateBotWebhook(
        webhookChannel,
        discordClient,
        inflightWebhooks
      );
      if (webhook && typeof webhook.send === "function") {
        const payload = {
          content: validation.text,
          username: sanitizeWebhookUsername(profile.displayName),
          allowedMentions: { parse: [] },
        };
        if (profile.avatarURL) {
          payload.avatarURL = profile.avatarURL;
        }
        if (threadId) {
          payload.threadId = threadId;
        }
        await webhook.send(payload);
        return {
          status: 200,
          body: { ok: true, delivery: "webhook" },
        };
      }
    } catch (err) {
      logger?.log?.(
        `Visual chat webhook delivery failed for channel ${channelId}, falling back to bot message: ${err?.message || err}`,
        "warn"
      );
    }
  }

  if (typeof channel.send !== "function") {
    return {
      status: 503,
      body: {
        error: "channel_unavailable",
        message: chatErrorMessage("channel_unavailable"),
      },
    };
  }

  try {
    await channel.send({
      content: formatFallbackChatContent(profile.displayName, validation.text),
      allowedMentions: { parse: [] },
    });
    return {
      status: 200,
      body: { ok: true, delivery: "bot" },
    };
  } catch (err) {
    logger?.log?.(
      `Visual chat fallback send failed for channel ${channelId}: ${err?.message || err}`,
      "error"
    );
    return {
      status: 502,
      body: {
        error: "chat_send_failed",
        message: chatErrorMessage("chat_send_failed"),
      },
    };
  }
}

module.exports = {
  CHAT_MESSAGE_MAX_LENGTH,
  GAMEBOT_WEBHOOK_NAME,
  WEBHOOK_USERNAME_MAX_LENGTH,
  canManageWebhooks,
  cdnAvatarUrl,
  chatErrorMessage,
  findReusableBotWebhook,
  formatFallbackChatContent,
  sanitizeWebhookUsername,
  sendVisualChatMessage,
  validateChatMessage,
};
