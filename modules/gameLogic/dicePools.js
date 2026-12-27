"use strict";

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} = require("discord.js");
const { nanoid } = require("nanoid");
const GameDB = require("../../db/anygame");
const DiscordV2 = require("../DiscordV2");
const GameHelper = require("../GlobalGameHelper");
const DiceRolls = require("./diceRolls");

const MAX_POOLS_PER_GAME = 10;
const MAX_POOL_DICE = 20;
const MAX_POOL_NAME_LENGTH = 64;
const MAX_STANDARD_SIDES = 1000;
const MIN_STANDARD_SIDES = 2;
const MAX_POOL_HEADER_LENGTH = 256;
const MAX_ZONE_TEXT_LENGTH = 1024;
const MAX_POOL_FOOTER_LENGTH = 256;
const MAX_AUTOCOMPLETE_CHOICE_NAME_LENGTH = 100;
const MAX_AUTOCOMPLETE_CHOICES = 25;
const DICEPOOL_EMBED_COLOR = 0x3f0542;
const DICEPOOL_BUTTON_PREFIX = "dicepool:";

const VALID_ZONES = Object.freeze(["active", "kept", "platter"]);
const VALID_ZONES_SET = new Set(VALID_ZONES);

const COLOR_META = Object.freeze({
  white: { label: "White", emoji: "⬜" },
  yellow: { label: "Yellow", emoji: "🟨" },
  blue: { label: "Blue", emoji: "🟦" },
  green: { label: "Green", emoji: "🟩" },
  orange: { label: "Orange", emoji: "🟧" },
  purple: { label: "Purple", emoji: "🟪" },
  red: { label: "Red", emoji: "🟥" },
  black: { label: "Black", emoji: "⬛" },
  brown: { label: "Brown", emoji: "🟫" },
  pink: { label: "Pink", emoji: "🩷" },
  teal: { label: "Teal", emoji: "🩵" },
  gold: { label: "Gold", emoji: "🟡" },
  gray: { label: "Gray", emoji: "🩶" },
  grey: { label: "Gray", emoji: "🩶" },
});

const ENCORE_NUMBER_SIDES = Object.freeze(["1", "2", "3", "4", "5", "?"]);
const ENCORE_COLOR_SIDES = Object.freeze(["🟩", "🟨", "🟦", "🟧", "🩷", "?"]);
const RAILROAD_ROUTE_SIDES = Object.freeze([
  "🛣️ Straight",
  "🛣️ Curve",
  "🛣️ T-Jct",
  "🛤️ Straight",
  "🛤️ Curve",
  "🛤️ T-Jct",
]);
const RAILROAD_JUNCTION_SIDES = Object.freeze([
  "🔀 Overpass",
  "🔀 Overpass",
  "🚉 Straight",
  "🚉 Straight",
  "🚉 Curve",
  "🚉 Curve",
]);
const KOT_SIDES = Object.freeze([
  "1",
  "2",
  "3",
  "⚡ Energy",
  "💥 Claw",
  "❤️ Heart",
]);
const BANG_SIDES = Object.freeze([
  "🏹 Arrow",
  "🧨 Dynamite",
  "🎯 1",
  "🎯 2",
  "🍺 Beer",
  "🔫 Gatling",
]);
const ROOT_COMBAT_SIDES = Object.freeze(["0", "1", "2", "3"]);
const FATE_SIDES = Object.freeze(["+", "+", "⬜", "⬜", "-", "-"]);

const POOL_PRESETS = Object.freeze({
  yahtzee: Object.freeze({
    key: "yahtzee",
    name: "Yahtzee",
    category: "Classic Keep / Reroll",
    description: "5× d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  clever: Object.freeze({
    key: "clever",
    name: "That's Pretty Clever",
    category: "Roll-and-Write",
    description: "6× colored d6 (Active, Kept, Platter)",
    zones: Object.freeze(["active", "kept", "platter"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "white", label: "White" },
      { kind: "standard", sides: 6, color: "yellow", label: "Yellow" },
      { kind: "standard", sides: 6, color: "blue", label: "Blue" },
      { kind: "standard", sides: 6, color: "green", label: "Green" },
      { kind: "standard", sides: 6, color: "orange", label: "Orange" },
      { kind: "standard", sides: 6, color: "purple", label: "Purple" },
    ]),
  }),
  clever2: Object.freeze({
    key: "clever2",
    name: "Twice As Clever",
    category: "Roll-and-Write",
    description: "6× colored d6: White, Yellow, Blue, Green, Gray, Pink (Active, Kept, Platter)",
    zones: Object.freeze(["active", "kept", "platter"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "white", label: "White" },
      { kind: "standard", sides: 6, color: "yellow", label: "Yellow" },
      { kind: "standard", sides: 6, color: "blue", label: "Blue" },
      { kind: "standard", sides: 6, color: "green", label: "Green" },
      { kind: "standard", sides: 6, color: "gray", label: "Gray" },
      { kind: "standard", sides: 6, color: "pink", label: "Pink" },
    ]),
  }),
  clever3: Object.freeze({
    key: "clever3",
    name: "Clever Cubed",
    category: "Roll-and-Write",
    description: "6× colored d6: White, Yellow, Teal, Brown, Pink, Blue (Active, Kept, Platter)",
    zones: Object.freeze(["active", "kept", "platter"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "white", label: "White" },
      { kind: "standard", sides: 6, color: "yellow", label: "Yellow" },
      { kind: "standard", sides: 6, color: "teal", label: "Teal" },
      { kind: "standard", sides: 6, color: "brown", label: "Brown" },
      { kind: "standard", sides: 6, color: "pink", label: "Pink" },
      { kind: "standard", sides: 6, color: "blue", label: "Blue" },
    ]),
  }),
  qwixx: Object.freeze({
    key: "qwixx",
    name: "Qwixx",
    category: "Roll-and-Write",
    description: "2× White + Red, Yellow, Green, Blue d6 (Active, Platter)",
    zones: Object.freeze(["active", "platter"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "white", label: "White 1" },
      { kind: "standard", sides: 6, color: "white", label: "White 2" },
      { kind: "standard", sides: 6, color: "red", label: "Red" },
      { kind: "standard", sides: 6, color: "yellow", label: "Yellow" },
      { kind: "standard", sides: 6, color: "green", label: "Green" },
      { kind: "standard", sides: 6, color: "blue", label: "Blue" },
    ]),
  }),
  qwinto: Object.freeze({
    key: "qwinto",
    name: "Qwinto",
    category: "Roll-and-Write",
    description: "3× colored d6: Orange, Yellow, Purple (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "orange", label: "Orange" },
      { kind: "standard", sides: 6, color: "yellow", label: "Yellow" },
      { kind: "standard", sides: 6, color: "purple", label: "Purple" },
    ]),
  }),
  encore: Object.freeze({
    key: "encore",
    name: "Encore! / Noch Mal",
    category: "Roll-and-Write",
    description: "3× number (1-5,?) + 3× color dice (Active, Kept, Platter)",
    zones: Object.freeze(["active", "kept", "platter"]),
    dice: Object.freeze([
      { kind: "custom", sides: 6, color: "white", label: "Number 1", customSides: ENCORE_NUMBER_SIDES },
      { kind: "custom", sides: 6, color: "white", label: "Number 2", customSides: ENCORE_NUMBER_SIDES },
      { kind: "custom", sides: 6, color: "white", label: "Number 3", customSides: ENCORE_NUMBER_SIDES },
      { kind: "custom", sides: 6, color: "black", label: "Color 1", customSides: ENCORE_COLOR_SIDES },
      { kind: "custom", sides: 6, color: "black", label: "Color 2", customSides: ENCORE_COLOR_SIDES },
      { kind: "custom", sides: 6, color: "black", label: "Color 3", customSides: ENCORE_COLOR_SIDES },
    ]),
  }),
  railroadink: Object.freeze({
    key: "railroadink",
    name: "Railroad Ink",
    category: "Roll-and-Write",
    description: "3× Route + 1× Junction custom dice (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "custom", sides: 6, label: "Route 1", customSides: RAILROAD_ROUTE_SIDES },
      { kind: "custom", sides: 6, label: "Route 2", customSides: RAILROAD_ROUTE_SIDES },
      { kind: "custom", sides: 6, label: "Route 3", customSides: RAILROAD_ROUTE_SIDES },
      { kind: "custom", sides: 6, label: "Junction", customSides: RAILROAD_JUNCTION_SIDES },
    ]),
  }),
  farkle: Object.freeze({
    key: "farkle",
    name: "Farkle",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "6× d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  kot: Object.freeze({
    key: "kot",
    name: "King of Tokyo",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "6× custom d6: 1, 2, 3, Energy, Claw, Heart (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
      { kind: "custom", sides: 6, customSides: KOT_SIDES },
    ]),
  }),
  bang: Object.freeze({
    key: "bang",
    name: "Bang! The Dice Game",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "5× custom d6: Arrow, Dynamite, 1, 2, Beer, Gatling (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "custom", sides: 6, customSides: BANG_SIDES },
      { kind: "custom", sides: 6, customSides: BANG_SIDES },
      { kind: "custom", sides: 6, customSides: BANG_SIDES },
      { kind: "custom", sides: 6, customSides: BANG_SIDES },
      { kind: "custom", sides: 6, customSides: BANG_SIDES },
    ]),
  }),
  cantstop: Object.freeze({
    key: "cantstop",
    name: "Can't Stop",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "4× d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  lasvegas: Object.freeze({
    key: "lasvegas",
    name: "Las Vegas",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "8× d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  liarsdice: Object.freeze({
    key: "liarsdice",
    name: "Liar's Dice / Perudo",
    category: "Classic Keep / Reroll & Press-Your-Luck",
    description: "5× d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  burgundy: Object.freeze({
    key: "burgundy",
    name: "Castles of Burgundy",
    category: "Euro Dice Drafting & Tabletop Utility",
    description: "2× White d6 + 1× Gray Goods d6 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6, color: "white", label: "White 1" },
      { kind: "standard", sides: 6, color: "white", label: "White 2" },
      { kind: "standard", sides: 6, color: "gray", label: "Goods" },
    ]),
  }),
  gah: Object.freeze({
    key: "gah",
    name: "Grand Austria Hotel",
    category: "Euro Dice Drafting & Tabletop Utility",
    description: "10× d6 (Active, Platter)",
    zones: Object.freeze(["active", "platter"]),
    dice: Object.freeze([
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
      { kind: "standard", sides: 6 },
    ]),
  }),
  root: Object.freeze({
    key: "root",
    name: "Root Combat",
    category: "Euro Dice Drafting & Tabletop Utility",
    description: "2× custom d4: 0, 1, 2, 3 (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "custom", sides: 4, customSides: ROOT_COMBAT_SIDES },
      { kind: "custom", sides: 4, customSides: ROOT_COMBAT_SIDES },
    ]),
  }),
  fate: Object.freeze({
    key: "fate",
    name: "Fate / Fudge",
    category: "Euro Dice Drafting & Tabletop Utility",
    description: "4× custom d6: +, +, ⬜, ⬜, -, - (Active, Kept)",
    zones: Object.freeze(["active", "kept"]),
    dice: Object.freeze([
      { kind: "custom", sides: 6, customSides: FATE_SIDES },
      { kind: "custom", sides: 6, customSides: FATE_SIDES },
      { kind: "custom", sides: 6, customSides: FATE_SIDES },
      { kind: "custom", sides: 6, customSides: FATE_SIDES },
    ]),
  }),
});

function findPreset(query) {
  if (typeof query !== "string") return null;
  const normalized = query.trim().toLowerCase();
  if (!normalized) return null;
  if (Object.hasOwn(POOL_PRESETS, normalized)) {
    return POOL_PRESETS[normalized];
  }
  return (
    Object.values(POOL_PRESETS).find(
      (preset) => preset.name.toLowerCase() === normalized
    ) || null
  );
}

function getPresetAutocompleteChoices(query = "", limit = MAX_AUTOCOMPLETE_CHOICES) {
  const normalized = String(query ?? "").trim().toLowerCase();
  const parsedLimit = Number(limit);
  const maxItems = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(0, Math.floor(parsedLimit)), MAX_AUTOCOMPLETE_CHOICES)
    : MAX_AUTOCOMPLETE_CHOICES;
  const matches = Object.values(POOL_PRESETS).filter((preset) => {
    if (!normalized) return true;
    const haystack = [
      preset.name,
      preset.key,
      preset.description,
      preset.category || "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(normalized);
  });

  return matches.slice(0, maxItems).map((preset) => ({
    name: truncateText(
      `${preset.name} — ${preset.description}`,
      MAX_AUTOCOMPLETE_CHOICE_NAME_LENGTH
    ),
    value: preset.key,
  }));
}

function isActiveGame(gameData) {
  return DiceRolls.isActiveGame(gameData);
}

function getDicePools(gameData) {
  return Array.isArray(gameData?.dicePools) ? gameData.dicePools : [];
}

function ensureDicePools(gameData) {
  if (!Array.isArray(gameData.dicePools)) {
    gameData.dicePools = [];
  }
  return gameData.dicePools;
}

function normalizeColor(raw) {
  if (typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (key === "grey") return "gray";
  return COLOR_META[key] ? key : null;
}

function colorEmoji(color) {
  const key = normalizeColor(color);
  return key && COLOR_META[key] ? COLOR_META[key].emoji : "";
}

function capitalizeLabel(str) {
  const s = String(str || "").trim();
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function normalizeActor(actor, displayName) {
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

function recordPoolMove(gameData, { actor, displayName, type, summary, details }) {
  if (!isActiveGame(gameData)) return;
  const normalized = normalizeActor(actor, displayName);
  if (!normalized.actor.id) return;
  GameHelper.recordMove(
    gameData,
    normalized.actor,
    GameDB.ACTION_CATEGORIES.GAME,
    type,
    summary,
    details,
    normalized.displayName
  );
}

function findPool(gameData, poolNameOrId) {
  const pools = getDicePools(gameData);
  if (pools.length === 0) {
    return {
      ok: false,
      error: "no_pools",
      message: "There are no dice pools in this game. Create one with `/dicepool create`.",
    };
  }
  const query = typeof poolNameOrId === "string" ? poolNameOrId.trim() : "";
  if (!query) {
    if (pools.length === 1) {
      return { ok: true, pool: pools[0], index: 0 };
    }
    return {
      ok: false,
      error: "specify_pool",
      message: `Multiple dice pools exist (${pools.map((p) => p.name).join(", ")}). Please specify a pool.`,
    };
  }
  const exactIdIdx = pools.findIndex((p) => p && String(p.id) === query);
  if (exactIdIdx !== -1) {
    return { ok: true, pool: pools[exactIdIdx], index: exactIdIdx };
  }
  const lower = query.toLowerCase();
  const nameIdx = pools.findIndex(
    (p) => p && typeof p.name === "string" && p.name.trim().toLowerCase() === lower
  );
  if (nameIdx !== -1) {
    return { ok: true, pool: pools[nameIdx], index: nameIdx };
  }
  return {
    ok: false,
    error: "pool_not_found",
    message: `Dice pool "${query}" was not found.`,
  };
}

function parseSingleDieTerm(rawTerm, { gameData, guildData } = {}) {
  const trimmed = String(rawTerm || "").trim();
  if (!trimmed) {
    return { ok: false, error: "invalid_spec", message: "Empty dice term in spec." };
  }

  // Optional leading count like "2 white:d6", "4x RailroadDie", "3 x d6"
  let count = 1;
  let rest = trimmed;

  const leadingCountMatch = /^(\d+)\s*(?:x\s*|\s+)(.+)$/i.exec(rest);
  if (leadingCountMatch) {
    const parsedCount = Number(leadingCountMatch[1]);
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > MAX_POOL_DICE) {
      return {
        ok: false,
        error: "invalid_spec",
        message: `Invalid dice count in "${trimmed}" (must be 1–${MAX_POOL_DICE}).`,
      };
    }
    count = parsedCount;
    rest = leadingCountMatch[2].trim();
  }

  // Optional color/label prefix before ":" e.g. "white:d6", "red:2d6", "Bonus:d8"
  let rawPrefix = null;
  const colonIdx = rest.indexOf(":");
  if (colonIdx !== -1) {
    rawPrefix = rest.slice(0, colonIdx).trim();
    rest = rest.slice(colonIdx + 1).trim();
    if (!rest) {
      return {
        ok: false,
        error: "invalid_spec",
        message: `Missing die type after "${rawPrefix}:" in "${trimmed}".`,
      };
    }
  }

  // Check if rest has an inline count like "5d6", "2x RailroadDie", "2 RailroadDie"
  const inlineStandardMatch = /^(\d*)d(\d+|%)$/i.exec(rest);
  let color = null;
  let baseLabel = null;
  if (rawPrefix) {
    color = normalizeColor(rawPrefix);
    baseLabel = color ? COLOR_META[color].label : capitalizeLabel(rawPrefix);
  }

  if (inlineStandardMatch) {
    const inlineCount = inlineStandardMatch[1] === "" ? 1 : Number(inlineStandardMatch[1]);
    const sides =
      inlineStandardMatch[2] === "%" ? 100 : Number(inlineStandardMatch[2]);
    if (
      !Number.isInteger(inlineCount) ||
      inlineCount < 1 ||
      inlineCount > MAX_POOL_DICE
    ) {
      return {
        ok: false,
        error: "invalid_spec",
        message: `Invalid dice count in "${trimmed}" (must be 1–${MAX_POOL_DICE}).`,
      };
    }
    if (
      !Number.isInteger(sides) ||
      sides < MIN_STANDARD_SIDES ||
      sides > MAX_STANDARD_SIDES
    ) {
      return {
        ok: false,
        error: "invalid_spec",
        message: `Invalid die sides in "${trimmed}" (must be ${MIN_STANDARD_SIDES}–${MAX_STANDARD_SIDES}).`,
      };
    }
    const totalCount = count * inlineCount;
    if (totalCount > MAX_POOL_DICE) {
      return {
        ok: false,
        error: "too_many_dice",
        message: `A dice pool can hold at most ${MAX_POOL_DICE} dice.`,
      };
    }
    const dice = [];
    for (let i = 0; i < totalCount; i += 1) {
      dice.push({
        kind: "standard",
        sides,
        color,
        label: baseLabel ? (totalCount > 1 ? `${baseLabel} ${i + 1}` : baseLabel) : null,
        customDieName: null,
        customSides: null,
      });
    }
    return { ok: true, dice };
  }

  // Inline count before custom die name after colon, e.g. "red:2x RailroadDie"
  const inlineCustomCountMatch = /^(\d+)\s*(?:x\s*|\s+)(.+)$/i.exec(rest);
  if (inlineCustomCountMatch && count === 1) {
    const parsedCount = Number(inlineCustomCountMatch[1]);
    if (Number.isInteger(parsedCount) && parsedCount >= 1 && parsedCount <= MAX_POOL_DICE) {
      count = parsedCount;
      rest = inlineCustomCountMatch[2].trim();
    }
  }

  // Look up custom die by name
  const customDie = DiceRolls.findCustomDie(rest, gameData, guildData);
  if (!customDie) {
    return {
      ok: false,
      error: "unknown_custom_die",
      message: `Unknown die "${rest}" in spec. Use standard dice (e.g. 5d6, red:d6) or an existing custom die name.`,
    };
  }

  if (count > MAX_POOL_DICE) {
    return {
      ok: false,
      error: "too_many_dice",
      message: `A dice pool can hold at most ${MAX_POOL_DICE} dice.`,
    };
  }

  const dice = [];
  for (let i = 0; i < count; i += 1) {
    const labelBase = baseLabel || customDie.name;
    dice.push({
      kind: "custom",
      sides: customDie.sides.length,
      color,
      label: count > 1 ? `${labelBase} ${i + 1}` : labelBase,
      customDieName: customDie.name,
      customSides: [...customDie.sides],
    });
  }
  return { ok: true, dice };
}

function parsePoolSpec(spec, { gameData, guildData } = {}) {
  if (typeof spec !== "string" || !spec.trim()) {
    return {
      ok: false,
      error: "invalid_spec",
      message: "Provide a dice spec like `5d6`, `2 white:d6, red:d6`, or `4x RailroadDie`.",
    };
  }
  const segments = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    return {
      ok: false,
      error: "invalid_spec",
      message: "Provide at least one die in the spec.",
    };
  }

  const dice = [];
  for (const segment of segments) {
    const parsed = parseSingleDieTerm(segment, { gameData, guildData });
    if (!parsed.ok) return parsed;
    dice.push(...parsed.dice);
    if (dice.length > MAX_POOL_DICE) {
      return {
        ok: false,
        error: "too_many_dice",
        message: `A dice pool can hold at most ${MAX_POOL_DICE} dice.`,
      };
    }
  }

  return { ok: true, dice };
}

function buildDiceList(specs) {
  return specs.map((spec, index) => ({
    id: String(index + 1),
    label: spec.label ?? null,
    color: normalizeColor(spec.color),
    kind: spec.kind === "custom" ? "custom" : "standard",
    sides: Number(spec.sides) || 6,
    customDieName: spec.customDieName ?? null,
    customSides: Array.isArray(spec.customSides) ? [...spec.customSides] : null,
    value: null,
    zone: "active",
  }));
}

function createPool(
  gameData,
  { preset, spec, name, platter, guildData, actor, displayName } = {}
) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }

  const pools = ensureDicePools(gameData);
  if (pools.length >= MAX_POOLS_PER_GAME) {
    return {
      ok: false,
      error: "too_many_pools",
      message: `A game can have at most ${MAX_POOLS_PER_GAME} dice pools. Delete one first.`,
    };
  }

  const presetKey = typeof preset === "string" ? preset.trim().toLowerCase() : "";
  const specText = typeof spec === "string" ? spec.trim() : "";

  if (!presetKey && !specText) {
    return {
      ok: false,
      error: "missing_preset_or_spec",
      message: "Choose a `preset` or provide a custom `spec` (e.g. `5d6`).",
    };
  }
  if (presetKey && specText) {
    return {
      ok: false,
      error: "choose_preset_or_spec",
      message: "Provide either a `preset` or a custom `spec`, not both.",
    };
  }

  let diceSpecs;
  let zones;
  let defaultName;

  if (presetKey) {
    const def = findPreset(preset);
    if (!def) {
      return {
        ok: false,
        error: "unknown_preset",
        message: `Unknown preset "${preset}". Use autocomplete on \`preset\` to pick a built-in game preset.`,
      };
    }
    diceSpecs = def.dice;
    zones = [...def.zones];
    if (platter === true && !zones.includes("platter")) {
      zones.push("platter");
    }
    defaultName = def.name;
  } else {
    const parsed = parsePoolSpec(specText, { gameData, guildData });
    if (!parsed.ok) return parsed;
    diceSpecs = parsed.dice;
    zones = platter ? ["active", "kept", "platter"] : ["active", "kept"];
    defaultName = "Dice Pool";
  }

  let resolvedName = typeof name === "string" ? name.trim() : "";
  if (resolvedName) {
    if (resolvedName.length > MAX_POOL_NAME_LENGTH) {
      return {
        ok: false,
        error: "invalid_pool_name",
        message: `Pool name must be ${MAX_POOL_NAME_LENGTH} characters or fewer.`,
      };
    }
    if (
      pools.some(
        (p) =>
          p &&
          typeof p.name === "string" &&
          p.name.trim().toLowerCase() === resolvedName.toLowerCase()
      )
    ) {
      return {
        ok: false,
        error: "duplicate_pool_name",
        message: `A dice pool named "${resolvedName}" already exists in this game.`,
      };
    }
  } else {
    resolvedName = defaultName;
    if (
      pools.some(
        (p) =>
          p &&
          typeof p.name === "string" &&
          p.name.trim().toLowerCase() === resolvedName.toLowerCase()
      )
    ) {
      let suffix = 2;
      while (
        pools.some(
          (p) =>
            p &&
            typeof p.name === "string" &&
            p.name.trim().toLowerCase() === `${defaultName} ${suffix}`.toLowerCase()
        )
      ) {
        suffix += 1;
      }
      resolvedName = `${defaultName} ${suffix}`;
    }
  }

  const pool = {
    id: nanoid(12),
    name: resolvedName,
    rollCount: 0,
    zones,
    dice: buildDiceList(diceSpecs),
  };

  pools.push(pool);

  const normalized = normalizeActor(actor, displayName);
  const summary = `${normalized.displayName} created dice pool "${pool.name}" (${pool.dice.length} dice)`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.CREATE,
    summary,
    details: {
      dicePoolId: pool.id,
      dicePoolName: pool.name,
      diceCount: pool.dice.length,
      zones: [...pool.zones],
    },
  });

  return { ok: true, pool, summary };
}

function deletePool(gameData, { poolNameOrId, actor, displayName } = {}) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }
  const found = findPool(gameData, poolNameOrId);
  if (!found.ok) return found;

  const pools = ensureDicePools(gameData);
  const [removed] = pools.splice(found.index, 1);

  const normalized = normalizeActor(actor, displayName);
  const summary = `${normalized.displayName} deleted dice pool "${removed.name}"`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.DELETE,
    summary,
    details: {
      dicePoolId: removed.id,
      dicePoolName: removed.name,
    },
  });

  return { ok: true, pool: removed, summary };
}

function rollSingleValue(die, { gameData, guildData, rng } = {}) {
  const random = typeof rng === "function" ? rng : Math.random;
  const raw = Number(random());
  const clamped = Number.isFinite(raw)
    ? Math.min(Math.max(raw, 0), 1 - Number.EPSILON)
    : 0;

  if (die.kind === "custom") {
    const live = die.customDieName
      ? DiceRolls.findCustomDie(die.customDieName, gameData, guildData)
      : null;
    const sides =
      live && Array.isArray(live.sides) && live.sides.length > 0
        ? live.sides
        : Array.isArray(die.customSides) && die.customSides.length > 0
          ? die.customSides
          : null;
    if (!sides) {
      return {
        ok: false,
        error: "unknown_custom_die",
        message: `Custom die "${die.customDieName || die.label || die.id}" is no longer available.`,
      };
    }
    const idx = Math.floor(clamped * sides.length);
    return { ok: true, value: sides[idx], landedFaceIndex: idx, faces: [...sides] };
  }

  const sides = Number.isInteger(die.sides) && die.sides >= MIN_STANDARD_SIDES
    ? die.sides
    : 6;
  const idx = Math.floor(clamped * sides);
  return { ok: true, value: idx + 1, landedFaceIndex: idx };
}

function formatDieShort(die) {
  const emoji = colorEmoji(die.color);
  const valueStr = die.value == null ? "—" : String(die.value);
  const label = die.label ? `${die.label}` : `#${die.id}`;
  return emoji ? `${emoji} ${label}: **${valueStr}**` : `${label}: **${valueStr}**`;
}

function rollActive(
  gameData,
  { poolNameOrId, guildData, actor, displayName, rng } = {}
) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }
  const found = findPool(gameData, poolNameOrId);
  if (!found.ok) return found;

  const { pool } = found;
  const activeDice = (Array.isArray(pool.dice) ? pool.dice : []).filter(
    (d) => d && d.zone === "active"
  );
  if (activeDice.length === 0) {
    return {
      ok: false,
      error: "no_active_dice",
      message: "No active dice to roll. Unkeep dice or reset the pool first.",
    };
  }

  const pending = [];
  for (const die of activeDice) {
    const rolled = rollSingleValue(die, { gameData, guildData, rng });
    if (!rolled.ok) return rolled;
    pending.push({ die, rolled });
  }

  const rolledDice = [];
  for (const { die, rolled } of pending) {
    die.value = rolled.value;
    if (rolled.faces) {
      die.customSides = rolled.faces;
    }
    rolledDice.push({
      id: die.id,
      label: die.label,
      color: die.color,
      kind: die.kind,
      sides: die.sides,
      value: die.value,
      landedFaceIndex: rolled.landedFaceIndex,
    });
  }

  pool.rollCount = (Number(pool.rollCount) || 0) + 1;

  const normalized = normalizeActor(actor, displayName);
  const items = rolledDice.map((d) =>
    d.label ? `${d.label}=${d.value}` : String(d.value)
  );
  const summary = `${normalized.displayName} rolled ${pool.name} (#${pool.rollCount}): ${items.join(", ")}`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.ROLL,
    summary: summary.length > 140 ? `${summary.slice(0, 137)}...` : summary,
    details: {
      dicePoolId: pool.id,
      dicePoolName: pool.name,
      rollCount: pool.rollCount,
      rolled: rolledDice.map((d) => ({ id: d.id, label: d.label, value: d.value })),
    },
  });

  return { ok: true, pool, rolledDice, summary };
}

function parseSelectors(selectorsInput) {
  if (Array.isArray(selectorsInput)) {
    return selectorsInput.map((s) => String(s ?? "").trim()).filter(Boolean);
  }
  const str = String(selectorsInput ?? "").trim();
  if (!str) return [];
  if (str.includes(",")) {
    return str
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [str];
}

function resolveDiceSelectors(pool, selectorsInput) {
  const dice = Array.isArray(pool?.dice) ? pool.dice : [];
  let tokens = parseSelectors(selectorsInput);
  if (tokens.length === 0) {
    return {
      ok: false,
      error: "missing_dice",
      message: "Specify which dice to move (e.g. `1,3,5` or `yellow, blue`).",
    };
  }

  const matchToken = (token) => {
    const clean = token.replace(/^#/, "").trim();
    const lower = clean.toLowerCase();
    // 1. Exact id
    const byId = dice.filter((d) => String(d.id).toLowerCase() === lower);
    if (byId.length > 0) return byId;
    // 2. Exact label (case-insensitive)
    const byLabel = dice.filter(
      (d) => typeof d.label === "string" && d.label.trim().toLowerCase() === lower
    );
    if (byLabel.length > 0) return byLabel;
    // 3. Color tag (case-insensitive)
    const normColor = normalizeColor(lower);
    if (normColor) {
      const byColor = dice.filter((d) => normalizeColor(d.color) === normColor);
      if (byColor.length > 0) return byColor;
    }
    return [];
  };

  // If a single space-separated string was passed without commas and didn't match as a whole label,
  // allow whitespace-separated tokens like "1 3 5" or "yellow blue".
  if (tokens.length === 1 && /\s+/.test(tokens[0]) && matchToken(tokens[0]).length === 0) {
    tokens = tokens[0].split(/\s+/).filter(Boolean);
  }

  const matched = [];
  const seen = new Set();
  const unmatched = [];

  for (const token of tokens) {
    const hits = matchToken(token);
    if (hits.length === 0) {
      unmatched.push(token);
      continue;
    }
    for (const die of hits) {
      if (!seen.has(die.id)) {
        seen.add(die.id);
        matched.push(die);
      }
    }
  }

  if (unmatched.length > 0) {
    return {
      ok: false,
      error: "die_not_found",
      unmatched,
      message: `Could not find die matching: ${unmatched.join(", ")}.`,
    };
  }

  return { ok: true, dice: matched };
}

function moveDice(
  gameData,
  { poolNameOrId, selectors, targetZone, actor, displayName } = {}
) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }
  const zone = String(targetZone || "").trim().toLowerCase();
  if (!VALID_ZONES_SET.has(zone)) {
    return {
      ok: false,
      error: "invalid_zone",
      message: `Invalid zone "${targetZone}".`,
    };
  }
  const found = findPool(gameData, poolNameOrId);
  if (!found.ok) return found;

  const { pool } = found;
  const zones = Array.isArray(pool.zones) && pool.zones.length > 0
    ? pool.zones
    : ["active", "kept"];
  if (!zones.includes(zone)) {
    return {
      ok: false,
      error: "zone_not_enabled",
      message: `Pool "${pool.name}" does not use the "${zone}" zone.`,
    };
  }

  const resolved = resolveDiceSelectors(pool, selectors);
  if (!resolved.ok) return resolved;

  const movedDice = [];
  for (const die of resolved.dice) {
    const previousZone = die.zone;
    die.zone = zone;
    movedDice.push({
      id: die.id,
      label: die.label,
      previousZone,
      zone,
    });
  }

  const normalized = normalizeActor(actor, displayName);
  const labels = movedDice.map((d) => (d.label ? d.label : `#${d.id}`));
  const summary = `${normalized.displayName} moved ${labels.join(", ")} to ${zone} in ${pool.name}`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.MODIFY,
    summary: summary.length > 140 ? `${summary.slice(0, 137)}...` : summary,
    details: {
      dicePoolId: pool.id,
      dicePoolName: pool.name,
      targetZone: zone,
      diceIds: movedDice.map((d) => d.id),
    },
  });

  return { ok: true, pool, movedDice, summary };
}

function cycleDieZone(gameData, { poolNameOrId, dieId, actor, displayName } = {}) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }
  const found = findPool(gameData, poolNameOrId);
  if (!found.ok) return found;

  const { pool } = found;
  const id = String(dieId ?? "").trim();
  const die = (Array.isArray(pool.dice) ? pool.dice : []).find(
    (d) => d && String(d.id) === id
  );
  if (!die) {
    return {
      ok: false,
      error: "die_not_found",
      message: `Die #${id} was not found in "${pool.name}".`,
    };
  }

  const zones =
    Array.isArray(pool.zones) && pool.zones.length > 0
      ? pool.zones
      : ["active", "kept"];
  const currentIdx = zones.indexOf(die.zone);
  const nextZone = zones[(currentIdx + 1) % zones.length];
  const previousZone = die.zone;
  die.zone = nextZone;

  const normalized = normalizeActor(actor, displayName);
  const dieLabel = die.label ? die.label : `#${die.id}`;
  const summary = `${normalized.displayName} moved ${dieLabel} to ${nextZone} in ${pool.name}`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.MODIFY,
    summary: summary.length > 140 ? `${summary.slice(0, 137)}...` : summary,
    details: {
      dicePoolId: pool.id,
      dicePoolName: pool.name,
      dieId: die.id,
      previousZone,
      targetZone: nextZone,
    },
  });

  return { ok: true, pool, die, previousZone, nextZone, summary };
}

function resetPool(gameData, { poolNameOrId, actor, displayName } = {}) {
  if (!isActiveGame(gameData)) {
    return {
      ok: false,
      error: "no_game",
      message: "There is no active game in this channel.",
    };
  }
  const found = findPool(gameData, poolNameOrId);
  if (!found.ok) return found;

  const { pool } = found;
  for (const die of Array.isArray(pool.dice) ? pool.dice : []) {
    if (!die) continue;
    die.zone = "active";
    die.value = null;
  }
  pool.rollCount = 0;

  const normalized = normalizeActor(actor, displayName);
  const summary = `${normalized.displayName} reset dice pool "${pool.name}"`;
  recordPoolMove(gameData, {
    actor,
    displayName,
    type: GameDB.ACTION_TYPES.MODIFY,
    summary,
    details: {
      dicePoolId: pool.id,
      dicePoolName: pool.name,
      reset: true,
    },
  });

  return { ok: true, pool, summary };
}

function zoneIcon(zone) {
  if (zone === "kept") return "🔒";
  if (zone === "platter") return "🍽️";
  return "";
}

function numericSum(dice) {
  const rolled = dice.filter((d) => d.value != null);
  if (rolled.length === 0) return null;
  let sum = 0;
  for (const d of rolled) {
    const n = Number(d.value);
    if (!Number.isFinite(n) || String(d.value).trim() === "") return null;
    sum += n;
  }
  return sum;
}

function truncateText(text, maxLength) {
  const str = String(text ?? "");
  if (maxLength <= 0) return "";
  if (str.length <= maxLength) return str;
  if (maxLength <= 3) return ".".repeat(maxLength);
  return `${str.slice(0, maxLength - 3)}...`;
}

function formatZoneFieldValue(dice, maxLength = MAX_ZONE_TEXT_LENGTH) {
  if (dice.length === 0) return "*Empty*";
  const lines = dice.map((d) => {
    const base = formatDieShort(d);
    if (d.kind === "standard" && d.sides === 6 && Number.isInteger(d.value)) {
      const d6Emoji = DiceRolls.D6_SIDE_EMOJIS[d.value - 1] || "";
      if (d6Emoji) return `${base} ${d6Emoji}`;
    }
    return base;
  });
  const sum = numericSum(dice);
  const sumSuffix = sum != null && dice.length > 1 ? `\nSum: **${sum}**` : "";
  const sep = "  •  ";
  const full = `${lines.join(sep)}${sumSuffix}`;
  if (full.length <= maxLength) {
    return full;
  }

  const budget = Math.max(1, maxLength - sumSuffix.length);
  const kept = [];
  for (let i = 0; i < lines.length; i += 1) {
    const remainingAfter = lines.length - (i + 1);
    const tail = remainingAfter > 0 ? `${sep}*... (+${remainingAfter} more)*` : "";
    const candidate =
      kept.length > 0
        ? `${kept.join(sep)}${sep}${lines[i]}${tail}`
        : `${lines[i]}${tail}`;
    if (candidate.length <= budget) {
      kept.push(lines[i]);
    } else {
      break;
    }
  }

  if (kept.length > 0) {
    const remaining = lines.length - kept.length;
    const tail = remaining > 0 ? `${sep}*... (+${remaining} more)*` : "";
    return truncateText(`${kept.join(sep)}${tail}${sumSuffix}`, maxLength);
  }

  const remaining = lines.length - 1;
  const tail = remaining > 0 ? `${sep}*... (+${remaining} more)*` : "";
  const firstBudget = Math.max(1, budget - tail.length);
  const truncatedFirst = truncateText(lines[0], firstBudget);
  return truncateText(`${truncatedFirst}${tail}${sumSuffix}`, maxLength);
}

function buildPoolContainer(pool, { actorName } = {}) {
  const dice = Array.isArray(pool?.dice) ? pool.dice : [];
  const zones =
    Array.isArray(pool?.zones) && pool.zones.length > 0
      ? pool.zones
      : ["active", "kept"];

  const activeDice = dice.filter((d) => d.zone === "active");
  const keptDice = dice.filter((d) => d.zone === "kept");
  const platterDice = dice.filter((d) => d.zone === "platter");

  const poolName =
    typeof pool?.name === "string" && pool.name.trim()
      ? pool.name.trim()
      : "Dice Pool";
  const rollCount = Number(pool?.rollCount) || 0;
  const rollLabel = rollCount > 0 ? `Roll #${rollCount}` : "Ready to roll";
  const headerText = truncateText(
    `## 🎲 ${poolName} — ${rollLabel}`,
    MAX_POOL_HEADER_LENGTH
  );

  const cycleHint = zones.join(" → ");
  const footerParts = [`Click a die to cycle (${cycleHint})`];
  if (actorName) footerParts.unshift(`Updated by ${actorName}`);
  const footerText = truncateText(
    `-# ${footerParts.join(" • ")}`,
    MAX_POOL_FOOTER_LENGTH
  );

  const zoneEntries = [
    { heading: `**Active (${activeDice.length})**`, dice: activeDice },
  ];
  if (zones.includes("kept") || keptDice.length > 0) {
    zoneEntries.push({
      heading: `**Kept 🔒 (${keptDice.length})**`,
      dice: keptDice,
    });
  }
  if (zones.includes("platter") || platterDice.length > 0) {
    zoneEntries.push({
      heading: `**Platter 🍽️ (${platterDice.length})**`,
      dice: platterDice,
    });
  }

  const remainingTextBudget = Math.max(
    0,
    DiscordV2.MAX_V2_TEXT_CHARS - headerText.length - footerText.length
  );
  const perZoneBudget = Math.floor(remainingTextBudget / zoneEntries.length);

  const container = new ContainerBuilder()
    .setAccentColor(DICEPOOL_EMBED_COLOR)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    );

  for (const entry of zoneEntries) {
    const prefix = `${entry.heading}\n`;
    const valueBudget = Math.min(
      MAX_ZONE_TEXT_LENGTH,
      Math.max(1, perZoneBudget - prefix.length)
    );
    const zoneText = truncateText(
      `${prefix}${formatZoneFieldValue(entry.dice, valueBudget)}`,
      perZoneBudget
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(zoneText)
    );
  }

  const rows = buildPoolComponents(pool);
  container
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(...rows)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footerText));

  return container;
}

function buildPoolPayload(pool, { actorName } = {}) {
  return {
    components: [buildPoolContainer(pool, { actorName })],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  };
}

function buttonLabelForDie(die) {
  const name = die.label ? die.label : String(die.id);
  const val = die.value == null ? "—" : String(die.value);
  const icon = zoneIcon(die.zone);
  const prefix = colorEmoji(die.color);
  const raw = `${prefix ? `${prefix} ` : ""}${name}: ${val}${icon ? ` ${icon}` : ""}`;
  return raw.length > 80 ? `${raw.slice(0, 77)}...` : raw;
}

function buttonStyleForZone(zone) {
  if (zone === "kept") return ButtonStyle.Success;
  if (zone === "platter") return ButtonStyle.Primary;
  return ButtonStyle.Secondary;
}

function buildPoolComponents(pool) {
  const dice = Array.isArray(pool?.dice) ? pool.dice.slice(0, MAX_POOL_DICE) : [];
  const rows = [];

  for (let i = 0; i < dice.length; i += 5) {
    const row = new ActionRowBuilder();
    for (const die of dice.slice(i, i + 5)) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`${DICEPOOL_BUTTON_PREFIX}toggle:${pool.id}:${die.id}`)
          .setLabel(buttonLabelForDie(die))
          .setStyle(buttonStyleForZone(die.zone))
      );
    }
    rows.push(row);
  }

  const hasActive = dice.some((d) => d.zone === "active");
  const rollButtonLabel = pool.rollCount > 0 ? "Reroll Active" : "Roll Active";
  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${DICEPOOL_BUTTON_PREFIX}roll:${pool.id}`)
      .setLabel(rollButtonLabel)
      .setEmoji("🎲")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(!hasActive),
    new ButtonBuilder()
      .setCustomId(`${DICEPOOL_BUTTON_PREFIX}reset:${pool.id}`)
      .setLabel("New Turn / Reset")
      .setEmoji("🔄")
      .setStyle(ButtonStyle.Secondary)
  );
  rows.push(actionRow);

  return rows;
}

function isDicePoolButton(customId) {
  return (
    typeof customId === "string" && customId.startsWith(DICEPOOL_BUTTON_PREFIX)
  );
}

function parseDicePoolButtonId(customId) {
  if (!isDicePoolButton(customId)) return null;
  const parts = customId.slice(DICEPOOL_BUTTON_PREFIX.length).split(":");
  const action = parts[0];
  const poolId = parts[1];
  if (!poolId) return null;
  if (action === "toggle" && parts[2]) {
    return { action: "toggle", poolId, dieId: parts[2] };
  }
  if (action === "roll" || action === "reset") {
    return { action, poolId };
  }
  return null;
}

function summarizeDicePools(gameData) {
  return getDicePools(gameData)
    .filter((pool) => pool && typeof pool === "object")
    .map((pool) => ({
      id: String(pool.id || ""),
      name: String(pool.name || "Dice Pool"),
      rollCount: Number(pool.rollCount) || 0,
      zones:
        Array.isArray(pool.zones) && pool.zones.length > 0
          ? pool.zones.filter((z) => VALID_ZONES_SET.has(z))
          : ["active", "kept"],
      dice: (Array.isArray(pool.dice) ? pool.dice : [])
        .filter((d) => d && typeof d === "object")
        .map((d) => ({
          id: String(d.id || ""),
          label: typeof d.label === "string" && d.label.trim() ? d.label.trim() : null,
          color: normalizeColor(d.color),
          kind: d.kind === "custom" ? "custom" : "standard",
          sides: Number(d.sides) || 6,
          customDieName:
            typeof d.customDieName === "string" && d.customDieName.trim()
              ? d.customDieName.trim()
              : null,
          value: d.value ?? null,
          zone: VALID_ZONES_SET.has(d.zone) ? d.zone : "active",
        })),
    }));
}

module.exports = {
  COLOR_META,
  DICEPOOL_BUTTON_PREFIX,
  DICEPOOL_EMBED_COLOR,
  MAX_POOL_DICE,
  MAX_POOL_NAME_LENGTH,
  MAX_POOLS_PER_GAME,
  POOL_PRESETS,
  VALID_ZONES,
  buildPoolComponents,
  buildPoolContainer,
  buildPoolPayload,
  colorEmoji,
  createPool,
  cycleDieZone,
  deletePool,
  ensureDicePools,
  findPool,
  findPreset,
  getDicePools,
  getPresetAutocompleteChoices,
  isDicePoolButton,
  moveDice,
  normalizeColor,
  parseDicePoolButtonId,
  parsePoolSpec,
  resetPool,
  resolveDiceSelectors,
  rollActive,
  summarizeDicePools,
};
