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
const DiscordV2 = require("../../modules/DiscordV2");
const Formatter = require("../../modules/GameFormatter");
const GameHelper = require("../../modules/GlobalGameHelper");

const HISTORY_BUTTON_PREFIX = "history";
const HISTORY_ACCENT_COLOR = 0x3498db;
const MAX_HEADER_CHARS = 300;
const MAX_PLAYER_PILL_CHARS = 60;

const CATEGORY_LABELS = {
  card: "🃏 Card",
  player: "👥 Player",
  token: "🪙 Token",
  money: "💰 Money",
  game: "🎮 Game",
  secret: "🤫 Secret",
};

const VALID_CATEGORIES = new Set(Object.keys(CATEGORY_LABELS));
const SAFE_PLAYER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

class History {
  constructor() {
    this.PAGE_SIZE = 25;
  }

  buildHistoryButtonId(direction, targetPage, categoryFilter, playerId) {
    const safeDir = direction === "prev" ? "prev" : "next";
    const safePage = Math.max(1, Number.parseInt(targetPage, 10) || 1);
    const safeCategory =
      categoryFilter && VALID_CATEGORIES.has(categoryFilter)
        ? categoryFilter
        : "";
    const safePlayer =
      playerId && SAFE_PLAYER_ID_RE.test(String(playerId))
        ? String(playerId)
        : "";
    return `${HISTORY_BUTTON_PREFIX}:${safeDir}:${safePage}:${safeCategory}:${safePlayer}`;
  }

  isHistoryButton(customId) {
    return (
      typeof customId === "string" &&
      customId.startsWith(`${HISTORY_BUTTON_PREFIX}:`)
    );
  }

  parseHistoryButtonId(customId) {
    if (!this.isHistoryButton(customId)) return null;
    const parts = customId.split(":");
    if (parts.length !== 5) return null;

    const [prefix, direction, rawPage, rawCategory, rawPlayerId] = parts;
    if (prefix !== HISTORY_BUTTON_PREFIX) return null;
    if (direction !== "prev" && direction !== "next") return null;
    if (!/^\d+$/.test(rawPage)) return null;

    const page = Number.parseInt(rawPage, 10);
    if (!Number.isSafeInteger(page) || page < 1) return null;

    let categoryFilter = null;
    if (rawCategory) {
      if (!VALID_CATEGORIES.has(rawCategory)) return null;
      categoryFilter = rawCategory;
    }

    let playerId = null;
    if (rawPlayerId) {
      if (!SAFE_PLAYER_ID_RE.test(rawPlayerId)) return null;
      playerId = rawPlayerId;
    }

    return { direction, page, categoryFilter, playerId };
  }

  async execute(interaction, client) {
    try {
      const [, gameData] = await Promise.all([
        interaction.deferReply(),
        GameHelper.getGameData(client, interaction),
      ]);

      if (!gameData || gameData.isdeleted) {
        return await interaction.editReply({
          content:
            "No active game found in this channel. Start a new game first!",
        });
      }

      if (!Array.isArray(gameData.history) || gameData.history.length === 0) {
        return await interaction.editReply({
          content:
            "No history available yet. Game actions will be recorded here as players take turns!",
        });
      }

      const page = this.validatePage(
        interaction.options.getInteger("page") || 1
      );
      const categoryFilter = interaction.options.getString("category");
      const playerFilter = interaction.options.getUser("player");
      const playerId = playerFilter?.id || null;

      const filteredHistory = this.filterAndSortHistory(
        gameData.history,
        categoryFilter,
        playerId
      );

      if (filteredHistory.length === 0) {
        return await interaction.editReply({
          content: this.getNoResultsMessage(
            categoryFilter,
            playerId,
            interaction,
            gameData,
            playerFilter
          ),
        });
      }

      const totalPages = Math.ceil(filteredHistory.length / this.PAGE_SIZE);
      if (page > totalPages) {
        return await interaction.editReply({
          content: `Page ${page} doesn't exist. This game has ${totalPages} page${totalPages !== 1 ? "s" : ""} of history.`,
        });
      }

      const payload = this.buildPagePayload({
        filteredHistory,
        page,
        totalPages,
        categoryFilter,
        playerId,
        playerDisplayName: playerId
          ? this.resolvePlayerDisplayName(
              playerId,
              interaction,
              gameData,
              playerFilter
            )
          : null,
      });

      if (!payload) {
        await interaction.editReply({
          content: "No history entries to display for this page.",
        });
        return;
      }

      await interaction.editReply(payload);
    } catch (error) {
      client.logger.log(`Error in history command: ${error.message}`, "error");
      await interaction.editReply({
        content:
          "An error occurred while retrieving game history. Please try again.",
      });
    }
  }

  async handleButton(interaction, client) {
    if (!this.isHistoryButton(interaction?.customId)) return false;

    const parsed = this.parseHistoryButtonId(interaction.customId);
    if (!parsed) {
      await interaction.reply({
        content:
          "That history pagination button is invalid or expired. Please run `/game history` again.",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const gameData = await GameHelper.getGameData(client, interaction);

    if (!gameData || gameData.isdeleted) {
      await interaction.reply({
        content:
          "No active game found in this channel. Start a new game first!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    if (!Array.isArray(gameData.history) || gameData.history.length === 0) {
      await interaction.reply({
        content:
          "No history available yet. Game actions will be recorded here as players take turns!",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const filteredHistory = this.filterAndSortHistory(
      gameData.history,
      parsed.categoryFilter,
      parsed.playerId
    );

    if (filteredHistory.length === 0) {
      await interaction.reply({
        content: this.getNoResultsMessage(
          parsed.categoryFilter,
          parsed.playerId,
          interaction,
          gameData
        ),
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    const totalPages = Math.ceil(filteredHistory.length / this.PAGE_SIZE);
    const page = Math.min(Math.max(1, parsed.page), totalPages);

    const payload = this.buildPagePayload({
      filteredHistory,
      page,
      totalPages,
      categoryFilter: parsed.categoryFilter,
      playerId: parsed.playerId,
      playerDisplayName: parsed.playerId
        ? this.resolvePlayerDisplayName(parsed.playerId, interaction, gameData)
        : null,
    });

    if (!payload) {
      await interaction.reply({
        content: "No history entries to display for this page.",
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    await interaction.update({
      components: payload.components,
      allowedMentions: payload.allowedMentions,
    });
    return true;
  }

  buildPagePayload({
    filteredHistory,
    page,
    totalPages,
    categoryFilter,
    playerId,
    playerDisplayName,
  }) {
    const startIndex = (page - 1) * this.PAGE_SIZE;
    const pageEntries = filteredHistory.slice(
      startIndex,
      startIndex + this.PAGE_SIZE
    );
    const reversedPageEntries = [...pageEntries].reverse();
    const formattedEntries = Formatter._formatHistoryEntries(
      { history: reversedPageEntries },
      { limit: this.PAGE_SIZE }
    );

    if (formattedEntries.length === 0) {
      return null;
    }

    const headerText = DiscordV2.truncateText(
      this.buildHeaderText(
        page,
        totalPages,
        filteredHistory.length,
        categoryFilter,
        playerDisplayName
      ),
      MAX_HEADER_CHARS
    );

    const entriesBudget = Math.max(
      0,
      DiscordV2.MAX_V2_TEXT_CHARS - headerText.length
    );
    const bodyText =
      this.formatEntriesWithinBudget(formattedEntries, entriesBudget) ||
      "No history entries to display for this page.";

    const container = new ContainerBuilder()
      .setAccentColor(HISTORY_ACCENT_COLOR)
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(headerText))
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(bodyText))
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addActionRowComponents(
        this.buildPaginationRow(page, totalPages, categoryFilter, playerId)
      );

    return {
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    };
  }

  formatEntriesWithinBudget(formattedEntries, maxLength) {
    if (!Array.isArray(formattedEntries) || formattedEntries.length === 0) {
      return "";
    }
    const lines = formattedEntries.map((entry) =>
      String(entry.line ?? "").replace(/\r?\n/g, " ")
    );
    const fullText = lines.join("\n");
    if (fullText.length <= maxLength) {
      return fullText;
    }

    // Keep the newest entries (bottom of page) when over budget so recent
    // actions are never dropped off Page 1.
    const newestFirst = [...lines].reverse();
    const keptNewestFirst = DiscordV2.truncateLines(newestFirst, maxLength);
    const keptLines = keptNewestFirst.split("\n");
    const lastLine = keptLines[keptLines.length - 1];
    if (lastLine?.startsWith("… and ")) {
      const omittedLine = keptLines.pop();
      return [omittedLine, ...keptLines.reverse()].join("\n");
    }
    return keptLines.reverse().join("\n");
  }

  buildHeaderText(
    page,
    totalPages,
    totalEntries,
    categoryFilter,
    playerDisplayName
  ) {
    const title = `## 📜 Game History — Page ${page}/${totalPages}`;
    const countLabel = `${totalEntries} event${totalEntries !== 1 ? "s" : ""}`;
    const pills = [];

    if (categoryFilter) {
      const categoryLabel = CATEGORY_LABELS[categoryFilter] || categoryFilter;
      pills.push(`\`Category: ${categoryLabel}\``);
    }

    if (playerDisplayName) {
      const safeName = DiscordV2.truncateText(
        String(playerDisplayName).replace(/`/g, "'"),
        MAX_PLAYER_PILL_CHARS
      );
      pills.push(`\`Player: ${safeName}\``);
    }

    const subtitle =
      pills.length > 0
        ? `-# ${countLabel} · ${pills.join(" · ")}`
        : `-# ${countLabel} · \`All actions\``;

    return `${title}\n${subtitle}`;
  }

  buildPaginationRow(page, totalPages, categoryFilter, playerId) {
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(
          this.buildHistoryButtonId(
            "prev",
            Math.max(1, page - 1),
            categoryFilter,
            playerId
          )
        )
        .setLabel("◀ Prev")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page <= 1),
      new ButtonBuilder()
        .setCustomId(
          this.buildHistoryButtonId(
            "next",
            Math.min(totalPages, page + 1),
            categoryFilter,
            playerId
          )
        )
        .setLabel("Next ▶")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(page >= totalPages)
    );
  }

  validatePage(page) {
    if (!Number.isInteger(page) || page < 1) return 1;
    return page;
  }

  filterAndSortHistory(history, categoryFilter, playerFilter) {
    if (!Array.isArray(history)) {
      console.warn("filterAndSortHistory received non-array history:", history);
      return [];
    }

    const targetPlayerId =
      typeof playerFilter === "string"
        ? playerFilter
        : playerFilter?.id || null;

    return history
      .filter((entry) => {
        if (!entry || !entry.action || !entry.actor || !entry.summary) {
          console.warn("Skipping malformed history entry:", entry);
          return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .filter((entry) => {
        if (categoryFilter && entry.action.category !== categoryFilter) {
          return false;
        }
        if (
          targetPlayerId &&
          String(entry.actor.userId) !== String(targetPlayerId)
        ) {
          return false;
        }
        return true;
      });
  }

  resolvePlayerDisplayName(playerId, interaction, gameData, playerUser = null) {
    if (!playerId) return null;
    const id = String(playerId);
    const cachedMember = interaction?.guild?.members?.cache?.get?.(id);
    if (cachedMember?.displayName) return cachedMember.displayName;
    if (playerUser?.username) return playerUser.username;
    const seatedPlayer = gameData?.players?.find?.(
      (p) => String(p.userId) === id
    );
    if (seatedPlayer?.name) return seatedPlayer.name;
    const historyActor = gameData?.history?.find?.(
      (e) => String(e?.actor?.userId) === id
    )?.actor;
    if (historyActor?.displayName) return historyActor.displayName;
    if (historyActor?.username) return historyActor.username;
    return id;
  }

  getNoResultsMessage(
    categoryFilter,
    playerFilter,
    interaction,
    gameData = null,
    playerUser = null
  ) {
    const playerId =
      typeof playerFilter === "string"
        ? playerFilter
        : playerFilter?.id || null;
    const playerDisplayName = playerId
      ? this.resolvePlayerDisplayName(
          playerId,
          interaction,
          gameData,
          playerUser || (typeof playerFilter === "object" ? playerFilter : null)
        )
      : null;

    if (categoryFilter && playerDisplayName) {
      return `No ${categoryFilter} actions found for ${playerDisplayName}.`;
    }
    if (categoryFilter) {
      return `No ${categoryFilter} actions found in this game's history.`;
    }
    if (playerDisplayName) {
      return `No actions found for ${playerDisplayName} in this game.`;
    }
    return "No history entries found.";
  }
}

module.exports = new History();
