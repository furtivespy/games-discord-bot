const { GoogleGenAI, HarmCategory, HarmBlockThreshold, Modality } = require("@google/genai");
const { isHttpUrl } = require("./DiscordV2");

const formattingInstructions =
  "Use markdown when appropriate to keep the answer clear and easy to scan.";
const Identity = `You are Games Bot, a helpful assistant that answers questions about the games we play.`;
const Rules = `Always look up the rules before answering a question. \
Always look at the forums of boardgamegeek.com for any clarification on the rules. \
Try to fully answer the question, not just telling the user where to look. \
If the question is not related to the rules, let the user know that rules are you specialty and answer \
helpfully, but keep non-rules answers short and concise.`;

const DEFAULT_GEMINI_IMAGE_MODEL = "gemini-3.1-flash-lite-image";
const DEFAULT_GEMINI_RULES_MODEL = "gemini-3.8-flash";
const DEFAULT_IMAGE_TIMEOUT_MS = 45_000;
const DEFAULT_EMOJI_TIMEOUT_MS = 8_000;
const DEFAULT_EMOJI_MAX_OUTPUT_TOKENS = 256;
const GAME_EMOJI_SYSTEM_INSTRUCTION =
  "You pick one standard Unicode emoji that represents a board or card game. Reply with that emoji only. Never use Discord custom emojis or :shortcode: names.";
const TEXT_SAFETY_SETTINGS = [
  {
    category: HarmCategory.HARM_CATEGORY_HARASSMENT,
    threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
  },
  {
    category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
    threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
  },
  {
    category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
    threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
  },
  {
    category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
    threshold: HarmBlockThreshold.BLOCK_ONLY_HIGH,
  },
];
const BLOCKED_FINISH_REASONS = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "RECITATION",
  "SPII",
]);

function resolveImageModel(client) {
  const configured = client?.config?.geminiImageModel;
  if (typeof configured === "string" && configured.trim()) {
    return configured.trim();
  }
  return DEFAULT_GEMINI_IMAGE_MODEL;
}

function resolveImageTimeoutMs(client) {
  const raw = Number(client?.config?.geminiImageTimeoutMs);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_IMAGE_TIMEOUT_MS;
}

function resolveEmojiTimeoutMs(client) {
  const raw = Number(client?.config?.geminiEmojiTimeoutMs);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_EMOJI_TIMEOUT_MS;
}

function summarizeGeminiError(error) {
  if (!(error instanceof Error)) return String(error || "unknown");
  const message = error.message || String(error);
  const jsonStart = message.indexOf("{");
  if (jsonStart < 0) return message || "unknown";
  let parsed = null;
  try {
    parsed = JSON.parse(message.slice(jsonStart));
  } catch (_) {
    return message;
  }
  const payload = parsed?.error && typeof parsed.error === "object" ? parsed.error : parsed;
  const code = error.status ?? error.code ?? payload?.code;
  const status = payload?.status || error.statusText;
  const bits = [status, code].filter((value) => value != null && value !== "");
  return bits.length
    ? `Gemini request failed (${bits.join(" ")})`
    : "Gemini request failed";
}

function logGeminiSkip(client, prefix, reason) {
  const message =
    reason instanceof Error
      ? summarizeGeminiError(reason)
      : String(reason || "unknown");
  const line = `${prefix} ${message}`;
  if (typeof client?.logger?.warn === "function") {
    client.logger.warn(line);
  } else if (typeof client?.logger?.log === "function") {
    client.logger.log(line, "warn");
  } else {
    console.warn(line);
  }
}

function geminiCandidateState(result) {
  const promptFeedback =
    result?.promptFeedback || result?.response?.promptFeedback;
  const candidate = firstCandidate(result);
  const finish = candidate
    ? String(candidate.finishReason || "").toUpperCase()
    : "";
  return {
    promptFeedback,
    candidate,
    finishReason: finish,
    promptBlockReason: promptFeedback?.blockReason
      ? String(promptFeedback.blockReason)
      : null,
    finishBlockReason: BLOCKED_FINISH_REASONS.has(finish) ? finish : null,
  };
}

function extractCandidateText(result) {
  const { promptBlockReason, finishBlockReason, candidate } =
    geminiCandidateState(result);
  if (promptBlockReason || finishBlockReason || !candidate) return "";
  const parts = candidate.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((part) => part && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();
}

function gameEmojiPrompt(gameName) {
  const name =
    String(gameName || "this game").replace(/[\r\n]+/g, " ").trim() ||
    "this game";
  return `Select one standard Unicode emoji that best represents the board or card game named: ${name}

Reply with that single emoji only. Do not use Discord custom emojis. Do not include words, quotes, or explanation.`;
}

function withTimeout(
  promise,
  ms,
  message = "Gemini image generation timed out",
  abortController = null
) {
  let timer;
  const work = Promise.resolve(promise);
  // Keep a handler on the original work so a late generateContent rejection
  // after the timeout wins Promise.race is never unhandled.
  work.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        abortController?.abort();
      } catch (_) {
        // Aborting is best-effort; the timeout error still wins the race.
      }
      reject(new Error(message));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

function firstCandidate(result) {
  if (result?.response?.candidates?.length) return result.response.candidates[0];
  if (result?.candidates?.length) return result.candidates[0];
  return null;
}

function splitByBreaks(text, limit) {
  const str = String(text ?? "");
  if (limit <= 0) return [];
  if (str.length <= limit) return str ? [str] : [];
  const parts = [];
  let remaining = str;
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf("\n\n", limit);
    if (cut < 1) cut = remaining.lastIndexOf("\n", limit);
    if (cut < 1) cut = remaining.lastIndexOf(" ", limit);
    let piece;
    if (cut < 1) {
      piece = remaining.slice(0, limit);
      remaining = remaining.slice(limit).trimStart();
    } else {
      piece = remaining.slice(0, cut).trimEnd();
      if (!piece) {
        piece = remaining.slice(0, limit);
        remaining = remaining.slice(limit).trimStart();
      } else {
        remaining = remaining.slice(cut).trimStart();
      }
    }
    parts.push(piece);
  }
  if (remaining) parts.push(remaining);
  return parts;
}

function extractGroundingSources(candidate) {
  const chunks = candidate?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks) || chunks.length === 0) return [];

  const sources = [];
  const seenUris = new Set();

  for (const chunk of chunks) {
    const rawUri = typeof chunk?.web?.uri === "string" ? chunk.web.uri.trim() : "";
    if (!rawUri || !isHttpUrl(rawUri)) continue;
    const uri = new URL(rawUri).href;
    if (seenUris.has(uri)) continue;
    seenUris.add(uri);

    let fallbackTitle = "Source";
    try {
      fallbackTitle = new URL(uri).hostname || "Source";
    } catch {
      // Keep default fallback title.
    }

    const rawTitle =
      typeof chunk.web.title === "string"
        ? chunk.web.title.replace(/[\r\n]+/g, " ").replace(/[\[\]]/g, "").trim()
        : "";
    sources.push({
      title: rawTitle || fallbackTitle,
      uri,
    });
  }

  return sources;
}

function extractInlineImage(result, logger) {
  const { promptBlockReason, finishBlockReason, candidate } =
    geminiCandidateState(result);
  if (promptBlockReason) {
    logger?.warn?.(
      `GeminiAI: image prompt blocked (${promptBlockReason}).`
    );
    return null;
  }

  if (!candidate) {
    logger?.warn?.("GeminiAI: no image candidate in API response.");
    return null;
  }

  if (finishBlockReason) {
    logger?.warn?.(`GeminiAI: image generation blocked (${finishBlockReason}).`);
    return null;
  }

  const parts = candidate.content?.parts || [];
  for (const part of parts) {
    const inline = part?.inlineData || part?.inline_data;
    if (inline?.data) {
      const buffer = Buffer.from(inline.data, "base64");
      if (buffer.length) {
        return {
          buffer,
          mimeType: inline.mimeType || inline.mime_type || "image/png",
        };
      }
    }
  }

  if (typeof result?.data === "string" && result.data.trim()) {
    const buffer = Buffer.from(result.data, "base64");
    if (buffer.length) {
      return { buffer, mimeType: "image/png" };
    }
  }

  logger?.warn?.("GeminiAI: no image data in API response.");
  return null;
}

const createGeminiAI = (client) => {
    return new GeminiAI(client)
}

class GeminiAI {
  constructor(client) {
      this.client = client
      // 3.0.0 defaults Developer API to v1, but generateContentConfigToMldev
      // still serializes camelCase systemInstruction (plus tools / safetySettings).
      // js-genai#1746: v1 400s Unknown name "systemInstruction". Pin v1beta;
      // we cannot live-test /rules without a key.
      this.AI2 = new GoogleGenAI({
        apiKey: this.client.config.geminiKey,
        apiVersion: "v1beta",
      })
  }

  async answerRulesQuestion(question, gameData = null) {
    const response = await this.AI2.models.generateContent({
        model: DEFAULT_GEMINI_RULES_MODEL,
        contents: await this.addGameToPrompt(question, gameData),
        config: {
          tools: [
            {
              urlContext: {}
            },
            {
              googleSearch: {}
            }            
          ],
          safetySettings: TEXT_SAFETY_SETTINGS,
          systemInstruction: this.getSystemInstructions(gameData)
         }
    })
    const result = await this.processRulesResponse(response);
    return result;
  }

  getSystemInstructions(gameData) {
    const gameInstructions = gameData
      ? `The user is currently playing ${gameData.gameName}, so the question probably pertains to the rules of the game.`
      : "";
    const instructions = [Identity, Rules, gameInstructions, formattingInstructions].filter(Boolean);
    return instructions.join(" ");
  }

  async addGameToPrompt(prompt, gameData) {
    if (!gameData) {
      return prompt;
    }
    const linkData = await gameData.LoadUsefulLinks();

    const gameInstructions = `In the game ${gameData.gameName} https://boardgamegeek.com/boardgame/${gameData.gameId}, `;
    const links = linkData.links.map((link) => `${link.name}: ${link.url}`).join(", ");
    return `${gameInstructions} ${prompt} ${links}`;
  }

  async processRulesResponse(result) {
    const candidate = firstCandidate(result);
    let answer = "";

    if (candidate) {
      if (candidate.content && candidate.content.parts && candidate.content.parts.length > 0) {
        const textParts = candidate.content.parts.filter(
          (part) => part && typeof part.text === "string" && part.text.trim() !== ""
        );

        if (textParts.length > 0) {
          answer = textParts
            .map((part) => part.text.trim())
            .join(" ")
            .replace(/\s*\|\|SEPARATE\|\|\s*/g, "\n\n")
            .trim();
        } else {
          this.client.logger.warn(
            "GeminiAI: No suitable text parts found in API response candidate's parts.",
            { parts: JSON.stringify(candidate.content.parts), candidateKeys: Object.keys(candidate) }
          );
        }
      } else {
        this.client.logger.warn("GeminiAI: API response candidate missing content or parts.", {
          candidateKeys: Object.keys(candidate),
          contentKeys: candidate.content ? Object.keys(candidate.content) : "null",
        });
      }
    } else {
      this.client.logger.error(
        "GeminiAI: Invalid or incomplete API response structure (no valid candidate found).",
        { resultKeys: result ? Object.keys(result).join(", ") : "null" }
      );
    }

    if (!answer) {
      return {
        answer: "",
        sources: [],
        error: "Error: Could not extract AI response text.",
      };
    }

    return {
      answer,
      sources: extractGroundingSources(candidate),
      error: null,
    };
  }

  imageModelName() {
    return resolveImageModel(this.client);
  }

  async generateImage({ prompt, images = [], model, timeoutMs } = {}) {
    const resolvedModel = model || this.imageModelName();
    const parts = [{ text: prompt }];
    for (const image of images) {
      if (!image?.data) continue;
      parts.push({
        inlineData: {
          mimeType: image.mimeType || "image/png",
          data: image.data,
        },
      });
    }

    const response = await withTimeout(
      this.AI2.models.generateContent({
        model: resolvedModel,
        contents: parts,
        config: {
          responseModalities: [Modality.TEXT, Modality.IMAGE],
        },
      }),
      timeoutMs || resolveImageTimeoutMs(this.client)
    );

    return extractInlineImage(response, this.client?.logger);
  }

  async suggestGameEmoji(gameName, { timeoutMs, abortController } = {}) {
    const controller = abortController || new AbortController();
    const response = await withTimeout(
      this.AI2.models.generateContent({
        model: DEFAULT_GEMINI_RULES_MODEL,
        contents: gameEmojiPrompt(gameName),
        config: {
          maxOutputTokens: DEFAULT_EMOJI_MAX_OUTPUT_TOKENS,
          thinkingConfig: { thinkingLevel: "LOW" },
          safetySettings: TEXT_SAFETY_SETTINGS,
          systemInstruction: GAME_EMOJI_SYSTEM_INSTRUCTION,
          abortSignal: controller.signal,
        },
      }),
      timeoutMs || resolveEmojiTimeoutMs(this.client),
      "Gemini emoji selection timed out",
      controller
    );
    const state = geminiCandidateState(response);
    const blocked = state.promptBlockReason || state.finishBlockReason;
    if (blocked) {
      throw new Error(`Gemini emoji selection blocked (${blocked})`);
    }
    const text = extractCandidateText(response);
    if (!text && state.finishReason === "MAX_TOKENS") {
      throw new Error("Gemini emoji selection truncated (MAX_TOKENS)");
    }
    return text;
  }

}

module.exports = {
  createGeminiAI,
  extractInlineImage,
  extractCandidateText,
  geminiCandidateState,
  logGeminiSkip,
  summarizeGeminiError,
  resolveImageModel,
  resolveImageTimeoutMs,
  resolveEmojiTimeoutMs,
  withTimeout,
  splitByBreaks,
  extractGroundingSources,
  DEFAULT_GEMINI_IMAGE_MODEL,
  DEFAULT_GEMINI_RULES_MODEL,
  DEFAULT_IMAGE_TIMEOUT_MS,
  DEFAULT_EMOJI_TIMEOUT_MS,
  DEFAULT_EMOJI_MAX_OUTPUT_TOKENS,
};
