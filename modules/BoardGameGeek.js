const {
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  CollapsibleBuilder,
  CollapsibleItemBuilder,
  ComponentType,
  ContainerBuilder,
  EmbedBuilder,
  FileBuilder,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require("discord.js");
const { XMLParser } = require("fast-xml-parser");
const { find, cloneDeep, take } = require("lodash");
const { createCanvas, loadImage } = require("canvas");
// he 2 is ESM-only; Bun's require(esm) returns the module namespace (`he.decode`).
const he = require("he");
const TurndownService = require("turndown");
const Formatter = require('./GameFormatter')
const GameDB = require('../db/anygame.js')
const { trace, SpanStatusCode } = require("@opentelemetry/api");

const tracer = trace.getTracer("discord-bot:bgg");

const MAX_V2_TEXT_CHARS = 4000;
const MAX_V2_COMPONENTS = 40;
const MAX_MESSAGE_FILES = 10;
const MAX_COLLAPSIBLE_LABEL = 100;
const MAX_COLLAPSIBLE_DESCRIPTION = 100;
const BGG_ACCENT_COLOR = 0xff5100;
const ATTACHMENT_FETCH_TIMEOUT_MS = 5000;
const MAX_INLINE_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function truncateText(text, maxLength) {
  const str = String(text ?? "");
  if (maxLength <= 0) return "";
  if (str.length <= maxLength) return str;
  if (maxLength <= 3) return str.slice(0, maxLength);
  return `${str.slice(0, maxLength - 3)}...`;
}

function allocateTextBudgets(sections, totalBudget) {
  const normalized = sections
    .map((section) => ({
      ...section,
      text: String(section.text ?? "").trim(),
    }))
    .filter((section) => section.text.length > 0);

  if (normalized.length === 0 || totalBudget <= 0) return [];

  const totalLength = normalized.reduce((sum, s) => sum + s.text.length, 0);
  if (totalLength <= totalBudget) {
    return normalized;
  }

  // Water-filling: shorter sections keep their full content while longer
  // sections split the remaining character budget evenly.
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
      const text = truncateText(section.text, share);
      allocated[index] = { ...section, text };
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

function splitFilename(name) {
  const dot = name.lastIndexOf(".");
  if (dot > 0 && name.length - dot <= 10) {
    return { stem: name.slice(0, dot), ext: name.slice(dot) };
  }
  return { stem: name, ext: "" };
}

function fitFilename(stem, ext, maxLen = 80) {
  const maxStem = Math.max(1, maxLen - ext.length);
  return `${stem.slice(0, maxStem)}${ext}`;
}

function buildAttachmentFilename(url, index, usedNames) {
  let rawName = "";
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split("/").filter(Boolean).pop() || "";
    try {
      rawName = decodeURIComponent(segment);
    } catch {
      rawName = segment;
    }
  } catch {
    rawName = "";
  }

  let sanitized = rawName
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^\.+/, "");
  if (!sanitized) {
    sanitized = `attachment-${index + 1}`;
  }

  const { stem, ext } = splitFilename(sanitized);
  let candidate = fitFilename(stem, ext, 80);
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const prefix = `${suffix}-`;
    const maxStem = Math.max(1, 80 - prefix.length - ext.length);
    candidate = `${prefix}${stem.slice(0, maxStem)}${ext}`;
    suffix += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function isHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function positiveOrFallback(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? value : fallback;
}

function formatNumericStat(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "N/A";
  return num.toFixed(2);
}

function formatRange(min, max, suffix = "") {
  const hasMin = min !== undefined && min !== null && String(min) !== "" && Number(min) > 0;
  const hasMax = max !== undefined && max !== null && String(max) !== "" && Number(max) > 0;
  if (!hasMin && !hasMax) return "N/A";
  if (hasMin && hasMax && String(min) === String(max)) return `${min}${suffix}`;
  return `${hasMin ? min : "?"}–${hasMax ? max : "?"}${suffix}`;
}

class BoardGameGeek {
  constructor(gameId, discordClient, interaction) {
    this.gameId = gameId;
    this.discordClient = discordClient;
    this.interaction = interaction;
    this.embeds = [];
    this.components = [];
    this.attachments = [];
    this.otherAttachments = [];
  }

  static MAX_V2_TEXT_CHARS = MAX_V2_TEXT_CHARS;
  static MAX_V2_COMPONENTS = MAX_V2_COMPONENTS;
  static MAX_MESSAGE_FILES = MAX_MESSAGE_FILES;
  static MAX_COLLAPSIBLE_LABEL = MAX_COLLAPSIBLE_LABEL;
  static MAX_COLLAPSIBLE_DESCRIPTION = MAX_COLLAPSIBLE_DESCRIPTION;
  static ATTACHMENT_FETCH_TIMEOUT_MS = ATTACHMENT_FETCH_TIMEOUT_MS;
  static countV2Components = countV2Components;
  static countV2TextDisplayChars = countV2TextDisplayChars;
  static truncateText = truncateText;
  static allocateTextBudgets = allocateTextBudgets;
  static isHttpUrl = isHttpUrl;
  static formatNumericStat = formatNumericStat;
  static formatRange = formatRange;
  static positiveOrFallback = positiveOrFallback;

  static async CreateAndLoad(gameId, discordClient, interaction) {
    let bgg = new BoardGameGeek(gameId, discordClient, interaction);
    await bgg.LoadBggData();
    return bgg;
  }

  /** Same BGG payload `/game newgame` posts when a table is created. */
  static async loadNewGameDetails(gameId, discordClient, interaction) {
    const bgg = await this.CreateAndLoad(gameId, discordClient, interaction);
    await bgg.LoadEmbeds(this.DetailsEnum.ALLPLUS);
    return bgg;
  }

  // Discord autocomplete can only return choices, not a follow-up message.
  // A non-numeric value is rejected by command execute paths with the existing
  // "choose from the available options" reply if the user selects it.
  static SEARCH_UNAVAILABLE_CHOICE = Object.freeze({
    name: "BoardGameGeek search is unavailable. Try again.",
    value: "bgg-unavailable",
  });

  // Discord autocomplete expires around 3s. Abort before that so the
  // unavailable fallback can still be sent instead of "Loading options failed".
  static SEARCH_TIMEOUT_MS = 2500;

  static async Search(query, bggToken) {
    const resp = await fetch(
      `https://api.geekdo.com/xmlapi2/search.cgi?type=boardgame&query=${encodeURIComponent(query)}`,
      {
        headers: { 'Authorization': `Bearer ${bggToken}` },
        signal: AbortSignal.timeout(this.SEARCH_TIMEOUT_MS),
      }
    );
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`BGG search failed with HTTP ${resp.status}`);
    }
    const parser = new XMLParser({
      attributeNamePrefix: "",
      ignoreAttributes: false,
      removeNSPrefix: true,
      allowBooleanAttributes: true,
    });
    const parsed = parser.parse(text);
    let items = parsed.items?.item || [];
    if (!Array.isArray(items)) items = [items];

    items.sort((a, b) => (b.yearpublished?.value || 0) - (a.yearpublished?.value || 0));
    const top25 = items.slice(0, 25);
    top25.sort((a, b) => {
      const nameA = Array.isArray(a.name) ? (a.name.find(n => n.type === 'primary') || a.name[0])?.value : a.name?.value;
      const nameB = Array.isArray(b.name) ? (b.name.find(n => n.type === 'primary') || b.name[0])?.value : b.name?.value;
      return String(nameA || '').localeCompare(String(nameB || ''));
    });

    return top25.map((item) => {
      const names = Array.isArray(item.name) ? item.name : [item.name];
      const primary = names.find(n => n.type === 'primary') || names[0];
      return {
        name: `${he.decode(String(primary?.value || 'Unknown'))} (${item.yearpublished?.value || '?'})`.slice(0, 100),
        value: String(item.id),
      };
    });
  }

  /**
   * Shared BGG title autocomplete for /bgg, /lfg, /game newgame, addimage,
   * addlink, removeimage, and removelink. Uses the XML API with a token
   * instead of the HTML boardgamegeek.com/search path (Cloudflare 403).
   */
  static async respondAutocomplete(interaction, bggToken) {
    const search = interaction.options.getString("game");
    if (!search) {
      await interaction.respond([]);
      return;
    }
    try {
      await interaction.respond(await this.Search(search, bggToken));
    } catch (err) {
      interaction.client?.logger?.log?.(err, "error");
      await interaction.respond([this.SEARCH_UNAVAILABLE_CHOICE]);
    }
  }

  static DetailsEnum = {
    ALL: 'all',
    BASIC: 'basic',
    HISTORY: 'history',
    AWARDS: 'awards',
    ALLPLUS: 'allplus',
    LINKS: 'links',
    ALLEPHEMERAL: 'allephemeral',
    LINKSEPHMERAL: 'linksephemeral',
  }

  static isEphemeral(detailsType) {
    if (detailsType == BoardGameGeek.DetailsEnum.ALLEPHEMERAL ||
        detailsType == BoardGameGeek.DetailsEnum.LINKSEPHMERAL) 
    {
      return true
    }
    return false
  }

  async LoadBggData() {
    return tracer.startActiveSpan("bgg.fetch_data", async (span) => {
      span.setAttributes({
        "bgg.game_id": String(this.gameId),
        "bgg.url": `https://api.geekdo.com/xmlapi/boardgame/${this.gameId}?stats=1`,
      });
      try {
        let gameInfoResp = await fetch(
          `https://api.geekdo.com/xmlapi/boardgame/${this.gameId}?stats=1`,
          {
            headers: {
              'Authorization': `Bearer ${this.discordClient.config.BGGToken}`
            }
          }
        );
        span.setAttribute("http.response.status_code", gameInfoResp.status);
        const text = await gameInfoResp.text();
        const parser = new XMLParser({
          attributeNamePrefix: "",
          textNodeName: "text",
          ignoreAttributes: false,
          removeNSPrefix: true,
          allowBooleanAttributes: true,
        });
        this.gameInfo = parser.parse(text).boardgames.boardgame;

        const gameName = Array.isArray(this.gameInfo.name)
          ? find(this.gameInfo.name, { primary: "true" }).text
          : this.gameInfo.name.text;

        this.gameName = he.decode(gameName);
        span.setAttribute("bgg.game_name", this.gameName);
      } catch (err) {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  async LoadEmbeds(detailsType) {
    switch (detailsType) {
      case BoardGameGeek.DetailsEnum.BASIC:
        await this.GetGameImageEmbed()
        this.GetGameDescriptionEmbed()
        break;
      case BoardGameGeek.DetailsEnum.HISTORY:
        await this.GetGameImageEmbed()
        await this.GetHistoryEmbed()
        break;
      case BoardGameGeek.DetailsEnum.AWARDS:
        await this.GetGameImageEmbed()
        this.GetGameAwardsEmbed()
        break;
      case BoardGameGeek.DetailsEnum.LINKS:
      case BoardGameGeek.DetailsEnum.LINKSEPHMERAL:
        await this.GetGameImageEmbed()
        await this.GetUsefulLinksEmbed()
        break;
      case BoardGameGeek.DetailsEnum.ALLPLUS:
      case BoardGameGeek.DetailsEnum.ALLEPHEMERAL:
        await this.GetGameImageEmbed()
        this.GetGameDetailsEmbed()
        this.GetGameDescriptionEmbed()
        this.GetGameAwardsEmbed()
        await this.GetHistoryEmbed()
        await this.GetUsefulLinksEmbed()
        break;
      case BoardGameGeek.DetailsEnum.ALL:
      default:
        await this.GetGameImageEmbed()
        this.GetGameDetailsEmbed()
        this.GetGameDescriptionEmbed()
        this.GetGameAwardsEmbed()
        await this.GetHistoryEmbed()
        break;
    }
  }

  async LoadGameImageAttachment() {
    if (!this.gameInfo.image) {
      return null;
    }

    return tracer.startActiveSpan("bgg.load_image", async (span) => {
      span.setAttribute("bgg.image_url", this.gameInfo.image);
      try {
        const gameImage = await loadImage(this.gameInfo.image);
        const scaledWidth = 600;
        const canvas = createCanvas(scaledWidth, (scaledWidth / gameImage.width) * gameImage.height);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(gameImage, 0, 0, scaledWidth, (scaledWidth / gameImage.width) * gameImage.height);

        span.setAttributes({
          "bgg.image.original_width": gameImage.width,
          "bgg.image.original_height": gameImage.height,
        });

        const imageAttach = new AttachmentBuilder(
            canvas.toBuffer(),
            {name: `gameImage.png`}
        );

        // Explicitly free resources
        canvas.width = 1;
        canvas.height = 1;
        ctx.clearRect(0, 0, 1, 1);

        return imageAttach;
      } catch (err) {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  async GetGameImageEmbed() {
    const imageAttach = await this.LoadGameImageAttachment();
    if (!imageAttach) {
        const imageEmbed = new EmbedBuilder()
            .setTitle(this.gameName)
            .setURL(`https://boardgamegeek.com/boardgame/${this.gameId}`);
        this.embeds.push(imageEmbed);
        return;
    }

    this.attachments.push(imageAttach);
    const imageEmbed = new EmbedBuilder()
        .setTitle(this.gameName)
        .setURL(`https://boardgamegeek.com/boardgame/${this.gameId}`)
        .setImage(`attachment://gameImage.png`);
    this.embeds.push(imageEmbed);
  }

  GetGameDetailsEmbed() {
    //Embed 2 - Stats and Details
    let ranks = ""
    if (Array.isArray(this.gameInfo.statistics.ratings.ranks.rank)) {
      this.gameInfo.statistics.ratings.ranks.rank.forEach(r => {ranks += `\n**${he.decode(r.friendlyname)}:** ${r.value}`})
    } else {
      ranks += `\n**${he.decode(this.gameInfo.statistics.ratings.ranks.rank.friendlyname)}:** ${this.gameInfo.statistics.ratings.ranks.rank.value}`
    }
    let suggestedPlayers = ""
    const suggestedPlayerPoll = find(this.gameInfo.poll, {name: "suggested_numplayers"})
    if (suggestedPlayerPoll && suggestedPlayerPoll.results) {
      suggestedPlayerPoll.results.forEach(r => {
        r.result.sort((a, b) => b.numvotes - a.numvotes)
        suggestedPlayers += `\n**${r.numplayers}**: ${r.result[0].value}`
      })
    }
    
    // Helper function to ensure field values are valid (non-empty, max 1024 chars)
    const sanitizeFieldValue = (value, fallback = "N/A") => {
      if (!value || value.trim().length === 0) return fallback;
      return value.length > 1024 ? value.substring(0, 1021) + "..." : value;
    };
    // BGG link nodes (designer, publisher, mechanic, expansion, …) keep HTML
    // entities after XML parse, e.g. Tzolk&#039;in. Names/descriptions already decode.
    const decodeItemText = (item) => he.decode(String(item?.text ?? ""));
    const joinDecodedTexts = (items) => {
      if (!items) return null;
      const list = Array.isArray(items) ? items : [items];
      return list.map(decodeItemText).join("\n");
    };
    
    const detailEmbed = new EmbedBuilder().setTitle(`Details`).addFields(
      {
        name: "Game Data",
        value: sanitizeFieldValue(`**Published:** ${this.gameInfo.yearpublished || 'N/A'}\n**Players:** ${this.gameInfo.minplayers || '?'} - ${this.gameInfo.maxplayers || '?'}\n**Playing Time:** ${this.gameInfo.minplaytime || '?'} - ${this.gameInfo.maxplaytime || '?'}\n**Age:** ${this.gameInfo.age || '?'}+`),
        inline: true,
      },
      {
        name: `Ranks & Ratings`,
        value: sanitizeFieldValue(`**Average Rating:** ${this.gameInfo.statistics?.ratings?.average || 'N/A'}\n**Weight:** ${this.gameInfo.statistics?.ratings?.averageweight || 'N/A'}${ranks}`),
        inline: true,
      },
      {
        name: `Suggested Player Count`,
        value: sanitizeFieldValue(suggestedPlayers),
        inline: true,
      },
      {
        name: `Designer(s)`,
        value: sanitizeFieldValue(joinDecodedTexts(this.gameInfo.boardgamedesigner)),
        inline: true
      },
      {
        name: `Publisher(s)`,
        value: sanitizeFieldValue(joinDecodedTexts(this.gameInfo.boardgamepublisher)),
        inline: true
      }
    );
    if (this.gameInfo.boardgamemechanic) {
      detailEmbed.addFields(
        {
          name: `Mechanics`,
          value: sanitizeFieldValue(joinDecodedTexts(this.gameInfo.boardgamemechanic)),
          inline: true
        }
      );
    }
    if (this.gameInfo.boardgameexpansion) {
      const expansions = Array.isArray(this.gameInfo.boardgameexpansion)
        ? take(this.gameInfo.boardgameexpansion, 10)
        : [this.gameInfo.boardgameexpansion];
      const expansionsValue = sanitizeFieldValue(
        expansions
          .map((d) => `[${decodeItemText(d)}](https://boardgamegeek.com/boardgame/${d.objectid})`)
          .join("\n")
      );
      detailEmbed.addFields(
        {
          name: `Expansions`,
          value: expansionsValue,
          inline: true
        }
      )
    }
    this.embeds.push(detailEmbed);
  }

  GetGameDescriptionEmbed() {
    //Embed 3 - Description
    const turndownService = new TurndownService();
    const MAX_DESC = 2000;
    let description = turndownService.turndown(he.decode(this.gameInfo.description));
    if (description.length > MAX_DESC) {
      description = description.substring(0, MAX_DESC - 3) + "...";
    }
    const descriptionEmbed = new EmbedBuilder()
      .setTitle("Description")
      .setDescription(description);
    this.embeds.push(descriptionEmbed);
  }

  GetGameAwardsEmbed() {
    //Embed 4 - awards and honors
    // BGG XML with one honor parses as an object, not an array.
    if (this.gameInfo.boardgamehonor) {
      const honorsList = Array.isArray(this.gameInfo.boardgamehonor)
        ? this.gameInfo.boardgamehonor
        : [this.gameInfo.boardgamehonor];
      const MAX_DESC = 1024;
      let honors = "";
      for (const honor of honorsList) {
        const line = `${he.decode(honor.text)}\n`;
        if (honors.length + line.length > MAX_DESC - 3) {
          honors += "...";
          break;
        }
        honors += line;
      }
      const awardEmbed = new EmbedBuilder()
        .setTitle(`Awards and Honors`)
        .setDescription(honors);
      this.embeds.push(awardEmbed);
    }
  }

  async GetHistoryEmbed() {
    //Embed 5 - Local Data
    const local = await this.discordClient.queryGameData(this.interaction.guildId, 'game', {bggGameId: this.gameId})
    if (local && local.length > 0) {
      let history = ""
      local.forEach(game => {
        if (game.isdeleted) return
        if (game.winner != null && game.winner != ""){
          history += `**<#${game.id}>** - 👑 ${Formatter.winnerName(game, this.interaction.guild)}\n`
        } else {
          history += `**<#${game.id}>** - In Progress\n`  
        }
      });

      if (history.length > 0) {
        const MAX_DESC = 1024;
        if (history.length > MAX_DESC) {
          history = history.substring(0, MAX_DESC - 3) + "...";
        }
        const localEmbed = new EmbedBuilder()
          .setTitle(`${this.gameName} in ${this.interaction.guild.name}`)
          .setDescription(history)
        
        this.embeds.push(localEmbed)
      }
    }
  }

  async LoadUsefulLinks() {
    const linkData = Object.assign(
      {},
      cloneDeep(GameDB.defaultBGGGameData),
      await this.discordClient.getGameDataV2(this.interaction.guildId, 'bgg', this.gameId)
    );

    return linkData
  }

  async GetUsefulLinksEmbed() {
    const linkData = await this.LoadUsefulLinks()

    if (linkData.links.length > 0) {
      let links = "";
      linkData.links.forEach((link) => {
        links += `🔗 [${link.name}](${link.url})\n`;
      });
      const linkEmbed = new EmbedBuilder()
        .setTitle(`Useful Links`)
        .setDescription(links);
      this.embeds.push(linkEmbed);
    }

    if (linkData.attachments.length > 0) {
      linkData.attachments.forEach((attach) => {
        this.otherAttachments.push(attach.url)
      });
    }
  }

  _decodeList(items) {
    if (!items) return [];
    const list = Array.isArray(items) ? items : [items];
    return list
      .map((item) => he.decode(String(item?.text ?? "")).trim())
      .filter(Boolean);
  }

  _getRanksList() {
    const rawRanks = this.gameInfo?.statistics?.ratings?.ranks?.rank;
    if (!rawRanks) return [];
    const list = Array.isArray(rawRanks) ? rawRanks : [rawRanks];
    return list
      .filter((r) => r && r.friendlyname)
      .map((r) => ({
        name: r.name,
        friendlyName: he.decode(String(r.friendlyname)),
        value: String(r.value ?? "N/A"),
      }));
  }

  _getSuggestedPlayersLines() {
    const rawPoll = this.gameInfo?.poll;
    const polls = Array.isArray(rawPoll) ? rawPoll : rawPoll ? [rawPoll] : [];
    const suggestedPlayerPoll = find(polls, { name: "suggested_numplayers" });
    if (!suggestedPlayerPoll?.results) return [];
    const results = Array.isArray(suggestedPlayerPoll.results)
      ? suggestedPlayerPoll.results
      : [suggestedPlayerPoll.results];
    const lines = [];
    for (const r of results) {
      const votes = Array.isArray(r?.result) ? [...r.result] : r?.result ? [r.result] : [];
      if (votes.length === 0) continue;
      votes.sort((a, b) => Number(b.numvotes || 0) - Number(a.numvotes || 0));
      lines.push(`**${r.numplayers}:** ${votes[0].value}`);
    }
    return lines;
  }

  _buildHeaderMetadataText() {
    const parts = [];
    if (this.gameInfo?.yearpublished) {
      parts.push(`Published **${this.gameInfo.yearpublished}**`);
    }
    if (this.gameInfo?.age && Number(this.gameInfo.age) > 0) {
      parts.push(`Age **${this.gameInfo.age}+**`);
    }
    const designers = this._decodeList(this.gameInfo?.boardgamedesigner);
    const lines = [];
    if (parts.length > 0) {
      lines.push(parts.join("  ·  "));
    }
    if (designers.length > 0) {
      const shown = designers.slice(0, 3).join(", ");
      const extra = designers.length > 3 ? ` +${designers.length - 3} more` : "";
      lines.push(truncateText(`By ${shown}${extra}`, 180));
    }
    return lines.join("\n");
  }

  _buildStatsBarText() {
    const players = formatRange(this.gameInfo?.minplayers, this.gameInfo?.maxplayers);
    const playtime = formatRange(
      positiveOrFallback(this.gameInfo?.minplaytime, this.gameInfo?.playingtime),
      positiveOrFallback(this.gameInfo?.maxplaytime, this.gameInfo?.playingtime),
      " min"
    );
    const rating = formatNumericStat(this.gameInfo?.statistics?.ratings?.average);
    const weight = formatNumericStat(this.gameInfo?.statistics?.ratings?.averageweight);

    const ranks = this._getRanksList();
    const overallRank = ranks.find((r) => r.name === "boardgame") || ranks[0];
    const rankDisplay =
      overallRank && overallRank.value && overallRank.value !== "Not Ranked"
        ? `#${overallRank.value}`
        : "Unranked";

    const line1 = `👥 **Players:** ${players}  ·  ⏱️ **Time:** ${playtime}`;
    const line2 = `⭐ **Rating:** ${rating}  ·  🏆 **Rank:** ${rankDisplay}  ·  ⚖️ **Weight:** ${weight === "N/A" ? "N/A" : `${weight}/5`}`;
    return `${line1}\n${line2}`;
  }

  _buildDetailsAndCreditsText() {
    const blocks = [];
    const ranks = this._getRanksList();
    if (ranks.length > 0) {
      blocks.push(
        `**Ranks**\n${ranks.map((r) => `• ${r.friendlyName}: **${r.value}**`).join("\n")}`
      );
    }

    const suggested = this._getSuggestedPlayersLines();
    if (suggested.length > 0) {
      blocks.push(`**Suggested Player Count**\n${suggested.join("  ·  ")}`);
    }

    const designers = this._decodeList(this.gameInfo?.boardgamedesigner);
    if (designers.length > 0) {
      blocks.push(`**Designer(s):** ${designers.join(", ")}`);
    }

    const publishers = this._decodeList(this.gameInfo?.boardgamepublisher);
    if (publishers.length > 0) {
      blocks.push(`**Publisher(s):** ${publishers.slice(0, 8).join(", ")}${publishers.length > 8 ? ` (+${publishers.length - 8} more)` : ""}`);
    }

    const mechanics = this._decodeList(this.gameInfo?.boardgamemechanic);
    if (mechanics.length > 0) {
      blocks.push(`**Mechanics:** ${mechanics.join(", ")}`);
    }

    if (this.gameInfo?.boardgameexpansion) {
      const expansions = Array.isArray(this.gameInfo.boardgameexpansion)
        ? take(this.gameInfo.boardgameexpansion, 10)
        : [this.gameInfo.boardgameexpansion];
      const expLines = expansions
        .map((d) => `• [${he.decode(String(d?.text ?? ""))}](https://boardgamegeek.com/boardgame/${d.objectid})`)
        .join("\n");
      blocks.push(`**Expansions**\n${expLines}`);
    }

    return blocks.join("\n\n");
  }

  _buildDescriptionMarkdown() {
    if (!this.gameInfo?.description) return "";
    const turndownService = new TurndownService();
    return turndownService.turndown(he.decode(String(this.gameInfo.description))).trim();
  }

  _buildAwardsInfo() {
    if (!this.gameInfo?.boardgamehonor) return { count: 0, text: "" };
    const honorsList = Array.isArray(this.gameInfo.boardgamehonor)
      ? this.gameInfo.boardgamehonor
      : [this.gameInfo.boardgamehonor];
    const lines = honorsList
      .map((honor) => he.decode(String(honor?.text ?? "")).trim())
      .filter(Boolean);
    return {
      count: lines.length,
      text: lines.map((line) => `• ${line}`).join("\n"),
    };
  }

  async _buildHistoryInfo() {
    if (typeof this.discordClient?.queryGameData !== "function") {
      return { count: 0, text: "" };
    }
    const local = await this.discordClient.queryGameData(
      this.interaction.guildId,
      "game",
      { bggGameId: this.gameId }
    );
    if (!Array.isArray(local) || local.length === 0) {
      return { count: 0, text: "" };
    }
    const lines = [];
    for (const game of local) {
      if (game.isdeleted) continue;
      if (game.winner != null && game.winner !== "") {
        lines.push(`**<#${game.id}>** - 👑 ${Formatter.winnerName(game, this.interaction.guild)}`);
      } else {
        lines.push(`**<#${game.id}>** - In Progress`);
      }
    }
    return {
      count: lines.length,
      text: lines.join("\n"),
    };
  }

  /**
   * Build compact V2 metadata, stats bar, and collapsible detail sections
   * matching `/bgg` for reuse in `/lfg` Gather Interest panels.
   */
  async getV2SummaryData(sectionBudget = 2400) {
    const headerMeta = truncateText(this._buildHeaderMetadataText(), 220);
    const statsBar = truncateText(this._buildStatsBarText(), 400);
    const rawSections = [];

    const detailsText = this._buildDetailsAndCreditsText();
    if (detailsText.length > 0) {
      rawSections.push({
        label: "Details & Credits",
        description: "Ranks, suggested players, credits & expansions",
        text: detailsText,
      });
    }

    const descText = this._buildDescriptionMarkdown();
    if (descText.length > 0) {
      rawSections.push({
        label: "Description",
        description: "Full BoardGameGeek overview",
        text: descText,
      });
    }

    const awards = this._buildAwardsInfo();
    if (awards.count > 0) {
      rawSections.push({
        label: "Awards & Honors",
        description: truncateText(
          `${awards.count} ${awards.count === 1 ? "award/honor" : "awards & honors"}`,
          MAX_COLLAPSIBLE_DESCRIPTION
        ),
        text: awards.text,
      });
    }

    const history = await this._buildHistoryInfo();
    if (history.count > 0) {
      const guildName = this.interaction?.guild?.name;
      const label = guildName
        ? truncateText(`Play History in ${guildName}`, MAX_COLLAPSIBLE_LABEL)
        : "Server Play History";
      rawSections.push({
        label,
        description: truncateText(
          `${history.count} ${history.count === 1 ? "game" : "games"} played on this server`,
          MAX_COLLAPSIBLE_DESCRIPTION
        ),
        text: history.text,
      });
    }

    const sections = allocateTextBudgets(rawSections, sectionBudget).map((section) => ({
      label: truncateText(section.label, MAX_COLLAPSIBLE_LABEL),
      description: section.description
        ? truncateText(section.description, MAX_COLLAPSIBLE_DESCRIPTION)
        : null,
      text: section.text,
    }));

    return {
      headerMeta: headerMeta || null,
      statsBar: statsBar || null,
      sections,
    };
  }

  async LoadComponentsV2(detailsType = BoardGameGeek.DetailsEnum.ALL) {
    this.components = [];
    this.attachments = [];
    this.otherAttachments = [];

    const resolvedDetails = detailsType || BoardGameGeek.DetailsEnum.ALL;
    const isAllMode =
      resolvedDetails === BoardGameGeek.DetailsEnum.ALL ||
      resolvedDetails === BoardGameGeek.DetailsEnum.ALLPLUS ||
      resolvedDetails === BoardGameGeek.DetailsEnum.ALLEPHEMERAL;
    const includeLinks =
      resolvedDetails === BoardGameGeek.DetailsEnum.ALLPLUS ||
      resolvedDetails === BoardGameGeek.DetailsEnum.ALLEPHEMERAL ||
      resolvedDetails === BoardGameGeek.DetailsEnum.LINKS ||
      resolvedDetails === BoardGameGeek.DetailsEnum.LINKSEPHMERAL;
    const includeDescription =
      isAllMode || resolvedDetails === BoardGameGeek.DetailsEnum.BASIC;
    const includeAwards =
      isAllMode || resolvedDetails === BoardGameGeek.DetailsEnum.AWARDS;
    const includeHistory =
      isAllMode || resolvedDetails === BoardGameGeek.DetailsEnum.HISTORY;

    const bggUrl = `https://boardgamegeek.com/boardgame/${this.gameId}`;
    const usedAttachmentNames = new Set();

    const imageAttach = await this.LoadGameImageAttachment();
    if (imageAttach) {
      this.attachments.push(imageAttach);
      usedAttachmentNames.add("gameimage.png");
    }

    const container = new ContainerBuilder().setAccentColor(BGG_ACCENT_COLOR);

    // 1. Header Section (title + core metadata + thumbnail or BGG link button accessory)
    const safeGameName =
      String(this.gameName ?? "").trim() || `BoardGameGeek #${this.gameId}`;
    const maxTitleNameLength = Math.max(1, 300 - bggUrl.length - 7);
    const headerTitle = `## [${truncateText(safeGameName, maxTitleNameLength)}](${bggUrl})`;
    const headerMeta = truncateText(this._buildHeaderMetadataText(), 220);

    const headerSection = new SectionBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent(headerTitle)
    );
    let usedTextChars = headerTitle.length;

    if (headerMeta.length > 0) {
      headerSection.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(headerMeta)
      );
      usedTextChars += headerMeta.length;
    }

    if (imageAttach) {
      headerSection.setThumbnailAccessory(
        new ThumbnailBuilder()
          .setURL("attachment://gameImage.png")
          .setDescription(truncateText(safeGameName, 1024))
      );
    } else {
      headerSection.setButtonAccessory(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel("View on BGG")
          .setURL(bggUrl)
      );
    }

    container.addSectionComponents(headerSection);

    // 2. Compact Stats Bar (shown in full detail views)
    if (isAllMode) {
      const statsText = truncateText(this._buildStatsBarText(), 400);
      if (statsText.length > 0 && usedTextChars + statsText.length <= MAX_V2_TEXT_CHARS) {
        container
          .addSeparatorComponents(
            new SeparatorBuilder()
              .setDivider(true)
              .setSpacing(SeparatorSpacingSize.Small)
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(statsText)
          );
        usedTextChars += statsText.length;
      }
    }

    // 3. Gather secondary/collapsible sections & attachments
    const rawCollapsibleSections = [];
    let linkData = null;

    if (isAllMode) {
      const detailsText = this._buildDetailsAndCreditsText();
      if (detailsText.length > 0) {
        rawCollapsibleSections.push({
          label: "Details & Credits",
          description: "Ranks, suggested players, credits & expansions",
          expanded: false,
          text: detailsText,
        });
      }
    }

    if (includeDescription) {
      const descText = this._buildDescriptionMarkdown();
      if (descText.length > 0) {
        rawCollapsibleSections.push({
          label: "Description",
          description: "Full BoardGameGeek overview",
          expanded: resolvedDetails === BoardGameGeek.DetailsEnum.BASIC,
          text: descText,
        });
      }
    }

    if (includeAwards) {
      const awards = this._buildAwardsInfo();
      if (awards.count > 0) {
        rawCollapsibleSections.push({
          label: "Awards & Honors",
          description: truncateText(
            `${awards.count} ${awards.count === 1 ? "award/honor" : "awards & honors"}`,
            MAX_COLLAPSIBLE_DESCRIPTION
          ),
          expanded: resolvedDetails === BoardGameGeek.DetailsEnum.AWARDS,
          text: awards.text,
        });
      }
    }

    if (includeHistory) {
      const history = await this._buildHistoryInfo();
      if (history.count > 0) {
        const guildName = this.interaction?.guild?.name;
        const label = guildName
          ? truncateText(`Play History in ${guildName}`, MAX_COLLAPSIBLE_LABEL)
          : "Server Play History";
        rawCollapsibleSections.push({
          label,
          description: truncateText(
            `${history.count} ${history.count === 1 ? "game" : "games"} played on this server`,
            MAX_COLLAPSIBLE_DESCRIPTION
          ),
          expanded: resolvedDetails === BoardGameGeek.DetailsEnum.HISTORY,
          text: history.text,
        });
      }
    }

    if (includeLinks) {
      linkData = await this.LoadUsefulLinks();
      const links = Array.isArray(linkData?.links) ? linkData.links : [];
      if (links.length > 0) {
        const linksText = links
          .map((link) => `🔗 [${link.name}](${link.url})`)
          .join("\n");
        rawCollapsibleSections.push({
          label: "Useful Links",
          description: truncateText(
            `${links.length} saved ${links.length === 1 ? "link" : "links"}`,
            MAX_COLLAPSIBLE_DESCRIPTION
          ),
          expanded:
            resolvedDetails === BoardGameGeek.DetailsEnum.LINKS ||
            resolvedDetails === BoardGameGeek.DetailsEnum.LINKSEPHMERAL,
          text: linksText,
        });
      }
    }

    const remainingTextBudget = Math.max(0, MAX_V2_TEXT_CHARS - usedTextChars);
    const allocatedSections = allocateTextBudgets(
      rawCollapsibleSections,
      remainingTextBudget
    );

    if (allocatedSections.length > 0) {
      const collapsible = new CollapsibleBuilder();
      for (const section of allocatedSections) {
        // Reserve room within the 40-component cap (current + separator + collapsible + item text)
        const currentCount = countV2Components([container]);
        const projectedWithNext =
          currentCount +
          1 + // separator
          1 + // collapsible
          collapsible.items.length +
          1; // new TextDisplay inside item
        if (projectedWithNext > MAX_V2_COMPONENTS) break;

        const item = new CollapsibleItemBuilder()
          .setLabel(truncateText(section.label, MAX_COLLAPSIBLE_LABEL))
          .setExpanded(Boolean(section.expanded))
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(section.text)
          );
        if (section.description) {
          item.setDescription(
            truncateText(section.description, MAX_COLLAPSIBLE_DESCRIPTION)
          );
        }
        collapsible.addItems(item);
        usedTextChars += section.text.length;
      }

      if (collapsible.items.length > 0) {
        container
          .addSeparatorComponents(
            new SeparatorBuilder()
              .setDivider(true)
              .setSpacing(SeparatorSpacingSize.Small)
          )
          .addCollapsibleComponents(collapsible);
      }
    } else if (!isAllMode) {
      let emptyNote = "";
      if (resolvedDetails === BoardGameGeek.DetailsEnum.BASIC) {
        emptyNote = "-# No description available on BoardGameGeek.";
      } else if (resolvedDetails === BoardGameGeek.DetailsEnum.AWARDS) {
        emptyNote = "-# No awards or honors listed on BoardGameGeek.";
      } else if (resolvedDetails === BoardGameGeek.DetailsEnum.HISTORY) {
        emptyNote = "-# No server play history recorded yet.";
      } else if (
        includeLinks &&
        (!Array.isArray(linkData?.attachments) || linkData.attachments.length === 0)
      ) {
        emptyNote = "-# No useful links or attachments saved yet.";
      }

      if (
        emptyNote &&
        usedTextChars + emptyNote.length <= MAX_V2_TEXT_CHARS &&
        countV2Components([container]) + 2 <= MAX_V2_COMPONENTS
      ) {
        container
          .addSeparatorComponents(
            new SeparatorBuilder()
              .setDivider(true)
              .setSpacing(SeparatorSpacingSize.Small)
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(emptyNote)
          );
      }
    }

    // 4. Inline FileBuilder attachments (instead of separate follow-up messages where possible)
    if (includeLinks && Array.isArray(linkData?.attachments) && linkData.attachments.length > 0) {
      const validUrls = linkData.attachments
        .map((attach) => attach?.url)
        .filter((url) => isHttpUrl(url));

      const availableFileSlots = Math.max(0, MAX_MESSAGE_FILES - this.attachments.length);
      // One SeparatorBuilder is added to container before any inline files.
      const baseComponentCount = countV2Components([container]);
      const availableComponentSlots = Math.max(
        0,
        MAX_V2_COMPONENTS - (baseComponentCount + 1)
      );
      const inlineLimit = Math.min(availableFileSlots, availableComponentSlots);

      const inlineCandidates = validUrls.slice(0, inlineLimit);
      const overflowUrls = validUrls.slice(inlineLimit);

      const fetchedInline = await Promise.all(
        inlineCandidates.map(async (url, idx) => {
          try {
            const resp = await fetch(url, {
              signal: AbortSignal.timeout(BoardGameGeek.ATTACHMENT_FETCH_TIMEOUT_MS),
            });
            if (!resp.ok) {
              this.discordClient?.logger?.warn?.(
                `Skipping unreachable BGG attachment (${resp.status}): ${url}`
              );
              return null;
            }
            const contentLength = Number(resp.headers?.get?.("content-length"));
            if (Number.isFinite(contentLength) && contentLength > MAX_INLINE_ATTACHMENT_BYTES) {
              this.discordClient?.logger?.warn?.(
                `Skipping oversized BGG attachment (${contentLength} bytes): ${url}`
              );
              return null;
            }
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length > MAX_INLINE_ATTACHMENT_BYTES) {
              this.discordClient?.logger?.warn?.(
                `Skipping oversized BGG attachment (${buf.length} bytes): ${url}`
              );
              return null;
            }
            return { url, idx, buf };
          } catch (err) {
            this.discordClient?.logger?.warn?.(
              `Skipping failed BGG attachment (${err?.message || err}): ${url}`
            );
            return null;
          }
        })
      );

      const inlineFiles = [];
      for (const item of fetchedInline) {
        if (!item) continue;
        const filename = buildAttachmentFilename(
          item.url,
          item.idx,
          usedAttachmentNames
        );
        this.attachments.push(new AttachmentBuilder(item.buf, { name: filename }));
        inlineFiles.push(new FileBuilder().setURL(`attachment://${filename}`));
      }

      if (inlineFiles.length > 0) {
        container
          .addSeparatorComponents(
            new SeparatorBuilder()
              .setDivider(true)
              .setSpacing(SeparatorSpacingSize.Small)
          )
          .addFileComponents(...inlineFiles);
      }

      for (const url of overflowUrls) {
        this.otherAttachments.push(url);
      }
    }

    this.components = [container];
  }
}

module.exports = BoardGameGeek;