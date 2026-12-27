const SlashCommand = require("../../base/SlashCommand.js");
const {
  CollapsibleBuilder,
  CollapsibleItemBuilder,
  ContainerBuilder,
  MessageFlags,
  SeparatorBuilder,
  SeparatorSpacingSize,
  SlashCommandBuilder,
  TextDisplayBuilder,
} = require("discord.js");
const DiscordV2 = require("../../modules/DiscordV2.js");
const GoogleGemini = require("../../modules/GoogleGemini.js");
const GameHelper = require("../../modules/GlobalGameHelper.js");
const BoardGameGeek = require("../../modules/BoardGameGeek");

const RULES_ACCENT_COLOR = 0x5865f2;
const MAX_GAME_NAME_CHARS = 80;
const MAX_QUESTION_HEADER_CHARS = 200;
const CONTINUATION_HEADER = "-# Rules (continued)";

function sanitizeSingleLine(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

function buildHeaderText(question, gameName) {
  const cleanGame = sanitizeSingleLine(gameName);
  const titleLine = cleanGame
    ? `### 📖 Rules — ${DiscordV2.truncateText(cleanGame, MAX_GAME_NAME_CHARS)}`
    : "### 📖 Rules";

  const cleanQuestion = sanitizeSingleLine(question);
  if (!cleanQuestion) return titleLine;

  return `${titleLine}\n-# ${DiscordV2.truncateText(cleanQuestion, MAX_QUESTION_HEADER_CHARS)}`;
}

function formatSourceLines(sources) {
  if (!Array.isArray(sources)) return [];
  const lines = [];
  for (const source of sources) {
    const rawUri = typeof source?.uri === "string" ? source.uri.trim() : "";
    if (!rawUri || !DiscordV2.isHttpUrl(rawUri)) continue;
    const safeUri = new URL(rawUri).href.replace(/[<>]/g, (ch) =>
      encodeURIComponent(ch)
    );
    const rawTitle = sanitizeSingleLine(source?.title).replace(/[\[\]]/g, "");
    const title = rawTitle || "Source";
    lines.push(`- [${title}](<${safeUri}>)`);
  }
  return lines;
}

function formatSourcesLabel(count) {
  const label = count === 1 ? "Sources (1 link)" : `Sources (${count} links)`;
  return DiscordV2.truncateText(label, DiscordV2.MAX_COLLAPSIBLE_LABEL);
}

function splitAnswerForContainers(answer, firstBudget, nextBudget) {
  const trimmed = String(answer ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.length <= firstBudget) return [trimmed];

  const firstParts = GoogleGemini.splitByBreaks(trimmed, firstBudget);
  const firstChunk = firstParts[0];
  const remaining = trimmed.slice(firstChunk.length).trimStart();

  if (!remaining) return [firstChunk];
  return [firstChunk, ...GoogleGemini.splitByBreaks(remaining, nextBudget)];
}

function buildSourcesCollapsible(label, content) {
  const item = new CollapsibleItemBuilder()
    .setLabel(label)
    .setExpanded(false)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(content));
  return new CollapsibleBuilder().addItems(item);
}

function buildRulesReplyPayloads({ question, answer, sources = [], gameName = null }) {
  const headerText = buildHeaderText(question, gameName);
  const firstBodyBudget = Math.max(1, DiscordV2.MAX_V2_TEXT_CHARS - headerText.length);
  const nextBodyBudget = Math.max(1, DiscordV2.MAX_V2_TEXT_CHARS - CONTINUATION_HEADER.length);

  const bodyChunks = splitAnswerForContainers(answer, firstBodyBudget, nextBodyBudget);
  if (bodyChunks.length === 0) return [];

  const containers = bodyChunks.map((chunk, index) => {
    const container = new ContainerBuilder().setAccentColor(RULES_ACCENT_COLOR);
    const chunkHeader = index === 0 ? headerText : CONTINUATION_HEADER;
    container
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(chunkHeader))
      .addSeparatorComponents(
        new SeparatorBuilder()
          .setDivider(true)
          .setSpacing(SeparatorSpacingSize.Small)
      )
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(chunk));

    return {
      container,
      usedChars: chunkHeader.length + chunk.length,
    };
  });

  const sourceLines = formatSourceLines(sources);
  if (sourceLines.length > 0) {
    const sourcesLabel = formatSourcesLabel(sourceLines.length);
    const last = containers[containers.length - 1];
    const remainingBudget = Math.max(0, DiscordV2.MAX_V2_TEXT_CHARS - last.usedChars);
    const fittedInLast =
      remainingBudget > 0 ? DiscordV2.truncateLines(sourceLines, remainingBudget) : "";

    if (fittedInLast.includes("](<")) {
      last.container
        .addSeparatorComponents(
          new SeparatorBuilder()
            .setDivider(true)
            .setSpacing(SeparatorSpacingSize.Small)
        )
        .addCollapsibleComponents(buildSourcesCollapsible(sourcesLabel, fittedInLast));
    } else {
      const standaloneSources = DiscordV2.truncateLines(
        sourceLines,
        DiscordV2.MAX_V2_TEXT_CHARS
      );
      if (standaloneSources.includes("](<")) {
        const sourcesContainer = new ContainerBuilder()
          .setAccentColor(RULES_ACCENT_COLOR)
          .addCollapsibleComponents(
            buildSourcesCollapsible(sourcesLabel, standaloneSources)
          );
        containers.push({
          container: sourcesContainer,
          usedChars: standaloneSources.length,
        });
      }
    }
  }

  return containers.map(({ container }) => ({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  }));
}

class Rules extends SlashCommand {
  constructor(client) {
    super(client, {
      name: "rules",
      description: "Ask questions about game rules using AI",
      usage: "Use this command to get AI-powered answers about game rules",
      enabled: true,
      permLevel: "User",
    });
    this.data = new SlashCommandBuilder()
      .setName(this.help.name)
      .setDescription(this.help.description)
      .addStringOption((option) =>
        option
          .setName("question")
          .setDescription("Your question about game rules")
          .setRequired(true)
      );
  }

  async execute(interaction) {
    let postedAnswer = false;
    try {
      const question = interaction.options.getString("question");

      // Defer reply (network round-trip) concurrently with fetching game context.
      // getGameData failures are swallowed here (not surfaced via Promise.all) so a
      // missing/broken game context still degrades gracefully instead of failing
      // the whole command, matching the original try/catch behavior.
      const [, gameData] = await Promise.all([
        interaction.deferReply(),
        GameHelper.getGameData(this.client, interaction).catch((e) => {
          this.client.logger.warn("Could not get game context for rules command", {
            error: e.message,
          });
          return null;
        }),
      ]);

      // Try to get current game context for better AI responses
      let bggData = null;
      try {
        if (gameData && gameData.bggGameId && !gameData.isdeleted) {
          bggData = await BoardGameGeek.CreateAndLoad(
            gameData.bggGameId,
            this.client,
            interaction
          );
        }
      } catch (e) {
        // Silently continue without game context if we can't get it
        this.client.logger.warn("Could not get game context for rules command", {
          error: e.message,
        });
      }

      const gameName =
        bggData?.gameName ||
        (gameData && !gameData.isdeleted ? gameData.name : null);

      // Initialize Gemini AI and get structured response
      const geminiAI = GoogleGemini.createGeminiAI(this.client);
      const result = await geminiAI.answerRulesQuestion(question, bggData);

      const payloads =
        result && !result.error && result.answer
          ? buildRulesReplyPayloads({
              question,
              answer: result.answer,
              sources: result.sources,
              gameName,
            })
          : [];

      if (payloads.length > 0) {
        await interaction.editReply(payloads[0]);
        postedAnswer = true;

        for (let i = 1; i < payloads.length; i++) {
          await interaction.followUp(payloads[i]);
        }
      } else {
        await interaction.editReply({
          content:
            "I'm sorry, I couldn't generate a response to your question. Please try rephrasing your question.",
        });
      }
    } catch (e) {
      this.client.logger.error(e, "Rules command error");

      // A later follow-up must not overwrite the answer that already posted successfully.
      if (postedAnswer) {
        return;
      }

      // Handle error response
      const errorMessage =
        "I encountered an error while processing your question. Please try again later.";

      if (interaction.deferred) {
        await interaction.editReply({ content: errorMessage });
      } else {
        await interaction.reply({ content: errorMessage, flags: MessageFlags.Ephemeral });
      }
    }
  }
}

Rules.buildRulesReplyPayloads = buildRulesReplyPayloads;

module.exports = Rules;
