const {
  AttachmentBuilder,
  CollapsibleBuilder,
  CollapsibleItemBuilder,
  ContainerBuilder,
  EmbedBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder,
} = require("discord.js");
const Emoji = require("./EmojiAssitant");
const { sortBy, floor, isArray, find, shuffle } = require("lodash");
var AsciiTable = require("ascii-table");
const { createCanvas, Image, loadImage } = require("canvas");
const TableRenderer = require("./TableRenderer");
const GameIdentity = require("./GameIdentity");
const DiscordV2 = require("./DiscordV2");
const { trace, SpanStatusCode } = require("@opentelemetry/api");
const colorConvert = require("color-convert");

const STATUS_ACCENT_COLOR = 13502711;
const MAX_ACTION_BANNER_CHARS = 600;
const MAX_ADDITIONAL_EMBED_TEXT_CHARS = 800;
const MAX_MULTICARD_PER_EMBED = 24;
const MAX_EMBED_TITLE_CHARS = 256;
const MAX_EMBED_DESCRIPTION_CHARS = 4096;
const MAX_MULTICARD_DESCRIPTION_CHARS = 4000;
const MAX_MESSAGE_EMBED_CHARS = 6000;
const MAX_MESSAGE_EMBEDS = 10;
const MAX_MESSAGE_FILES = DiscordV2.MAX_MESSAGE_FILES;
const MAX_MEDIA_GALLERY_CARDS = 10;
const MAX_GALLERY_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_SINGLE_CARD_IMAGE_BYTES = MAX_GALLERY_TOTAL_BYTES;
const CARD_IMAGE_FETCH_TIMEOUT_MS = 5_000;
const CARD_IMAGE_FETCH_MAX_ATTEMPTS = 3;
const CARD_IMAGE_FETCH_BASE_DELAY_MS = 150;
const CARD_IMAGE_FETCH_CONCURRENCY = 2;
const CARD_IMAGE_CACHE_TTL_MS = 5 * 60 * 1000;
const CARD_IMAGE_FAILURE_CACHE_TTL_MS = 15 * 1000;
const CARD_IMAGE_CACHE_MAX_ENTRIES = 64;
const CARD_IMAGE_CACHE_MAX_BYTES = 24 * 1024 * 1024;

/**
 * Resolves a player color string to a format safe for Discord.js setColor().
 * Discord.js only accepts hex strings (#RRGGBB), integers, or its own named
 * enum — not CSS color names like "gold". This converts CSS named colors to
 * hex so they don't trigger color-convert's "Unable to convert" error.
 */
function resolveEmbedColor(color, defaultColor = 13502711) {
  if (!color) return defaultColor;
  if (/^#[0-9A-Fa-f]{3,6}$/.test(color)) return color;
  if (typeof color === "number") return color;
  try {
    const hex = colorConvert.keyword.hex(color.toLowerCase());
    return `#${hex}`;
  } catch (_) {
    return defaultColor;
  }
}

function resolveAccentColorInt(color, defaultColor = STATUS_ACCENT_COLOR) {
  const resolved = resolveEmbedColor(color, defaultColor);
  if (typeof resolved === "number" && Number.isInteger(resolved) && resolved >= 0 && resolved <= 0xffffff) {
    return resolved;
  }
  if (typeof resolved === "string" && /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(resolved)) {
    let hex = resolved.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split("")
        .map((ch) => ch + ch)
        .join("");
    }
    const parsed = Number.parseInt(hex, 16);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 0xffffff) {
      return parsed;
    }
  }
  return defaultColor;
}

const tracer = trace.getTracer("discord-bot:formatter");

const HiddenEnum = {
  "visible": "All counts are visible",
  "all": "All counts hidden",
  "hand": "Hand size hidden",
  "deck": "Deck size hidden",
}

class GameFormatter {
  static async GameStatusV2(gameData, guild, clientUserId) {
    // Check if teams exist to determine if we need a team column
    const hasTeams = gameData.teams && gameData.teams.length > 0;

    const columns = [
      { title: "Player" },
    ];

    // Add Team column if teams exist
    if (hasTeams) {
      columns.push({ title: "Team" });
    }

    columns.push({ title: "Score", options: { textAlign: "right" } });

    // Add token columns for each token in the game
    if (gameData.tokens && gameData.tokens.length > 0) {
      gameData.tokens.forEach(token => {
        // REMOVE the if(!token.isSecret) condition
        columns.push({
          title: token.name,
          options: { textAlign: "right" }
        });
      });
    }

    // Add cards column if needed
    if (gameData.decks && gameData.decks.length > 0) {
      columns.push({ title: "Cards in Hand", options: { textAlign: "right" } });
    }

    // Add Play Area column if any player has a play area (even if empty, to show the column)
    // or if the playToPlayArea setting is enabled.
    const showPlayAreaColumn = (gameData.players && gameData.players.some(p => p.playArea !== undefined)) || gameData.playToPlayArea;
    if (showPlayAreaColumn) {
      columns.push({ title: "Play Area", options: { textAlign: "right" } });
    }

    const Tricks = require("./gameLogic/tricks");
    const Turns = require("./gameLogic/turns");
    const activePlayerId = Turns.getActivePlayerId(gameData);
    const showTricksColumn = Tricks.isTricksActive(gameData);
    if (showTricksColumn) {
      columns.push({ title: "Tricks", options: { textAlign: "right" } });
    }

    const options = {
      borders: {
        table: { color: "#aaa", width: 1 },
      },
      fit: false, // Disable fit to prevent column scaling issues
      // title object removed here
      // cell object removed here
      header: {
        fontSize: 18,
        fontWeight: 'bold',
        textAlign: 'center',
        background: '#f0f0f0', // Corrected property name
        border: { bottom: { color: '#000', width: 2 } },
      },
      title: {
        text: `${GameIdentity.statusGameLabel(gameData)} Status${gameData.reverseOrder ? " (Turn Order Reversed)" : ""}`,
        fontSize: 24,
        fontFamily: 'Open Sans',
      },
      cell: {
        fontSize: 18,
        fontFamily: 'Open Sans',
        padding: 10,
      },
      fontFamily: 'Open Sans', // Default font for the table
      // options.row callback removed
    };
    const data = [];

    // Calculate Totals
    let totalCards = 0;
    let anyPlayerCardCountIsHidden = false;
    gameData.players.forEach((play) => {
      const playerCards = GameFormatter.CountCards(gameData, play);
      if (playerCards === '?') {
        anyPlayerCardCountIsHidden = true;
      } else {
        totalCards += Number(playerCards) || 0;
      }
    });
    if (anyPlayerCardCountIsHidden) {
      totalCards = '?';
    }

    const tokenTotals = {};
    if (gameData.tokens && gameData.tokens.length > 0) {
      gameData.tokens.forEach(token => {
        const tokenId = token.id;
        tokenTotals[tokenId] = 0;
        gameData.players.forEach(player => {
          tokenTotals[tokenId] += (player.tokens?.[tokenId] || 0);
        });
        if (token.isSecret && (!token.cap || token.cap === Infinity || token.cap === null)) {
          tokenTotals[tokenId] = '?';
        }
      });
    }

    // Process each player's data
    const orderedPlayers = sortBy(gameData.players, ["order"]);
    orderedPlayers.forEach((play) => {
      const name = guild.members.cache.get(play.userId)?.displayName;
      const isActiveTurn = activePlayerId !== null && String(play.userId) === activePlayerId;
      let rowData = [
        `${isActiveTurn ? "▶ " : ""}(${play.order + 1}) ${name ?? play.name ?? play.userId}`,
      ];

      // Add team name if teams exist
      if (hasTeams) {
        const playerTeam = gameData.teams.find(t => t.id === play.teamId);
        rowData.push(playerTeam ? playerTeam.name : '');
      }

      rowData.push(String(play.score)); // Ensure score is a string

      // Add token values
      if (gameData.tokens && gameData.tokens.length > 0) {
        gameData.tokens.forEach(token => {
          if (token.isSecret) {
            // Check if the current player is the bot
            if (play.userId === clientUserId) {
              const tokenCount = play.tokens?.[token.id] || 0;
              rowData.push(String(tokenCount)); // Ensure token count is a string
            } else {
              rowData.push('?'); // Show '?' for other players' secret tokens
            }
          } else {
            const tokenCount = play.tokens?.[token.id] || 0;
            rowData.push(String(tokenCount)); // Ensure token count is a string
          }
        });
      }

      // Add cards if needed
      if (gameData.decks && gameData.decks.length > 0) {
        const cards = GameFormatter.CountCards(gameData, play);
        rowData.push(String(cards)); // Ensure card count is a string
      }

      // Add Play Area card count if the column is present
      if (showPlayAreaColumn) { // Use the variable defined earlier
        const playAreaCount = play.playArea ? play.playArea.length : 0;
        rowData.push(String(playAreaCount));
      }

      if (showTricksColumn) {
        rowData.push(String(Tricks.tricksWonCount(gameData, play.userId)));
      }

      data.push(rowData);
    });

    
    const totalsRowData = ['Totals'];
    
    // Add empty team column in totals if teams exist
    if (hasTeams) {
      totalsRowData.push('');
    }
    
    totalsRowData.push(''); // Empty score column
    
    if (gameData.tokens && gameData.tokens.length > 0) {
      gameData.tokens.forEach(token => {
        const currentTotal = tokenTotals[token.id];
        let displayValue;
        if (currentTotal === '?') {
          displayValue = '?';
        } else if (token.cap && typeof token.cap === 'number' && isFinite(token.cap)) {
          displayValue = `${currentTotal} (of ${token.cap})`; // String
        } else {
          displayValue = String(currentTotal); // Ensure total is a string
        }
        totalsRowData.push(displayValue);
      });
    }
    let displayTotalCards = anyPlayerCardCountIsHidden ? '?' : String(totalCards); // Ensure total cards is a string
    if (gameData.decks && gameData.decks.length > 0) {
      totalsRowData.push(displayTotalCards);
    }

    // Add total for Play Area if the column is present
    if (showPlayAreaColumn) { // Use the variable defined earlier
      let totalPlayAreaCards = 0;
      gameData.players.forEach(p => {
        if (p.playArea) {
          totalPlayAreaCards += p.playArea.length;
        }
      });
      totalsRowData.push(String(totalPlayAreaCards));
    }

    if (showTricksColumn) {
      totalsRowData.push(String(Tricks.totalTricksWon(gameData)));
    }

    // Add to Data for CanvasTable
    data.push(totalsRowData.map(String));

    const processedData = data.map((currentRow, rowIndex) => {
        // Player data rows (indices 0 to gameData.players.length - 1)
        if (rowIndex < orderedPlayers.length) {
            const player = orderedPlayers[rowIndex]; // Get the current player
            const isActiveTurn = activePlayerId !== null && String(player.userId) === activePlayerId;
            const isEvenPlayerRow = rowIndex % 2 === 0;
            const playerRowBackground = isActiveTurn
              ? '#fff4cc'
              : (isEvenPlayerRow ? '#ffffff' : '#f9f9f9');
            return currentRow.map((cellValue, cellIndex) => {
                let cellProperties = {
                    value: String(cellValue == '' ? ' ' : cellValue),
                    background: playerRowBackground
                };
                if (isActiveTurn) {
                    cellProperties.fontWeight = 'bold';
                }
                // If this is the first cell (player name) and the player has a color
                if (cellIndex === 0 && player.color) {
                    cellProperties.color = player.color; // Set text color
                }
                // If this is the team column (second column when teams exist) and player has a team with a color
                if (hasTeams && cellIndex === 1 && player.teamId) {
                    const playerTeam = gameData.teams.find(t => t.id === player.teamId);
                    if (playerTeam && playerTeam.color) {
                        cellProperties.color = playerTeam.color; // Set team color
                    }
                }
                return cellProperties;
            });
        }
        // Totals row (last row)
        else {
            return currentRow.map(cellValue => ({
                value: String(cellValue),
                background: '#e0e0e0',
                fontWeight: 'bold'
            }));
        }
    });

    // Calculate actual required dimensions based on content
    const dimensions = TableRenderer.calculateRequiredDimensions(columns, processedData, options);

    const canvas = createCanvas(dimensions.canvasWidth, dimensions.canvasHeight);
    let ctx = canvas.getContext("2d");
    ctx.textDrawingMode = "glyph";

    const config = { columns, data: processedData, options };
    const tableRenderer = new TableRenderer(canvas, config);

    const attachment = await tracer.startActiveSpan("formatter.render game_status_table", async (span) => {
      span.setAttributes({
        "formatter.player_count": gameData.players.length,
        "formatter.canvas_width": dimensions.canvasWidth,
        "formatter.canvas_height": dimensions.canvasHeight,
      });
      try {
        await tableRenderer.generateTable();
        return new AttachmentBuilder(await tableRenderer.renderToBuffer(), { name: `status-table.png` });
      } catch (err) {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        throw err;
      } finally {
        span.end();
      }
    });

    const embeds = [];
    return {
      attachment,
      embed: embeds.length > 0 ? embeds[0] : null
    };
  }

  static async SecretStatusAnon(secretData, guild, gameData = null) {
    const newEmbed = new EmbedBuilder().setColor(0x360280).setTitle(`Anonymous Secrets`);
    const isSuperSecret = secretData.mode === 'super-secret';

    // For super-secret mode: find max length
    let maxLength = 0;
    if (isSuperSecret) {
      secretData.players.filter(p => p.hassecret).forEach((play) => {
        maxLength = Math.max(maxLength, play.secret.length);
      });
    }

    // Check if teams exist and are being used
    const hasTeams = gameData && gameData.teams && gameData.teams.length > 0;
    const playersHaveTeams = hasTeams && secretData.players.some(p => p.teamId);

    if (hasTeams && playersHaveTeams) {
      // Group secrets by team
      const teamGroups = {};
      const noTeamPlayers = [];

      secretData.players.filter(p => p.hassecret).forEach((player) => {
        if (player.teamId) {
          if (!teamGroups[player.teamId]) {
            teamGroups[player.teamId] = [];
          }
          teamGroups[player.teamId].push(player);
        } else {
          noTeamPlayers.push(player);
        }
      });

      // Display teams with shuffled secrets
      gameData.teams.forEach((team) => {
        if (teamGroups[team.id] && teamGroups[team.id].length > 0) {
          // Count duplicates within this team only (case-insensitive)
          const teamSecretCounts = {};
          if (isSuperSecret) {
            teamGroups[team.id].forEach((player) => {
              const lowerSecret = player.secret.toLowerCase();
              teamSecretCounts[lowerSecret] = (teamSecretCounts[lowerSecret] || 0) + 1;
            });
          }

          const teamSecrets = teamGroups[team.id].map((player) => {
            const secret = player.secret;
            if (isSuperSecret) {
              const paddedSecret = secret.padEnd(maxLength, ' ');
              const isDuplicate = teamSecretCounts[secret.toLowerCase()] > 1;
              return `${isDuplicate ? '⚠️ ' : ''}• ||${paddedSecret}||`;
            } else {
              return `• ${secret}`;
            }
          });

          const shuffledTeamSecrets = shuffle(teamSecrets);
          newEmbed.addFields({
            name: `${team.name}`,
            value: shuffledTeamSecrets.join('\n'),
          });
        }
      });

      // Display secrets from players without teams (shuffled)
      if (noTeamPlayers.length > 0) {
        // Count duplicates within no-team players only (case-insensitive)
        const noTeamSecretCounts = {};
        if (isSuperSecret) {
          noTeamPlayers.forEach((player) => {
            const lowerSecret = player.secret.toLowerCase();
            noTeamSecretCounts[lowerSecret] = (noTeamSecretCounts[lowerSecret] || 0) + 1;
          });
        }

        const noTeamSecrets = noTeamPlayers.map((player) => {
          const secret = player.secret;
          if (isSuperSecret) {
            const paddedSecret = secret.padEnd(maxLength, ' ');
            const isDuplicate = noTeamSecretCounts[secret.toLowerCase()] > 1;
            return `${isDuplicate ? '⚠️ ' : ''}• ||${paddedSecret}||`;
          } else {
            return `• ${secret}`;
          }
        });

        const shuffledNoTeamSecrets = shuffle(noTeamSecrets);
        newEmbed.addFields({
          name: `No Team`,
          value: shuffledNoTeamSecrets.join('\n'),
        });
      }
    } else {
      // Original behavior - no team grouping, count all duplicates (case-insensitive)
      const secretCounts = {};
      if (isSuperSecret) {
        secretData.players.filter(p => p.hassecret).forEach((play) => {
          const lowerSecret = play.secret.toLowerCase();
          secretCounts[lowerSecret] = (secretCounts[lowerSecret] || 0) + 1;
        });
      }

      const secrets = secretData.players.filter(p => p.hassecret).map(p => {
        const secret = p.secret;
        // Wrap in spoilers if super-secret mode
        if (isSuperSecret) {
          const paddedSecret = secret.padEnd(maxLength, ' ');
          const isDuplicate = secretCounts[secret.toLowerCase()] > 1;
          return `${isDuplicate ? '⚠️ ' : ''}• ||${paddedSecret}||`;
        } else {
          return `• ${secret}`;
        }
      });
      const shuffledSecrets = shuffle(secrets);

      if (shuffledSecrets.length > 0){
        newEmbed.setDescription(shuffledSecrets.join('\n'));
      } else {
        newEmbed.setDescription('No secrets to reveal.');
      }
    }

    return newEmbed;
  }

  static playerSecretHand(gameData, player) {
    const newEmbed = new EmbedBuilder()
      .setColor(13502711)
      .setTitle(`Your Current Information`)
      .setDescription(`**Current Game:** ${gameData.name}\n`);

    if (player.hands.main.length > 0) {
      let cardList = "";
      this.cardSort(player.hands.main).forEach((card) => {
        cardList += `${this.cardHandLine(card)}\n`;
      });
      newEmbed.addFields({ name: "Cards in Hand", value: cardList });
    }
    return newEmbed;
  }

  static MAX_MULTICARD_PER_EMBED = MAX_MULTICARD_PER_EMBED;
  static MAX_EMBED_TITLE_CHARS = MAX_EMBED_TITLE_CHARS;
  static MAX_EMBED_DESCRIPTION_CHARS = MAX_EMBED_DESCRIPTION_CHARS;
  static MAX_MULTICARD_DESCRIPTION_CHARS = MAX_MULTICARD_DESCRIPTION_CHARS;
  static MAX_MESSAGE_EMBED_CHARS = MAX_MESSAGE_EMBED_CHARS;
  static MAX_MESSAGE_EMBEDS = MAX_MESSAGE_EMBEDS;
  static MAX_MESSAGE_FILES = MAX_MESSAGE_FILES;
  static MAX_MEDIA_GALLERY_CARDS = MAX_MEDIA_GALLERY_CARDS;
  static MAX_GALLERY_TOTAL_BYTES = MAX_GALLERY_TOTAL_BYTES;
  static MAX_SINGLE_CARD_IMAGE_BYTES = MAX_SINGLE_CARD_IMAGE_BYTES;
  static CARD_IMAGE_FETCH_TIMEOUT_MS = CARD_IMAGE_FETCH_TIMEOUT_MS;
  static CARD_IMAGE_FETCH_MAX_ATTEMPTS = CARD_IMAGE_FETCH_MAX_ATTEMPTS;
  static CARD_IMAGE_FETCH_BASE_DELAY_MS = CARD_IMAGE_FETCH_BASE_DELAY_MS;
  static CARD_IMAGE_FETCH_CONCURRENCY = CARD_IMAGE_FETCH_CONCURRENCY;
  static CARD_IMAGE_CACHE_TTL_MS = CARD_IMAGE_CACHE_TTL_MS;
  static CARD_IMAGE_FAILURE_CACHE_TTL_MS = CARD_IMAGE_FAILURE_CACHE_TTL_MS;
  static CARD_IMAGE_CACHE_MAX_ENTRIES = CARD_IMAGE_CACHE_MAX_ENTRIES;
  static CARD_IMAGE_CACHE_MAX_BYTES = CARD_IMAGE_CACHE_MAX_BYTES;
  static _cardImageCache = new Map();
  static _cardImageCacheBytes = 0;
  static _cardImageFailureCache = new Map();
  static _cardImageInFlight = new Map();

  static clearCardImageCache() {
    this._cardImageCache.clear();
    this._cardImageCacheBytes = 0;
    this._cardImageFailureCache.clear();
    this._cardImageInFlight.clear();
  }

  static _getCachedCardImageFailure(url) {
    const entry = this._cardImageFailureCache.get(url);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this._cardImageFailureCache.delete(url);
      return null;
    }
    return entry.error;
  }

  static _setCachedCardImageFailure(url, error) {
    this._cardImageFailureCache.set(url, {
      error,
      expiresAt: Date.now() + this.CARD_IMAGE_FAILURE_CACHE_TTL_MS,
    });
    while (this._cardImageFailureCache.size > this.CARD_IMAGE_CACHE_MAX_ENTRIES) {
      const oldestKey = this._cardImageFailureCache.keys().next().value;
      if (oldestKey === undefined) break;
      this._cardImageFailureCache.delete(oldestKey);
    }
  }

  static _getCachedCardImageBuffer(url) {
    const entry = this._cardImageCache.get(url);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      this._cardImageCache.delete(url);
      this._cardImageCacheBytes = Math.max(0, this._cardImageCacheBytes - entry.size);
      return null;
    }
    // Refresh LRU position
    this._cardImageCache.delete(url);
    this._cardImageCache.set(url, entry);
    return entry.buffer;
  }

  static _setCachedCardImageBuffer(url, buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return;
    if (buffer.length > this.MAX_SINGLE_CARD_IMAGE_BYTES) {
      return;
    }
    const existing = this._cardImageCache.get(url);
    if (existing) {
      this._cardImageCache.delete(url);
      this._cardImageCacheBytes = Math.max(0, this._cardImageCacheBytes - existing.size);
    }
    this._cardImageCache.set(url, {
      buffer,
      size: buffer.length,
      expiresAt: Date.now() + this.CARD_IMAGE_CACHE_TTL_MS,
    });
    this._cardImageCacheBytes += buffer.length;

    while (
      this._cardImageCache.size > this.CARD_IMAGE_CACHE_MAX_ENTRIES ||
      this._cardImageCacheBytes > this.CARD_IMAGE_CACHE_MAX_BYTES
    ) {
      const oldestKey = this._cardImageCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this._cardImageCache.get(oldestKey);
      this._cardImageCache.delete(oldestKey);
      if (oldest) {
        this._cardImageCacheBytes = Math.max(0, this._cardImageCacheBytes - oldest.size);
      }
    }
  }

  static async _mapWithConcurrency(items, concurrency, worker) {
    const results = new Array(items.length);
    if (items.length === 0) return results;
    const limit = Math.max(1, Math.min(concurrency, items.length));
    let nextIndex = 0;
    let aborted = false;
    const runners = Array.from({ length: limit }, async () => {
      while (!aborted && nextIndex < items.length) {
        const current = nextIndex++;
        try {
          results[current] = await worker(items[current], current);
        } catch (err) {
          aborted = true;
          throw err;
        }
      }
    });
    await Promise.all(runners);
    return results;
  }

  static _v2Flags(ephemeral = false) {
    return ephemeral
      ? MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
      : MessageFlags.IsComponentsV2;
  }

  static _normalizeCardForDisplay(card) {
    return {
      name: card?.name || "(unnamed)",
      type: card?.type || "",
      value: card?.value ?? "",
      format: card?.format || "A",
      description: card?.description || "",
    };
  }

  static canRenderCardsAsMediaGallery(cards, options = {}) {
    const wantsGallery =
      options?.useMediaGallery === true ||
      options?.cardRevealStyle === "gallery";
    if (!wantsGallery) return false;
    if (
      !Array.isArray(cards) ||
      cards.length === 0 ||
      cards.length > this.MAX_MEDIA_GALLERY_CARDS
    ) {
      return false;
    }
    return cards.every((card) => DiscordV2.isHttpUrl(card?.url));
  }

  static _galleryAttachmentName(card, index) {
    const safeId = String(card?.id || "card")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 24);
    const extMatch = String(card?.url || "").match(
      /\.(png|jpe?g|gif|webp)(\?|$)/i
    );
    let ext = extMatch ? extMatch[1].toLowerCase() : "png";
    if (ext === "jpeg") ext = "jpg";
    return `card-${index}-${safeId || "image"}.${ext}`;
  }

  static async buildCardRevealMediaGallery(cards, startIndex = 0) {
    let totalBytes = 0;
    const buffers = await this._mapWithConcurrency(
      cards,
      this.CARD_IMAGE_FETCH_CONCURRENCY,
      async (card) => {
        const buffer = await this.fetchCardImageBuffer(String(card.url).trim());
        totalBytes += buffer.length;
        if (totalBytes > this.MAX_GALLERY_TOTAL_BYTES) {
          throw new Error(
            `Aggregate card image size (${totalBytes} bytes) exceeds MediaGallery limit (${this.MAX_GALLERY_TOTAL_BYTES} bytes)`
          );
        }
        return buffer;
      }
    );
    const gallery = new MediaGalleryBuilder();
    const files = [];
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const buffer = buffers[i];
      const display = this._normalizeCardForDisplay(card);
      const fileName = this._galleryAttachmentName(card, startIndex + i);
      files.push(new AttachmentBuilder(buffer, { name: fileName }));
      gallery.addItems(
        new MediaGalleryItemBuilder()
          .setURL(`attachment://${fileName}`)
          .setDescription(DiscordV2.truncateText(this.cardLongName(display), 1024))
      );
    }
    return { gallery, files, totalBytes };
  }

  static handInfoToReplyPayload(handInfo, { isEphemeral = true } = {}) {
    if (handInfo?.isV2 && Array.isArray(handInfo.components)) {
      const payload = {
        components: [...handInfo.components],
        flags: this._v2Flags(isEphemeral),
      };
      if (Array.isArray(handInfo.attachments) && handInfo.attachments.length > 0) {
        payload.files = [...handInfo.attachments];
      }
      return payload;
    }
    const payload = {
      embeds: [...(handInfo?.embeds || [])],
    };
    if (Array.isArray(handInfo?.attachments) && handInfo.attachments.length > 0) {
      payload.files = [...handInfo.attachments];
    }
    if (isEphemeral) {
      payload.flags = MessageFlags.Ephemeral;
    }
    return payload;
  }

  static async _buildPlayerSecretHandV2(gameData, player) {
    const zones = [];
    const mainCards = player.hands?.main ? this.cardSort(player.hands.main) : [];
    zones.push({
      key: "main",
      heading: "**Cards in Hand**",
      subtitle: null,
      cards: mainCards,
    });

    if (player.hands?.draft && player.hands.draft.length > 0) {
      zones.push({
        key: "draft",
        heading: "**Draft Cards**",
        subtitle: "*These are the cards you can draft from*",
        cards: this.cardSort(player.hands.draft),
      });
    }

    if (player.hands?.simultaneous && player.hands.simultaneous.length > 0) {
      zones.push({
        key: "simultaneous",
        heading: "**Selected for Simultaneous Play**",
        subtitle: "*These are the cards you have selected to play simultaneously*",
        cards: this.cardSort(player.hands.simultaneous),
      });
    }

    if (player.playArea && player.playArea.length > 0) {
      zones.push({
        key: "playArea",
        heading: "**Your Play Area**",
        subtitle: "Cards currently in your play area:",
        cards: [...player.playArea],
      });
    }

    const allCards = zones.flatMap((zone) => zone.cards);
    if (!this.canRenderCardsAsMediaGallery(allCards, { useMediaGallery: true })) {
      return null;
    }

    const zoneGalleries = [];
    let totalGalleryBytes = 0;
    try {
      let nextFileIndex = 0;
      for (const zone of zones) {
        if (zone.cards.length === 0) {
          zoneGalleries.push(null);
          continue;
        }
        const galleryData = await this.buildCardRevealMediaGallery(
          zone.cards,
          nextFileIndex
        );
        nextFileIndex += zone.cards.length;
        totalGalleryBytes += galleryData.totalBytes || 0;
        if (totalGalleryBytes > this.MAX_GALLERY_TOTAL_BYTES) {
          return null;
        }
        zoneGalleries.push(galleryData);
      }
    } catch (error) {
      console.error("Failed to fetch card images for MediaGallery; falling back to classic renderer.", error);
      return null;
    }

    const headerText = DiscordV2.truncateText(
      `### Your Current Information\n**Current Game:** ${gameData?.name ?? ""}`,
      500
    );
    const remainingTextBudget = Math.max(
      0,
      DiscordV2.MAX_V2_TEXT_CHARS - headerText.length
    );

    const rawSections = zones.map((zone) => {
      const prefixLines = [zone.heading];
      if (zone.subtitle) prefixLines.push(zone.subtitle);
      const cardLines =
        zone.cards.length > 0
          ? zone.cards.map((card) => this.cardHandLine(card))
          : ["*Empty*"];
      return {
        key: zone.key,
        text: [...prefixLines, ...cardLines].join("\n"),
        lineBoundary: true,
      };
    });

    const allocatedSections = DiscordV2.allocateTextBudgets(
      rawSections,
      remainingTextBudget
    );
    const allocatedByKey = new Map(
      allocatedSections.map((section) => [section.key, section.text])
    );

    const container = new ContainerBuilder()
      .setAccentColor(STATUS_ACCENT_COLOR)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText));
    const files = [];

    for (let i = 0; i < zones.length; i++) {
      const zone = zones[i];
      if (i > 0) {
        container.addSeparatorComponents(
          new SeparatorBuilder()
            .setDivider(true)
            .setSpacing(SeparatorSpacingSize.Small)
        );
      }
      const zoneText = allocatedByKey.get(zone.key);
      if (zoneText) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(zoneText)
        );
      }
      const galleryData = zoneGalleries[i];
      if (galleryData) {
        container.addMediaGalleryComponents(galleryData.gallery);
        files.push(...galleryData.files);
      }
    }

    const components = [container];
    if (
      files.length > DiscordV2.MAX_MESSAGE_FILES ||
      DiscordV2.countV2Components(components) > DiscordV2.MAX_V2_COMPONENTS ||
      DiscordV2.countV2TextDisplayChars(components) > DiscordV2.MAX_V2_TEXT_CHARS
    ) {
      return null;
    }

    return {
      isV2: true,
      components,
      embeds: [],
      attachments: files,
    };
  }

  static async playerSecretHandAndImages(gameData, player, options = {}) {
    if (
      options?.useMediaGallery === true ||
      options?.cardRevealStyle === "gallery"
    ) {
      const v2Result = await this._buildPlayerSecretHandV2(gameData, player);
      if (v2Result) {
        return v2Result;
      }
    }

    let results = {
      embeds: [],
      attachments: [],
    };

    //Player Hand
    const newEmbed = new EmbedBuilder()
      .setColor(13502711)
      .setTitle(`Your Current Information`)
      .setDescription(`**Current Game:** ${gameData.name}\n`);
    const mainHand = await this.genericHand(
      player,
      newEmbed,
      "main",
      "Cards in Hand"
    );
    if (mainHand) {
      results.attachments.push(mainHand);
    }
    results.embeds.push(newEmbed);

    //Draft Hand
    if (player.hands.draft && player.hands.draft.length > 0) {
      const draftEmbed = new EmbedBuilder()
        .setColor(13502711)
        .setTitle(`Draft Cards`)
        .setDescription(`*These are the cards you can draft from*`);
      const draftHand = await this.genericHand(
        player,
        draftEmbed,
        "draft",
        "Cards to Draft From"
      );
      if (draftHand) {
        results.attachments.push(draftHand);
      }
      results.embeds.push(draftEmbed);
    }

    //Simultaneous Hand
    if (player.hands.simultaneous && player.hands.simultaneous.length > 0) {
      const simultaneousEmbed = new EmbedBuilder()
        .setColor(13502711)
        .setTitle(`Selected for Simultaneous Play`)
        .setDescription(`*These are the cards you have selected to play simultaneously*`);
      const simultaneousHand = await this.genericHand(
        player,
        simultaneousEmbed,
        "simultaneous", 
        "Selected Cards"
      );
      if (simultaneousHand) {
        results.attachments.push(simultaneousHand);
      }
      results.embeds.push(simultaneousEmbed);
    }

    // Play Area Display
    if (player.playArea && player.playArea.length > 0) {
      const playAreaEmbed = new EmbedBuilder()
        .setColor(resolveEmbedColor(player.color, 13502711))
        .setTitle(`Your Play Area`)
        .setDescription(`Cards currently in your play area:`); // Initial description

      // Unlike hands, playArea cards are typically not sorted by suit/value but by order of play.
      // So, we pass player.playArea directly without this.cardSort().
      const playAreaAttachment = await this.genericCardZoneDisplay(
        player.playArea,
        playAreaEmbed,
        "Cards in Play Area", // This will be the field title within the embed
        "PlayArea"
      );

      if (playAreaAttachment) {
        results.attachments.push(playAreaAttachment);
      }
      results.embeds.push(playAreaEmbed);
    }

    return results;
  }

  /**
   * Formats a generic list of cards (e.g., hand, play area) into an embed,
   * adding text list and a composite image if cards have URLs.
   * @param {Array<Object>} cardArray - The array of card objects.
   * @param {EmbedBuilder} embed - The Discord EmbedBuilder to modify.
   * @param {String} fieldTitle - The title for the embed field listing the cards.
   * @param {String} imageAttachmentNamePrefix - Prefix for the image attachment name (e.g., "PlayArea", "Hand").
   * @returns {Promise<AttachmentBuilder|null>} The image attachment if created, otherwise null.
   */
  static async genericCardZoneDisplay(cardArray, embed, fieldTitle, imageAttachmentNamePrefix) {
    if (!cardArray || cardArray.length === 0) {
      embed.addFields({ name: fieldTitle, value: "Empty" });
      return null;
    }

    let hasImages = false;
    let cardListText = "";
    const imageUrls = [];

    // Sort cards first (assuming cardSort is applicable, might need to pass it or sort externally if not always by suit/value/name)
    // For playArea, original order is important, so we don't sort here. For hands, cardSort is used before calling.
    // If sorting is needed for other zones, it should be done before calling this function.
    cardArray.forEach((card) => {
      if (card.url) { // Assuming card.url is the image link
        hasImages = true;
        imageUrls.push(card.url);
      }
      const newCardInfo = `${this.cardHandLine(card)}\n`;

      if (cardListText.length + newCardInfo.length > 1020) { // Embed field value limit
        embed.addFields({ name: fieldTitle, value: cardListText });
        cardListText = ""; // Reset for next field if needed (though one field is typical)
        fieldTitle = `${fieldTitle} (cont.)`; // Indicate continuation
      }
      cardListText += newCardInfo;
    });

    if (cardListText) {
      embed.addFields({ name: fieldTitle, value: cardListText });
    }

    if (hasImages && imageUrls.length > 0) {
      const imageBuffer = await this.ImagefromUrlList(imageUrls);
      const attachmentName = `${imageAttachmentNamePrefix}-${Date.now()}.png`; // Add timestamp for uniqueness
      const attachment = new AttachmentBuilder(imageBuffer, { name: attachmentName });
      embed.setImage(`attachment://${attachmentName}`);
      return attachment;
    }
    return null;
  }

  static async genericHand(player, embed, handName, fieldTitle) {
    // This function now primarily acts as a wrapper for genericCardZoneDisplay for hands
    const handCards = player.hands[handName] ? this.cardSort(player.hands[handName]) : [];
    if (handCards.length === 0 && player.hands[handName] && player.hands[handName].length === 0) { // Explicitly check if hand exists but is empty
        embed.addFields({ name: fieldTitle, value: "Empty" });
        return null;
    }
    if (handCards.length === 0 && !player.hands[handName]) { // Hand type doesn't exist for player
        return null;
    }
    return await this.genericCardZoneDisplay(handCards, embed, fieldTitle, `${handName}Hand`);
  }

  static async ImagefromUrlList(imgList) {
    return tracer.startActiveSpan("formatter.render card_images", async (span) => {
      span.setAttribute("formatter.card_count", imgList.length);
      try {
        const cardsInFirstRow = Math.min(imgList.length, 6);
        const canvasWidth = cardsInFirstRow * 200;
        const cardWidth = 200;
        const fallbackCardHeight = 280;

        // Load images with bounded concurrency and retry/cache via fetchCardImageBuffer
        // for HTTP(S) URLs so transient host resets recover and a single failed URL
        // degrades to a placeholder instead of aborting the whole render.
        const cardImages = await this._mapWithConcurrency(
          imgList,
          this.CARD_IMAGE_FETCH_CONCURRENCY,
          async (url) => {
            try {
              if (DiscordV2.isHttpUrl(url)) {
                const buffer = await this.fetchCardImageBuffer(String(url).trim());
                return await loadImage(buffer);
              }
              return await loadImage(url);
            } catch (err) {
              console.error(`Failed to load card image: ${url}`, err);
              return null;
            }
          }
        );

        // Layout pass: calculate row boundaries to determine final canvas height
        let rowstart = 0;
        let rowend = 0;
        const layout = [];
        for (let i = 0; i < cardImages.length; i++) {
          const cardImage = cardImages[i];
          const cardHeight = cardImage ? (cardWidth / cardImage.width) * cardImage.height : fallbackCardHeight;
          const spot = i % 6;
          if (spot === 0) {
            rowstart = rowend;
          }
          if (rowstart + cardHeight > rowend) {
            rowend = rowstart + cardHeight;
          }
          layout.push({ rowstart, cardHeight });
        }

        const canvas = createCanvas(canvasWidth, Math.max(rowend, 1));
        const ctx = canvas.getContext("2d");

        // Draw pass (sequential canvas ops using pre-loaded images)
        for (let i = 0; i < cardImages.length; i++) {
          const { rowstart, cardHeight } = layout[i];
          const x = (i % 6) * cardWidth;
          if (cardImages[i]) {
            ctx.drawImage(cardImages[i], x, rowstart, cardWidth, cardHeight);
          } else {
            ctx.fillStyle = "#cccccc";
            ctx.fillRect(x, rowstart, cardWidth, cardHeight);
            ctx.fillStyle = "#000000";
            ctx.font = "16px Open Sans";
            ctx.textAlign = "center";
            ctx.fillText("No Image", x + cardWidth / 2, rowstart + cardHeight / 2);
          }
        }

        return canvas.toBuffer();
      } catch (err) {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  static winnerName(gameData, guild) {
    if (isArray(gameData.winner)){
      return gameData.winner.map((id) => guild.members.cache.get(id)?.displayName).join(" & ");
    } else {
      return guild.members.cache.get(gameData.winner)?.displayName;
    }
  }

  static escapeGameNameLinkText(name) {
    // Keep masked-link text from breaking Discord markdown: [text](url).
    return String(name ?? "").replace(/([\\`*_~|[\]<>])/g, "\\$1");
  }

  static async GameWinner(gameData, guild, channelId) {
    const newEmbed = new EmbedBuilder()
      .setColor(0xfff200)
      .setTitle(`👑 Congratulations ${this.winnerName(gameData, guild)} 👑`);

    if (channelId && guild?.id) {
      const linkText = this.escapeGameNameLinkText(gameData.name);
      // Embed descriptions hyperlink with [text](url), not [text](<url>).
      // Angle brackets are for suppressing previews in message content.
      const bggUrl = GameIdentity.bggBoardGameUrl(gameData.bggGameId);
      const gameName = bggUrl ? `[${linkText}](${bggUrl})` : linkText;
      newEmbed.setDescription(`For winning ${gameName} in <#${channelId}>`);
    } else {
      newEmbed.setDescription(`For winning ${gameData.name}`);
    }

    return newEmbed;
  }

  static async SecretStatus(secretData, guild, gameData = null) {
    const newEmbed = new EmbedBuilder().setColor(0x360280).setTitle(`Secrets`);
    const isSuperSecret = secretData.mode === 'super-secret';
    
    // For super-secret mode: find max length
    let maxLength = 0;
    if (isSuperSecret && secretData.isrevealed) {
      secretData.players.filter(p => p.hassecret).forEach((play) => {
        maxLength = Math.max(maxLength, play.secret.length);
      });
    }
    
    // Check if teams exist and are being used
    const hasTeams = gameData && gameData.teams && gameData.teams.length > 0;
    const playersHaveTeams = hasTeams && secretData.players.some(p => p.teamId);

    if (hasTeams && playersHaveTeams) {
      // Group secrets by team
      const teamGroups = {};
      const noTeamPlayers = [];

      secretData.players.forEach((play) => {
        if (play.teamId) {
          if (!teamGroups[play.teamId]) {
            teamGroups[play.teamId] = [];
          }
          teamGroups[play.teamId].push(play);
        } else {
          noTeamPlayers.push(play);
        }
      });

      // Display teams
      gameData.teams.forEach((team) => {
        if (teamGroups[team.id]) {
          // Count duplicates within this team only (case-insensitive)
          const teamSecretCounts = {};
          if (isSuperSecret && secretData.isrevealed) {
            teamGroups[team.id].filter(p => p.hassecret).forEach((play) => {
              const lowerSecret = play.secret.toLowerCase();
              teamSecretCounts[lowerSecret] = (teamSecretCounts[lowerSecret] || 0) + 1;
            });
          }

          const teamSecrets = teamGroups[team.id].map((play) => {
            const name = guild.members.cache.get(play.userId)?.displayName;
            let scrt = secretData.isrevealed
              ? play.secret
              : play.hassecret
              ? `*Secret hidden*`
              : `**No Secrets**`;
            
            // Wrap in spoilers if super-secret mode and revealed
            if (isSuperSecret && secretData.isrevealed && play.hassecret) {
              const paddedSecret = play.secret.padEnd(maxLength, ' ');
              const isDuplicate = teamSecretCounts[play.secret.toLowerCase()] > 1;
              scrt = `${isDuplicate ? '⚠️ ' : ''}||${paddedSecret}||`;
            }
            
            return `**${name ?? play.name ?? play.userId}:** ${scrt}`;
          }).join('\n');

          newEmbed.addFields({
            name: `${team.name}`,
            value: teamSecrets || 'No players',
          });
        }
      });

      // Display players without teams
      if (noTeamPlayers.length > 0) {
        // Count duplicates within no-team players only (case-insensitive)
        const noTeamSecretCounts = {};
        if (isSuperSecret && secretData.isrevealed) {
          noTeamPlayers.filter(p => p.hassecret).forEach((play) => {
            const lowerSecret = play.secret.toLowerCase();
            noTeamSecretCounts[lowerSecret] = (noTeamSecretCounts[lowerSecret] || 0) + 1;
          });
        }

        const noTeamSecrets = noTeamPlayers.map((play) => {
          const name = guild.members.cache.get(play.userId)?.displayName;
          let scrt = secretData.isrevealed
            ? play.secret
            : play.hassecret
            ? `*Secret hidden*`
            : `**No Secrets**`;
          
          // Wrap in spoilers if super-secret mode and revealed
          if (isSuperSecret && secretData.isrevealed && play.hassecret) {
            const paddedSecret = play.secret.padEnd(maxLength, ' ');
            const isDuplicate = noTeamSecretCounts[play.secret.toLowerCase()] > 1;
            scrt = `${isDuplicate ? '⚠️ ' : ''}||${paddedSecret}||`;
          }
          
          return `**${name ?? play.name ?? play.userId}:** ${scrt}`;
        }).join('\n');

        newEmbed.addFields({
          name: `No Team`,
          value: noTeamSecrets,
        });
      }
    } else {
      // Original behavior - no team grouping, count all duplicates (case-insensitive)
      const secretCounts = {};
      if (isSuperSecret && secretData.isrevealed) {
        secretData.players.filter(p => p.hassecret).forEach((play) => {
          const lowerSecret = play.secret.toLowerCase();
          secretCounts[lowerSecret] = (secretCounts[lowerSecret] || 0) + 1;
        });
      }

      secretData.players.forEach((play) => {
        const name = guild.members.cache.get(play.userId)?.displayName;
        let scrt = secretData.isrevealed
          ? play.secret
          : play.hassecret
          ? `*Secret hidden*`
          : `**No Secrets**`;
        
        // Wrap in spoilers if super-secret mode and revealed
        if (isSuperSecret && secretData.isrevealed && play.hassecret) {
          const paddedSecret = play.secret.padEnd(maxLength, ' ');
          const isDuplicate = secretCounts[play.secret.toLowerCase()] > 1;
          scrt = `${isDuplicate ? '⚠️ ' : ''}||${paddedSecret}||`;
        }
        
        newEmbed.addFields({
          name: `${name ?? play.name ?? play.userId}`,
          value: scrt,
        });
      });
    }

    return newEmbed;
  }

  static deckStatus(deckData) {
    const newEmbed = new EmbedBuilder()
      .setColor(13502711)
      .setTitle(`${deckData.name} deck`)
      .setDescription(
        `*started with ${deckData.allCards.length} cards*\n` + 
        `Shuffle style: ${deckData.shuffleStyle}\n` + 
        `Hidden info: ${HiddenEnum[deckData.hiddenInfo]}\n`
      );

    
    for (const pile in deckData.piles) {
      let noShow = (deckData.hiddenInfo == "all" || deckData.hiddenInfo == "deck") 
        && deckData.piles[pile].cards.length > 1
      newEmbed.addFields({
        name: `${pile} pile`,
        value: `${noShow ? '?' : deckData.piles[pile].cards.length} cards`,
        inline: true,
      });
    }

    return newEmbed;
  }

  static deckStatus2(gameData) {
    if (!gameData.decks || gameData.decks.length == 0) {
      return [];
    }
    if (gameData.decks.length == 1) {
      return [this.deckStatus(gameData.decks[0])];
    }

    let deckData = "";
    gameData.decks.forEach((deck) => {
      deckData += `• **${deck.name}** - `;
      
      for (const pile in deck.piles) {
        let noShow = (deck.hiddenInfo == "all" || deck.hiddenInfo == "deck")
          && deck.piles[pile].cards.length > 1
        deckData += `${pile} pile: ${noShow ? '?' : deck.piles[pile].cards.length} cards, `;
      }
      deckData += `\n`;
    });

    const newEmbed = new EmbedBuilder()
      .setColor(13502711)
      .setTitle(`${gameData.name} decks`)
      .setDescription(deckData);

    return [newEmbed];
  }

  // Hands (and other pick lists) sort by suit, then value, then name.
  // suit is sort-only and never shown. value is always used to sort, and is
  // shown to users only in format C. type is shown in formats A and B.
  static HAND_SORT_KEYS = ["suit", "value", "name"];
  static DISCORD_CHOICE_NAME_MAX = 100;
  static DISCORD_OPTION_DESCRIPTION_MAX = 100;

  // Choice names are the dropdown labels (100-char Discord max). They must
  // show the real cardShortName template AND call out sort fields.
  static CARD_FORMAT_CHOICES = [
    { name: "A - {name} of {type} (sort: suit hidden, value hidden)", value: "A" },
    { name: "B - {type}: {name} (sort: suit hidden, value hidden)", value: "B" },
    { name: "C - {value}: {name} (sort: suit hidden, value shown)", value: "C" },
  ];

  static CARD_FORMAT_OPTION_DESCRIPTION =
    "How the card is shown. Sort: suit (hidden), value (shown in C), name.";

  static cardSort(cardArry) {
    return sortBy(cardArry, this.HAND_SORT_KEYS);
  }

  static cardShortName(cardObj) {
    let cardStr = cardObj?.name ?? "";
    const type = typeof cardObj?.type === "string" ? cardObj.type : "";
    switch (cardObj?.format) {
      case "B":
        if (type.length > 0) {
          cardStr = `${type}: ${cardStr}`;
        }
        break;
      case "C":
        cardStr = `${cardObj.value}: ${cardStr}`;
        break;
      default:
        if (type.length > 0) {
          cardStr += ` of ${type}`;
        }
        break;
    }
    return cardStr;
  }

  static cardLongName(cardObj) {
    let cardStr = this.cardShortName(cardObj);
    if (typeof cardObj?.description === "string" && cardObj.description.length > 0) {
      cardStr += ` (${cardObj.description})`;
    }
    return cardStr;
  }

  // Same text shape as playerSecretHand / genericCardZoneDisplay / catalog show.
  static cardHandLine(card) {
    const display = {
      name: card?.name || "(unnamed)",
      type: card?.type || "",
      value: card?.value ?? "",
      format: card?.format || "A",
      description: card?.description || "",
    };
    const name = this.cardLongName(display);
    if (card?.url) {
      return `• ${name} [image](${card.url})`;
    }
    return `• ${name}`;
  }

  static oneCard(cardObj) {
    let cardStr = this.cardShortName(cardObj);

    const newEmbed = new EmbedBuilder().setColor(13502711).setTitle(cardStr);

    if (cardObj.description.length > 0) {
      newEmbed.setDescription(cardObj.description);
    }

    if (cardObj.url) {
      newEmbed.setImage(cardObj.url);
    }

    return newEmbed;
  }

  static async _fetchCardImageBufferUncached(url, options = {}) {
    if (!DiscordV2.isHttpUrl(url)) {
      const err = new Error(`Invalid card image URL: ${url}`);
      err.retryable = false;
      throw err;
    }

    const maxAttempts = Math.max(
      1,
      Number(options.maxAttempts ?? this.CARD_IMAGE_FETCH_MAX_ATTEMPTS) || 1
    );
    const timeoutMs = Math.max(
      1,
      Number(options.timeoutMs ?? this.CARD_IMAGE_FETCH_TIMEOUT_MS) ||
        CARD_IMAGE_FETCH_TIMEOUT_MS
    );
    const baseDelayMs = Math.max(
      0,
      Number(options.baseDelayMs ?? this.CARD_IMAGE_FETCH_BASE_DELAY_MS)
    );
    const maxBytes = Math.max(
      1,
      Number(options.maxBytes ?? this.MAX_SINGLE_CARD_IMAGE_BYTES) ||
        MAX_SINGLE_CARD_IMAGE_BYTES
    );
    const fetchImpl = options.fetchImpl || fetch;

    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchImpl(url, { signal: controller.signal });
        if (!res.ok) {
          const err = new Error(`Failed to fetch card image: ${res.status}`);
          err.status = res.status;
          err.retryable =
            res.status === 408 || res.status === 429 || res.status >= 500;
          throw err;
        }
        const contentType = res.headers?.get?.("content-type");
        if (typeof contentType === "string" && contentType.trim().length > 0) {
          const mime = contentType.split(";")[0].trim().toLowerCase();
          if (
            mime === "image/svg+xml" ||
            (!mime.startsWith("image/") && mime !== "application/octet-stream")
          ) {
            const err = new Error(
              `Unexpected content-type for card image: ${mime}`
            );
            err.retryable = false;
            throw err;
          }
        }
        const contentLengthHeader = res.headers?.get?.("content-length");
        if (contentLengthHeader) {
          const contentLength = Number(contentLengthHeader);
          if (Number.isFinite(contentLength) && contentLength > maxBytes) {
            const err = new Error(
              `Card image exceeds size limit (${contentLength} > ${maxBytes} bytes)`
            );
            err.retryable = false;
            throw err;
          }
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        if (!buffer.length) {
          const err = new Error("Empty card image");
          err.retryable = true;
          throw err;
        }
        if (buffer.length > maxBytes) {
          const err = new Error(
            `Card image exceeds size limit (${buffer.length} > ${maxBytes} bytes)`
          );
          err.retryable = false;
          throw err;
        }
        return buffer;
      } catch (err) {
        lastError = err;
        const isRetryable =
          err?.retryable !== false && err?.code !== "ERR_INVALID_URL";
        if (!isRetryable || attempt >= maxAttempts) {
          throw err;
        }
        const delayMs = baseDelayMs * 2 ** (attempt - 1);
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  static async fetchCardImageBuffer(url, options = {}) {
    const normalizedUrl = String(url || "").trim();
    const bypassCache = options?.bypassCache === true || Boolean(options?.fetchImpl);

    if (!bypassCache) {
      const cached = this._getCachedCardImageBuffer(normalizedUrl);
      if (cached) {
        return cached;
      }
      const cachedFailure = this._getCachedCardImageFailure(normalizedUrl);
      if (cachedFailure) {
        throw cachedFailure;
      }
      const inFlight = this._cardImageInFlight.get(normalizedUrl);
      if (inFlight) {
        return await inFlight;
      }
    }

    const fetchPromise = this._fetchCardImageBufferUncached(
      normalizedUrl,
      options
    ).then(
      (buffer) => {
        if (!bypassCache) {
          this._cardImageFailureCache.delete(normalizedUrl);
          this._setCachedCardImageBuffer(normalizedUrl, buffer);
        }
        return buffer;
      },
      (err) => {
        if (!bypassCache) {
          this._setCachedCardImageFailure(normalizedUrl, err);
        }
        throw err;
      }
    );

    if (!bypassCache) {
      this._cardImageInFlight.set(normalizedUrl, fetchPromise);
    }

    try {
      return await fetchPromise;
    } finally {
      if (!bypassCache && this._cardImageInFlight.get(normalizedUrl) === fetchPromise) {
        this._cardImageInFlight.delete(normalizedUrl);
      }
    }
  }

  // Public card replies should attach the original image as a Discord file.
  // External setImage(url) embeds often fail to render in a channel that
  // already has a pinned live-status message with large attachments.
  // If the download fails, keep the URL embed instead of a placeholder PNG.
  static async oneCardReplyParts(cardObj) {
    const embed = this.oneCard(cardObj);
    const files = [];
    if (!cardObj?.url) {
      return { embed, files };
    }
    try {
      const safeId = String(cardObj.id || 'image').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
      const extMatch = String(cardObj.url).match(/\.(png|jpe?g|gif|webp)(\?|$)/i);
      let ext = extMatch ? extMatch[1].toLowerCase() : 'png';
      if (ext === 'jpeg') ext = 'jpg';
      const fileName = `played-card-${safeId || 'image'}.${ext}`;
      const buffer = await this.fetchCardImageBuffer(cardObj.url);
      files.push(new AttachmentBuilder(buffer, { name: fileName }));
      embed.setImage(`attachment://${fileName}`);
    } catch (error) {
      console.error('Failed to attach card image; keeping URL embed.', error);
    }
    return { embed, files };
  }

  static async buildOneCardReply(cardObj, options = {}) {
    const {
      cardRevealStyle,
      useMediaGallery,
      headerText = null,
      isEphemeral = false,
      color = STATUS_ACCENT_COLOR,
    } = options;

    if (
      this.canRenderCardsAsMediaGallery([cardObj], {
        cardRevealStyle,
        useMediaGallery,
      })
    ) {
      try {
        const { gallery, files } = await this.buildCardRevealMediaGallery([cardObj]);
        const display = this._normalizeCardForDisplay(cardObj);
        const shortName = this.cardShortName(display);
        const parts = [];
        if (headerText) parts.push(headerText);
        parts.push(`### ${shortName}`);
        if (display.description.length > 0) {
          parts.push(display.description);
        }
        const text = DiscordV2.truncateText(
          parts.join("\n"),
          DiscordV2.MAX_V2_TEXT_CHARS
        );
        const container = new ContainerBuilder()
          .setAccentColor(resolveAccentColorInt(color))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(text))
          .addMediaGalleryComponents(gallery);

        return {
          components: [container],
          files,
          flags: this._v2Flags(isEphemeral),
        };
      } catch (error) {
        console.error("Failed to fetch card image for MediaGallery; falling back to classic renderer.", error);
      }
    }

    const cardMedia = await this.oneCardReplyParts(cardObj);
    const payload = {
      embeds: [cardMedia.embed],
    };
    if (headerText) {
      payload.content = headerText;
    }
    if (cardMedia.files.length > 0) {
      payload.files = [...cardMedia.files];
    }
    if (isEphemeral) {
      payload.flags = MessageFlags.Ephemeral;
    }
    return payload;
  }

  static async buildMultiCardReply(cardArry, title, options = {}) {
    const {
      cardRevealStyle,
      useMediaGallery,
      headerText = null,
      isEphemeral = false,
      color = STATUS_ACCENT_COLOR,
    } = options;

    if (
      this.canRenderCardsAsMediaGallery(cardArry, {
        cardRevealStyle,
        useMediaGallery,
      })
    ) {
      try {
        const { gallery, files } = await this.buildCardRevealMediaGallery(cardArry);
        const heading = headerText ? `${headerText}\n### ${title}` : `### ${title}`;
        const cardLines = cardArry.map((card) => {
          const display = this._normalizeCardForDisplay(card);
          return display.description.length > 0
            ? `• ${this.cardLongName(display)} - ${display.description}`
            : `• ${this.cardLongName(display)}`;
        });

        const truncatedHeading = DiscordV2.truncateText(
          heading,
          Math.min(500, DiscordV2.MAX_V2_TEXT_CHARS)
        );
        const remainingBudget = Math.max(
          0,
          DiscordV2.MAX_V2_TEXT_CHARS - truncatedHeading.length - 1
        );
        const listText = DiscordV2.truncateLines(cardLines, remainingBudget);
        const content = listText ? `${truncatedHeading}\n${listText}` : truncatedHeading;

        const container = new ContainerBuilder()
          .setAccentColor(resolveAccentColorInt(color))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
          .addMediaGalleryComponents(gallery);

        return {
          components: [container],
          files,
          flags: this._v2Flags(isEphemeral),
        };
      } catch (error) {
        console.error("Failed to fetch card images for MediaGallery; falling back to classic renderer.", error);
      }
    }

    const [embeds, attachments] = await this.multiCard(cardArry, title);
    if (embeds.length === 0 && attachments.length === 0 && !headerText) {
      return null;
    }
    const payload = {
      embeds: [...embeds],
    };
    if (headerText) {
      payload.content = headerText;
    }
    if (attachments.length > 0) {
      payload.files = [...attachments];
    }
    if (isEphemeral) {
      payload.flags = MessageFlags.Ephemeral;
    }
    return payload;
  }

  static async buildCardZoneReply(cardArray, options = {}) {
    const {
      title = "Cards",
      description = null,
      fieldTitle = "Cards",
      attachmentPrefix = "CardZone",
      color = STATUS_ACCENT_COLOR,
      cardRevealStyle,
      useMediaGallery,
      isEphemeral = false,
    } = options;

    if (
      this.canRenderCardsAsMediaGallery(cardArray, {
        cardRevealStyle,
        useMediaGallery,
      })
    ) {
      try {
        const { gallery, files } = await this.buildCardRevealMediaGallery(cardArray);
        const headerParts = [`### ${title}`];
        if (description) headerParts.push(description);
        const header = DiscordV2.truncateText(
          headerParts.join("\n"),
          Math.min(500, DiscordV2.MAX_V2_TEXT_CHARS)
        );
        const cardLines = cardArray.map((card) => this.cardHandLine(card));
        const remainingBudget = Math.max(
          0,
          DiscordV2.MAX_V2_TEXT_CHARS - header.length - 1
        );
        const listText = DiscordV2.truncateLines(cardLines, remainingBudget);
        const content = listText ? `${header}\n${listText}` : header;

        const container = new ContainerBuilder()
          .setAccentColor(resolveAccentColorInt(color))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(content))
          .addMediaGalleryComponents(gallery);

        return {
          components: [container],
          files,
          flags: this._v2Flags(isEphemeral),
        };
      } catch (error) {
        console.error("Failed to fetch card images for MediaGallery; falling back to classic renderer.", error);
      }
    }

    const embed = new EmbedBuilder()
      .setColor(resolveEmbedColor(color, STATUS_ACCENT_COLOR))
      .setTitle(title);
    if (description) {
      embed.setDescription(description);
    }
    const attachment = await this.genericCardZoneDisplay(
      cardArray,
      embed,
      fieldTitle,
      attachmentPrefix
    );
    const payload = {
      embeds: [embed],
    };
    if (attachment) {
      payload.files = [attachment];
    }
    if (isEphemeral) {
      payload.flags = MessageFlags.Ephemeral;
    }
    return payload;
  }

  static async multiCard(cardArry, title) {
    if (!Array.isArray(cardArry) || cardArry.length === 0) {
      return [[], []];
    }

    const embeds = [];
    const attachments = [];
    const prefix = "Cards: \n";
    const maxDescriptionChars = Math.min(
      this.MAX_MULTICARD_DESCRIPTION_CHARS,
      this.MAX_EMBED_DESCRIPTION_CHARS
    );
    const maxLineChars = Math.max(1, maxDescriptionChars - prefix.length);
    const safeTitle = title
      ? DiscordV2.truncateText(String(title), this.MAX_EMBED_TITLE_CHARS)
      : null;

    let imgList = [];
    let description = "";
    let chunkCount = 0;

    const flushChunk = async () => {
      const chunkNumber = embeds.length + 1;
      const newEmbed = new EmbedBuilder()
        .setColor(13502711)
        .setDescription(`${prefix}${description}`);
      if (safeTitle) {
        newEmbed.setTitle(safeTitle);
      }
      embeds.push(newEmbed);

      if (imgList.length > 0) {
        const newAttach = new AttachmentBuilder(
          await this.ImagefromUrlList(imgList),
          { name: `multiCard-${chunkNumber}.png` }
        );
        attachments.push(newAttach);
        imgList = [];
      }
      description = "";
      chunkCount = 0;
    };

    for (let i = 0; i < cardArry.length; i++) {
      const card = cardArry[i];
      const display = this._normalizeCardForDisplay(card);
      let line =
        display.description.length > 0
          ? `• ${this.cardLongName(display)} - ${display.description}\n`
          : `• ${this.cardLongName(display)}\n`;

      if (line.length > maxLineChars) {
        line = `${DiscordV2.truncateText(line.trimEnd(), Math.max(1, maxLineChars - 1))}\n`;
      }

      if (
        chunkCount > 0 &&
        (chunkCount >= this.MAX_MULTICARD_PER_EMBED ||
          prefix.length + description.length + line.length > maxDescriptionChars)
      ) {
        await flushChunk();
      }

      if (card?.url) {
        imgList.push(card.url);
      }
      description += line;
      chunkCount += 1;
    }

    if (chunkCount > 0) {
      await flushChunk();
    }

    return [embeds, attachments];
  }

  static _embedCharCount(embed) {
    const raw = typeof embed?.toJSON === "function" ? embed.toJSON() : embed;
    if (!raw || typeof raw !== "object") {
      return 0;
    }
    let total = 0;
    if (typeof raw.title === "string") total += raw.title.length;
    if (typeof raw.description === "string") total += raw.description.length;
    if (typeof raw.footer?.text === "string") total += raw.footer.text.length;
    if (typeof raw.author?.name === "string") total += raw.author.name.length;
    if (Array.isArray(raw.fields)) {
      for (const field of raw.fields) {
        if (typeof field?.name === "string") total += field.name.length;
        if (typeof field?.value === "string") total += field.value.length;
      }
    }
    return total;
  }

  /**
   * Discord rejects a follow-up with no content, embeds, or files (50006).
   * multiCard([]) returns [[], []], so callers must skip or supply content.
   */
  static cardDisplayMessage(cardDisplay) {
    const embeds = Array.isArray(cardDisplay?.[0]) ? [...cardDisplay[0]] : [];
    const files = Array.isArray(cardDisplay?.[1]) ? [...cardDisplay[1]] : [];
    if (embeds.length === 0 && files.length === 0) {
      return null;
    }
    return { embeds, files };
  }

  /**
   * Splits a [embeds, files] card display into Discord-safe message batches
   * honoring the 6,000 combined embed-character limit, 10 embeds, and 10 files
   * per message while keeping each chunk's attachment paired with its embed.
   */
  static batchCardDisplayMessages(cardDisplay) {
    const display = this.cardDisplayMessage(cardDisplay);
    if (!display) {
      return [];
    }

    if (display.embeds.length === 0) {
      const batches = [];
      for (let i = 0; i < display.files.length; i += this.MAX_MESSAGE_FILES) {
        batches.push({
          embeds: [],
          files: display.files.slice(i, i + this.MAX_MESSAGE_FILES),
        });
      }
      return batches;
    }

    const filesByEmbedIndex = new Map();
    const unpairedFiles = [];
    const usedFileIndices = new Set();

    // 1. Pair files explicitly referenced via attachment:// in embed image/thumbnail
    for (let eIdx = 0; eIdx < display.embeds.length; eIdx++) {
      const raw =
        typeof display.embeds[eIdx]?.toJSON === "function"
          ? display.embeds[eIdx].toJSON()
          : display.embeds[eIdx];
      const urls = [raw?.image?.url, raw?.thumbnail?.url].filter(
        (u) => typeof u === "string" && u.startsWith("attachment://")
      );
      for (const url of urls) {
        const fileName = url.slice("attachment://".length);
        const fIdx = display.files.findIndex(
          (f, idx) => !usedFileIndices.has(idx) && f?.name === fileName
        );
        if (fIdx !== -1) {
          usedFileIndices.add(fIdx);
          if (!filesByEmbedIndex.has(eIdx)) filesByEmbedIndex.set(eIdx, []);
          filesByEmbedIndex.get(eIdx).push(display.files[fIdx]);
        }
      }
    }

    // 2. Pair multiCard-<n>.png files with their 1-based chunk embed
    for (let fIdx = 0; fIdx < display.files.length; fIdx++) {
      if (usedFileIndices.has(fIdx)) continue;
      const file = display.files[fIdx];
      const match =
        typeof file?.name === "string"
          ? file.name.match(/^multiCard-(\d+)\.png$/)
          : null;
      if (match) {
        const eIdx = Number.parseInt(match[1], 10) - 1;
        if (eIdx >= 0 && eIdx < display.embeds.length) {
          usedFileIndices.add(fIdx);
          if (!filesByEmbedIndex.has(eIdx)) filesByEmbedIndex.set(eIdx, []);
          filesByEmbedIndex.get(eIdx).push(file);
        }
      }
    }

    // 3. Remaining files: pair 1:1 if counts match and nothing was paired yet,
    // otherwise distribute across batches up to MAX_MESSAGE_FILES
    const remainingFileIndices = [];
    for (let fIdx = 0; fIdx < display.files.length; fIdx++) {
      if (!usedFileIndices.has(fIdx)) remainingFileIndices.push(fIdx);
    }
    if (
      filesByEmbedIndex.size === 0 &&
      remainingFileIndices.length === display.embeds.length
    ) {
      for (let i = 0; i < remainingFileIndices.length; i++) {
        filesByEmbedIndex.set(i, [display.files[remainingFileIndices[i]]]);
      }
    } else {
      for (const fIdx of remainingFileIndices) {
        unpairedFiles.push(display.files[fIdx]);
      }
    }

    const batches = [];
    let currentEmbeds = [];
    let currentFiles = [];
    let currentChars = 0;

    for (let eIdx = 0; eIdx < display.embeds.length; eIdx++) {
      const embed = display.embeds[eIdx];
      const embedChars = this._embedCharCount(embed);
      const pairedFiles = filesByEmbedIndex.get(eIdx) || [];

      const wouldExceedChars =
        currentEmbeds.length > 0 &&
        currentChars + embedChars > this.MAX_MESSAGE_EMBED_CHARS;
      const wouldExceedEmbeds = currentEmbeds.length >= this.MAX_MESSAGE_EMBEDS;
      const wouldExceedFiles =
        currentEmbeds.length > 0 &&
        currentFiles.length + pairedFiles.length > this.MAX_MESSAGE_FILES;

      if (wouldExceedChars || wouldExceedEmbeds || wouldExceedFiles) {
        batches.push({ embeds: currentEmbeds, files: currentFiles });
        currentEmbeds = [];
        currentFiles = [];
        currentChars = 0;
      }

      currentEmbeds.push(embed);
      currentFiles.push(...pairedFiles);
      currentChars += embedChars;
    }

    if (currentEmbeds.length > 0 || currentFiles.length > 0) {
      batches.push({ embeds: currentEmbeds, files: currentFiles });
    }

    let unpairedIdx = 0;
    for (const batch of batches) {
      while (
        unpairedIdx < unpairedFiles.length &&
        batch.files.length < this.MAX_MESSAGE_FILES
      ) {
        batch.files.push(unpairedFiles[unpairedIdx++]);
      }
    }
    while (unpairedIdx < unpairedFiles.length) {
      batches.push({
        embeds: [],
        files: unpairedFiles.slice(
          unpairedIdx,
          unpairedIdx + this.MAX_MESSAGE_FILES
        ),
      });
      unpairedIdx += this.MAX_MESSAGE_FILES;
    }

    return batches;
  }

  static async followUpCardDisplay(interaction, cardDisplay, extra = {}) {
    const batches = this.batchCardDisplayMessages(cardDisplay);
    if (batches.length === 0) {
      return false;
    }
    for (let i = 0; i < batches.length; i++) {
      const batchExtra =
        i === 0
          ? extra
          : Object.fromEntries(
              Object.entries(extra).filter(([key]) => key !== "content")
            );
      await interaction.followUp({ ...batches[i], ...batchExtra });
    }
    return true;
  }

  static handEmbed(playerData, guildName, channelName) {
    const cardsEmbed = new EmbedBuilder()
      .setColor(13928716)
      .setTitle(`All cards in hand in #${channelName} at ${guildName}`)
      .setTimestamp();
    playerData.hands.forEach((element) => {
      if (element.cards.length > 0) {
        cardsEmbed.addFields({
          name: `From ${element.deck} deck`,
          value: element.cards.sort().join("\n"),
        });
      } else {
        cardsEmbed.addFields({
          name: `From ${element.deck} deck`,
          value: "No cards",
        });
      }
    });
    return cardsEmbed;
  }

  static CountCards(game, player) {
    if (!player) return 0;
    if (!game.decks) return 0;
    const noshow = game.decks.find((deck) => deck.hiddenInfo == "hand" || deck.hiddenInfo == "all")
    if (noshow) return "?";
    return player.hands.main.length;
  }

  static async playerSecretTokens(gameData, player) {
    if (!gameData.tokens || !player.tokens) {
      return null;
    }

    const secretTokens = gameData.tokens.filter(t => t.isSecret);
    if (secretTokens.length === 0) {
      return null;
    }

    const tokenEmbed = new EmbedBuilder()
      .setColor(13502711)
      .setTitle("Your Secret Tokens")
      .setDescription(`**Current Game:** ${gameData.name}\n`);

    secretTokens.forEach(token => {
      const count = player.tokens[token.id] || 0;
      tokenEmbed.addFields({
        name: token.name,
        value: `${count}${token.description ? ` - ${token.description}` : ''}`,
        inline: true
      });
    });

    return tokenEmbed;
  }

  /**
   * Creates a reply object with game status, including the status table, deck status (if any), and token info
   * @param {Object} gameData - The game data
   * @param {Object} guild - The Discord guild object
   * @param {Object} options - Additional options
   * @param {string} options.content - Optional content message to include
   * @param {Array} options.additionalEmbeds - Optional additional embeds to include
   * @returns {Object} Reply options object compatible with interaction.reply or interaction.editReply
   */
  static async createGameStatusReply(gameData, guild, clientUserId, options = {}) {
    const { attachment, embed } = await this.GameStatusV2(gameData, guild, clientUserId);

    // Initialize embeds array for replyOptions
    let finalEmbeds = [];
    if (gameData.decks?.length > 0) {
        finalEmbeds.push(...this.deckStatus2(gameData));
    }
    if (embed) { // 'embed' is the (now potentially null) direct embed from GameStatusV2
        finalEmbeds.push(embed);
    }

    if (gameData.tokens && gameData.tokens.length > 0) {
        const tokenSupplyEmbed = new EmbedBuilder()
            .setColor(13502711)
            .setTitle("Token Supply Status");

        let tokenDisplayLines = [];
        gameData.tokens.forEach(token => {
            const tokenCap = token.cap;
            let circulationDisplay = '?';
            let availableDisplay = '♾️';

            let totalTokensHeldByAllPlayers = 0;
            gameData.players.forEach(p => {
                if (p.tokens && p.tokens[token.id]) {
                    totalTokensHeldByAllPlayers += p.tokens[token.id];
                }
            });

            if (!token.isSecret) {
                circulationDisplay = totalTokensHeldByAllPlayers.toString();
            }

            let capDisplay = 'N/A';
            if (typeof tokenCap === 'number') {
                capDisplay = tokenCap.toString();
                const availableTokens = tokenCap - totalTokensHeldByAllPlayers;

                if (token.isSecret) {
                    if (availableTokens <= 0) {
                        availableDisplay = '0 (cap met)';
                    } else {
                        availableDisplay = availableTokens.toString();
                    }
                } else { // Public token
                    availableDisplay = (availableTokens > 0 ? availableTokens : 0).toString();
                }
            } else { // No cap
                availableDisplay = '♾️';
            }

            const descriptionPart = token.description ? ` (${token.description})` : '';
            tokenDisplayLines.push(
                `**${token.name}**${descriptionPart}: Circulation: ${circulationDisplay} | Cap: ${capDisplay} | Available: ${availableDisplay}`
            );
        });

        // This check ensures we only add the embed if there were lines generated (should always be true if gameData.tokens isn't empty)
        if (tokenDisplayLines.length > 0) {
            tokenSupplyEmbed.setDescription(tokenDisplayLines.join("\n"));
            finalEmbeds.push(tokenSupplyEmbed);
        }
    }

    // Add consolidated play area embed
    const consolidatedPlayAreaData = await this.generateConsolidatedPlayAreaEmbedsAndAttachments(gameData, guild);
    finalEmbeds.push(...consolidatedPlayAreaData.embeds);

    // Add game board display
    const gameBoardData = await this.formatGameBoard(gameData, guild);
    if (gameBoardData) {
      finalEmbeds.push(gameBoardData.embed);
      if (gameBoardData.attachment) {
        consolidatedPlayAreaData.attachments.push(gameBoardData.attachment);
      }
    }

    // Add global piles display
    const globalPilesEmbed = this.formatGlobalPiles(gameData);
    if (globalPilesEmbed) {
      finalEmbeds.push(globalPilesEmbed);
    }

    // Add recent history embed
    const historyEmbed = this.createHistoryEmbed(gameData, { 
      limit: 15, 
      title: "Recent Actions" 
    });
    if (historyEmbed) {
      finalEmbeds.push(historyEmbed);
    }

    if (options.additionalEmbeds) {
      finalEmbeds.push(...options.additionalEmbeds);
    }

    const replyOptions = {
        files: [
            attachment,
            ...consolidatedPlayAreaData.attachments,
            ...(options.additionalFiles || []),
        ],
        embeds: finalEmbeds
    };

    if (options.content) {
        replyOptions.content = options.content;
    }
    return replyOptions;
  }

  static _extractAdditionalEmbedSummary(embed) {
    const raw = typeof embed?.toJSON === "function" ? embed.toJSON() : embed;
    if (!raw || typeof raw !== "object") {
      return { text: "", imageUrl: null };
    }
    const parts = [];
    if (raw.title) parts.push(`**${raw.title}**`);
    if (raw.description) parts.push(String(raw.description));
    if (Array.isArray(raw.fields) && raw.fields.length > 0) {
      for (const field of raw.fields) {
        if (field?.name || field?.value) {
          parts.push(`**${field.name || ""}:** ${field.value || ""}`.trim());
        }
      }
    }
    const imageUrl = raw.image?.url || raw.thumbnail?.url || null;
    return {
      text: parts.join("\n").trim(),
      imageUrl: typeof imageUrl === "string" && imageUrl.trim() ? imageUrl.trim() : null,
    };
  }

  static _buildStatusHeaderText(gameData, guild, { isPinned = false } = {}) {
    const gameLabel = GameIdentity.statusGameLabel(gameData);
    const titlePrefix = isPinned ? "## 📌 " : "## 📊 ";
    const titleSuffix = isPinned ? " — Live Status" : "";
    const maxNameLen = Math.max(1, 250 - titlePrefix.length - titleSuffix.length);
    const titleLine = `${titlePrefix}${DiscordV2.truncateText(gameLabel, maxNameLen)}${titleSuffix}`;

    const subtitleBits = [];
    const Turns = require("./gameLogic/turns");
    const activePlayer = Turns.getActivePlayer(gameData);
    if (activePlayer) {
      const member = guild?.members?.cache?.get?.(activePlayer.userId);
      const activeName = member?.displayName ?? activePlayer.name ?? activePlayer.userId;
      subtitleBits.push(`▶ Turn: **${activeName}**`);
    }
    if (gameData.reverseOrder) {
      subtitleBits.push("🔄 Reversed");
    }
    if (gameData.round != null && gameData.round !== "") {
      subtitleBits.push(`Round ${gameData.round}`);
    }
    const nowUnix = Math.floor(Date.now() / 1000);
    subtitleBits.push(isPinned ? `Updated <t:${nowUnix}:R>` : `<t:${nowUnix}:R>`);

    return `${titleLine}\n-# ${subtitleBits.join(" · ")}`;
  }

  static _formatHistoryEntries(gameData, options = {}) {
    if (!gameData.history || gameData.history.length === 0) {
      return [];
    }

    const { categoryFilter, playerFilter, limit = 10 } = options;

    const filteredHistory = gameData.history
      .filter((entry) => {
        try {
          if (!entry || typeof entry !== "object") return false;
          if (categoryFilter && entry.action?.category !== categoryFilter) return false;
          if (playerFilter && entry.actor?.userId !== playerFilter) return false;
          return true;
        } catch (error) {
          console.warn("Error filtering history entry:", error, entry);
          return false;
        }
      })
      .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp))
      .slice(-limit);

    return filteredHistory.map((entry) => {
      try {
        const timestamp = entry.timestamp
          ? `<t:${Math.floor(new Date(entry.timestamp).getTime() / 1000)}:R>`
          : "--";
        const emoji = this.getCategoryEmoji(entry.action?.category, entry.action?.type);
        const summary = entry.summary || "[No summary available]";
        return {
          line: `${emoji} ${timestamp} ${summary}`,
          summary,
        };
      } catch (error) {
        console.warn("Error formatting history entry:", error, entry);
        return {
          line: "⚡ -- [Error displaying this entry]",
          summary: "[Error displaying this entry]",
        };
      }
    });
  }

  static _buildDeckZoneData(gameData) {
    if (!Array.isArray(gameData.decks) || gameData.decks.length === 0) {
      return null;
    }

    const previewParts = [];
    const bodyLines = [];

    for (const deck of gameData.decks) {
      const pileEntries = Object.entries(deck.piles || {});
      const pilePreviewBits = [];
      const pileDetailBits = [];

      for (const [pileName, pile] of pileEntries) {
        const count = Array.isArray(pile?.cards) ? pile.cards.length : 0;
        const hidden =
          (deck.hiddenInfo === "all" || deck.hiddenInfo === "deck") && count > 1;
        const displayCount = hidden ? "?" : String(count);
        pilePreviewBits.push(`${displayCount} ${pileName}`);
        pileDetailBits.push(`${pileName}: ${displayCount}`);
      }

      previewParts.push(`${deck.name} (${pilePreviewBits.join(" · ")})`);

      if (gameData.decks.length === 1) {
        const startedCount = Array.isArray(deck.allCards) ? deck.allCards.length : 0;
        bodyLines.push(`**${deck.name}** *(started with ${startedCount} cards)*`);
        bodyLines.push(
          `Shuffle: ${deck.shuffleStyle || "standard"} · Info: ${HiddenEnum[deck.hiddenInfo] || deck.hiddenInfo || "visible"}`
        );
        for (const detail of pileDetailBits) {
          bodyLines.push(`• ${detail} cards`);
        }
      } else {
        bodyLines.push(`• **${deck.name}** — ${pileDetailBits.join(" · ")}`);
      }
    }

    return {
      key: "decks",
      label: `Decks (${gameData.decks.length})`,
      description: DiscordV2.truncateText(
        previewParts.join(", "),
        DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
      ),
      text: bodyLines.join("\n"),
      lineBoundary: true,
    };
  }

  static _buildTokenSupplyZoneData(gameData) {
    if (!Array.isArray(gameData.tokens) || gameData.tokens.length === 0) {
      return null;
    }

    const previewParts = [];
    const bodyLines = [];

    for (const token of gameData.tokens) {
      const tokenCap = token.cap;
      let totalHeld = 0;
      for (const p of gameData.players || []) {
        if (p.tokens && p.tokens[token.id]) {
          totalHeld += p.tokens[token.id];
        }
      }

      const circulationDisplay = token.isSecret ? "?" : String(totalHeld);
      let capDisplay = "N/A";
      let availableDisplay = "♾️";
      let previewAvail = "♾️";

      if (typeof tokenCap === "number" && Number.isFinite(tokenCap)) {
        capDisplay = String(tokenCap);
        const availableTokens = tokenCap - totalHeld;
        if (token.isSecret) {
          availableDisplay = availableTokens <= 0 ? "0 (cap met)" : String(availableTokens);
          previewAvail = `${Math.max(0, availableTokens)}/${tokenCap} avail`;
        } else {
          const clamped = availableTokens > 0 ? availableTokens : 0;
          availableDisplay = String(clamped);
          previewAvail = `${clamped}/${tokenCap} avail`;
        }
      }

      previewParts.push(`${token.name}: ${previewAvail}`);
      const descriptionPart = token.description ? ` (${token.description})` : "";
      bodyLines.push(
        `**${token.name}**${descriptionPart}: Circulation: ${circulationDisplay} | Cap: ${capDisplay} | Available: ${availableDisplay}`
      );
    }

    const typeCount = gameData.tokens.length;
    return {
      key: "tokens",
      label: `Token Supply (${typeCount} ${typeCount === 1 ? "type" : "types"})`,
      description: DiscordV2.truncateText(
        previewParts.join(" · "),
        DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
      ),
      text: bodyLines.join("\n"),
      lineBoundary: true,
    };
  }

  static _buildGlobalPilesZoneData(gameData) {
    if (!Array.isArray(gameData.globalPiles) || gameData.globalPiles.length === 0) {
      return null;
    }

    const previewParts = [];
    const bodyLines = [];

    for (const pile of gameData.globalPiles) {
      const secretBadge = pile.isSecret ? "🔒 " : "";
      const cardCount = Array.isArray(pile.cards) ? pile.cards.length : 0;
      previewParts.push(`${secretBadge}${pile.name} (${cardCount})`);

      let pileInfo = `${secretBadge}**${pile.name}**: ${cardCount} cards`;
      if (pile.showTopCard && cardCount > 0) {
        const topCard = pile.cards[cardCount - 1];
        pileInfo += ` - Top: ${this.cardShortName(topCard)}`;
      }
      bodyLines.push(pileInfo);
    }

    return {
      key: "piles",
      label: `Card Piles (${gameData.globalPiles.length})`,
      description: DiscordV2.truncateText(
        previewParts.join(", "),
        DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
      ),
      text: bodyLines.join("\n"),
      lineBoundary: true,
    };
  }

  /**
   * Creates a Discord Components V2 game status reply with a single Container,
   * always-visible Status Table PNG, and collapsed-by-default secondary zones.
   */
  static async createGameStatusReplyV2(gameData, guild, clientUserId, options = {}) {
    const isPinned = Boolean(options.isPinned);
    const topComponents = [];
    const files = [];
    const attachedFileNames = new Set();

    const pushFile = (file) => {
      if (!file || files.length >= DiscordV2.MAX_MESSAGE_FILES) {
        return false;
      }
      files.push(file);
      if (file.name) {
        attachedFileNames.add(String(file.name));
      }
      return true;
    };

    // 1. Optional top-level action banner outside the Container
    if (!isPinned && typeof options.content === "string") {
      const trimmed = options.content.trim();
      if (trimmed.length > 0 && trimmed !== "📊") {
        topComponents.push(
          new TextDisplayBuilder().setContent(
            DiscordV2.truncateText(trimmed, MAX_ACTION_BANNER_CHARS)
          )
        );
      }
    }

    // 2. Render Status Table PNG (highest file priority)
    const { attachment: statusTableAttachment } = await this.GameStatusV2(
      gameData,
      guild,
      clientUserId
    );
    if (statusTableAttachment) {
      pushFile(statusTableAttachment);
    }

    // Second file priority: command additionalFiles (e.g. played card image)
    if (!isPinned && Array.isArray(options.additionalFiles)) {
      for (const file of options.additionalFiles) {
        if (!pushFile(file)) break;
      }
    }

    // 3. Build single Container
    const container = new ContainerBuilder().setAccentColor(STATUS_ACCENT_COLOR);

    // 3a. Header TextDisplay
    const headerText = this._buildStatusHeaderText(gameData, guild, { isPinned });
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText));

    // 3b. Optional command action card block (when additionalEmbeds passed)
    if (!isPinned && Array.isArray(options.additionalEmbeds) && options.additionalEmbeds.length > 0) {
      const embedTexts = [];
      const embedImageUrls = [];
      for (const embed of options.additionalEmbeds) {
        const { text, imageUrl } = this._extractAdditionalEmbedSummary(embed);
        if (text) embedTexts.push(text);
        if (imageUrl) {
          if (imageUrl.startsWith("attachment://")) {
            const filename = imageUrl.slice("attachment://".length);
            if (attachedFileNames.has(filename)) {
              embedImageUrls.push(imageUrl);
            }
          } else if (DiscordV2.isHttpUrl(imageUrl)) {
            embedImageUrls.push(imageUrl);
          }
        }
      }

      if (embedTexts.length > 0 || embedImageUrls.length > 0) {
        container.addSeparatorComponents(
          new SeparatorBuilder()
            .setDivider(true)
            .setSpacing(SeparatorSpacingSize.Small)
        );
        if (embedTexts.length > 0) {
          container.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              DiscordV2.truncateText(embedTexts.join("\n\n"), MAX_ADDITIONAL_EMBED_TEXT_CHARS)
            )
          );
        }
        if (embedImageUrls.length > 0) {
          const gallery = new MediaGalleryBuilder();
          for (const url of embedImageUrls.slice(0, 10)) {
            gallery.addItems(new MediaGalleryItemBuilder().setURL(url));
          }
          container.addMediaGalleryComponents(gallery);
        }
      }
    }

    // 3c. Always-visible Status Table PNG
    if (statusTableAttachment && attachedFileNames.has(statusTableAttachment.name)) {
      const gameLabel = GameIdentity.statusGameLabel(gameData);
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder()
            .setURL(`attachment://${statusTableAttachment.name}`)
            .setDescription(DiscordV2.truncateText(`${gameLabel} status table`, 1024))
        )
      );
    }

    // Prepare trailing components (ActionRow + compact pinned footer) to reserve budget first
    const statusComponents = Array.isArray(options.statusComponents)
      ? options.statusComponents.filter(Boolean)
      : [];
    const footerText = isPinned ? "-# 📌 Live status updates automatically" : "";
    const hasTrailing = statusComponents.length > 0 || footerText.length > 0;
    const reservedTrailingComponents = hasTrailing
      ? 1 + DiscordV2.countV2Components(statusComponents) + (footerText ? 1 : 0)
      : 0;
    const reservedTrailingChars = footerText.length;

    // 3d. Gather secondary zones (only zones that have data)
    const rawZones = [];

    // Game Board
    let boardImageUrls = [];
    if (Array.isArray(gameData.gameBoard) && gameData.gameBoard.length > 0) {
      const cardNames = gameData.gameBoard.map((card) => this.cardShortName(card));
      const count = gameData.gameBoard.length;
      boardImageUrls = gameData.gameBoard.filter((c) => c.url).map((c) => c.url);
      rawZones.push({
        key: "board",
        label: `Game Board (${count} ${count === 1 ? "card" : "cards"})`,
        description: DiscordV2.truncateText(
          cardNames.join(", "),
          DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
        ),
        text: cardNames.map((name) => `• ${name}`).join("\n"),
        lineBoundary: true,
        hasImage: boardImageUrls.length > 0,
      });
    }

    // Play Areas
    const playersWithPlayAreas = (gameData.players || []).filter(
      (player) => Array.isArray(player.playArea) && player.playArea.length > 0
    );
    if (playersWithPlayAreas.length > 0) {
      let totalCards = 0;
      const previewParts = [];
      const bodyLines = [];
      for (const player of playersWithPlayAreas) {
        const member = guild?.members?.cache?.get?.(player.userId);
        const playerName = member
          ? member.displayName
          : (player.name || `Player ${player.userId}`);
        totalCards += player.playArea.length;
        previewParts.push(`${playerName} (${player.playArea.length})`);
        bodyLines.push(`**${playerName}**`);
        for (const card of player.playArea) {
          bodyLines.push(`• ${this.cardShortName(card)}`);
        }
      }
      const playerCount = playersWithPlayAreas.length;
      rawZones.push({
        key: "playAreas",
        label: `Play Areas (${totalCards} ${totalCards === 1 ? "card" : "cards"} · ${playerCount} ${playerCount === 1 ? "player" : "players"})`,
        description: DiscordV2.truncateText(
          previewParts.join(", "),
          DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
        ),
        text: bodyLines.join("\n"),
        lineBoundary: true,
        hasImage: true,
      });
    }

    // Decks
    const deckZone = this._buildDeckZoneData(gameData);
    if (deckZone) rawZones.push(deckZone);

    // Card Piles
    const pilesZone = this._buildGlobalPilesZoneData(gameData);
    if (pilesZone) rawZones.push(pilesZone);

    // Token Supply
    const tokensZone = this._buildTokenSupplyZoneData(gameData);
    if (tokensZone) rawZones.push(tokensZone);

    // Recent Actions
    const historyEntries = this._formatHistoryEntries(gameData, { limit: 15 });
    if (historyEntries.length > 0) {
      const latestSummary = historyEntries[historyEntries.length - 1].summary;
      rawZones.push({
        key: "history",
        label: `Recent Actions (${historyEntries.length})`,
        description: DiscordV2.truncateText(
          latestSummary,
          DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION
        ),
        text: historyEntries.map((entry) => entry.line).join("\n"),
        lineBoundary: true,
      });
    }

    // Water-fill remaining character budget across collapsible zones
    const mandatoryTextChars =
      DiscordV2.countV2TextDisplayChars([...topComponents, container]) +
      reservedTrailingChars;
    const remainingTextBudget = Math.max(
      0,
      DiscordV2.MAX_V2_TEXT_CHARS - mandatoryTextChars
    );

    if (rawZones.length > 0 && remainingTextBudget > 0) {
      const allocatedZones = DiscordV2.allocateTextBudgets(rawZones, remainingTextBudget);
      if (allocatedZones.length > 0) {
        const collapsible = new CollapsibleBuilder();
        const baseComponents = DiscordV2.countV2Components([...topComponents, container]);
        let collapsibleChildComponents = 0;

        for (const zone of allocatedZones) {
          // Separator (1) + Collapsible (1) + existing children + this TextDisplay (1)
          const projectedMin =
            baseComponents +
            2 +
            collapsibleChildComponents +
            1 +
            reservedTrailingComponents;
          if (projectedMin > DiscordV2.MAX_V2_COMPONENTS) {
            break;
          }

          const item = new CollapsibleItemBuilder()
            .setLabel(DiscordV2.truncateText(zone.label, DiscordV2.MAX_COLLAPSIBLE_LABEL))
            .setExpanded(false)
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(zone.text));
          if (zone.description) {
            item.setDescription(
              DiscordV2.truncateText(zone.description, DiscordV2.MAX_COLLAPSIBLE_DESCRIPTION)
            );
          }

          let addedChildren = 1;

          // Attach composite PNG inside the collapsible item if file & component budgets allow
          const canAddGallery =
            zone.hasImage &&
            files.length < DiscordV2.MAX_MESSAGE_FILES &&
            baseComponents +
              2 +
              collapsibleChildComponents +
              addedChildren +
              1 +
              reservedTrailingComponents <=
              DiscordV2.MAX_V2_COMPONENTS;

          if (canAddGallery) {
            let zoneAttachment = null;
            if (zone.key === "board" && boardImageUrls.length > 0) {
              const imageBuffer = await this.ImagefromUrlList(boardImageUrls);
              zoneAttachment = new AttachmentBuilder(imageBuffer, {
                name: `gameboard-${Date.now()}.png`,
              });
            } else if (zone.key === "playAreas" && playersWithPlayAreas.length > 0) {
              zoneAttachment = await this.generateConsolidatedPlayAreaImage(
                playersWithPlayAreas,
                guild
              );
            }

            if (zoneAttachment && pushFile(zoneAttachment)) {
              item.addMediaGalleryComponents(
                new MediaGalleryBuilder().addItems(
                  new MediaGalleryItemBuilder().setURL(
                    `attachment://${zoneAttachment.name}`
                  )
                )
              );
              addedChildren += 1;
            }
          }

          collapsible.addItems(item);
          collapsibleChildComponents += addedChildren;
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
      }
    }

    // 3e. Separator + ActionRow (Open Table) + compact pinned-status footer
    if (hasTrailing) {
      container.addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      );
      if (statusComponents.length > 0) {
        container.addActionRowComponents(...statusComponents);
      }
      if (footerText) {
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(footerText)
        );
      }
    }

    return {
      components: [...topComponents, container],
      files,
      flags: MessageFlags.IsComponentsV2,
    };
  }

  /**
   * Creates a history embed showing recent game actions
   * @param {Object} gameData - The game data containing history
   * @param {Object} options - Options for filtering and display
   * @param {string} options.categoryFilter - Filter by action category
   * @param {string} options.playerFilter - Filter by player ID
   * @param {number} options.limit - Maximum number of entries to show (default: 10)
   * @param {string} options.title - Custom embed title (default: "Recent Game History")
   * @returns {EmbedBuilder|null} History embed or null if no history
   */
  static createHistoryEmbed(gameData, options = {}) {
    const { categoryFilter, playerFilter, limit = 10, title = "Recent Game History" } = options;
    const entries = this._formatHistoryEntries(gameData, { categoryFilter, playerFilter, limit });
    if (entries.length === 0) {
      return null;
    }

    // Create embed
    const embed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(title)
      .setDescription(entries.map((entry) => entry.line).join('\n'))
      .setTimestamp();

    // Add filter info in footer if filters applied
    if (categoryFilter || playerFilter) {
      const filters = [];
      if (categoryFilter) filters.push(`Category: ${categoryFilter}`);
      if (playerFilter) filters.push(`Player filtered`);
      embed.setFooter({ text: `Filtered by: ${filters.join(', ')}` });
    }

    return embed;
  }

  /**
   * Get emoji for history action category
   * @param {string} category - Action category
   * @returns {string} Emoji for the category
   */
  static getCategoryEmoji(category, actionType) {
    // Special case for manual note entries
    if (actionType === 'note') {
      return '📝';
    }
    
    const emojiMap = {
      'game': '🎲',
      'player': '👤', 
      'card': '🃏',
      'token': '🔹',
      'money': '💰',
      'secret': '🤐',
      'team': '👥'
    };
    return emojiMap[category] || '📝';
  }

  /**
   * Generates a single consolidated embed and attachment for all players' play areas
   * @param {Object} gameData - The game data
   * @param {Object} guild - The Discord guild object
   * @returns {Object} Object containing embeds and attachments arrays
   */
  static async generateConsolidatedPlayAreaEmbedsAndAttachments(gameData, guild) {
    const playersWithPlayAreas = gameData.players.filter(player => player.playArea && player.playArea.length > 0);
    
    if (playersWithPlayAreas.length === 0) {
      return { embeds: [], attachments: [] };
    }

    const playAreaEmbed = new EmbedBuilder()
      .setColor(386945)
      .setTitle("Play Areas");

    // Add inline fields for each player
    for (const player of playersWithPlayAreas) {
      const member = guild.members.cache.get(player.userId);
      const playerName = member ? member.displayName : (player.name || `Player ${player.userId}`);
      
      const cardsList = player.playArea.map(card => this.cardShortName(card)).join('\n');
      playAreaEmbed.addFields({
        name: playerName,
        value: cardsList || 'No cards',
        inline: true
      });
    }

    // Generate consolidated image
    const consolidatedAttachment = await this.generateConsolidatedPlayAreaImage(playersWithPlayAreas, guild);
    
    if (consolidatedAttachment) {
      playAreaEmbed.setImage(`attachment://${consolidatedAttachment.name}`);
    }

         return { 
       embeds: [playAreaEmbed], 
       attachments: consolidatedAttachment ? [consolidatedAttachment] : [] 
     };
   }

  /**
   * Generates a consolidated image showing all players' play areas
   * @param {Array} playersWithPlayAreas - Array of players who have play areas
   * @param {Object} guild - The Discord guild object
   * @returns {Promise<AttachmentBuilder|null>} The consolidated image attachment
   */
  static async generateConsolidatedPlayAreaImage(playersWithPlayAreas, guild) {
    if (!playersWithPlayAreas || playersWithPlayAreas.length === 0) {
      return null;
    }
    return tracer.startActiveSpan("formatter.render consolidated_play_area", async (span) => {
      span.setAttribute("formatter.player_count", playersWithPlayAreas.length);
      try {
        return await this._generateConsolidatedPlayAreaImageInner(playersWithPlayAreas, guild);
      } catch (err) {
        span.recordException(err);
        span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
        throw err;
      } finally {
        span.end();
      }
    });
  }

  static async _generateConsolidatedPlayAreaImageInner(playersWithPlayAreas, guild) {

    const cardWidth = 200;
    const avatarSize = 40;
    const nameWidth = 200;
    const padding = 20;
    const rowSpacing = 10;

    // Parallel fetch: card images for every player + every avatar in one shot.
    // Each card entry resolves to { type: 'loaded', image, height } | { type: 'failed' } | { type: 'nourl' }
    // so the layout pass can reproduce the original 280px fallback for failed-but-had-url cards.
    const [allPlayerCardData, allAvatarImages] = await Promise.all([
      Promise.all(
        playersWithPlayAreas.map(player =>
          Promise.all(
            player.playArea.map(card => {
              if (!card.url) return Promise.resolve({ type: 'nourl' });
              return loadImage(card.url)
                .then(img => ({ type: 'loaded', image: img, height: (cardWidth / img.width) * img.height }))
                .catch(err => {
                  console.error(`Failed to load card image: ${card.url}`);
                  return { type: 'failed' };
                });
            })
          )
        )
      ),
      Promise.all(
        playersWithPlayAreas.map(player => {
          const member = guild.members.cache.get(player.userId);
          if (member && member.user.displayAvatarURL) {
            const playerName = member.displayName || player.name || `Player ${player.userId}`;
            const avatarUrl = member.user.displayAvatarURL({ extension: 'png', size: 128 });
            return loadImage(avatarUrl).catch(err => {
              console.error(`Failed to load avatar for ${playerName}`);
              return null;
            });
          }
          return Promise.resolve(null);
        })
      )
    ]);

    // Layout pass: calculate row heights and total canvas height (no I/O)
    let maxCardsInRow = 0;
    let totalHeight = padding;
    const playerRowHeights = [];

    for (let playerIdx = 0; playerIdx < playersWithPlayAreas.length; playerIdx++) {
      const player = playersWithPlayAreas[playerIdx];
      maxCardsInRow = Math.max(maxCardsInRow, player.playArea.length);

      let maxCardHeight = 0;
      for (const cardData of allPlayerCardData[playerIdx]) {
        if (cardData.type === 'loaded') {
          maxCardHeight = Math.max(maxCardHeight, cardData.height);
        } else if (cardData.type === 'failed') {
          maxCardHeight = Math.max(maxCardHeight, 280);
        }
        // 'nourl': no contribution to row height (matches original behaviour)
      }

      const rowHeight = Math.max(maxCardHeight, avatarSize);
      playerRowHeights.push(rowHeight);
      totalHeight += rowHeight + rowSpacing;
    }

    const canvasWidth = nameWidth + avatarSize + padding + (maxCardsInRow * cardWidth) + padding;
    const canvas = createCanvas(canvasWidth, totalHeight);
    const ctx = canvas.getContext("2d");
    ctx.textDrawingMode = "glyph";

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvasWidth, totalHeight);

    // Draw pass: sequential canvas ops using pre-loaded images (no I/O)
    let currentY = padding;

    for (let playerIdx = 0; playerIdx < playersWithPlayAreas.length; playerIdx++) {
      const player = playersWithPlayAreas[playerIdx];
      const member = guild.members.cache.get(player.userId);
      const playerName = member ? member.displayName : (player.name || `Player ${player.userId}`);
      const rowHeight = playerRowHeights[playerIdx];

      const cardImages = allPlayerCardData[playerIdx].map(cardData =>
        cardData.type === 'loaded' ? { image: cardData.image, height: cardData.height } : null
      );

      // Draw circular avatar if available
      let currentX = padding;
      const avatarImage = allAvatarImages[playerIdx];
      if (avatarImage) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(currentX + avatarSize / 2, currentY + rowHeight / 2, avatarSize / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(avatarImage, currentX, currentY + (rowHeight - avatarSize) / 2, avatarSize, avatarSize);
        ctx.restore();
      }
      currentX += avatarSize + 10;

      // Draw player name
      ctx.fillStyle = player.color || "#000000";
      ctx.font = "bold 24px Open Sans";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(`${playerName}:`, currentX, currentY + rowHeight / 2);
      currentX += nameWidth;

      // Draw cards
      for (let i = 0; i < player.playArea.length; i++) {
        const cardImageData = cardImages[i];
        if (cardImageData) {
          const cardY = currentY + (rowHeight - cardImageData.height) / 2;
          ctx.drawImage(cardImageData.image, currentX, cardY, cardWidth, cardImageData.height);
        } else {
          // Draw placeholder for missing card image
          ctx.fillStyle = "#cccccc";
          ctx.fillRect(currentX, currentY + (rowHeight - 280) / 2, cardWidth, 280);
          ctx.fillStyle = "#000000";
          ctx.font = "16px Open Sans";
          ctx.textAlign = "center";
          ctx.fillText("No Image", currentX + cardWidth / 2, currentY + rowHeight / 2);
        }
        currentX += cardWidth + 5;
      }

      currentY += rowHeight + rowSpacing;
    }

    const attachmentName = `consolidated-playareas-${Date.now()}.png`;
    return new AttachmentBuilder(canvas.toBuffer(), { name: attachmentName });
  }

  /**
   * Format the game board display
   * @param {Object} gameData - The game data
   * @param {Object} guild - The Discord guild
   * @returns {Object|null} Embed and attachment for game board, or null if empty
   */
  static async formatGameBoard(gameData, guild) {
    if (!gameData.gameBoard || gameData.gameBoard.length === 0) {
      return null;
    }

    const { EmbedBuilder } = require('discord.js');
    const gameBoardEmbed = new EmbedBuilder()
      .setColor(0x3498db)
      .setTitle(`Game Board (${gameData.gameBoard.length} cards)`)
      .setDescription('Shared play area for all players');

    // Create card list (formatted like play areas - one card per line)
    const cardsList = gameData.gameBoard.map(card => this.cardShortName(card)).join('\n');
    gameBoardEmbed.addFields({
      name: 'Cards on Board',
      value: cardsList || 'No cards',
      inline: false
    });

    // Create image if cards have URLs
    const imageUrls = gameData.gameBoard.filter(c => c.url).map(c => c.url);
    let attachment = null;
    if (imageUrls.length > 0) {
      const imageBuffer = await this.ImagefromUrlList(imageUrls);
      const { AttachmentBuilder } = require('discord.js');
      attachment = new AttachmentBuilder(imageBuffer, { name: `gameboard-${Date.now()}.png` });
      gameBoardEmbed.setImage(`attachment://${attachment.name}`);
    }

    return { embed: gameBoardEmbed, attachment };
  }

  /**
   * Format global piles summary
   * @param {Object} gameData - The game data
   * @returns {Object|null} Embed for global piles, or null if no piles
   */
  static formatGlobalPiles(gameData) {
    if (!gameData.globalPiles || gameData.globalPiles.length === 0) {
      return null;
    }

    const { EmbedBuilder } = require('discord.js');
    const pilesEmbed = new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle(`Card Piles (${gameData.globalPiles.length})`);

    let description = '';
    gameData.globalPiles.forEach(pile => {
      const secretBadge = pile.isSecret ? '🔒 ' : '';
      const cardCount = pile.cards.length;
      let pileInfo = `${secretBadge}**${pile.name}**: ${cardCount} cards`;
      
      // Show top card if enabled and pile has cards
      if (pile.showTopCard && pile.cards.length > 0) {
        const topCard = pile.cards[pile.cards.length - 1];
        pileInfo += ` - Top: ${this.cardShortName(topCard)}`;
      }
      
      description += pileInfo + '\n';
    });

    pilesEmbed.setDescription(description || 'No piles created yet');
    return pilesEmbed;
  }
}

module.exports = GameFormatter;


