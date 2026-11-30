"use strict";

const Roller = require("roll");
const { STANDARD_DIE_SIDES: SHARED_STANDARD_DIE_SIDES } = require("../visualActionShared.json");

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
const MAX_ROLL_DICE_COUNT = 100;
const MAX_ROLL_DIE_SIDES = 10000;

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

function flattenRolledValues(rolled, fallbackResult) {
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

function rollStandardDie(sides, rng) {
  const validSides = parseStandardDieSides(sides);
  if (validSides == null) {
    throw new Error(`Unsupported die sides: ${sides}`);
  }
  const expression = `1d${validSides}`;
  const roller = typeof rng === "function" ? new Roller(rng) : new Roller();
  const rolling = roller.roll(expression);
  const rolled = flattenRolledValues(rolling.rolled, rolling.result);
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
  const rolled = flattenRolledValues(rolling.rolled, result);
  return {
    sides: null,
    expression: validExpression,
    result,
    rolled,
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

module.exports = {
  D6_SIDE_EMOJIS,
  MAX_ROLL_DICE_COUNT,
  MAX_ROLL_DIE_SIDES,
  MAX_ROLL_EXPRESSION_LENGTH,
  ROLL_EMBED_COLOR,
  STANDARD_DIE_SIDES,
  buildRollEmbed,
  executeVisualRoll,
  parseRollExpression,
  parseStandardDieSides,
  rollExpression,
  rollStandardDie,
};
