const SCORE_KEYS = ["1", "2", "3", "4", "5", "6", "X"];

const DEFAULT_SCORE_REACTIONS = Object.freeze({
  1: "⛳",
  2: "🦅",
  3: "🐦",
  4: "✅",
  5: "🪿",
  6: "🍗",
  X: "🪦",
});

const CUSTOM_EMOJI_TAG_RE = /^<(a?):([a-zA-Z0-9_]{1,32}):(\d{17,20})>$/;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const EMOJI_SHORTCODE_RE = /^:?([a-zA-Z0-9_]{2,32}):?$/;
const UNICODE_EMOJI_RE =
  /^(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{2}|[#*0-9]\uFE0F?\u20E3)/u;

const graphemeSegmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function normalizeScoreKey(score) {
  if (score == null) return null;
  const key = String(score).trim().toUpperCase();
  return SCORE_KEYS.includes(key) ? key : null;
}

function normalizeReactionsMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const normalized = {};
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = normalizeScoreKey(rawKey);
    if (!key) continue;
    if (typeof rawValue !== "string") continue;
    const trimmed = rawValue.trim();
    if (!trimmed) continue;
    normalized[key] = trimmed;
  }
  return normalized;
}

function getReactionForScore(score, customReactions = null) {
  const key = normalizeScoreKey(score);
  if (!key) return "✅";
  if (
    customReactions &&
    typeof customReactions === "object" &&
    Object.hasOwn(customReactions, key) &&
    typeof customReactions[key] === "string" &&
    customReactions[key].trim().length > 0
  ) {
    return customReactions[key].trim();
  }
  return Object.hasOwn(DEFAULT_SCORE_REACTIONS, key)
    ? DEFAULT_SCORE_REACTIONS[key]
    : "✅";
}

function getEffectiveReactions(customReactions = null) {
  const result = {};
  for (const key of SCORE_KEYS) {
    result[key] = getReactionForScore(key, customReactions);
  }
  return result;
}

function parseCustomEmojiTag(input) {
  if (typeof input !== "string") return null;
  const match = input.trim().match(CUSTOM_EMOJI_TAG_RE);
  if (!match) return null;
  return {
    animated: match[1] === "a",
    name: match[2],
    id: match[3],
  };
}

function formatCustomEmoji(emoji) {
  const prefix = emoji.animated ? "a" : "";
  return `<${prefix}:${emoji.name}:${emoji.id}>`;
}

function isSingleUnicodeEmoji(input) {
  if (typeof input !== "string") return false;
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  const segments = Array.from(
    graphemeSegmenter.segment(trimmed),
    (s) => s.segment
  );
  if (segments.length !== 1) return false;
  return UNICODE_EMOJI_RE.test(segments[0]);
}

function findEmojiInCollectionById(collection, id) {
  if (!collection) return null;
  if (typeof collection.get === "function") {
    return collection.get(id) || null;
  }
  if (Array.isArray(collection)) {
    return collection.find((e) => e && String(e.id) === String(id)) || null;
  }
  return null;
}

function findEmojiInCollectionByName(collection, name) {
  if (!collection) return null;
  const target = name.toLowerCase();
  const values =
    typeof collection.values === "function"
      ? Array.from(collection.values())
      : Array.isArray(collection)
        ? collection
        : [];
  return (
    values.find(
      (e) => e && typeof e.name === "string" && e.name.toLowerCase() === target
    ) || null
  );
}

async function lookupCustomEmojiById(id, { guild, client }) {
  const guildCached = findEmojiInCollectionById(guild?.emojis?.cache, id);
  if (guildCached) return { found: guildCached, checkedGuild: true };

  let checkedGuild = Boolean(guild?.emojis);
  if (typeof guild?.emojis?.fetch === "function") {
    checkedGuild = true;
    const fetched = await guild.emojis.fetch(id).catch(() => null);
    if (fetched) return { found: fetched, checkedGuild: true };
  }

  const clientCached = findEmojiInCollectionById(client?.emojis?.cache, id);
  if (clientCached) return { found: clientCached, checkedGuild };

  return { found: null, checkedGuild };
}

async function lookupGuildEmojiByName(name, { guild }) {
  const cached = findEmojiInCollectionByName(guild?.emojis?.cache, name);
  if (cached) return cached;

  if (typeof guild?.emojis?.fetch === "function") {
    const fetched = await guild.emojis.fetch().catch(() => null);
    if (fetched) {
      return findEmojiInCollectionByName(fetched, name);
    }
  }
  return null;
}

async function resolveReactionEmoji(rawInput, { guild = null, client = null } = {}) {
  if (typeof rawInput !== "string" || !rawInput.trim()) {
    return {
      ok: false,
      error:
        "Provide a single standard emoji (like `🔥`) or a custom emoji from this server (like `<:name:id>` or `:name:`).",
    };
  }

  const trimmed = rawInput.trim();

  // 1. Discord custom emoji markup: <:name:id> or <a:name:id>
  const parsedTag = parseCustomEmojiTag(trimmed);
  if (parsedTag) {
    const { found, checkedGuild } = await lookupCustomEmojiById(parsedTag.id, {
      guild,
      client,
    });
    if (found) {
      return {
        ok: true,
        emoji: formatCustomEmoji(found),
        isCustom: true,
      };
    }
    if (checkedGuild) {
      return {
        ok: false,
        error:
          "I can't access that custom emoji. Choose a standard emoji or a custom emoji from this server.",
      };
    }
    return {
      ok: true,
      emoji: formatCustomEmoji(parsedTag),
      isCustom: true,
    };
  }

  // 2. Raw custom emoji ID
  if (SNOWFLAKE_RE.test(trimmed)) {
    const { found } = await lookupCustomEmojiById(trimmed, { guild, client });
    if (found) {
      return {
        ok: true,
        emoji: formatCustomEmoji(found),
        isCustom: true,
      };
    }
    return {
      ok: false,
      error: `Could not find a server emoji with ID \`${trimmed}\`.`,
    };
  }

  // 3. Single Unicode emoji
  if (isSingleUnicodeEmoji(trimmed)) {
    return {
      ok: true,
      emoji: trimmed,
      isCustom: false,
    };
  }

  // 4. Server custom emoji by :name: or bare name
  const shortcodeMatch = trimmed.match(EMOJI_SHORTCODE_RE);
  if (shortcodeMatch) {
    const found = await lookupGuildEmojiByName(shortcodeMatch[1], { guild });
    if (found) {
      return {
        ok: true,
        emoji: formatCustomEmoji(found),
        isCustom: true,
      };
    }
    return {
      ok: false,
      error: `Could not find a custom emoji named \`:${shortcodeMatch[1]}:\` in this server. Use a standard emoji or pick a custom emoji from this server.`,
    };
  }

  return {
    ok: false,
    error: `Invalid emoji "${trimmed}". Provide a single standard emoji (like \`🔥\`) or a custom emoji from this server (like \`<:name:id>\` or \`:name:\`).`,
  };
}

function formatReactionsList(customReactions = null) {
  const normalized = normalizeReactionsMap(customReactions);
  return SCORE_KEYS.map((key) => {
    const isCustom = Object.hasOwn(normalized, key);
    const emoji = isCustom ? normalized[key] : DEFAULT_SCORE_REACTIONS[key];
    const tag = isCustom ? " *(custom)*" : " *(default)*";
    return `\`${key}/6\` ${emoji}${tag}`;
  }).join("\n");
}

function formatReactionsCompact(customReactions = null) {
  const effective = getEffectiveReactions(customReactions);
  return SCORE_KEYS.map((key) => `${key}: ${effective[key]}`).join(" · ");
}

module.exports = {
  SCORE_KEYS,
  DEFAULT_SCORE_REACTIONS,
  normalizeScoreKey,
  normalizeReactionsMap,
  getReactionForScore,
  getEffectiveReactions,
  parseCustomEmojiTag,
  isSingleUnicodeEmoji,
  resolveReactionEmoji,
  formatReactionsList,
  formatReactionsCompact,
};
