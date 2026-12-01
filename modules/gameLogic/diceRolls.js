"use strict";

const Roller = require("roll");
const GameDB = require("../../db/anygame");
const GameHelper = require("../GlobalGameHelper");
const { withGameDocumentLock } = require("../gameDocumentLock");
const { STANDARD_DIE_SIDES: SHARED_STANDARD_DIE_SIDES } = require("../visualActionShared.json");

const ROLL_ACTION_TYPE = "roll";
const MAX_ROLL_SUMMARY_LENGTH = 140;
const STANDARD_DIE_SIDES = Object.freeze([...SHARED_STANDARD_DIE_SIDES]);
const STANDARD_DIE_SIDES_SET = new Set(STANDARD_DIE_SIDES);

const D6_SIDE_EMOJIS = Object.freeze([
  "<:die1:790027072998342666>",
  "<:die2:790028311756668960>",
  "<:die3:790028312167841803>",
  "<:die4:790028312348065842>",
  "<:die5:790028312386076713>",
  "<:die6:790028312495128616>",
]);

const ROLL_EMBED_COLOR = 4130114;
const MAX_ROLL_EXPRESSION_LENGTH = 64;
const MAX_CUSTOM_DIE_NAME_LENGTH = 100;
const MAX_ROLL_DICE_COUNT = 100;
const MAX_ROLL_DIE_SIDES = 10000;

function normalizeCustomDieEntry(die, source) {
  if (!die || typeof die !== "object") return null;
  const name = typeof die.name === "string" ? die.name.trim() : "";
  if (!name || name.length > MAX_CUSTOM_DIE_NAME_LENGTH) return null;
  const sides = Array.isArray(die.sides)
    ? die.sides.map((side) => String(side ?? "").trim()).filter(Boolean)
    : [];
  if (sides.length === 0) return null;
  return {
    name,
    sides,
    source: source || "Custom Die",
  };
}

function collectCustomDiceOptions(gameData, guildData) {
  const options = [];
  const indexByKey = new Map();

  // Match /rollcust autocomplete order: server dice first, then game dice.
  // If a duplicate name exists case-insensitively, game die wins (matching /rollcust execution).
  if (Array.isArray(guildData?.customDice)) {
    for (const raw of guildData.customDice) {
      const entry = normalizeCustomDieEntry(raw, "Server Die");
      if (!entry) continue;
      const key = entry.name.toLowerCase();
      if (indexByKey.has(key)) continue;
      indexByKey.set(key, options.length);
      options.push(entry);
    }
  }

  if (isActiveGame(gameData) && Array.isArray(gameData.customDice)) {
    for (const raw of gameData.customDice) {
      const entry = normalizeCustomDieEntry(raw, "Game Die");
      if (!entry) continue;
      const key = entry.name.toLowerCase();
      if (indexByKey.has(key)) {
        options[indexByKey.get(key)] = entry;
      } else {
        indexByKey.set(key, options.length);
        options.push(entry);
      }
    }
  }

  return options;
}

function findCustomDie(name, gameData, guildData) {
  const query = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!query) return null;

  if (isActiveGame(gameData) && Array.isArray(gameData.customDice)) {
    for (const raw of gameData.customDice) {
      const entry = normalizeCustomDieEntry(raw, "Game Die");
      if (entry && entry.name.toLowerCase() === query) return entry;
    }
  }

  if (Array.isArray(guildData?.customDice)) {
    for (const raw of guildData.customDice) {
      const entry = normalizeCustomDieEntry(raw, "Server Die");
      if (entry && entry.name.toLowerCase() === query) return entry;
    }
  }

  return null;
}

function parseCustomDieName(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_CUSTOM_DIE_NAME_LENGTH) return null;
  return trimmed;
}

const DECIMAL_NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const MAX_DISCORD_EMBED_TITLE_LENGTH = 256;
const MAX_DISCORD_EMBED_DESCRIPTION_LENGTH = 4096;
const MAX_DISCORD_EMBED_FOOTER_LENGTH = 2048;

function isNumericRollFace(value) {
  const str = String(value ?? "").trim();
  if (!DECIMAL_NUMBER_PATTERN.test(str)) return false;
  return Number.isFinite(Number(str));
}

function rollCustomDie(die, { count = 1, rng } = {}) {
  const entry = normalizeCustomDieEntry(die, die?.source);
  if (!entry) {
    throw new Error("Invalid custom die");
  }
  const qty = Number.isInteger(count) && count >= 1 && count <= MAX_ROLL_DICE_COUNT
    ? count
    : 1;
  const random = typeof rng === "function" ? rng : Math.random;
  const results = [];
  let firstIndex = 0;
  for (let i = 0; i < qty; i += 1) {
    const raw = Number(random());
    const clamped = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), 1 - Number.EPSILON) : 0;
    const idx = Math.floor(clamped * entry.sides.length);
    if (i === 0) firstIndex = idx;
    results.push(entry.sides[idx]);
  }
  const areAllNumeric = results.every(isNumericRollFace);
  const total = areAllNumeric
    ? results.reduce((sum, value) => sum + Number(String(value).trim()), 0)
    : null;
  const standardSides =
    qty === 1 && STANDARD_DIE_SIDES_SET.has(entry.sides.length)
      ? entry.sides.length
      : null;
  return {
    rollType: "custom",
    customDieName: entry.name,
    source: entry.source,
    sides: standardSides,
    expression: entry.name,
    results,
    rolled: [...results],
    result: areAllNumeric ? total : results.join(", "),
    total,
    dieSides: [...entry.sides],
    ...(standardSides != null
      ? {
          faces: [...entry.sides],
          landedFaceIndex: firstIndex,
        }
      : {}),
  };
}

function buildCustomRollEmbed({
  dieName,
  source,
  count = 1,
  results,
  total = null,
  dieSides,
  rollerName,
} = {}) {
  const values = Array.isArray(results) ? results.map((v) => String(v)) : [];
  const qty = Number.isInteger(count) && count > 0 ? count : values.length || 1;
  const label = String(dieName || "").trim() || "Custom Die";
  const dieSource = String(source || "").trim() || "Custom Die";
  let description = "";
  if (total != null && total !== "" && Number.isFinite(Number(total))) {
    description = `Total rolled: **${Number(total)}**\n\n`;
  }
  description += values.join(", ");
  const sidesList = Array.isArray(dieSides) ? dieSides : [];
  const embed = {
    title: truncateWithEllipsis(
      `${qty}x ${label} (${dieSource})`,
      MAX_DISCORD_EMBED_TITLE_LENGTH
    ),
    description: truncateWithEllipsis(
      description,
      MAX_DISCORD_EMBED_DESCRIPTION_LENGTH
    ),
    color: ROLL_EMBED_COLOR,
    footer: {
      text: truncateWithEllipsis(
        `Sides: [${sidesList.join(", ")}]`,
        MAX_DISCORD_EMBED_FOOTER_LENGTH
      ),
    },
  };
  const name = typeof rollerName === "string" ? rollerName.trim() : "";
  if (name) {
    embed.author = { name: truncateWithEllipsis(name, MAX_DISCORD_EMBED_TITLE_LENGTH) };
  }
  return embed;
}

function parseStandardDieSides(value) {
  const num =
    typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(num) || !STANDARD_DIE_SIDES_SET.has(num)) return null;
  return num;
}

function parseRollExpression(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, "").toLowerCase();
  if (!normalized || normalized.length > MAX_ROLL_EXPRESSION_LENGTH) {
    return null;
  }
  if (/\/0+(?![0-9])/.test(normalized)) return null;
  const roller = new Roller();
  if (!roller.validate(normalized)) return null;

  const diceTerms = [...normalized.matchAll(/(\d*)d(\d+|%)/g)];
  if (diceTerms.length === 0) return null;
  let totalDice = 0;
  for (const match of diceTerms) {
    const qty = match[1] === "" ? 1 : Number(match[1]);
    const sides = match[2] === "%" ? 100 : Number(match[2]);
    if (
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > MAX_ROLL_DICE_COUNT ||
      !Number.isInteger(sides) ||
      sides < 1 ||
      sides > MAX_ROLL_DIE_SIDES
    ) {
      return null;
    }
    totalDice += qty;
    if (totalDice > MAX_ROLL_DICE_COUNT) return null;
  }
  try {
    const probe = new Roller(() => 0.5).roll(normalized);
    if (!Number.isFinite(Number(probe.result))) return null;
  } catch {
    return null;
  }
  return normalized;
}

function flattenNumericRolledValues(rolled, fallbackResult) {
  if (!Array.isArray(rolled)) return [Number(fallbackResult)];
  const flat = [];
  const visit = (item) => {
    if (Array.isArray(item)) {
      for (const nested of item) visit(nested);
    } else {
      const n = Number(item);
      if (Number.isFinite(n)) flat.push(n);
    }
  };
  visit(rolled);
  return flat.length > 0 ? flat : [Number(fallbackResult)];
}

function buildVisualDiceForExpression(validExpression, rollingRolled) {
  const segments = validExpression.split(/[+-]/);
  const terms = [];
  for (const segment of segments) {
    if (!segment.includes("d")) continue;
    const match = /^(\d*)d(\d+|%)/.exec(segment);
    if (!match) return [];
    const quantity = match[1] === "" ? 1 : Number(match[1]);
    const sides = match[2] === "%" ? 100 : Number(match[2]);
    if (!Number.isInteger(quantity) || quantity < 1) return [];
    terms.push({ quantity, sides });
  }
  if (terms.length === 0) return [];

  const groups =
    terms.length === 1
      ? [Array.isArray(rollingRolled) ? rollingRolled : [rollingRolled]]
      : Array.isArray(rollingRolled)
        ? rollingRolled
        : [];
  if (groups.length !== terms.length) return [];

  const dice = [];
  for (let i = 0; i < terms.length; i += 1) {
    const term = terms[i];
    const group = groups[i];
    if (!Array.isArray(group) || group.length !== term.quantity) return [];
    const stdSides = parseStandardDieSides(term.sides);
    if (stdSides == null) continue;
    for (const rawValue of group) {
      const value = Number(rawValue);
      if (!Number.isInteger(value) || value < 1 || value > stdSides) return [];
      dice.push({
        sides: stdSides,
        landedFaceIndex: value - 1,
      });
    }
  }
  return dice;
}

function rollStandardDie(sides, rng) {
  const validSides = parseStandardDieSides(sides);
  if (validSides == null) {
    throw new Error(`Unsupported die sides: ${sides}`);
  }
  const expression = `1d${validSides}`;
  const roller = typeof rng === "function" ? new Roller(rng) : new Roller();
  const rolling = roller.roll(expression);
  const rolled = flattenNumericRolledValues(rolling.rolled, rolling.result);
  const result = Number(rolling.result);
  const faces = Array.from({ length: validSides }, (_, i) => String(i + 1));
  const landedFaceIndex = Math.max(0, Math.min(validSides - 1, result - 1));
  return {
    sides: validSides,
    expression,
    result,
    rolled,
    faces,
    landedFaceIndex,
    dice: [{ sides: validSides, landedFaceIndex }],
  };
}

function rollExpression(expression, rng) {
  const validExpression = parseRollExpression(expression);
  if (validExpression == null) {
    throw new Error(`Invalid roll expression: ${expression}`);
  }
  const singleMatch = /^(?:1)?d(\d+)$/.exec(validExpression);
  const singleStandardSides = singleMatch
    ? parseStandardDieSides(singleMatch[1])
    : null;
  if (singleStandardSides != null) {
    return {
      ...rollStandardDie(singleStandardSides, rng),
      expression: validExpression,
    };
  }
  const roller = typeof rng === "function" ? new Roller(rng) : new Roller();
  const rolling = roller.roll(validExpression);
  const result = Number(rolling.result);
  if (!Number.isFinite(result)) {
    throw new Error(`Invalid roll result for expression: ${validExpression}`);
  }
  const rolled = flattenNumericRolledValues(rolling.rolled, result);
  const dice = buildVisualDiceForExpression(validExpression, rolling.rolled);
  return {
    sides: null,
    expression: validExpression,
    result,
    rolled,
    dice,
  };
}

function executeVisualRoll({ sides, expression, rng } = {}) {
  const hasExpression = expression !== undefined && expression !== null;
  if (hasExpression) {
    const validExpression = parseRollExpression(expression);
    if (validExpression == null) {
      return { ok: false, error: "invalid_roll_expression" };
    }
    try {
      return {
        ok: true,
        roll: rollExpression(validExpression, rng),
        detail: `expr:${validExpression}`,
      };
    } catch {
      return { ok: false, error: "invalid_roll_expression" };
    }
  }
  const validSides = parseStandardDieSides(sides);
  if (validSides == null) {
    return { ok: false, error: "invalid_die" };
  }
  return {
    ok: true,
    roll: rollStandardDie(validSides, rng),
    detail: `d${validSides}`,
  };
}

function buildRollEmbed({
  expression,
  result,
  rolled,
  sides,
  rollerName,
} = {}) {
  const expr = String(expression || (sides ? `1d${sides}` : "1d6"));
  const rolledList = Array.isArray(rolled) ? rolled : [result];
  let description = `Total rolled: **${result}**`;
  if (sides === 6 || /^\d*d6$/i.test(expr)) {
    const emojis = rolledList
      .map((val) => D6_SIDE_EMOJIS[Number(val) - 1] || "")
      .join("");
    if (emojis) {
      description += `\n\n${emojis}`;
    }
  }
  const embed = {
    title: expr,
    description,
    color: ROLL_EMBED_COLOR,
    footer: {
      text: `Individual rolled dice: ${rolledList}`,
    },
  };
  const name = typeof rollerName === "string" ? rollerName.trim() : "";
  if (name) {
    embed.author = { name };
  }
  return embed;
}

function isActiveGame(gameData) {
  return Boolean(
    gameData &&
      typeof gameData === "object" &&
      Object.keys(gameData).length > 0 &&
      !gameData.isdeleted
  );
}

function flattenRolledValues(rolled) {
  if (!Array.isArray(rolled)) {
    return rolled == null ? [] : [rolled];
  }
  return rolled.flat(Infinity).filter((value) => value != null);
}

function normalizeRollActor(actor, displayName) {
  const id = String(actor?.id || "").trim();
  const username = String(actor?.username || displayName || "Player").trim();
  const resolvedDisplayName =
    (typeof displayName === "string" && displayName.trim()) ||
    (typeof actor?.displayName === "string" && actor.displayName.trim()) ||
    username;
  return {
    actor: { id, username },
    displayName: resolvedDisplayName,
  };
}

function truncateWithEllipsis(text, maxLength) {
  const str = String(text ?? "");
  if (maxLength <= 0) return "";
  if (str.length <= maxLength) return str;
  if (maxLength <= 3) return ".".repeat(maxLength);
  return `${str.slice(0, maxLength - 3)}...`;
}

function formatBoundedRollSummary({ prefix, items, suffix = "", maxLength = MAX_ROLL_SUMMARY_LENGTH }) {
  const full = `${prefix}${items.join(", ")}${suffix}`;
  if (full.length <= maxLength) {
    return full;
  }

  const budgetForItems = maxLength - prefix.length - suffix.length;
  if (budgetForItems <= 3) {
    const truncatedPrefix = truncateWithEllipsis(
      prefix.trimEnd(),
      Math.max(1, maxLength - suffix.length)
    );
    return `${truncatedPrefix}${suffix}`;
  }

  const kept = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = String(items[i]);
    const remainingAfter = items.length - (i + 1);
    const tail = remainingAfter > 0 ? `, ... (+${remainingAfter} more)` : "";
    const candidate = kept.length > 0 ? `${kept.join(", ")}, ${item}${tail}` : `${item}${tail}`;
    if (candidate.length <= budgetForItems) {
      kept.push(item);
    } else {
      break;
    }
  }

  if (kept.length > 0) {
    const remaining = items.length - kept.length;
    const tail = remaining > 0 ? `, ... (+${remaining} more)` : "";
    return `${prefix}${kept.join(", ")}${tail}${suffix}`;
  }

  if (items.length > 1) {
    const moreText = `... (+${items.length} rolls)`;
    if (moreText.length <= budgetForItems) {
      return `${prefix}${moreText}${suffix}`;
    }
  }

  return `${prefix}${truncateWithEllipsis(items.join(", "), budgetForItems)}${suffix}`;
}

function formatStandardRollSummary({ displayName, expression, rolled, result } = {}) {
  const name = String(displayName || "Player").trim() || "Player";
  const expr = String(expression || "").trim();
  const flatRolled = flattenRolledValues(rolled);
  const prefix = `${name} rolled ${expr}: `;
  if (flatRolled.length === 0) {
    return truncateWithEllipsis(`${prefix}${result}`, MAX_ROLL_SUMMARY_LENGTH);
  }
  const showTotal =
    result != null &&
    (flatRolled.length > 1 || Number(flatRolled[0]) !== Number(result));
  const suffix = showTotal ? ` (${result})` : "";
  return formatBoundedRollSummary({
    prefix,
    items: flatRolled.map((value) => String(value)),
    suffix,
  });
}

function formatCustomRollSummary({
  displayName,
  count,
  dieName,
  results,
  total = null,
} = {}) {
  const name = String(displayName || "Player").trim() || "Player";
  const values = Array.isArray(results) ? results.map((value) => String(value)) : [];
  const qty = Number.isInteger(count) && count > 0 ? count : values.length || 1;
  const label = String(dieName || "").trim();
  const prefix = `${name} rolled ${qty} ${label}: `;
  const hasNumericTotal =
    total != null &&
    total !== "" &&
    Number.isFinite(Number(total)) &&
    values.length > 1;
  const suffix = hasNumericTotal ? ` (${Number(total)})` : "";
  return formatBoundedRollSummary({
    prefix,
    items: values,
    suffix,
  });
}

function recordStandardRoll(
  gameData,
  { actor, displayName, expression, rolled, result } = {}
) {
  if (!isActiveGame(gameData)) return null;
  const normalized = normalizeRollActor(actor, displayName);
  if (!normalized.actor.id) return null;
  const expr = String(expression || "").trim();
  const flatRolled = flattenRolledValues(rolled);
  const summary = formatStandardRollSummary({
    displayName: normalized.displayName,
    expression: expr,
    rolled: flatRolled,
    result,
  });
  GameHelper.recordMove(
    gameData,
    normalized.actor,
    GameDB.ACTION_CATEGORIES.GAME,
    ROLL_ACTION_TYPE,
    summary,
    {
      rollType: "standard",
      expression: expr,
      rolled: flatRolled,
      result,
    },
    normalized.displayName
  );
  return summary;
}

function recordCustomRoll(
  gameData,
  { actor, displayName, count, dieName, source, results, total = null } = {}
) {
  if (!isActiveGame(gameData)) return null;
  const normalized = normalizeRollActor(actor, displayName);
  if (!normalized.actor.id) return null;
  const values = Array.isArray(results) ? [...results] : [];
  const qty = Number.isInteger(count) && count > 0 ? count : values.length || 1;
  const label = String(dieName || "").trim();
  const summary = formatCustomRollSummary({
    displayName: normalized.displayName,
    count: qty,
    dieName: label,
    results: values,
    total,
  });
  const details = {
    rollType: "custom",
    dieName: label,
    count: qty,
    results: values,
  };
  if (source) {
    details.source = source;
  }
  if (total != null && total !== "" && Number.isFinite(Number(total))) {
    details.total = Number(total);
  }
  GameHelper.recordMove(
    gameData,
    normalized.actor,
    GameDB.ACTION_CATEGORIES.GAME,
    ROLL_ACTION_TYPE,
    summary,
    details,
    normalized.displayName
  );
  return summary;
}

async function persistRollToActiveGameHistory(client, interaction, recordFn) {
  if (
    !interaction?.guildId ||
    !interaction?.channelId ||
    typeof client?.getGameDataV2 !== "function" ||
    typeof client?.setGameDataV2 !== "function"
  ) {
    return null;
  }
  return withGameDocumentLock(
    interaction.guildId,
    interaction.channelId,
    async () => {
      const gameData = await GameHelper.getGameData(client, interaction);
      if (!isActiveGame(gameData)) return null;
      const actorDisplayName =
        interaction.member?.displayName || interaction.user.username;
      const summary = recordFn(gameData, actorDisplayName);
      if (!summary) return null;
      await client.setGameDataV2(
        interaction.guildId,
        "game",
        interaction.channelId,
        gameData
      );
      return summary;
    }
  );
}

module.exports = {
  D6_SIDE_EMOJIS,
  MAX_CUSTOM_DIE_NAME_LENGTH,
  MAX_ROLL_DICE_COUNT,
  MAX_ROLL_DIE_SIDES,
  MAX_ROLL_EXPRESSION_LENGTH,
  MAX_ROLL_SUMMARY_LENGTH,
  ROLL_ACTION_TYPE,
  ROLL_EMBED_COLOR,
  STANDARD_DIE_SIDES,
  buildCustomRollEmbed,
  buildRollEmbed,
  collectCustomDiceOptions,
  executeVisualRoll,
  findCustomDie,
  formatCustomRollSummary,
  formatStandardRollSummary,
  isActiveGame,
  normalizeCustomDieEntry,
  parseCustomDieName,
  parseRollExpression,
  parseStandardDieSides,
  persistRollToActiveGameHistory,
  recordCustomRoll,
  recordStandardRoll,
  rollCustomDie,
  rollExpression,
  rollStandardDie,
};
