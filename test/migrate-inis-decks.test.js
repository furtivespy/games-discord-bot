const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const DeckCatalog = require("../db/deckCatalog.js");
const {
  INIS_CARD_BACK_URL,
  buildInisTemplates,
  migrateInisDecks,
} = require("../scripts/migrate-inis-decks.js");

function withTempDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inis-migrate-"));
  const dbPath = path.join(dir, "deck_catalog.sqlite");
  try {
    return fn(dbPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("migrate-inis-decks", () => {
  test("builds the 4 base-game INIS decks with expected counts and https URLs", () => {
    const templates = buildInisTemplates();
    expect(templates.map((t) => [t.id, t.cards.length])).toEqual([
      ["inis-action-2-3", 13],
      ["inis-action-4", 17],
      ["inis-epic", 30],
      ["inis-advantage", 16],
    ]);

    for (const template of templates) {
      expect(template.backUrl).toBe(INIS_CARD_BACK_URL);
      for (const card of template.cards) {
        expect(card.format).toBe("B");
        expect(card.name.length).toBeGreaterThan(0);
        expect(card.description.length).toBeGreaterThan(0);
        expect(card.url.startsWith("https://furtivespy.com/images/inis/")).toBe(
          true
        );
      }
    }
  });

  test("inserts templates idempotently without overwriting existing rows", () => {
    withTempDb((dbPath) => {
      const dry = migrateInisDecks({ dbPath, dryRun: true });
      expect(dry.inserted).toEqual([
        "inis-action-2-3",
        "inis-action-4",
        "inis-epic",
        "inis-advantage",
      ]);
      expect(dry.total).toBe(0);

      const first = migrateInisDecks({ dbPath });
      expect(first.inserted).toEqual([
        "inis-action-2-3",
        "inis-action-4",
        "inis-epic",
        "inis-advantage",
      ]);
      expect(first.skipped).toEqual([]);
      expect(first.total).toBe(4);

      const second = migrateInisDecks({ dbPath });
      expect(second.inserted).toEqual([]);
      expect(second.skipped).toEqual([
        "inis-action-2-3",
        "inis-action-4",
        "inis-epic",
        "inis-advantage",
      ]);
      expect(second.total).toBe(4);

      const catalog = new DeckCatalog({ dbPath });
      try {
        const epic = catalog.getTemplate("inis-epic");
        expect(epic.name).toBe("Inis - Epic Tales");
        expect(epic.backUrl).toBe(INIS_CARD_BACK_URL);
        expect(epic.cards).toHaveLength(30);
      } finally {
        catalog.close();
      }
    });
  });
});
