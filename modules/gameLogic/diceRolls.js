"use strict";

const Roller = require("roll");
const GameDB = require("../../db/anygame");
const GameHelper = require("../GlobalGameHelper");
const { STANDARD_DIE_SIDES: SHARED_STANDARD_DIE_SIDES } = require("../visualActionShared.json");

const ROLL_ACTION_TYPE = "roll";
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

function parseStandardDieSides(value) {
  const num =
    typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(num) || !STANDARD_DIE_SIDES_SET.has(num)) return null;
  return num;
}

function rollStandardDie(sides, rng) {
  const validSides = parseStandardDieSides(sides);
  if (validSides == null) {
    throw new Error(`Unsupported die sides: ${sides}`);
  }
  const expression = `1d${validSides}`;
  const roller = typeof rng === "function" ? new Roller(rng) : new Roller();
  const rolling = roller.roll(expression);
  const rolled = Array.isArray(rolling.rolled)
    ? rolling.rolled.map((n) => Number(n))
    : [Number(rolling.result)];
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
  if (sides === 6 || expr.slice(-2) === "d6") {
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

function formatStandardRollSummary({ displayName, expression, rolled, result } = {}) {
  const name = String(displayName || "Player").trim() || "Player";
  const expr = String(expression || "").trim();
  const flatRolled = flattenRolledValues(rolled);
  if (flatRolled.length === 0) {
    return `${name} rolled ${expr}: ${result}`;
  }
  const rolledText = flatRolled.join(", ");
  const showTotal =
    result != null &&
    (flatRolled.length > 1 || Number(flatRolled[0]) !== Number(result));
  return showTotal
    ? `${name} rolled ${expr}: ${rolledText} (${result})`
    : `${name} rolled ${expr}: ${rolledText}`;
}

function formatCustomRollSummary({
  displayName,
  count,
  dieName,
  results,
  total = null,
} = {}) {
  const name = String(displayName || "Player").trim() || "Player";
  const values = Array.isArray(results) ? results : [];
  const qty = Number.isInteger(count) && count > 0 ? count : values.length || 1;
  const label = String(dieName || "").trim();
  const resultsText = values.join(", ");
  const hasNumericTotal =
    total != null &&
    total !== "" &&
    Number.isFinite(Number(total)) &&
    values.length > 1;
  return hasNumericTotal
    ? `${name} rolled ${qty} ${label}: ${resultsText} (${Number(total)})`
    : `${name} rolled ${qty} ${label}: ${resultsText}`;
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

module.exports = {
  D6_SIDE_EMOJIS,
  ROLL_ACTION_TYPE,
  ROLL_EMBED_COLOR,
  STANDARD_DIE_SIDES,
  buildRollEmbed,
  formatCustomRollSummary,
  formatStandardRollSummary,
  isActiveGame,
  parseStandardDieSides,
  recordCustomRoll,
  recordStandardRoll,
  rollStandardDie,
};
