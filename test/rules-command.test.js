const { afterEach, describe, expect, test } = require("bun:test");
const { ComponentType, MessageFlags } = require("discord.js");
const DiscordV2 = require("../modules/DiscordV2");
const Rules = require("../slashcommands/info/rules");
const GoogleGemini = require("../modules/GoogleGemini");
const {
  collectedReplyText,
  createActiveGame,
  withBggStub,
  withHarness,
} = require("./helpers/harness");

const originalCreateGeminiAI = GoogleGemini.createGeminiAI;
const ERROR_MESSAGE =
  "I encountered an error while processing your question. Please try again later.";

afterEach(() => {
  GoogleGemini.createGeminiAI = originalCreateGeminiAI;
});

function vertexGroundingUri(index) {
  const prefix = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/";
  return `${prefix}${"A".repeat(237 - prefix.length)}${index}`;
}

function stubGroundedRules(answer, groundingChunks) {
  GoogleGemini.createGeminiAI = (client) => {
    const gemini = originalCreateGeminiAI({
      ...client,
      config: { ...client.config, geminiKey: "test-key" },
      logger: client.logger || { warn() {}, error() {} },
    });
    gemini.AI2 = {
      models: {
        generateContent: async () => ({
          candidates: [
            {
              content: { parts: [{ text: answer }] },
              groundingMetadata: { groundingChunks },
            },
          ],
        }),
      },
    };
    return gemini;
  };
}

function stubRulesResult(result) {
  GoogleGemini.createGeminiAI = () => ({
    answerRulesQuestion: async () => result,
  });
}

async function runRules(harness) {
  await new Rules(harness.client).execute(harness.interaction);
}

function assertValidV2ContainerPayload(payload) {
  expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
  expect(payload.allowedMentions).toEqual({ parse: [] });
  expect(payload.content).toBeUndefined();
  expect(payload.embeds).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const container = payload.components[0].toJSON();
  expect(container.type).toBe(ComponentType.Container);
  expect(DiscordV2.countV2TextDisplayChars(payload.components)).toBeLessThanOrEqual(
    DiscordV2.MAX_V2_TEXT_CHARS
  );
  expect(DiscordV2.countV2Components(payload.components)).toBeLessThanOrEqual(
    DiscordV2.MAX_V2_COMPONENTS
  );
  return container;
}

describe("/rules", () => {
  test("renders inside a single Components V2 Container with collapsed Sources CollapsibleItem", async () => {
    await withHarness(
      { options: { strings: { question: "Catan robber distance?" } } },
      async (harness) => {
        const groundingChunks = Array.from({ length: 8 }, (_, i) => ({
          web: {
            title: `Catan Distance Rule ${i + 1}`,
            uri: vertexGroundingUri(i),
          },
        }));
        stubGroundedRules(
          "The robber must be at least two roads away.",
          groundingChunks
        );

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);

        const container = assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const texts = container.components.filter(
          (c) => c.type === ComponentType.TextDisplay
        );
        expect(texts[0].content).toContain("### 📖 Rules");
        expect(texts[0].content).toContain("Catan robber distance?");
        expect(texts[1].content).toContain(
          "The robber must be at least two roads away."
        );

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible).toBeDefined();
        expect(collapsible.items).toHaveLength(1);
        const sourcesItem = collapsible.items[0];
        expect(sourcesItem.label).toBe("Sources (8 links)");
        expect(sourcesItem.expanded).toBe(false);

        const sourcesContent = sourcesItem.components
          .filter((c) => c.type === ComponentType.TextDisplay)
          .map((c) => c.content)
          .join("\n");
        for (let i = 0; i < 8; i++) {
          expect(sourcesContent).toContain(
            `[Catan Distance Rule ${i + 1}](<${vertexGroundingUri(i)}>)`
          );
        }
        expect(collectedReplyText(harness)).not.toContain(ERROR_MESSAGE);
      }
    );
  });

  test("includes game header context when run in a game channel with BGG data", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ name: "catan-room", bggGameId: 13 }),
        options: { strings: { question: "How does trading work?" } },
      },
      async (harness) => {
        stubRulesResult({
          answer: "You may trade with other players or the bank on your turn.",
          sources: [
            { title: "Catan Almanac", uri: "https://boardgamegeek.com/thread/1" },
          ],
          error: null,
        });

        await withBggStub(
          {
            CreateAndLoad: async () => ({
              gameId: 13,
              gameName: "Catan",
              LoadUsefulLinks: async () => ({ links: [] }),
            }),
          },
          async () => {
            await runRules(harness);
          }
        );

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);
        const container = assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const header = container.components.find(
          (c) => c.type === ComponentType.TextDisplay
        );
        expect(header.content).toContain("### 📖 Rules — Catan");
        expect(header.content).toContain("How does trading work?");

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible.items[0].label).toBe("Sources (1 link)");
        expect(collapsible.items[0].expanded).toBe(false);
      }
    );
  });

  test("omits Sources Collapsible when there are no grounding links", async () => {
    await withHarness(
      { options: { strings: { question: "What is a deck?" } } },
      async (harness) => {
        stubRulesResult({
          answer: "A deck is a stack of cards.",
          sources: [],
          error: null,
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);
        const container = assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible).toBeUndefined();
      }
    );
  });

  test("truncates oversized Sources list on whole-line boundaries without splitting into follow-ups", async () => {
    await withHarness(
      { options: { strings: { question: "Every rule edge case?" } } },
      async (harness) => {
        const sources = Array.from({ length: 20 }, (_, i) => ({
          title: `Long Grounding Source ${i + 1}`,
          uri: vertexGroundingUri(i),
        }));
        stubRulesResult({
          answer: "Short answer that easily fits in one V2 container.",
          sources,
          error: null,
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);
        const container = assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible.items[0].label).toBe("Sources (20 links)");
        const sourcesContent = collapsible.items[0].components[0].content;
        expect(sourcesContent).toContain("… and ");
        expect(sourcesContent).toContain("Long Grounding Source 1");
      }
    );
  });

  test("splits answers exceeding 4,000 chars into V2 follow-up containers with Sources on the final container", async () => {
    await withHarness(
      { options: { strings: { question: "Explain the full combat phase?" } } },
      async (harness) => {
        const longAnswer = [
          "Section 1: ".concat("Combat begins with declaring attackers. ".repeat(70)),
          "Section 2: ".concat("Defenders assign blocks and resolve damage. ".repeat(70)),
        ].join("\n\n");
        expect(longAnswer.length).toBeGreaterThan(DiscordV2.MAX_V2_TEXT_CHARS);

        stubRulesResult({
          answer: longAnswer,
          sources: [
            { title: "BGG FAQ", uri: "https://boardgamegeek.com/thread/99" },
          ],
          error: null,
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp.length).toBeGreaterThanOrEqual(1);

        const payloads = [
          ...harness.calls.editReply,
          ...harness.calls.followUp,
        ];
        const containers = payloads.map(assertValidV2ContainerPayload);

        // Sources collapsible lives on the final container only.
        for (let i = 0; i < containers.length - 1; i++) {
          expect(
            containers[i].components.find(
              (c) => c.type === ComponentType.Collapsible
            )
          ).toBeUndefined();
        }
        const finalCollapsible = containers[containers.length - 1].components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(finalCollapsible).toBeDefined();
        expect(finalCollapsible.items[0].label).toBe("Sources (1 link)");
        expect(finalCollapsible.items[0].expanded).toBe(false);

        const allText = collectedReplyText(harness);
        expect(allText).toContain("Section 1:");
        expect(allText).toContain("Section 2:");
        expect(allText).toContain("BGG FAQ");
      }
    );
  });

  test("follow-up failure does not replace the posted answer with an error", async () => {
    await withHarness(
      { options: { strings: { question: "Explain everything?" } } },
      async (harness) => {
        const longAnswer = `${"First paragraph of the rules. ".repeat(90)}\n\n${"Second paragraph continues. ".repeat(90)}`;
        stubRulesResult({
          answer: longAnswer,
          sources: [{ title: "BGG", uri: "https://boardgamegeek.com/thread/1" }],
          error: null,
        });
        harness.interaction.followUp = async () => {
          throw new Error("DiscordAPIError[50035] components[BASE_TYPE_MAX_LENGTH]");
        };

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const text = collectedReplyText(harness);
        expect(text).toContain("First paragraph of the rules.");
        expect(text).not.toContain(ERROR_MESSAGE);
      }
    );
  });

  test("falls back to active gameData.name when channel has a game without bggGameId", async () => {
    await withHarness(
      {
        gameData: createActiveGame({ name: "Custom Card Game", bggGameId: null }),
        options: { strings: { question: "@everyone how do ties break?" } },
      },
      async (harness) => {
        stubRulesResult({
          answer: "The player with more tokens wins ties.",
          sources: [
            {
              title: "House Rules",
              uri: "https://example.test/rules page\n1",
            },
          ],
          error: null,
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);
        const container = assertValidV2ContainerPayload(harness.calls.editReply[0]);
        const header = container.components.find(
          (c) => c.type === ComponentType.TextDisplay
        );
        expect(header.content).toContain("### 📖 Rules — Custom Card Game");
        expect(header.content).toContain("@everyone how do ties break?");

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        const sourcesContent = collapsible.items[0].components[0].content;
        expect(sourcesContent).toContain(
          "- [House Rules](<https://example.test/rules%20page1>)"
        );
      }
    );
  });

  test("moves Sources into a standalone V2 follow-up container when a near-4000-char answer leaves no room for a link", async () => {
    await withHarness(
      { options: { strings: { question: "Near cap?" } } },
      async (harness) => {
        const nearCapAnswer = "A".repeat(3920);
        stubRulesResult({
          answer: nearCapAnswer,
          sources: [
            { title: "Vertex Rule", uri: vertexGroundingUri(0) },
            { title: "Vertex Rule 2", uri: vertexGroundingUri(1) },
          ],
          error: null,
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(1);

        const firstContainer = assertValidV2ContainerPayload(
          harness.calls.editReply[0]
        );
        expect(
          firstContainer.components.find(
            (c) => c.type === ComponentType.Collapsible
          )
        ).toBeUndefined();

        const sourcesContainer = assertValidV2ContainerPayload(
          harness.calls.followUp[0]
        );
        const collapsible = sourcesContainer.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible).toBeDefined();
        expect(collapsible.items[0].label).toBe("Sources (2 links)");
        expect(collapsible.items[0].expanded).toBe(false);
        expect(collapsible.items[0].components[0].content).toContain(
          vertexGroundingUri(0)
        );
      }
    );
  });

  test("replies with fallback message when Gemini returns an empty/error response", async () => {
    await withHarness(
      { options: { strings: { question: "Unknown rule?" } } },
      async (harness) => {
        stubRulesResult({
          answer: "",
          sources: [],
          error: "Error: Could not extract AI response text.",
        });

        await runRules(harness);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.editReply[0].content).toContain(
          "couldn't generate a response"
        );
      }
    );
  });
});
