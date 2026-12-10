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

const MAX_UNICODE_EMOJI_LENGTH = 32;
const MAX_ERROR_PREVIEW_LENGTH = 40;
const CUSTOM_EMOJI_TAG_RE = /^<(a?):([a-zA-Z0-9_]{1,32}):(\d{17,20})>$/;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const EMOJI_SHORTCODE_RE = /^:?([a-zA-Z0-9_]{2,32}):?$/;
const UNICODE_EMOJI_RE =
  /^(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{1,2}|[#*0-9]\uFE0F?\u20E3)/u;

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

function formatErrorPreview(input) {
  if (input.length <= MAX_ERROR_PREVIEW_LENGTH) return input;
  return `${input.slice(0, MAX_ERROR_PREVIEW_LENGTH)}…`;
}

function isEmojiAvailable(emoji) {
  return Boolean(emoji && emoji.available !== false);
}

function isSingleUnicodeEmoji(input) {
  if (typeof input !== "string") return false;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_UNICODE_EMOJI_LENGTH || /\s/.test(trimmed)) {
    return false;
  }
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
      (e) =>
        isEmojiAvailable(e) &&
        typeof e.name === "string" &&
        e.name.toLowerCase() === target
    ) || null
  );
}

async function lookupGuildEmojiById(id, { guild }) {
  if (!guild?.emojis) return null;

  // Prefer live fetch over cache because the bot does not enable the
  // GuildExpressions intent, so deleted emojis can linger in cache.
  if (typeof guild.emojis.fetch === "function") {
    const fetched = await guild.emojis
      .fetch(id, { force: true })
      .catch(() => null);
    return isEmojiAvailable(fetched) ? fetched : null;
  }

  const cached = findEmojiInCollectionById(guild.emojis.cache, id);
  return isEmojiAvailable(cached) ? cached : null;
}

async function lookupGuildEmojiByName(name, { guild }) {
  if (!guild?.emojis) return null;

  if (typeof guild.emojis.fetch === "function") {
    const fetched = await guild.emojis.fetch().catch(() => null);
    if (!fetched) return null;
    return findEmojiInCollectionByName(fetched, name);
  }

  return findEmojiInCollectionByName(guild.emojis.cache, name);
}

async function resolveReactionEmoji(rawInput, { guild = null } = {}) {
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
    const found = await lookupGuildEmojiById(parsedTag.id, { guild });
    if (found) {
      return {
        ok: true,
        emoji: formatCustomEmoji(found),
        isCustom: true,
      };
    }
    return {
      ok: false,
      error:
        "I can't access that custom emoji in this server. Choose a standard emoji or an available custom emoji from this server.",
    };
  }

  // 2. Raw custom emoji ID
  if (SNOWFLAKE_RE.test(trimmed)) {
    const found = await lookupGuildEmojiById(trimmed, { guild });
    if (found) {
      return {
        ok: true,
        emoji: formatCustomEmoji(found),
        isCustom: true,
      };
    }
    return {
      ok: false,
      error: `Could not find an available server emoji with ID \`${trimmed}\`.`,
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
      error: `Could not find an available custom emoji named \`:${shortcodeMatch[1]}:\` in this server. Use a standard emoji or pick a custom emoji from this server.`,
    };
  }

  return {
    ok: false,
    error: `Invalid emoji "${formatErrorPreview(trimmed)}". Provide a single standard emoji (like \`🔥\`) or a custom emoji from this server (like \`<:name:id>\` or \`:name:\`).`,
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
  MAX_UNICODE_EMOJI_LENGTH,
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
