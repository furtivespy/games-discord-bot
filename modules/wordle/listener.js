const { parseWordleMessageDetailed } = require("./parser");
const {
  DEFAULT_SCORE_REACTIONS,
  getReactionForScore,
} = require("./reactions");
const { formatPuzzleDate } = require("./stats");

const SCORE_REACTIONS = DEFAULT_SCORE_REACTIONS;

async function handleMessageCreate(client, message) {
  if (!message || message.author?.bot || !message.guildId) return false;
  if (!client?.wordleStore) return false;

  const config = client.wordleStore.getConfig(message.guildId);
  if (!config || !config.enabled || config.channelId !== message.channelId) {
    return false;
  }

  const parsed = parseWordleMessageDetailed(message.content);
  if (!parsed.ok) {
    if (parsed.attempted) {
      client.logger?.log?.(
        `Wordle parse failed for message ${message.id} in guild ${message.guildId}: ${parsed.reason}`,
        "debug"
      );
    }
    return false;
  }

  const timestamp = message.createdTimestamp || Date.now();
  const puzzleDate = formatPuzzleDate(timestamp, config.timezone);

  client.wordleStore.upsertResult({
    guildId: message.guildId,
    userId: message.author.id,
    puzzleDate,
    nytNumber: parsed.result.nytNumber,
    score: parsed.result.score,
    hardMode: parsed.result.hardMode,
    startWord: parsed.result.startWord,
    remaining: parsed.result.remaining,
    afterGuess1: parsed.afterGuess1 ?? null,
    afterGuess2: parsed.afterGuess2 ?? null,
    messageId: message.id,
    source: parsed.result.source,
    createdAt: timestamp,
  });

  if (typeof message.react === "function") {
    const defaultReaction = getReactionForScore(parsed.result.score);
    const reaction = getReactionForScore(parsed.result.score, config.reactions);
    try {
      await message.react(reaction);
    } catch (err) {
      client.logger?.log?.(
        `Wordle could not react to message ${message.id} with "${reaction}": ${err.message}`,
        "debug"
      );
      if (reaction !== defaultReaction) {
        try {
          await message.react(defaultReaction);
        } catch (fallbackErr) {
          client.logger?.log?.(
            `Wordle fallback reaction failed for message ${message.id}: ${fallbackErr.message}`,
            "debug"
          );
        }
      }
    }
  }

  return true;
}

function handleMessageDelete(client, message) {
  if (!message || !message.guildId || !message.id) return 0;
  if (!client?.wordleStore) return 0;

  return client.wordleStore.deleteResultByMessageId(
    message.guildId,
    message.id
  );
}

function handleRawPacket(client, packet) {
  if (!packet || !packet.d || !client?.wordleStore) return 0;
  const guildId = packet.d.guild_id;
  if (!guildId) return 0;

  if (packet.t === "MESSAGE_DELETE" && packet.d.id) {
    return client.wordleStore.deleteResultByMessageId(guildId, packet.d.id);
  }

  if (packet.t === "MESSAGE_DELETE_BULK" && Array.isArray(packet.d.ids)) {
    let total = 0;
    for (const id of packet.d.ids) {
      total += client.wordleStore.deleteResultByMessageId(guildId, id);
    }
    return total;
  }

  return 0;
}

module.exports = {
  SCORE_REACTIONS,
  getReactionForScore,
  handleMessageCreate,
  handleMessageDelete,
  handleRawPacket,
};
