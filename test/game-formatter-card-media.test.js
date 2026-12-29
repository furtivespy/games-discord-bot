const { describe, expect, test, afterEach } = require("bun:test");
const { AttachmentBuilder, EmbedBuilder, MessageFlags } = require("discord.js");
const GameFormatter = require("../modules/GameFormatter");
const { buildInisTemplates } = require("../scripts/migrate-inis-decks");

const originalFetchCardImageBuffer = GameFormatter.fetchCardImageBuffer;
const originalImagefromUrlList = GameFormatter.ImagefromUrlList;

describe("GameFormatter.oneCardReplyParts", () => {
  afterEach(() => {
    GameFormatter.fetchCardImageBuffer = originalFetchCardImageBuffer;
  });

  test("cards without a url stay embed-only", async () => {
    const { embed, files } = await GameFormatter.oneCardReplyParts({
      id: "no-art",
      name: "Blank",
      type: "Plot",
      description: "No picture",
    });

    expect(files).toEqual([]);
    expect(embed.data.title).toContain("Blank");
    expect(embed.data.image).toBeUndefined();
  });

  test("cards with a url attach original bytes and point the embed at the file", async () => {
    GameFormatter.fetchCardImageBuffer = async (url) => {
      expect(url).toBe("https://cards.example/staged.jpg");
      return Buffer.from("fake-jpg");
    };

    const { embed, files } = await GameFormatter.oneCardReplyParts({
      id: "staged-1",
      name: "Staged Incident",
      type: "Combat",
      description: "Lose three troops",
      url: "https://cards.example/staged.jpg",
    });

    expect(files).toHaveLength(1);
    expect(files[0].name).toBe("played-card-staged-1.jpg");
    expect(embed.data.image.url).toBe("attachment://played-card-staged-1.jpg");
  });

  test("keeps the URL embed when downloading the image fails", async () => {
    GameFormatter.fetchCardImageBuffer = async () => {
      throw new Error("404");
    };

    const { embed, files } = await GameFormatter.oneCardReplyParts({
      id: "double",
      name: "Double Cross",
      type: "Plot",
      description: "1 Solari",
      url: "https://cards.example/double.jpg",
    });

    expect(files).toEqual([]);
    expect(embed.data.image.url).toBe("https://cards.example/double.jpg");
  });
});

describe("GameFormatter.multiCard empty displays", () => {
  test("an empty card list returns no embeds and no files", async () => {
    expect(await GameFormatter.multiCard([], "All Discards in QA")).toEqual([[], []]);
  });

  test("cardDisplayMessage returns null for empty multiCard output", () => {
    expect(GameFormatter.cardDisplayMessage([[], []])).toBeNull();
    expect(GameFormatter.cardDisplayMessage(null)).toBeNull();
  });

  test("followUpCardDisplay skips Discord 50006 empty follow-ups", async () => {
    const followUp = async () => {
      throw new Error("should not send an empty follow-up");
    };
    expect(await GameFormatter.followUpCardDisplay({ followUp }, [[], []])).toBe(false);
  });

  test("followUpCardDisplay sends embeds and extra flags when cards exist", async () => {
    const sent = [];
    const followUp = async (payload) => {
      sent.push(payload);
    };
    const sentOk = await GameFormatter.followUpCardDisplay(
      { followUp },
      [[{ title: "All Discards in QA" }], []],
      { flags: 64 }
    );
    expect(sentOk).toBe(true);
    expect(sent).toEqual([{ embeds: [{ title: "All Discards in QA" }], files: [], flags: 64 }]);
  });
});

function totalBatchEmbedChars(embeds) {
  return embeds.reduce(
    (sum, embed) => sum + GameFormatter._embedCharCount(embed),
    0
  );
}

describe("GameFormatter.multiCard & followUpCardDisplay embed limits", () => {
  afterEach(() => {
    GameFormatter.ImagefromUrlList = originalImagefromUrlList;
  });

  test("handles Inis Action Cards (4 Players) without exceeding embed or message limits", async () => {
    const templates = buildInisTemplates();
    const action4p = templates.find((t) => t.id === "inis-action-4");
    expect(action4p).toBeDefined();
    expect(action4p.cards).toHaveLength(17);

    const renderedUrlChunks = [];
    GameFormatter.ImagefromUrlList = async (urls) => {
      renderedUrlChunks.push([...urls]);
      return Buffer.from(`fake-png-${renderedUrlChunks.length}`);
    };

    const display = await GameFormatter.multiCard(
      action4p.cards,
      `All cards in ${action4p.name}`
    );
    const [embeds, attachments] = display;

    expect(embeds.length).toBeGreaterThan(1);
    expect(attachments).toHaveLength(embeds.length);
    expect(renderedUrlChunks.flat()).toEqual(action4p.cards.map((c) => c.url));

    let totalLines = 0;
    for (let i = 0; i < embeds.length; i++) {
      const desc = embeds[i].data.description;
      expect(desc.length).toBeLessThanOrEqual(4096);
      expect(attachments[i].name).toBe(`multiCard-${i + 1}.png`);
      const chunkCardLines = desc.split("\n").filter((l) => l.startsWith("• "));
      expect(chunkCardLines).toHaveLength(renderedUrlChunks[i].length);
      totalLines += chunkCardLines.length;
    }
    expect(totalLines).toBe(action4p.cards.length);

    const sent = [];
    const sentOk = await GameFormatter.followUpCardDisplay(
      { followUp: async (payload) => sent.push(payload) },
      display,
      { flags: MessageFlags.Ephemeral }
    );
    expect(sentOk).toBe(true);
    expect(sent.length).toBeGreaterThanOrEqual(1);
    for (const batch of sent) {
      expect(totalBatchEmbedChars(batch.embeds)).toBeLessThanOrEqual(6000);
      expect(batch.embeds.length).toBeLessThanOrEqual(10);
      expect(batch.files.length).toBeLessThanOrEqual(10);
      expect(batch.flags).toBe(MessageFlags.Ephemeral);
    }
    expect(sent.flatMap((b) => b.embeds)).toHaveLength(embeds.length);
    expect(sent.flatMap((b) => b.files)).toHaveLength(attachments.length);
  });

  test("handles Inis Epic Tales (30 cards) across multiple followUp batches <= 6,000 embed chars", async () => {
    const templates = buildInisTemplates();
    const epic = templates.find((t) => t.id === "inis-epic");
    expect(epic).toBeDefined();
    expect(epic.cards).toHaveLength(30);

    const renderedUrlChunks = [];
    GameFormatter.ImagefromUrlList = async (urls) => {
      renderedUrlChunks.push([...urls]);
      return Buffer.from(`fake-png-${renderedUrlChunks.length}`);
    };

    const display = await GameFormatter.multiCard(
      epic.cards,
      `All cards in ${epic.name}`
    );
    const [embeds, attachments] = display;

    expect(embeds.length).toBeGreaterThanOrEqual(2);
    expect(attachments).toHaveLength(embeds.length);
    expect(renderedUrlChunks.flat()).toEqual(epic.cards.map((c) => c.url));

    let totalLines = 0;
    for (let i = 0; i < embeds.length; i++) {
      const desc = embeds[i].data.description;
      expect(desc.length).toBeLessThanOrEqual(4096);
      expect(attachments[i].name).toBe(`multiCard-${i + 1}.png`);
      const chunkCardLines = desc.split("\n").filter((l) => l.startsWith("• "));
      expect(chunkCardLines).toHaveLength(renderedUrlChunks[i].length);
      totalLines += chunkCardLines.length;
    }
    expect(totalLines).toBe(epic.cards.length);

    const sent = [];
    const sentOk = await GameFormatter.followUpCardDisplay(
      { followUp: async (payload) => sent.push(payload) },
      display,
      { flags: MessageFlags.Ephemeral }
    );
    expect(sentOk).toBe(true);
    expect(sent.length).toBeGreaterThan(1);

    for (const batch of sent) {
      expect(totalBatchEmbedChars(batch.embeds)).toBeLessThanOrEqual(6000);
      expect(batch.embeds.length).toBeLessThanOrEqual(10);
      expect(batch.files.length).toBeLessThanOrEqual(10);
      expect(batch.files).toHaveLength(batch.embeds.length);
      expect(batch.flags).toBe(MessageFlags.Ephemeral);
    }
    expect(sent.flatMap((b) => b.embeds)).toHaveLength(embeds.length);
    expect(sent.flatMap((b) => b.files).map((f) => f.name)).toEqual(
      attachments.map((f) => f.name)
    );
  });

  test("single-card and normal short decks stay a single embed and single followUp", async () => {
    GameFormatter.ImagefromUrlList = async () => Buffer.from("fake-png");

    const cards = [
      {
        name: "Ace",
        type: "Spades",
        format: "A",
        description: "High card",
        url: "https://cards.example/ace.png",
      },
      {
        name: "King",
        type: "Spades",
        format: "A",
        description: "Royal card",
        url: "https://cards.example/king.png",
      },
    ];

    const display = await GameFormatter.multiCard(cards, "Short Deck");
    expect(display[0]).toHaveLength(1);
    expect(display[1]).toHaveLength(1);
    expect(display[1][0].name).toBe("multiCard-1.png");

    const sent = [];
    await GameFormatter.followUpCardDisplay(
      { followUp: async (payload) => sent.push(payload) },
      display,
      { flags: MessageFlags.Ephemeral }
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].embeds).toHaveLength(1);
    expect(sent[0].files).toHaveLength(1);
  });

  test("handles missing or null card.description and card.type without throwing", async () => {
    const cards = [
      { name: "Mystery Card", format: "A" },
      { name: "Null Desc", type: null, description: null, format: "B" },
      { name: "Empty Desc", type: "Action", description: "", format: "B" },
    ];

    const [embeds, attachments] = await GameFormatter.multiCard(
      cards,
      "Partial Metadata Deck"
    );
    expect(embeds).toHaveLength(1);
    expect(attachments).toHaveLength(0);
    expect(embeds[0].data.description).toContain("• Mystery Card");
    expect(embeds[0].data.description).toContain("• Null Desc");
    expect(embeds[0].data.description).toContain("• Action: Empty Desc");
  });

  test("safely truncates a single extraordinarily long card description without throwing", async () => {
    const hugeCard = {
      name: "Wall of Text",
      type: "Lore",
      format: "B",
      description: "A".repeat(5000),
    };

    const [embeds, attachments] = await GameFormatter.multiCard(
      [hugeCard],
      "Giant Card Deck"
    );
    expect(embeds).toHaveLength(1);
    expect(attachments).toHaveLength(0);
    expect(embeds[0].data.description.length).toBeLessThanOrEqual(4096);
    expect(embeds[0].data.description).toContain("Wall of Text");
  });

  test("still chunks at 24 cards even when descriptions are short", async () => {
    const renderedCounts = [];
    GameFormatter.ImagefromUrlList = async (urls) => {
      renderedCounts.push(urls.length);
      return Buffer.from("fake-png");
    };

    const cards = Array.from({ length: 25 }, (_, i) => ({
      name: `Card ${i + 1}`,
      type: "",
      format: "A",
      description: "",
      url: `https://cards.example/${i + 1}.png`,
    }));

    const [embeds, attachments] = await GameFormatter.multiCard(
      cards,
      "25 Short Cards"
    );
    expect(embeds).toHaveLength(2);
    expect(attachments).toHaveLength(2);
    expect(renderedCounts).toEqual([24, 1]);
    expect(attachments.map((a) => a.name)).toEqual([
      "multiCard-1.png",
      "multiCard-2.png",
    ]);
  });

  test("followUpCardDisplay respects 10-embed and 10-file limits and pairs sparse multiCard attachments", async () => {
    const embeds = Array.from({ length: 12 }, (_, i) =>
      new EmbedBuilder().setTitle(`Chunk ${i + 1}`).setDescription("Short text")
    );
    const files = Array.from({ length: 12 }, (_, i) =>
      new AttachmentBuilder(Buffer.from(`img-${i + 1}`), {
        name: `multiCard-${i + 1}.png`,
      })
    );

    const sent = [];
    await GameFormatter.followUpCardDisplay(
      { followUp: async (payload) => sent.push(payload) },
      [embeds, files]
    );
    expect(sent).toHaveLength(2);
    expect(sent[0].embeds).toHaveLength(10);
    expect(sent[0].files.map((f) => f.name)).toEqual(
      Array.from({ length: 10 }, (_, i) => `multiCard-${i + 1}.png`)
    );
    expect(sent[1].embeds).toHaveLength(2);
    expect(sent[1].files.map((f) => f.name)).toEqual([
      "multiCard-11.png",
      "multiCard-12.png",
    ]);

    // Sparse attachments: chunk 1 and chunk 3 have images, chunk 2 does not
    const sparseEmbeds = [
      new EmbedBuilder().setTitle("Chunk 1").setDescription("X".repeat(3500)),
      new EmbedBuilder().setTitle("Chunk 2").setDescription("Y".repeat(3500)),
      new EmbedBuilder().setTitle("Chunk 3").setDescription("Z".repeat(500)),
    ];
    const sparseFiles = [
      new AttachmentBuilder(Buffer.from("img-1"), { name: "multiCard-1.png" }),
      new AttachmentBuilder(Buffer.from("img-3"), { name: "multiCard-3.png" }),
    ];
    const sparseSent = [];
    await GameFormatter.followUpCardDisplay(
      { followUp: async (payload) => sparseSent.push(payload) },
      [sparseEmbeds, sparseFiles]
    );
    expect(sparseSent).toHaveLength(2);
    expect(sparseSent[0].embeds).toHaveLength(1);
    expect(sparseSent[0].files.map((f) => f.name)).toEqual(["multiCard-1.png"]);
    expect(sparseSent[1].embeds).toHaveLength(2);
    expect(sparseSent[1].files.map((f) => f.name)).toEqual(["multiCard-3.png"]);
  });
});
