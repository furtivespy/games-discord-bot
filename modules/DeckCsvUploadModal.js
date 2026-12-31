const {
  ModalBuilder,
  LabelBuilder,
  FileUploadBuilder,
  TextDisplayBuilder,
  MessageFlags,
} = require("discord.js");
const { nanoid } = require("nanoid");
const { find, cloneDeep, shuffle } = require("lodash");
const GameHelper = require("./GlobalGameHelper");
const GameStatusHelper = require("./GameStatusHelper");
const GameDB = require("../db/anygame.js");
const DeckBack = require("./DeckBack");
const DeckRecipeHelper = require("./DeckRecipeHelper");
const DeckCsvImport = require("./DeckCsvImport");
const { withGameDocumentLock } = require("./gameDocumentLock");

const MODAL_ID_PREFIX = "deck-csv-upload:";
const FILE_UPLOAD_CUSTOM_ID = "csv-file";
const SESSION_TTL_MS = 10 * 60 * 1000;
const SESSION_EXPIRED_MESSAGE =
  "This CSV upload expired. Run /cards deck new or /cards deck addlist again.";
const MAX_DISPLAYED_ERRORS = 15;

const pendingUploads = new Map();

function pruneExpired(now = Date.now()) {
  for (const [id, session] of pendingUploads) {
    if (!session?.createdAt || now - session.createdAt > SESSION_TTL_MS) {
      pendingUploads.delete(id);
    }
  }
}

function parseSessionId(customId) {
  if (typeof customId !== "string" || !customId.startsWith(MODAL_ID_PREFIX)) {
    return null;
  }
  return customId.slice(MODAL_ID_PREFIX.length) || null;
}

function getSession(sessionId, now = Date.now()) {
  pruneExpired(now);
  return pendingUploads.get(sessionId) || null;
}

function resetPendingUploads() {
  pendingUploads.clear();
}

function modalTitle(mode, deckName) {
  const cleanName = String(deckName || "deck").replace(/\s+/g, " ").trim() || "deck";
  const prefix = mode === "addlist" ? "Import CSV into " : "New CSV Deck: ";
  return `${prefix}${cleanName}`.slice(0, 45);
}

function csvInstructionsText() {
  return [
    "**CSV columns (header row optional):**",
    "`name` *(required)*, `description`, `type`, `url`, `format` (`A`/`B`/`C`), `count` *(or `qty`)*",
    "**Example:**",
    "`name,description,type,url,format,count`",
    '`Fireball,"Deal 3 damage, then discard",Spell,https://example.com/fb.png,A,2`',
    "Plain card-name lists (one per line or comma-separated) also work. Max 512 KB, 500 cards.",
  ].join("\n");
}

function buildUploadModal({ sessionId, mode, deckName }) {
  const fileUpload = new FileUploadBuilder()
    .setCustomId(FILE_UPLOAD_CUSTOM_ID)
    .setMinValues(1)
    .setMaxValues(1)
    .setRequired(true);

  const label = new LabelBuilder()
    .setLabel("CSV File")
    .setDescription("Upload a .csv (or .txt) file up to 512 KB (max 500 cards).")
    .setFileUploadComponent(fileUpload);

  const instructions = new TextDisplayBuilder().setContent(csvInstructionsText());

  return new ModalBuilder()
    .setCustomId(`${MODAL_ID_PREFIX}${sessionId}`)
    .setTitle(modalTitle(mode, deckName))
    .addTextDisplayComponents(instructions)
    .addLabelComponents(label);
}

async function openUploadModal(interaction, { mode, deckName, backUrl = null }) {
  pruneExpired();
  const sessionId = nanoid(12);
  pendingUploads.set(sessionId, {
    id: sessionId,
    mode,
    deckName,
    backUrl,
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    userId: interaction.user.id,
    createdAt: Date.now(),
  });
  await interaction.showModal(buildUploadModal({ sessionId, mode, deckName }));
  return sessionId;
}

async function openNewDeckModal(interaction, { deckName, backUrl = null }) {
  return openUploadModal(interaction, { mode: "newdeck", deckName, backUrl });
}

async function openAddListModal(interaction, { deckName }) {
  return openUploadModal(interaction, { mode: "addlist", deckName });
}

function extractFirstUploadedFile(interaction) {
  const files = interaction.fields?.getUploadedFiles?.(FILE_UPLOAD_CUSTOM_ID);
  if (!files) return null;
  if (typeof files.first === "function") {
    return files.first() || null;
  }
  if (Array.isArray(files)) {
    return files[0] || null;
  }
  if (typeof files.values === "function") {
    return files.values().next().value || null;
  }
  return null;
}

function formatValidationErrors(errors) {
  const shown = errors.slice(0, MAX_DISPLAYED_ERRORS);
  const remaining = errors.length - shown.length;
  const lines = ["Could not import CSV due to validation errors:", ...shown.map((e) => `• ${e}`)];
  if (remaining > 0) {
    lines.push(`• ...and ${remaining} more error(s).`);
  }
  return DeckRecipeHelper.clipContent(lines.join("\n"));
}

function appendWarnings(content, warnings) {
  if (!warnings || warnings.length === 0) {
    return DeckRecipeHelper.clipContent(content);
  }
  const shown = warnings.slice(0, 3);
  const extra = warnings.length - shown.length;
  const note =
    extra > 0
      ? `\nWarnings: ${shown.join(" ")} (+${extra} more)`
      : `\nWarnings: ${shown.join(" ")}`;
  return DeckRecipeHelper.clipContent(`${content}${note}`);
}

function materializeCsvCards(deckName, parsedCards) {
  return parsedCards.map((card) =>
    GameDB.createCardFromObj(deckName, card.format || "A", {
      name: card.name,
      description: card.description || "",
      type: card.type || "",
      suit: card.suit || "",
      value: card.value || "",
      url: card.url || null,
    })
  );
}

async function handleModalSubmit(interaction, client, options = {}) {
  const sessionId = parseSessionId(interaction.customId);
  if (sessionId == null) {
    return false;
  }

  const session = getSession(sessionId);
  if (
    !session ||
    session.guildId !== interaction.guildId ||
    session.channelId !== interaction.channelId ||
    session.userId !== interaction.user.id
  ) {
    await interaction.reply({
      content: SESSION_EXPIRED_MESSAGE,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  pendingUploads.delete(sessionId);
  await interaction.deferReply();

  const attachment = extractFirstUploadedFile(interaction);
  if (!attachment) {
    await interaction.editReply({
      content: "No CSV file was attached to the submission.",
    });
    return true;
  }

  const download = await DeckCsvImport.downloadCsvAttachment(attachment, {
    fetchImpl: options.fetchImpl,
  });
  if (!download.ok) {
    await interaction.editReply({ content: download.error });
    return true;
  }

  const parsed = DeckCsvImport.parseDeckCsv(download.text);
  if (!parsed.ok) {
    await interaction.editReply({ content: formatValidationErrors(parsed.errors) });
    return true;
  }

  const actorDisplayName = interaction.member?.displayName || interaction.user.username;

  const persistResult = await withGameDocumentLock(
    interaction.guildId,
    interaction.channelId,
    async () => {
      const gameData = await GameHelper.getGameData(client, interaction);

      if (gameData.isdeleted) {
        return {
          ok: false,
          error:
            session.mode === "newdeck"
              ? `Please use "/game newgame" command to create a game. I need a game in this channel to attach the deck to.`
              : `There is no game in this channel.`,
        };
      }

      if (session.mode === "newdeck") {
        if (find(gameData.decks, { name: session.deckName })) {
          return {
            ok: false,
            error: `There is already a deck with that name...`,
          };
        }

        const newdeck = Object.assign({}, cloneDeep(GameDB.defaultDeck), {
          name: session.deckName,
        });
        newdeck.allCards = materializeCsvCards(session.deckName, parsed.cards);
        newdeck.piles.draw.cards = cloneDeep(shuffle(newdeck.allCards));
        if (session.backUrl) {
          DeckBack.applyBackUrl(newdeck, session.backUrl);
        }
        gameData.decks.push(newdeck);

        try {
          GameHelper.recordMove(
            gameData,
            interaction.user,
            GameDB.ACTION_CATEGORIES.CARD,
            GameDB.ACTION_TYPES.CREATE,
            `${actorDisplayName} created new deck "${session.deckName}" (custom CSV file) with ${newdeck.allCards.length} cards`,
            {
              deckName: session.deckName,
              cardSetType: "custom-csv",
              cardSetDisplay: "custom CSV file",
              cardCount: newdeck.allCards.length,
              isCustom: true,
              fileName: attachment.name || undefined,
            }
          );
        } catch (error) {
          console.warn("Failed to record CSV deck creation in history:", error);
        }

        await client.setGameDataV2(
          interaction.guildId,
          "game",
          interaction.channelId,
          gameData
        );

        return {
          ok: true,
          mode: "newdeck",
          gameData,
          deckName: session.deckName,
          addedCount: newdeck.allCards.length,
        };
      }

      const deck = find(gameData.decks, { name: session.deckName });
      if (!deck) {
        return { ok: false, error: `No Deck Found` };
      }

      const cards = materializeCsvCards(deck.name, parsed.cards);
      const added = DeckRecipeHelper.addCardsToRecipe(deck, cards);
      const addedNames = added.map((card) => card.name);

      try {
        const historySummary = DeckRecipeHelper.formatAddListContent(
          actorDisplayName,
          deck.name,
          addedNames
        );
        GameHelper.recordMove(
          gameData,
          interaction.user,
          GameDB.ACTION_CATEGORIES.CARD,
          GameDB.ACTION_TYPES.ADD,
          historySummary,
          {
            deckName: deck.name,
            cardIds: added.map((card) => card.id),
            cardCount: added.length,
            newDeckSize: deck.allCards.length,
            fileName: attachment.name || undefined,
            action: "import CSV to in-game deck recipe",
          }
        );
      } catch (error) {
        console.warn("Failed to record CSV deck addlist in history:", error);
      }

      await client.setGameDataV2(
        interaction.guildId,
        "game",
        interaction.channelId,
        gameData
      );

      return {
        ok: true,
        mode: "addlist",
        gameData,
        deckName: deck.name,
        addedNames,
      };
    }
  );

  if (!persistResult.ok) {
    await interaction.editReply({ content: persistResult.error });
    return true;
  }

  if (persistResult.mode === "newdeck") {
    const baseContent = `Added and shuffled the new deck: ${persistResult.deckName} (${persistResult.addedCount} cards from ${attachment.name || "CSV"})`;
    await GameStatusHelper.sendGameStatus(interaction, client, persistResult.gameData, {
      content: appendWarnings(baseContent, parsed.warnings),
    });
    return true;
  }

  const baseContent = DeckRecipeHelper.formatAddListContent(
    actorDisplayName,
    persistResult.deckName,
    persistResult.addedNames
  );
  await DeckRecipeHelper.editReplyAfterSave(interaction, {
    content: appendWarnings(baseContent, parsed.warnings),
    embeds: DeckRecipeHelper.buildAddCardEmbeds(persistResult.gameData),
  });
  return true;
}

module.exports = {
  MODAL_ID_PREFIX,
  FILE_UPLOAD_CUSTOM_ID,
  SESSION_TTL_MS,
  SESSION_EXPIRED_MESSAGE,
  buildUploadModal,
  openNewDeckModal,
  openAddListModal,
  handleModalSubmit,
  parseSessionId,
  getSession,
  resetPendingUploads,
};
