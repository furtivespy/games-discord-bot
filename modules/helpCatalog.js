const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  CollapsibleBuilder,
  CollapsibleItemBuilder,
  ComponentType,
  ContainerBuilder,
  MessageFlags,
  PermissionsBitField,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
} = require("discord.js");

/**
 * Game Bot `/help` catalog (Components V2 interactive handbook).
 *
 * How-to recipes are curated (the reported deck gap). Command lists are
 * generated from the live slash-command collection so new commands show up
 * automatically. Add a COMMAND_BLURBS one-liner when the slash description
 * is too terse ("game", "cards").
 *
 * Owner-only commands stay visible and are labeled — they are not hidden.
 */

const HELP_COLOR = 0xc27c0e;
const HELP_SELECT_ID = "help:topic";
const HELP_JUMP_PREFIX = "help:jump:";
const COLLECTOR_MS = 180_000;
const SELECT_DESC_MAX = 100;
const MAX_V2_TEXT_CHARS = 4000;
const MAX_V2_COMPONENTS = 40;
const MAX_COLLAPSIBLE_ITEMS = 10;
const MAX_COLLAPSIBLE_LABEL = 100;
const MAX_COLLAPSIBLE_DESCRIPTION = 100;
const MAX_BUTTON_LABEL = 80;

const OVERVIEW_ID = "overview";

const COMMAND_AREA = {
  help: "lookup",
  game: "table",
  lfg: "table",
  visual: "table",
  players: "table",
  team: "table",
  cards: "cards",
  catalog: "catalog",
  bgg: "lookup",
  rules: "lookup",
  suggest: "lookup",
  releasenotes: "lookup",
  tokens: "extras",
  money: "extras",
  secret: "extras",
  winshare: "extras",
  config: "admin",
  migrate: "admin",
  diagnostic: "admin",
  settings: "admin",
  wrapped: "admin",
  dice: "utilities",
  dicepool: "utilities",
  roll: "utilities",
  rollcust: "utilities",
  yahtzee: "utilities",
  choose: "utilities",
  preferences: "utilities",
  reminder: "utilities",
  timezone: "utilities",
  wordle: "utilities",
};

const AREA_META = {
  table: {
    label: "Start a table",
    emoji: "🎲",
    order: 10,
    description: "Open a game in this channel, seats, turns, and pinned status.",
  },
  cards: {
    label: "Cards & decks",
    emoji: "🃏",
    order: 20,
    description: "Decks, hands, piles, play area, draft, and the game board.",
  },
  catalog: {
    label: "Catalog",
    emoji: "📚",
    order: 30,
    description: "Global deck templates. Request publish, or owner tools.",
  },
  lookup: {
    label: "Lookup",
    emoji: "🔎",
    order: 40,
    description: "BoardGameGeek, rules questions, suggestions, and this help.",
  },
  extras: {
    label: "Tokens, money, secrets",
    emoji: "🪙",
    order: 50,
    description: "Tokens, money, hidden info, teams, and win share.",
  },
  admin: {
    label: "Admin / config",
    emoji: "🛠️",
    order: 60,
    description: "Guild setup and owner-only maintenance.",
  },
  utilities: {
    label: "Dice & utilities",
    emoji: "🔧",
    order: 70,
    description: "Dice, choose, reminders, and timezone.",
  },
  more: {
    label: "More",
    emoji: "📁",
    order: 90,
    description: "Other loaded slash commands.",
  },
};

const COMMAND_BLURBS = {
  help: "Discover commands and how-tos",
  game: "Start a table, turns, status, pin, history, reference sheets",
  lfg: "Gather Interest panel; host can Start game into a thread",
  visual: "Open visual mode in this channel",
  players: "Add/remove seats, turn order, first player, score, color",
  team: "Team names, colors, join, randomize",
  cards: "Decks, hands, piles, play area, draft, board, tricks",
  catalog: "Request a deck publish; owner tools for global templates",
  bgg: "Look up a game on Board Game Geek",
  rules: "Ask an AI rules question for the current game",
  suggest: "Add, list, and vote on bot suggestions",
  releasenotes: "Read Game Bot release notes",
  tokens: "Create and move tokens",
  money: "Deal, pay, spend, and check money",
  secret: "Hidden info, reveal, super-secret mode",
  winshare: "Who won a game in another channel",
  config: "Guild settings: games channel and winner portraits",
  migrate: "Seed built-in deck catalog templates",
  diagnostic: "Data persistence diagnostics",
  settings: "Adjust bot settings",
  wrapped: "Year-in-review summary for this server",
  dice: "Create and manage custom dice",
  dicepool: "Stateful dice pools with keep, platter, and reroll",
  roll: "Roll dice (d20+5, 4d6, …)",
  rollcust: "Roll a saved custom die",
  yahtzee: "Roll six-sided dice",
  choose: "Pick randomly from a comma-separated list",
  preferences: "Personal display preferences (card reveal style)",
  reminder: "Remind you at a future time",
  timezone: "Set your timezone for reminders",
  wordle: "Daily Wordle picker, result tracking, stats, leaderboard, and weekly recap",
};

const HOWTO_SESSION = [
  "**Create a game session**",
  "",
  "1. In the play channel (or game thread), run `/game newgame`. Pick the game from autocomplete (or `customname` for a playtest not on BGG) and add at least **player1**.",
  "2. Optional: `/game pinnedstatus` with `on` (pin + chat table) or `full` (pin only; `/game status` still prints the table).",
  "3. Change seats with `/players add` / `remove`. Set the start player with `/players first`.",
  "4. `/game next` pings the next player; `/game reverse` flips turn order.",
  "5. `/game status` shows the table. `/game winner` then `/game delete` (type `delete`) when you are done.",
  "   `/game winner` can add a crowned portrait from winner avatars (those images are sent to Google). Pass `portrait:true` to generate one. An admin can turn portraits off with `/config winner-portraits`. `/winshare` reuses a stored portrait and does not generate a new one.",
  "",
  "To start from a public interest panel instead, see `/help topic:lfg`.",
].join("\n");

const HOWTO_DECKS = [
  "**Create a deck and add a card**",
  "",
  "Decks attach to the **game in this channel**. Start a table first.",
  "",
  "1. `/game newgame` — pick the game and at least **player1**.",
  "2. `/cards deck new`",
  "   • `name` — e.g. Main",
  "   • `cardset` — **empty (start from scratch)** for a blank recipe, a catalog set, or **custom-csv** (pass `customlist` for comma-separated names, or omit `customlist` to upload a `.csv` file)",
  "3. `/cards deck addcard` — required `name`. Optional: image `url`, `type`, `suit`, `value`, `description`, `copies`, `format`.",
  "   • New cards go to **discard**, not draw, and are added to the deck recipe.",
  "4. `/cards deck editcard` — pick a `deck`, then a `card` (autocomplete `name · shortId`). A pop-up opens with the card's current fields (Next, then more fields, then Save).",
  "   • Updates that recipe card and any copies with the **same id**. Same-name cards with other ids are unchanged. Does not shuffle or change pile counts. `copies` stay add-only.",
  "5. `/cards deck shuffle` — mix discard into draw.",
  "6. `/cards deck draw` — top card into your hand. `/cards hand view` to see it (only you). `/cards hand show` and `/cards hand showall` show card(s) to the table without leaving your hand.",
  "7. `/cards deck configure` with **Deck Back Image** and `url` — face-down image in visual mode. Omit `url` to see the current back; use `clear` for the default. New decks can also pass `backurl` on `/cards deck new`. Owner: `/catalog setback` for an existing catalog template.",
  "",
  "Many names at once: `/help topic:addlist`.",
].join("\n");

const HOWTO_ADDLIST = [
  "**Add many cards**",
  "",
  "1. Have a game and a deck (`/help topic:decks`).",
  "2. `/cards deck addlist` with `customlist` like `Forest, Village, Smithy, Smithy` (comma-separated names; repeats add extra copies), or omit `customlist` to upload a `.csv` file.",
  "3. Added cards land in **discard**, not draw — shuffle when you want them drawable.",
  "4. Same comma-separated list or `.csv` upload works at create time: `/cards deck new` with `cardset` **custom-csv** (omit `customlist` to upload a `.csv` file).",
  "",
  "Uploaded `.csv` files support headered columns (`name`, `description`, `type`, `url`, `format`, `count`/`qty`) or simple plain card-name lists.",
].join("\n");

const HOWTO_DRAW = [
  "**Draw, shuffle, and recall**",
  "",
  "1. `/cards deck draw` or `/cards deck drawmultiple` — from the draw pile into your hand.",
  "2. `/cards deck shuffle` — discard into draw. Bag-style decks also reshuffle remaining draw (`/cards deck configure`).",
  "3. `/cards deck recall` — pull every card of that deck back (hands, piles, board) and reshuffle to start over.",
  "4. `/cards deck flipcard` / `flipmultiple` — turn the top card(s) face-up onto discard or a destination.",
  "5. `/cards hand play` shows the card to the table; `/cards hand discard` does not. `/cards hand view` is private. `/cards hand show` (one card) and `/cards hand showall` are public; cards stay in hand.",
].join("\n");

const HOWTO_LFG = [
  "**Start from Gather Interest**",
  "",
  "1. In the public LFG channel, run `/lfg` and pick a BoardGameGeek game.",
  "2. People tap **Very** / **Somewhat** / **Flexibly** interested.",
  "3. Host clicks **Start game**, then picks seated players from the interest list and/or anyone on the server.",
  "4. The bot opens a play thread in the configured **games channel** (not the LFG channel), pins live status, and creates the table.",
  "5. If Start game says the games channel is not set, a server admin runs `/config games-channel`.",
  "",
  "`/config` is administrator-only.",
].join("\n");

const TOPICS = {
  [OVERVIEW_ID]: {
    id: OVERVIEW_ID,
    label: "Overview",
    emoji: "📋",
    description: "How-tos and every loaded slash command",
    aliases: ["start", "home", "index"],
    kind: "overview",
  },
  session: {
    id: "session",
    label: "How-to: Start a session",
    emoji: "🎲",
    description: "Create a game table in this channel",
    aliases: ["newgame", "table-start"],
    kind: "howto",
    howto: HOWTO_SESSION,
    howtoLabel: "Step-by-step: Create a game session",
    commandNames: ["game", "players"],
  },
  decks: {
    id: "decks",
    label: "How-to: Create a deck",
    emoji: "🃏",
    description: "New deck, then add a card",
    aliases: ["deck", "addcard", "editcard"],
    kind: "howto",
    howto: HOWTO_DECKS,
    howtoLabel: "Step-by-step: Create a deck and add a card",
    commandNames: ["cards"],
    groups: ["deck"],
  },
  addlist: {
    id: "addlist",
    label: "How-to: Add many cards",
    emoji: "📝",
    description: "Bulk-add names with addlist",
    aliases: ["bulk", "csv"],
    kind: "howto",
    howto: HOWTO_ADDLIST,
    howtoLabel: "Step-by-step: Add many cards",
    commandNames: ["cards"],
    groups: ["deck"],
  },
  draw: {
    id: "draw",
    label: "How-to: Draw & shuffle",
    emoji: "🔀",
    description: "Draw, shuffle, recall, flip",
    aliases: ["shuffle", "recall", "view", "show", "showall", "reveal"],
    kind: "howto",
    howto: HOWTO_DRAW,
    howtoLabel: "Step-by-step: Draw, shuffle, and recall",
    commandNames: ["cards"],
    groups: ["deck", "hand"],
  },
  lfg: {
    id: "lfg",
    label: "How-to: Gather Interest",
    emoji: "🙋",
    description: "/lfg then Start game",
    aliases: ["gather", "interest"],
    kind: "howto",
    howto: HOWTO_LFG,
    howtoLabel: "Step-by-step: Start from Gather Interest",
    commandNames: ["lfg", "config"],
  },
  table: {
    id: "table",
    label: "Start a table",
    emoji: "🎲",
    description: "/game, /lfg, players, pin",
    aliases: ["game", "players", "team"],
    kind: "area",
    area: "table",
    howto: HOWTO_SESSION,
    howtoLabel: "Step-by-step: Create a game session",
    commandNames: ["game", "lfg", "players", "team"],
  },
  cards: {
    id: "cards",
    label: "Cards & decks",
    emoji: "🃏",
    description: "All /cards groups",
    aliases: ["hand", "pile", "playarea", "draft", "gameboard", "trick", "tricks"],
    kind: "area",
    area: "cards",
    intro:
      "Need the deck recipe? `/help topic:decks`. `/cards hand view` is private; `/cards hand show` and `/cards hand showall` are public (cards stay in hand). Commands below are the live `/cards` surface.",
    commandNames: ["cards"],
  },
  catalog: {
    id: "catalog",
    label: "Catalog",
    emoji: "📚",
    description: "Request deck publish & owner tools",
    aliases: [],
    kind: "area",
    area: "catalog",
    intro:
      "The deck **catalog** is a bot-wide list of templates used by `/cards deck new`. Anyone can submit an in-channel deck with `/catalog request` for review; all other `/catalog` subcommands (`list`, `show`, `publish`, `queue`, `approve`, `reject`, `setback`, `enable`, `disable`) are **owner-only**.",
    commandNames: ["catalog"],
  },
  lookup: {
    id: "lookup",
    label: "Lookup",
    emoji: "🔎",
    description: "BGG, rules, suggestions, help",
    aliases: ["bgg", "rules", "suggest"],
    kind: "area",
    area: "lookup",
    commandNames: ["bgg", "rules", "lfg", "suggest", "releasenotes", "help"],
  },
  extras: {
    id: "extras",
    label: "Tokens, money, secrets",
    emoji: "🪙",
    description: "Tokens, money, secrets, win share",
    aliases: ["tokens", "money", "secret", "winshare"],
    kind: "area",
    area: "extras",
    commandNames: ["tokens", "money", "secret", "winshare"],
  },
  admin: {
    id: "admin",
    label: "Admin / config",
    emoji: "🛠️",
    description: "Guild config and owner tools",
    aliases: ["config", "migrate", "diagnostic", "settings", "wrapped"],
    kind: "area",
    area: "admin",
    intro:
      "`/config` and `/wrapped` are **administrator-only**. `/migrate`, `/diagnostic`, `/settings`, and `/catalog` (except `/catalog request`) are **owner-only**.",
    commandNames: ["config", "catalog", "migrate", "diagnostic", "settings", "wrapped"],
  },
  utilities: {
    id: "utilities",
    label: "Dice & utilities",
    emoji: "🔧",
    description: "Dice, choose, reminders, and Wordle",
    aliases: ["util", "dice", "dicepool", "roll", "wordle", "preferences"],
    kind: "area",
    area: "utilities",
    commandNames: ["dice", "dicepool", "roll", "rollcust", "yahtzee", "choose", "preferences", "reminder", "timezone", "wordle"],
  },
};

const TOPIC_QUICK_JUMP = {
  [OVERVIEW_ID]: { topicId: "decks", label: "Create a deck", emoji: "🃏" },
  session: { topicId: "lfg", label: "Gather Interest", emoji: "🙋" },
  decks: { topicId: "addlist", label: "Add many cards", emoji: "📝" },
  addlist: { topicId: "draw", label: "Draw & shuffle", emoji: "🔀" },
  draw: { topicId: "cards", label: "All /cards", emoji: "🃏" },
  lfg: { topicId: "session", label: "Start a table", emoji: "🎲" },
  table: { topicId: "lfg", label: "Gather Interest", emoji: "🙋" },
  cards: { topicId: "decks", label: "Deck recipe", emoji: "🃏" },
};

const DEFAULT_QUICK_JUMP = {
  topicId: OVERVIEW_ID,
  label: "Overview",
  emoji: "📋",
};

const TOPIC_ALIAS = buildAliasMap(TOPICS);

function buildAliasMap(topics) {
  const map = new Map();
  for (const topic of Object.values(topics)) {
    map.set(topic.id, topic.id);
    map.set(topic.label.toLowerCase(), topic.id);
    for (const alias of topic.aliases || []) {
      map.set(String(alias).toLowerCase(), topic.id);
    }
  }
  return map;
}

function truncateText(text, maxLength) {
  const str = String(text ?? "");
  if (maxLength <= 0) return "";
  if (str.length <= maxLength) return str;
  if (maxLength <= 1) return "…";
  return `${str.slice(0, maxLength - 1)}…`;
}

function fitLinesToBudget(lines, budget) {
  if (budget <= 0 || !Array.isArray(lines) || lines.length === 0) return "";
  const joined = lines.join("\n");
  if (joined.length <= budget) return joined;

  const kept = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i]);
    const remainingAfter = lines.length - (i + 1);
    const suffix = remainingAfter > 0 ? `\n… (+${remainingAfter} more)` : "";
    const sep = kept.length > 0 ? 1 : 0;
    if (used + sep + line.length + suffix.length <= budget) {
      kept.push(line);
      used += sep + line.length;
    } else {
      break;
    }
  }

  if (kept.length > 0) {
    const omitted = lines.length - kept.length;
    const suffix = omitted > 0 ? `\n… (+${omitted} more)` : "";
    return `${kept.join("\n")}${suffix}`.slice(0, budget);
  }

  return truncateText(lines[0], budget);
}

function allocateSectionBudgets(sections, totalBudget) {
  const normalized = sections
    .map((section) => {
      const lines = Array.isArray(section.lines)
        ? section.lines.map((line) => String(line ?? "")).filter(Boolean)
        : null;
      const text = lines ? lines.join("\n") : String(section.text ?? "").trim();
      return { ...section, lines, text };
    })
    .filter((section) => section.text.length > 0);

  if (normalized.length === 0 || totalBudget <= 0) return [];

  const totalLength = normalized.reduce((sum, s) => sum + s.text.length, 0);
  if (totalLength <= totalBudget) {
    return normalized;
  }

  // Water-filling: shorter sections keep their full content while longer
  // sections split the remaining character budget evenly on clean boundaries.
  const indexed = normalized.map((section, index) => ({ section, index }));
  indexed.sort((a, b) => a.section.text.length - b.section.text.length);

  let remainingBudget = totalBudget;
  const allocated = new Array(normalized.length);

  for (let i = 0; i < indexed.length; i++) {
    const remainingCount = indexed.length - i;
    const share = Math.floor(remainingBudget / remainingCount);
    const { section, index } = indexed[i];
    if (section.text.length <= share) {
      allocated[index] = section;
      remainingBudget -= section.text.length;
    } else if (share >= 1) {
      const text = section.lines
        ? fitLinesToBudget(section.lines, share)
        : truncateText(section.text, share);
      allocated[index] = text.length > 0 ? { ...section, text } : null;
      remainingBudget -= text.length;
    } else {
      allocated[index] = null;
    }
  }

  return allocated.filter(Boolean);
}

function toPlainComponent(component) {
  if (!component || typeof component !== "object") return null;
  if (typeof component.toJSON === "function") return component.toJSON();
  return component;
}

function walkV2Components(components, visitor) {
  const walk = (raw) => {
    const comp = toPlainComponent(raw);
    if (!comp) return;
    visitor(comp);
    if (comp.accessory) {
      walk(comp.accessory);
    }
    if (Array.isArray(comp.components)) {
      for (const child of comp.components) walk(child);
    }
    if (Array.isArray(comp.items)) {
      for (const item of comp.items) {
        if (Array.isArray(item?.components)) {
          for (const child of item.components) walk(child);
        }
      }
    }
  };
  for (const component of components || []) walk(component);
}

function countV2Components(components) {
  let count = 0;
  walkV2Components(components, () => {
    count += 1;
  });
  return count;
}

function countV2TextDisplayChars(components) {
  let chars = 0;
  walkV2Components(components, (comp) => {
    if (comp.type === ComponentType.TextDisplay && typeof comp.content === "string") {
      chars += comp.content.length;
    }
  });
  return chars;
}

function componentsPlainText(components) {
  const parts = [];
  const visit = (raw) => {
    const comp = toPlainComponent(raw);
    if (!comp) return;
    if (comp.type === ComponentType.TextDisplay && typeof comp.content === "string") {
      if (comp.content.length > 0) parts.push(comp.content);
      return;
    }
    if (comp.type === ComponentType.Collapsible && Array.isArray(comp.items)) {
      for (const item of comp.items) {
        if (typeof item?.label === "string" && item.label.length > 0) {
          parts.push(item.label);
        }
        if (typeof item?.description === "string" && item.description.length > 0) {
          parts.push(item.description);
        }
        if (Array.isArray(item?.components)) {
          for (const child of item.components) visit(child);
        }
      }
      return;
    }
    if (Array.isArray(comp.components)) {
      for (const child of comp.components) visit(child);
    }
  };
  for (const component of components || []) visit(component);
  return parts.join("\n");
}

function normalizeTopicId(raw) {
  if (raw == null || raw === "") return OVERVIEW_ID;
  const key = String(raw)
    .trim()
    .replace(/^\//, "")
    .toLowerCase();
  return TOPIC_ALIAS.get(key) || null;
}

function topicList() {
  return [
    TOPICS[OVERVIEW_ID],
    TOPICS.session,
    TOPICS.decks,
    TOPICS.addlist,
    TOPICS.draw,
    TOPICS.lfg,
    TOPICS.table,
    TOPICS.cards,
    TOPICS.catalog,
    TOPICS.lookup,
    TOPICS.extras,
    TOPICS.admin,
    TOPICS.utilities,
  ];
}

function commandJson(cmd) {
  if (!cmd?.data) return {};
  if (typeof cmd.data.toJSON === "function") return cmd.data.toJSON();
  return cmd.data;
}

function commandByName(slashcommands, name) {
  if (!slashcommands) return null;
  if (typeof slashcommands.get === "function") {
    return slashcommands.get(name) || null;
  }
  return slashcommands[name] || null;
}

function listHelpCommands(slashcommands) {
  const commands = [];
  if (!slashcommands) return commands;
  const values =
    typeof slashcommands.values === "function"
      ? [...slashcommands.values()]
      : Object.values(slashcommands);
  for (const cmd of values) {
    if (!cmd?.help?.name || cmd.conf?.enabled === false) continue;
    if (cmd.conf?.hidden) continue;
    commands.push(cmd);
  }
  return commands.sort((a, b) => a.help.name.localeCompare(b.help.name));
}

function isOwnerOnly(cmd) {
  return cmd?.conf?.permLevel === "Bot Owner";
}

function isAdminOnly(cmd) {
  if (cmd?.conf?.permLevel === "Administrator") return true;
  const perms = commandJson(cmd).default_member_permissions;
  if (perms == null || perms === "0") return false;
  try {
    return new PermissionsBitField(perms).has(
      PermissionsBitField.Flags.Administrator
    );
  } catch {
    return false;
  }
}

function accessLabel(cmd) {
  if (isOwnerOnly(cmd)) return " *(owner-only)*";
  if (isAdminOnly(cmd)) return " *(admin)*";
  return "";
}

function commandBlurb(cmd) {
  const name = cmd.help.name;
  if (COMMAND_BLURBS[name]) return COMMAND_BLURBS[name];
  return String(cmd.help.description || commandJson(cmd).description || "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatCommandLine(cmd) {
  return `\`/${cmd.help.name}\`${accessLabel(cmd)} — ${commandBlurb(cmd)}`;
}

function areaIdFor(cmd) {
  return COMMAND_AREA[cmd.help.name] || "more";
}

function shortDesc(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function groupSubcommands(cmd) {
  const json = commandJson(cmd);
  const groups = [];
  const loose = [];
  for (const opt of json.options || []) {
    if (opt.type === 2) {
      groups.push({
        name: opt.name,
        description: opt.description || "",
        lines: (opt.options || [])
          .filter((child) => child.name !== "help")
          .map(
            (child) =>
              `\`/${cmd.help.name} ${opt.name} ${child.name}\` — ${shortDesc(
                child.description
              )}`
          ),
      });
    } else if (opt.type === 1 && opt.name !== "help") {
      loose.push(
        `\`/${cmd.help.name} ${opt.name}\` — ${shortDesc(opt.description)}`
      );
    }
  }
  return { groups, loose };
}

function commandDetailSections(cmd, { groups: onlyGroups } = {}) {
  const { groups, loose } = groupSubcommands(cmd);
  const sections = [];
  const prefix = `/${cmd.help.name}`;
  if (loose.length) {
    sections.push({
      label: prefix,
      description: `${loose.length} ${loose.length === 1 ? "subcommand" : "subcommands"} · ${commandBlurb(cmd)}`,
      lines: loose,
    });
  }
  for (const group of groups) {
    if (onlyGroups && !onlyGroups.includes(group.name)) continue;
    if (!group.lines.length) continue;
    const desc = shortDesc(group.description);
    sections.push({
      label: `${prefix} ${group.name}`,
      description: desc
        ? `${group.lines.length} ${group.lines.length === 1 ? "subcommand" : "subcommands"} · ${desc}`
        : `${group.lines.length} ${group.lines.length === 1 ? "subcommand" : "subcommands"}`,
      lines: group.lines,
    });
  }
  return sections;
}

function overviewIntroText() {
  return [
    "**How-tos** — pick one from the menu below, or deep-link with `/help topic:decks`:",
    "1. Start a table — `/help topic:session`",
    "2. Create a deck and add a card — `/help topic:decks`",
    "3. Add many cards — `/help topic:addlist`",
    "4. Draw, shuffle, recall — `/help topic:draw`",
    "5. Start from Gather Interest — `/help topic:lfg`",
    "",
    "Expand an area below to browse live commands. Owner-only and admin commands are labeled.",
  ].join("\n");
}

function groupByArea(commands) {
  const groups = new Map();
  for (const cmd of commands) {
    const id = areaIdFor(cmd);
    const meta = AREA_META[id] || AREA_META.more;
    if (!groups.has(id)) {
      groups.set(id, { meta, commands: [] });
    }
    groups.get(id).commands.push(cmd);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.meta.order !== b.meta.order) return a.meta.order - b.meta.order;
    return a.meta.label.localeCompare(b.meta.label);
  });
}

function quickJumpFor(topicId) {
  return TOPIC_QUICK_JUMP[topicId] || DEFAULT_QUICK_JUMP;
}

function buildQuickJumpButton(topicId, { expired = false } = {}) {
  const jump = quickJumpFor(topicId);
  const button = new ButtonBuilder()
    .setCustomId(`${HELP_JUMP_PREFIX}${jump.topicId}`)
    .setLabel(truncateText(jump.label, MAX_BUTTON_LABEL))
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(Boolean(expired));
  if (jump.emoji) {
    button.setEmoji(jump.emoji);
  }
  return button;
}

function buildTopicSelectRow(selectedId, { expired = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(HELP_SELECT_ID)
      .setPlaceholder(
        expired ? "Session expired — run /help again" : "Browse a topic"
      )
      .setDisabled(Boolean(expired))
      .addOptions(selectOptions(selectedId))
  );
}

function buildCollapsibleBlocks(container, rawSections, { textBudget, reservedTrailingComponents }) {
  if (!rawSections.length || textBudget <= 0) return;

  const allocated = allocateSectionBudgets(rawSections, textBudget);
  if (!allocated.length) return;

  let currentCollapsible = new CollapsibleBuilder();
  const collapsibles = [];

  const flushCollapsible = () => {
    if (currentCollapsible.items.length > 0) {
      collapsibles.push(currentCollapsible);
      currentCollapsible = new CollapsibleBuilder();
    }
  };

  let runningComponents = countV2Components([container]) + 1; // +1 for leading separator
  for (const section of allocated) {
    if (currentCollapsible.items.length >= MAX_COLLAPSIBLE_ITEMS) {
      flushCollapsible();
    }
    const addsNewCollapsible = currentCollapsible.items.length === 0 ? 1 : 0;
    const projected =
      runningComponents +
      addsNewCollapsible +
      1 + // TextDisplay inside CollapsibleItem
      reservedTrailingComponents;
    if (projected > MAX_V2_COMPONENTS) break;

    const item = new CollapsibleItemBuilder()
      .setLabel(truncateText(section.label, MAX_COLLAPSIBLE_LABEL))
      .setExpanded(Boolean(section.expanded))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(section.text));
    if (section.description) {
      item.setDescription(
        truncateText(section.description, MAX_COLLAPSIBLE_DESCRIPTION)
      );
    }
    currentCollapsible.addItems(item);
    runningComponents += addsNewCollapsible + 1;
  }
  flushCollapsible();

  if (collapsibles.length > 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    );
    for (const collapsible of collapsibles) {
      container.addCollapsibleComponents(collapsible);
    }
  }
}

function buildHelpContainer(topic, slashcommands, { note = null, expired = false } = {}) {
  const isOverview = !topic || topic.kind === "overview";
  const resolvedTopic = isOverview ? TOPICS[OVERVIEW_ID] : topic;
  const container = new ContainerBuilder().setAccentColor(HELP_COLOR);

  // Optional unknown-topic callout inside the V2 container (no top-level content allowed)
  if (note) {
    container
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(`⚠️ ${note}`, 300))
      )
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      );
  }

  // 1. Header Section with quick-jump button accessory
  const headerTitle = isOverview
    ? "## 📋 Game Bot help"
    : `## ${`${resolvedTopic.emoji || ""} ${resolvedTopic.label}`.trim()}`;
  const headerSubtitle = isOverview
    ? "Game Bot runs tabletop sessions in a Discord channel: seats, turns, cards, tokens, and BoardGameGeek lookup."
    : resolvedTopic.description || "Browse commands and guides for this topic.";

  const headerSection = new SectionBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(headerTitle),
      new TextDisplayBuilder().setContent(headerSubtitle)
    )
    .setButtonAccessory(buildQuickJumpButton(resolvedTopic.id, { expired }));

  container.addSectionComponents(headerSection);

  // Reserve trailing components: Separator + ActionRow + StringSelectMenu + Footer TextDisplay
  const footerText = expired
    ? "-# Session expired · run /help again to browse topics"
    : isOverview
      ? "-# Live slash commands · /help topic:decks to deep-link · owner-only is labeled"
      : "-# Live slash commands · pick another topic above or /help topic:…";
  const reservedTrailingComponents = 4;

  if (isOverview) {
    const introText = overviewIntroText();
    container
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(introText)
      );

    const groups = groupByArea(listHelpCommands(slashcommands));
    const rawSections = groups.map(({ meta, commands: cmds }) => ({
      label: `${meta.emoji} ${meta.label}`,
      description: `${cmds.length} ${cmds.length === 1 ? "command" : "commands"} · ${meta.description}`,
      expanded: false,
      lines: cmds.map(formatCommandLine),
    }));

    const usedChars = countV2TextDisplayChars([container]) + footerText.length;
    const textBudget = Math.max(0, MAX_V2_TEXT_CHARS - usedChars);
    buildCollapsibleBlocks(container, rawSections, {
      textBudget,
      reservedTrailingComponents,
    });
  } else {
    const commandSections = [];
    const summary = [];
    const wanted = resolvedTopic.commandNames || [];
    for (const name of wanted) {
      const cmd = commandByName(slashcommands, name);
      if (!cmd) continue;
      summary.push(formatCommandLine(cmd));
      commandSections.push(
        ...commandDetailSections(cmd, {
          groups: resolvedTopic.groups,
        })
      );
    }

    const bodyParts = [];
    if (resolvedTopic.intro) bodyParts.push(resolvedTopic.intro);
    if (summary.length) {
      if (bodyParts.length) bodyParts.push("");
      bodyParts.push(summary.join("\n"));
    }

    const rawSections = [];
    if (resolvedTopic.howto) {
      rawSections.push({
        label: resolvedTopic.howtoLabel || "Step-by-step guide",
        description: resolvedTopic.description || "Walkthrough",
        // Expand the recipe on dedicated how-to topics; keep collapsed on area overviews
        // so users can scan commands without a wall of text.
        expanded: resolvedTopic.kind === "howto",
        text: resolvedTopic.howto,
      });
    }

    const expandSingleCommandSection =
      !resolvedTopic.howto && commandSections.length === 1;
    for (const section of commandSections) {
      rawSections.push({
        ...section,
        expanded: expandSingleCommandSection,
      });
    }

    if (bodyParts.length > 0) {
      const usedBeforeBody = countV2TextDisplayChars([container]) + footerText.length;
      const bodyMax = Math.max(0, MAX_V2_TEXT_CHARS - usedBeforeBody);
      const bodyText = truncateText(bodyParts.join("\n"), bodyMax);
      if (bodyText.length > 0) {
        container
          .addSeparatorComponents(
            new SeparatorBuilder()
              .setDivider(true)
              .setSpacing(SeparatorSpacingSize.Small)
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(bodyText)
          );
      }
    } else if (!rawSections.length) {
      container
        .addSeparatorComponents(
          new SeparatorBuilder()
            .setDivider(true)
            .setSpacing(SeparatorSpacingSize.Small)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            resolvedTopic.description || "Nothing to show for this topic."
          )
        );
    }

    const usedChars = countV2TextDisplayChars([container]) + footerText.length;
    const textBudget = Math.max(0, MAX_V2_TEXT_CHARS - usedChars);
    buildCollapsibleBlocks(container, rawSections, {
      textBudget,
      reservedTrailingComponents,
    });
  }

  // Integrated topic selector + footer inside the Container
  container
    .addSeparatorComponents(
      new SeparatorBuilder()
        .setDivider(true)
        .setSpacing(SeparatorSpacingSize.Small)
    )
    .addActionRowComponents(
      buildTopicSelectRow(resolvedTopic.id, { expired })
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(footerText)
    );

  return container;
}

function selectOptions(selectedId) {
  return topicList()
    .map((topic) => ({
      label: topic.label.slice(0, 100),
      value: topic.id,
      description: String(topic.description || "").slice(0, SELECT_DESC_MAX),
      emoji: topic.emoji,
      default: selectedId === topic.id,
    }))
    .slice(0, 25);
}

function autocompleteTopics(query) {
  const q = String(query || "").toLowerCase();
  return topicList()
    .filter((topic) => {
      if (!q) return true;
      if (topic.id.includes(q)) return true;
      if (topic.label.toLowerCase().includes(q)) return true;
      return (topic.aliases || []).some((alias) =>
        String(alias).toLowerCase().includes(q)
      );
    })
    .slice(0, 25)
    .map((topic) => {
      const name = `${topic.label} — ${topic.description}`.slice(0, 100);
      return { name, value: topic.id };
    });
}

function resolveHelpView(slashcommands, { topicId, expired = false } = {}) {
  const requested = topicId == null || topicId === "" ? OVERVIEW_ID : topicId;
  const resolved = normalizeTopicId(requested);
  if (!resolved) {
    const safeRequested = truncateText(String(requested), 80);
    const note = `\`${safeRequested}\` is not a help topic. Try \`/help topic:decks\` or pick from the menu.`;
    const container = buildHelpContainer(TOPICS[OVERVIEW_ID], slashcommands, {
      note,
      expired,
    });
    return {
      topic: TOPICS[OVERVIEW_ID],
      selectedId: OVERVIEW_ID,
      note,
      container,
      components: [container],
    };
  }
  const topic = TOPICS[resolved];
  const container = buildHelpContainer(topic, slashcommands, { expired });
  return {
    topic,
    selectedId: resolved,
    note: null,
    container,
    components: [container],
  };
}

function helpPayload(slashcommands, { topicId, expired = false } = {}) {
  const view = resolveHelpView(slashcommands, { topicId, expired });
  return {
    components: view.components,
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
  };
}

function attachHelpCollector(interaction, client, message, initialTopicId = OVERVIEW_ID) {
  if (!message || typeof message.createMessageComponentCollector !== "function") {
    return;
  }
  let currentTopicId = normalizeTopicId(initialTopicId) || OVERVIEW_ID;
  const collector = message.createMessageComponentCollector({
    filter: (i) =>
      i.user.id === interaction.user.id &&
      (i.customId === HELP_SELECT_ID || i.customId.startsWith(HELP_JUMP_PREFIX)),
    time: COLLECTOR_MS,
  });

  collector.on("collect", async (component) => {
    try {
      let nextTopicId;
      if (component.customId === HELP_SELECT_ID) {
        nextTopicId = component.values?.[0];
      } else if (component.customId.startsWith(HELP_JUMP_PREFIX)) {
        nextTopicId = component.customId.slice(HELP_JUMP_PREFIX.length);
      }
      const next = helpPayload(client.slashcommands, {
        topicId: nextTopicId,
      });
      currentTopicId = normalizeTopicId(nextTopicId) || OVERVIEW_ID;
      await component.update({
        components: next.components,
      });
    } catch (e) {
      client.logger?.log?.(e, "error");
    }
  });

  collector.on("end", async () => {
    try {
      const disabled = helpPayload(client.slashcommands, {
        topicId: currentTopicId,
        expired: true,
      });
      await interaction.editReply({ components: disabled.components });
    } catch {
      // Token may already be gone.
    }
  });
}

async function replyHelp(interaction, client, { topicId } = {}) {
  const payload = helpPayload(client.slashcommands, { topicId });
  await interaction.reply(payload);
  let message = null;
  if (typeof interaction.fetchReply === "function") {
    message = await interaction.fetchReply();
  }
  attachHelpCollector(interaction, client, message, topicId);
}

function helpContainsStaleCopy(text) {
  const body = String(text || "");
  if (/not avaial?ble yet/i.test(body)) return true;
  if (/\/game newgameplus/i.test(body)) return true;
  if (/\/cards hand reveal\b/i.test(body)) return true;
  // Live `/cards hand show` is public; the old private-hand command is `view`.
  if (/\/cards hand show\b[\s\S]{0,80}(only you|is private|privately)/i.test(body)) {
    return true;
  }
  return false;
}

module.exports = {
  AREA_META,
  COMMAND_AREA,
  COMMAND_BLURBS,
  HELP_COLOR,
  HELP_JUMP_PREFIX,
  HELP_SELECT_ID,
  HOWTO_ADDLIST,
  HOWTO_DECKS,
  HOWTO_DRAW,
  HOWTO_LFG,
  HOWTO_SESSION,
  MAX_COLLAPSIBLE_DESCRIPTION,
  MAX_COLLAPSIBLE_ITEMS,
  MAX_COLLAPSIBLE_LABEL,
  MAX_V2_COMPONENTS,
  MAX_V2_TEXT_CHARS,
  OVERVIEW_ID,
  TOPICS,
  TOPIC_QUICK_JUMP,
  attachHelpCollector,
  autocompleteTopics,
  componentsPlainText,
  countV2Components,
  countV2TextDisplayChars,
  formatCommandLine,
  helpContainsStaleCopy,
  helpPayload,
  isAdminOnly,
  isOwnerOnly,
  listHelpCommands,
  normalizeTopicId,
  replyHelp,
  resolveHelpView,
  selectOptions,
  topicList,
};
