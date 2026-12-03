const { PermissionsBitField } = require("discord.js");
const moment = require("moment-timezone");
const {
  buildDailyRecap,
  getActivePoolCutoffDate,
  pickNextPlayer,
} = require("./stats");

const TICK_INTERVAL_MS = 60_000;
const processingGuilds = new Set();
const reportedErrors = new Set();
let intervalHandle = null;

function logOncePerDay(client, guildId, today, kind, err) {
  const key = `${guildId}:${today}:${kind}`;
  if (reportedErrors.has(key)) return;
  if (reportedErrors.size > 500) reportedErrors.clear();
  reportedErrors.add(key);
  client.logger?.error?.(err);
}

function requiredSendPermission(channel) {
  if (typeof channel?.isThread === "function" && channel.isThread()) {
    return PermissionsBitField.Flags.SendMessagesInThreads;
  }
  return PermissionsBitField.Flags.SendMessages;
}

function resolveDisplayName(guild, userId) {
  const member = guild?.members?.cache?.get?.(userId);
  if (member?.displayName) return member.displayName;
  if (member?.user?.username) return member.user.username;
  return `<@${userId}>`;
}

function shouldSendDailyPost(config, nowMs) {
  if (!config || !config.enabled) return false;
  const nowTz = moment.tz(nowMs, config.timezone);
  const today = nowTz.format("YYYY-MM-DD");
  if (config.lastPromptDate === today) return false;

  const scheduledToday = moment.tz(
    `${today} ${config.time}`,
    "YYYY-MM-DD HH:mm",
    config.timezone
  );
  return nowTz.isSameOrAfter(scheduledToday);
}

async function sendGuildDailyPost(client, config, { nowMs = Date.now(), rng = Math.random } = {}) {
  const nowTz = moment.tz(nowMs, config.timezone);
  const today = nowTz.format("YYYY-MM-DD");

  const channel = await client.channels.fetch(config.channelId).catch((err) => {
    logOncePerDay(
      client,
      config.guildId,
      today,
      "fetch",
      new Error(
        `Wordle scheduler failed to fetch channel ${config.channelId} for guild ${config.guildId}: ${err.message}`
      )
    );
    return null;
  });

  if (!channel) return false;

  const perms =
    typeof channel.permissionsFor === "function" && client.user
      ? channel.permissionsFor(client.user)
      : null;
  const sendPerm = requiredSendPermission(channel);
  if (perms && !perms.has(sendPerm)) {
    const permName =
      sendPerm === PermissionsBitField.Flags.SendMessagesInThreads
        ? "SendMessagesInThreads"
        : "SendMessages";
    logOncePerDay(
      client,
      config.guildId,
      today,
      "perms",
      new Error(
        `Wordle scheduler missing ${permName} permission in channel ${config.channelId} for guild ${config.guildId}`
      )
    );
    return false;
  }

  const todayResults = client.wordleStore.getResultsForDate(
    config.guildId,
    today
  );
  const cutoffDate = getActivePoolCutoffDate(nowMs, config.timezone);
  const activePool = client.wordleStore.getActiveUserIds(
    config.guildId,
    cutoffDate
  );
  const pickerId = pickNextPlayer(activePool, config.lastPickerId, rng);

  const guild = channel.guild || client.guilds?.cache?.get?.(config.guildId);
  const payload = buildDailyRecap(todayResults, pickerId, {
    resolveName: (userId) => resolveDisplayName(guild, userId),
  });

  await channel.send(payload);
  client.wordleStore.recordPromptSent(config.guildId, {
    lastPromptDate: today,
    lastPickerId: pickerId,
  });

  return true;
}

async function checkWordleSchedules(
  client,
  { nowMs = Date.now(), rng = Math.random } = {}
) {
  if (!client?.wordleStore) return 0;

  const configs = client.wordleStore.listEnabledConfigs();
  let sentCount = 0;

  for (const config of configs) {
    if (!shouldSendDailyPost(config, nowMs)) continue;
    if (processingGuilds.has(config.guildId)) continue;

    processingGuilds.add(config.guildId);
    try {
      const sent = await sendGuildDailyPost(client, config, { nowMs, rng });
      if (sent) sentCount += 1;
    } catch (err) {
      client.logger?.error?.(
        `Wordle scheduler error for guild ${config.guildId}: ${err.message || err}`
      );
    } finally {
      processingGuilds.delete(config.guildId);
    }
  }

  return sentCount;
}

function start(client) {
  if (intervalHandle) return intervalHandle;
  intervalHandle = setInterval(() => {
    checkWordleSchedules(client).catch((err) => {
      client.logger?.error?.(err);
    });
  }, TICK_INTERVAL_MS);
  if (typeof intervalHandle.unref === "function") {
    intervalHandle.unref();
  }
  return intervalHandle;
}

function stop() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
  reportedErrors.clear();
}

module.exports = {
  TICK_INTERVAL_MS,
  start,
  stop,
  shouldSendDailyPost,
  checkWordleSchedules,
  sendGuildDailyPost,
  resolveDisplayName,
};
