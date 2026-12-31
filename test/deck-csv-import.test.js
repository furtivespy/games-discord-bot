const { describe, expect, test } = require("bun:test");
const { Collection, ComponentType, MessageFlags } = require("discord.js");
const Cards = require("../slashcommands/genericgame/cards");
const DeckCsvImport = require("../modules/DeckCsvImport");
const DeckCsvUploadModal = require("../modules/DeckCsvUploadModal");
const modalSubmission = require("../events/modalSubmission");
const {
  createActiveGame,
  createCard,
  createDeck,
  createUser,
  withHarness,
} = require("./helpers/harness");

function makeAttachment(overrides = {}) {
  return {
    id: "att-1",
    name: "deck.csv",
    contentType: "text/csv; charset=utf-8",
    size: 128,
    url: "https://cdn.discordapp.com/attachments/1/2/deck.csv",
    ...overrides,
  };
}

function makeUploadedFiles(attachment) {
  const col = new Collection();
  if (attachment) {
    col.set(attachment.id || "att-1", attachment);
  }
  return col;
}

function makeFetchResponse(bodyText, { status = 200, headers = {} } = {}) {
  const bytes = new TextEncoder().encode(bodyText);
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (key) => headers[key.toLowerCase()] ?? null,
    },
    arrayBuffer: async () => bytes.buffer,
  });
}

describe("DeckCsvImport.parseDeckCsv", () => {
  test("parses rich header CSV with RFC 4180 quotes, commas, escaped quotes, CRLF, BOM, and count multiplier", () => {
    const csv = [
      "\uFEFFName,Description,Type,URL,Format,Qty",
      'Fireball,"Deal 3 damage, then ""burn"" top card",Spell,https://example.com/fb.png,B,2',
      "",
      'Shield,"Blocks 2 damage",Armor,,C,1',
      "Plain Card,,,,,",
    ].join("\r\n");

    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("header");
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.cards).toHaveLength(4);

    expect(result.cards[0]).toEqual({
      name: "Fireball",
      description: 'Deal 3 damage, then "burn" top card',
      type: "Spell",
      suit: "",
      value: "",
      url: "https://example.com/fb.png",
      format: "B",
    });
    expect(result.cards[1]).toEqual(result.cards[0]);
    expect(result.cards[2]).toEqual({
      name: "Shield",
      description: "Blocks 2 damage",
      type: "Armor",
      suit: "",
      value: "",
      url: null,
      format: "C",
    });
    expect(result.cards[3]).toEqual({
      name: "Plain Card",
      description: "",
      type: "",
      suit: "",
      value: "",
      url: null,
      format: "A",
    });
  });

  test("warns on unrecognized header columns while importing known ones", () => {
    const csv = "name,type,notes\nScout,Unit,extra info\n";
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0].name).toBe("Scout");
    expect(result.cards[0].type).toBe("Unit");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('unrecognized column "notes"');
  });

  test("supports simple fallback mode for one-name-per-line lists", () => {
    const csv = "Ace\n\nKing\nQueen\n";
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("simple");
    expect(result.cards.map((c) => c.name)).toEqual(["Ace", "King", "Queen"]);
  });

  test("supports simple fallback mode for single-row comma-separated names", () => {
    const csv = "Forest, Village, Smithy, Smithy";
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("simple");
    expect(result.cards.map((c) => c.name)).toEqual(["Forest", "Village", "Smithy", "Smithy"]);
  });

  test("supports simple fallback mode for positional name, description, type, url rows", () => {
    const csv = [
      'Fireball,"Deals 3 damage",Spell,https://example.com/fb.png',
      "Shield,Blocks 2 damage,Armor,",
    ].join("\n");
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("simple");
    expect(result.cards).toHaveLength(2);
    expect(result.cards[0]).toMatchObject({
      name: "Fireball",
      description: "Deals 3 damage",
      type: "Spell",
      url: "https://example.com/fb.png",
      format: "A",
    });
    expect(result.cards[1]).toMatchObject({
      name: "Shield",
      description: "Blocks 2 damage",
      type: "Armor",
      url: null,
    });
  });

  test("reports row-numbered errors for missing names, invalid URLs, invalid format, and invalid count", () => {
    const csv = [
      "name,description,type,url,format,count",
      "Good Card,ok,Spell,https://example.com/ok.png,A,1",
      ",Missing name,Spell,,,1",
      "Bad URL,desc,Spell,ftp://example.com/bad.png,A,1",
      "Bad Format,desc,Spell,,Z,1",
      "Bad Count,desc,Spell,,A,0",
    ].join("\n");

    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(false);
    expect(result.cards).toEqual([]);
    expect(result.errors).toEqual([
      "Row 3: missing card name.",
      "Row 4: invalid image URL.",
      'Row 5: invalid format "Z" (expected A, B, or C).',
      'Row 6: invalid count "0" (expected a positive integer).',
    ]);
  });

  test("reports unclosed quoted field with row number", () => {
    const csv = 'name,description\nCard,"unterminated';
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("Row 2");
    expect(result.errors[0].toLowerCase()).toContain("unclosed");
  });

  test("rejects imports exceeding the 500-card cap", () => {
    const csv = "name,count\nToken,501\n";
    const result = DeckCsvImport.parseDeckCsv(csv);
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.includes("500"))).toBe(true);
  });

  test("rejects empty or header-only CSVs", () => {
    expect(DeckCsvImport.parseDeckCsv("   \n\n").ok).toBe(false);
    expect(DeckCsvImport.parseDeckCsv("name,description\n\n").ok).toBe(false);
  });

  test("enforces per-field character limits in both header and simple modes (blocking count amplification)", () => {
    const longName = "N".repeat(DeckCsvImport.FIELD_MAX.name + 1);
    const longDesc = "D".repeat(DeckCsvImport.FIELD_MAX.description + 1);
    const longType = "T".repeat(DeckCsvImport.FIELD_MAX.type + 1);

    const headerRes = DeckCsvImport.parseDeckCsv(
      `name,description,type,count\n${longName},${longDesc},${longType},500\n`
    );
    expect(headerRes.ok).toBe(false);
    expect(headerRes.cards).toEqual([]);
    expect(headerRes.errors).toEqual([
      `Row 2: card name exceeds maximum length of ${DeckCsvImport.FIELD_MAX.name} characters.`,
      `Row 2: description exceeds maximum length of ${DeckCsvImport.FIELD_MAX.description} characters.`,
      `Row 2: type exceeds maximum length of ${DeckCsvImport.FIELD_MAX.type} characters.`,
    ]);

    const simpleRes = DeckCsvImport.parseDeckCsv(`${longName},${longDesc},${longType}\nOk,Desc,Type\n`);
    expect(simpleRes.ok).toBe(false);
    expect(simpleRes.errors).toHaveLength(3);

    const singleRowRes = DeckCsvImport.parseDeckCsv(`Ace, ${longName}, King`);
    expect(singleRowRes.ok).toBe(false);
    expect(singleRowRes.errors[0]).toContain("Row 1: card name exceeds maximum length");
  });
});

describe("DeckCsvImport attachment validation & download", () => {
  test("accepts .csv and .txt from Discord CDN", () => {
    expect(DeckCsvImport.validateCsvAttachment(makeAttachment()).ok).toBe(true);
    expect(
      DeckCsvImport.validateCsvAttachment(
        makeAttachment({
          name: "cards.txt",
          contentType: "text/plain",
          url: "https://media.discordapp.net/attachments/1/2/cards.txt",
        })
      ).ok
    ).toBe(true);
  });

  test("rejects disallowed extensions, MIME types, oversized files, and non-Discord hosts", () => {
    expect(
      DeckCsvImport.validateCsvAttachment(makeAttachment({ name: "deck.png" })).ok
    ).toBe(false);
    expect(
      DeckCsvImport.validateCsvAttachment(
        makeAttachment({ contentType: "application/octet-stream" })
      ).ok
    ).toBe(false);
    expect(
      DeckCsvImport.validateCsvAttachment(
        makeAttachment({ size: DeckCsvImport.MAX_FILE_BYTES + 1 })
      ).ok
    ).toBe(false);
    expect(
      DeckCsvImport.validateCsvAttachment(makeAttachment({ size: 0 })).ok
    ).toBe(false);
    expect(
      DeckCsvImport.validateCsvAttachment(
        makeAttachment({ url: "https://evil.example.com/deck.csv" })
      ).ok
    ).toBe(false);
    expect(
      DeckCsvImport.validateCsvAttachment(
        makeAttachment({ url: "http://cdn.discordapp.com/attachments/1/2/deck.csv" })
      ).ok
    ).toBe(false);
  });

  test("downloadCsvAttachment enforces size cap on actual body and handles HTTP/timeout errors", async () => {
    const okResult = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: makeFetchResponse("name\nAce\n"),
    });
    expect(okResult).toEqual({ ok: true, text: "name\nAce\n" });

    const tooBig = await DeckCsvImport.downloadCsvAttachment(
      makeAttachment({ size: undefined }),
      {
        maxBytes: 10,
        fetchImpl: makeFetchResponse("12345678901"),
      }
    );
    expect(tooBig.ok).toBe(false);
    expect(tooBig.error).toContain("exceeds maximum size");

    const httpFail = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: makeFetchResponse("", { status: 404 }),
    });
    expect(httpFail.ok).toBe(false);
    expect(httpFail.error).toContain("404");

    const timeoutFail = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      },
    });
    expect(timeoutFail.ok).toBe(false);
    expect(timeoutFail.error.toLowerCase()).toContain("timed out");
  });

  test("downloadCsvAttachment streams ReadableStream chunks, enforces mid-stream/Content-Length limits, passes redirect:error, and rejects binary/invalid UTF-8", async () => {
    let seenInit = null;
    const streamOk = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: async (_url, init) => {
        seenInit = init;
        const chunks = [
          new TextEncoder().encode("name,type\n"),
          new TextEncoder().encode("Fireball,Spell\n"),
        ];
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(chunk);
              controller.close();
            },
          }),
        };
      },
    });
    expect(streamOk).toEqual({ ok: true, text: "name,type\nFireball,Spell\n" });
    expect(seenInit?.redirect).toBe("error");

    let cancelled = false;
    const streamTooBig = await DeckCsvImport.downloadCsvAttachment(
      makeAttachment({ size: undefined }),
      {
        maxBytes: 10,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array([65, 66, 67, 68, 69, 70]));
            },
            cancel() {
              cancelled = true;
            },
          }),
        }),
      }
    );
    expect(streamTooBig.ok).toBe(false);
    expect(streamTooBig.error).toContain("exceeds maximum size");
    expect(cancelled).toBe(true);

    const contentLengthTooBig = await DeckCsvImport.downloadCsvAttachment(
      makeAttachment({ size: undefined }),
      {
        maxBytes: 10,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          headers: { get: (k) => (k.toLowerCase() === "content-length" ? "999" : null) },
          arrayBuffer: async () => new ArrayBuffer(0),
        }),
      }
    );
    expect(contentLengthTooBig.ok).toBe(false);
    expect(contentLengthTooBig.error).toContain("too large");

    const nulBinary = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([65, 0, 66]).buffer,
      }),
    });
    expect(nulBinary.ok).toBe(false);
    expect(nulBinary.error.toLowerCase()).toContain("binary");

    const badUtf8 = await DeckCsvImport.downloadCsvAttachment(makeAttachment(), {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([0xff, 0xfe, 0x80]).buffer,
      }),
    });
    expect(badUtf8.ok).toBe(false);
    expect(badUtf8.error).toContain("UTF-8");
  });
});

describe("DeckCsvUploadModal & /cards deck new / addlist integration", () => {
  test("buildUploadModal builds Components V2 TextDisplay + Label + FileUpload", () => {
    const modal = DeckCsvUploadModal.buildUploadModal({
      sessionId: "sess-1",
      mode: "newdeck",
      deckName: "My Very Long Deck Name That Exceeds Forty Five Characters Easily",
    });
    const json = modal.toJSON();

    expect(json.custom_id).toBe(`${DeckCsvUploadModal.MODAL_ID_PREFIX}sess-1`);
    expect(json.title.length).toBeLessThanOrEqual(45);
    expect(json.components).toHaveLength(2);
    expect(json.components[0].type).toBe(ComponentType.TextDisplay);
    expect(json.components[0].content).toContain("name");
    expect(json.components[0].content).toContain("description");
    expect(json.components[1].type).toBe(ComponentType.Label);
    expect(json.components[1].component.type).toBe(ComponentType.FileUpload);
    expect(json.components[1].component.custom_id).toBe(
      DeckCsvUploadModal.FILE_UPLOAD_CUSTOM_ID
    );
    expect(json.components[1].component.min_values).toBe(1);
    expect(json.components[1].component.max_values).toBe(1);
    expect(json.components[1].component.required).toBe(true);
  });

  test("/cards deck new with custom-csv and omitted customlist opens upload modal without deferReply, and submit creates shuffled deck", async () => {
    DeckCsvUploadModal.resetPendingUploads();
    let modalCustomId;

    await withHarness(
      {
        gameData: createActiveGame(),
        options: {
          subcommandGroup: "deck",
          subcommand: "new",
          strings: {
            name: "Spells",
            cardset: "custom-csv",
            backurl: "https://example.com/back.png",
          },
        },
      },
      async (harness) => {
        const command = new Cards(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.deferReply).toHaveLength(0);
        expect(harness.calls.showModal).toHaveLength(1);
        modalCustomId = harness.calls.showModal[0].toJSON().custom_id;
        expect(modalCustomId.startsWith(DeckCsvUploadModal.MODAL_ID_PREFIX)).toBe(true);
      }
    );

    const csvText = [
      "name,description,type,url,format,count",
      'Fireball,"Deal 3, discard",Spell,https://example.com/fb.png,B,2',
      "Frost,Freeze target,Spell,,A,1",
    ].join("\n");

    await withHarness(
      {
        gameData: createActiveGame(),
        isModalSubmit: true,
        modalCustomId,
        modalUploadedFiles: {
          [DeckCsvUploadModal.FILE_UPLOAD_CUSTOM_ID]: makeUploadedFiles(
            makeAttachment({ name: "spells.csv" })
          ),
        },
      },
      async (harness) => {
        const handled = await DeckCsvUploadModal.handleModalSubmit(
          harness.interaction,
          harness.client,
          { fetchImpl: makeFetchResponse(csvText) }
        );
        expect(handled).toBe(true);
        expect(harness.calls.deferReply).toHaveLength(1);

        const saved = await harness.getSavedGame();
        expect(saved.decks).toHaveLength(1);
        const deck = saved.decks[0];
        expect(deck.name).toBe("Spells");
        expect(deck.backUrl).toBe("https://example.com/back.png");
        expect(deck.allCards).toHaveLength(3);
        expect(deck.piles.draw.cards).toHaveLength(3);
        expect(new Set(deck.allCards.map((c) => c.id)).size).toBe(3);

        const fireballs = deck.allCards.filter((c) => c.name === "Fireball");
        expect(fireballs).toHaveLength(2);
        expect(fireballs[0].description).toBe("Deal 3, discard");
        expect(fireballs[0].type).toBe("Spell");
        expect(fireballs[0].url).toBe("https://example.com/fb.png");
        expect(fireballs[0].format).toBe("B");

        expect(saved.history.at(-1).action.type).toBe("create");
        expect(saved.history.at(-1).summary).toContain('created new deck "Spells"');
        expect(harness.lastContent()).toContain("Added and shuffled the new deck: Spells");
      }
    );
  });

  test("/cards deck addlist with omitted customlist opens upload modal and submit appends to allCards + discard without touching draw", async () => {
    DeckCsvUploadModal.resetPendingUploads();
    const existingDraw = [createCard({ id: "d-1", name: "Existing Draw", origin: "Main" })];
    const initialDeck = createDeck({ name: "Main", draw: existingDraw, discard: [] });
    let modalCustomId;

    await withHarness(
      {
        gameData: createActiveGame({ decks: [initialDeck] }),
        options: {
          subcommandGroup: "deck",
          subcommand: "addlist",
          strings: { deck: "Main" },
        },
      },
      async (harness) => {
        const command = new Cards(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.deferReply).toHaveLength(0);
        expect(harness.calls.showModal).toHaveLength(1);
        modalCustomId = harness.calls.showModal[0].toJSON().custom_id;
      }
    );

    const csvText = "name,type,count\nGoblin,Monster,2\nPotion,Item,1\n";

    await withHarness(
      {
        gameData: createActiveGame({ decks: [initialDeck] }),
        isModalSubmit: true,
        modalCustomId,
        modalUploadedFiles: {
          [DeckCsvUploadModal.FILE_UPLOAD_CUSTOM_ID]: makeUploadedFiles(
            makeAttachment({ name: "expansion.csv" })
          ),
        },
      },
      async (harness) => {
        const handled = await DeckCsvUploadModal.handleModalSubmit(
          harness.interaction,
          harness.client,
          { fetchImpl: makeFetchResponse(csvText) }
        );
        expect(handled).toBe(true);

        const saved = await harness.getSavedGame();
        const deck = saved.decks[0];
        expect(deck.allCards).toHaveLength(4);
        expect(deck.piles.draw.cards).toHaveLength(1);
        expect(deck.piles.draw.cards[0].id).toBe("d-1");
        expect(deck.piles.discard.cards).toHaveLength(3);
        expect(deck.piles.discard.cards.map((c) => c.name)).toEqual([
          "Goblin",
          "Goblin",
          "Potion",
        ]);
        expect(saved.history.at(-1).action.type).toBe("add");
        expect(harness.lastContent()).toContain("added 3 card(s) to Main");
      }
    );
  });

  test("modal submit reports row-numbered validation errors without saving", async () => {
    DeckCsvUploadModal.resetPendingUploads();
    let modalCustomId;

    await withHarness(
      {
        gameData: createActiveGame(),
        options: {
          subcommandGroup: "deck",
          subcommand: "new",
          strings: { name: "Broken", cardset: "custom-csv" },
        },
      },
      async (harness) => {
        const command = new Cards(harness.client);
        await command.execute(harness.interaction);
        modalCustomId = harness.calls.showModal[0].toJSON().custom_id;
      }
    );

    const badCsv = "name,url\n,https://example.com/a.png\nHero,not-a-url\n";

    await withHarness(
      {
        gameData: createActiveGame(),
        isModalSubmit: true,
        modalCustomId,
        modalUploadedFiles: {
          [DeckCsvUploadModal.FILE_UPLOAD_CUSTOM_ID]: makeUploadedFiles(makeAttachment()),
        },
      },
      async (harness) => {
        await DeckCsvUploadModal.handleModalSubmit(harness.interaction, harness.client, {
          fetchImpl: makeFetchResponse(badCsv),
        });
        expect(harness.persistCalls).toHaveLength(0);
        const text = harness.lastContent();
        expect(text).toContain("Row 2: missing card name.");
        expect(text).toContain("Row 3: invalid image URL.");
      }
    );
  });

  test("modal submit rejects expired or mismatched user session ephemerally via events/modalSubmission", async () => {
    DeckCsvUploadModal.resetPendingUploads();
    let modalCustomId;

    await withHarness(
      {
        gameData: createActiveGame(),
        user: createUser({ id: "user-1", username: "Alice" }),
        options: {
          subcommandGroup: "deck",
          subcommand: "new",
          strings: { name: "Mine", cardset: "custom-csv" },
        },
      },
      async (harness) => {
        const command = new Cards(harness.client);
        await command.execute(harness.interaction);
        modalCustomId = harness.calls.showModal[0].toJSON().custom_id;
      }
    );

    await withHarness(
      {
        gameData: createActiveGame(),
        user: createUser({ id: "user-2", username: "Bob" }),
        isModalSubmit: true,
        modalCustomId,
      },
      async (harness) => {
        await modalSubmission.execute(harness.interaction);
        expect(harness.calls.reply).toHaveLength(1);
        expect(harness.calls.reply[0].flags).toBe(MessageFlags.Ephemeral);
        expect(harness.calls.reply[0].content).toBe(
          DeckCsvUploadModal.SESSION_EXPIRED_MESSAGE
        );
      }
    );
  });
});
