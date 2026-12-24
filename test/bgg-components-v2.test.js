const { afterEach, describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const { ButtonStyle, ComponentType, MessageFlags } = require("discord.js");
const BoardGameGeek = require("../modules/BoardGameGeek");
const BGG = require("../slashcommands/info/bgg");
const { withHarness } = require("./helpers/harness");

const FIXTURES = path.join(__dirname, "fixtures");
const BOARDGAME_XML = fs.readFileSync(
  path.join(FIXTURES, "bgg-boardgame.xml"),
  "utf8"
);
const BOARDGAME_WITH_IMAGE_XML = BOARDGAME_XML.replace(
  "<yearpublished>2013</yearpublished>",
  "<image>https://cf.geekdo-images.com/example/pic1234.jpg</image>\n    <yearpublished>2013</yearpublished>"
);

const originalFetch = globalThis.fetch;

function stubBggXml(xml = BOARDGAME_XML, { attachmentResponses = {} } = {}) {
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.includes("/xmlapi/boardgame/")) {
      return new Response(xml, {
        status: 200,
        headers: { "content-type": "text/xml" },
      });
    }
    if (Object.prototype.hasOwnProperty.call(attachmentResponses, href)) {
      const handler = attachmentResponses[href];
      return typeof handler === "function" ? handler() : handler;
    }
    if (href.startsWith("https://cdn.example.test/")) {
      return new Response("fake-file-bytes", {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }
    throw new Error(`unexpected fetch ${href}`);
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function getContainerJson(payload) {
  expect(payload.embeds).toBeUndefined();
  expect(payload.content).toBeUndefined();
  expect(payload.components).toHaveLength(1);
  const json = payload.components[0].toJSON();
  expect(json.type).toBe(ComponentType.Container);
  return json;
}

describe("/bgg Components V2 layout", () => {
  test("renders a single Container with header Section, stats bar, and Collapsible sections", async () => {
    stubBggXml(BOARDGAME_WITH_IMAGE_XML);
    await withHarness(
      {
        options: {
          strings: { game: "102794", details: BoardGameGeek.DetailsEnum.ALL },
        },
        clientExtras: {
          queryGameData: async () => [
            { id: "chan-1", isdeleted: false, winner: "Alice" },
            { id: "chan-2", isdeleted: false, winner: null },
            { id: "chan-3", isdeleted: true, winner: "Ignored" },
          ],
        },
      },
      async (harness) => {
        harness.guild.name = "Board Game Club";
        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        expect(harness.calls.followUp).toHaveLength(0);

        const payload = harness.calls.editReply[0];
        expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
        expect(payload.files).toHaveLength(1);
        expect(payload.files[0].name).toBe("gameImage.png");

        const container = getContainerJson(payload);
        const header = container.components[0];
        expect(header.type).toBe(ComponentType.Section);
        expect(header.accessory.type).toBe(ComponentType.Thumbnail);
        expect(header.accessory.media.url).toBe("attachment://gameImage.png");
        expect(header.components[0].content).toContain("Sid Meier's Caverna");
        expect(header.components[0].content).toContain(
          "https://boardgamegeek.com/boardgame/102794"
        );
        expect(header.components[1].content).toContain("2013");
        expect(header.components[1].content).toContain("Uwe Rosenberg");

        const statsDisplay = container.components.find(
          (c) => c.type === ComponentType.TextDisplay
        );
        expect(statsDisplay.content).toContain("1–7");
        expect(statsDisplay.content).toContain("30–210 min");
        expect(statsDisplay.content).toContain("8.12");
        expect(statsDisplay.content).toContain("#25");
        expect(statsDisplay.content).toContain("3.80/5");

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible).toBeDefined();
        const labels = collapsible.items.map((i) => i.label);
        expect(labels).toEqual([
          "Details & Credits",
          "Description",
          "Awards & Honors",
          "Play History in Board Game Club",
        ]);
        for (const item of collapsible.items) {
          expect(item.expanded).toBe(false);
        }

        const descItem = collapsible.items.find((i) => i.label === "Description");
        expect(descItem.components[0].content).toContain("2 dwarves & a cave");
        expect(descItem.components[0].content).not.toContain("&amp;");

        const awardsItem = collapsible.items.find((i) => i.label === "Awards & Honors");
        expect(awardsItem.components[0].content).toContain("Players' Choice Award");

        const historyItem = collapsible.items.find((i) =>
          i.label.startsWith("Play History")
        );
        expect(historyItem.components[0].content).toContain("<#chan-1>");
        expect(historyItem.components[0].content).toContain("<#chan-2>");
        expect(historyItem.components[0].content).not.toContain("chan-3");

        expect(BoardGameGeek.countV2TextDisplayChars(payload.components)).toBeLessThanOrEqual(
          BoardGameGeek.MAX_V2_TEXT_CHARS
        );
        expect(BoardGameGeek.countV2Components(payload.components)).toBeLessThanOrEqual(
          BoardGameGeek.MAX_V2_COMPONENTS
        );
      }
    );
  });

  test("falls back to a BGG link Button accessory when no box-art image exists", async () => {
    stubBggXml(BOARDGAME_XML);
    await withHarness(
      {
        options: { strings: { game: "102794" } },
        clientExtras: { queryGameData: async () => [] },
      },
      async (harness) => {
        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        const payload = harness.calls.editReply[0];
        expect(payload.files).toHaveLength(0);
        const container = getContainerJson(payload);
        const header = container.components[0];
        expect(header.type).toBe(ComponentType.Section);
        expect(header.accessory.type).toBe(ComponentType.Button);
        expect(header.accessory.style).toBe(ButtonStyle.Link);
        expect(header.accessory.url).toBe("https://boardgamegeek.com/boardgame/102794");
      }
    );
  });

  test("expands the requested collapsible for single-section details modes", async () => {
    stubBggXml(BOARDGAME_XML);
    await withHarness(
      {
        options: {
          strings: { game: "102794", details: BoardGameGeek.DetailsEnum.AWARDS },
        },
      },
      async (harness) => {
        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        const container = getContainerJson(harness.calls.editReply[0]);
        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        expect(collapsible.items).toHaveLength(1);
        expect(collapsible.items[0].label).toBe("Awards & Honors");
        expect(collapsible.items[0].expanded).toBe(true);
      }
    );
  });

  test("renders saved attachments inline with FileBuilder instead of follow-ups", async () => {
    stubBggXml(BOARDGAME_WITH_IMAGE_XML);
    await withHarness(
      {
        options: {
          strings: { game: "102794", details: BoardGameGeek.DetailsEnum.ALLPLUS },
        },
        clientExtras: {
          queryGameData: async () => [],
        },
      },
      async (harness) => {
        harness.seedCollection(
          "bgg",
          {
            links: [
              { id: "l1", name: "Rules PDF", url: "https://example.test/rules.pdf" },
            ],
            attachments: [
              { id: "a1", url: "https://cdn.example.test/files/player-aid.pdf?token=abc" },
              { id: "a2", url: "https://cdn.example.test/other/player-aid.pdf" },
            ],
          },
          { channel: "102794" }
        );

        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.followUp).toHaveLength(0);
        const payload = harness.calls.editReply[0];
        // Box art + 2 saved attachments
        expect(payload.files).toHaveLength(3);
        expect(payload.files.map((f) => f.name)).toEqual([
          "gameImage.png",
          "player-aid.pdf",
          "2-player-aid.pdf",
        ]);

        const container = getContainerJson(payload);
        const fileComponents = container.components.filter(
          (c) => c.type === ComponentType.File
        );
        expect(fileComponents).toHaveLength(2);
        expect(fileComponents.map((f) => f.file.url)).toEqual([
          "attachment://player-aid.pdf",
          "attachment://2-player-aid.pdf",
        ]);

        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        const linksItem = collapsible.items.find((i) => i.label === "Useful Links");
        expect(linksItem).toBeDefined();
        expect(linksItem.components[0].content).toContain(
          "[Rules PDF](https://example.test/rules.pdf)"
        );
      }
    );
  });

  test("overflows attachments beyond Discord's 10-file limit to followUp while preserving ephemeral flag", async () => {
    stubBggXml(BOARDGAME_WITH_IMAGE_XML);
    await withHarness(
      {
        options: {
          strings: { game: "102794", details: BoardGameGeek.DetailsEnum.LINKSEPHMERAL },
        },
      },
      async (harness) => {
        const attachments = Array.from({ length: 11 }, (_, idx) => ({
          id: `a${idx}`,
          url: `https://cdn.example.test/file-${idx + 1}.pdf`,
        }));
        harness.seedCollection(
          "bgg",
          { links: [], attachments },
          { channel: "102794" }
        );

        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        const payload = harness.calls.editReply[0];
        expect(payload.flags).toBe(
          MessageFlags.Ephemeral | MessageFlags.IsComponentsV2
        );
        // 1 box art + 9 inline files = 10 max per message
        expect(payload.files).toHaveLength(10);
        const container = getContainerJson(payload);
        const fileComponents = container.components.filter(
          (c) => c.type === ComponentType.File
        );
        expect(fileComponents).toHaveLength(9);

        expect(harness.calls.followUp).toHaveLength(1);
        expect(harness.calls.followUp[0].flags).toBe(MessageFlags.Ephemeral);
        expect(harness.calls.followUp[0].files).toEqual([
          "https://cdn.example.test/file-10.pdf",
          "https://cdn.example.test/file-11.pdf",
        ]);
      }
    );
  });

  test("safely truncates verbose BGG entries to stay within 4,000-char and 40-component V2 limits", async () => {
    const hugeDescription = "A".repeat(8000);
    const manyHonors = Array.from(
      { length: 80 },
      (_, i) => `<boardgamehonor objectid="${i}">2025 Best Strategy Honor #${i + 1} With Long Title</boardgamehonor>`
    ).join("\n");
    const verboseXml = `<?xml version="1.0" encoding="utf-8"?>
<boardgames>
  <boardgame objectid="999999">
    <yearpublished>2025</yearpublished>
    <minplayers>1</minplayers>
    <maxplayers>6</maxplayers>
    <minplaytime>60</minplaytime>
    <maxplaytime>180</maxplaytime>
    <age>14</age>
    <name primary="true">Extremely Verbose Eurogame Deluxe</name>
    <description>${hugeDescription}</description>
    <boardgamedesigner objectid="1">Designer One</boardgamedesigner>
    <boardgamepublisher objectid="2">Publisher One</boardgamepublisher>
    <boardgamemechanic objectid="3">Worker Placement</boardgamemechanic>
    ${manyHonors}
    <statistics>
      <ratings>
        <average>8.5</average>
        <averageweight>4.2</averageweight>
        <ranks>
          <rank type="subtype" id="1" name="boardgame" friendlyname="Board Game Rank" value="1"/>
        </ranks>
      </ratings>
    </statistics>
  </boardgame>
</boardgames>`;
    stubBggXml(verboseXml);

    await withHarness(
      {
        options: {
          strings: { game: "999999", details: BoardGameGeek.DetailsEnum.ALL },
        },
        clientExtras: {
          queryGameData: async () => [
            { id: "chan-9", isdeleted: false, winner: "Bob" },
          ],
        },
      },
      async (harness) => {
        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        const payload = harness.calls.editReply[0];
        const container = getContainerJson(payload);

        const totalChars = BoardGameGeek.countV2TextDisplayChars(payload.components);
        const totalComponents = BoardGameGeek.countV2Components(payload.components);

        expect(totalChars).toBeLessThanOrEqual(4000);
        expect(totalComponents).toBeLessThanOrEqual(40);

        // Short sections (Play History, Details & Credits) should remain intact
        const collapsible = container.components.find(
          (c) => c.type === ComponentType.Collapsible
        );
        const historyItem = collapsible.items.find((i) =>
          i.label.includes("Play History")
        );
        expect(historyItem.components[0].content).toContain("<#chan-9>");

        const descItem = collapsible.items.find((i) => i.label === "Description");
        expect(descItem.components[0].content.endsWith("...")).toBe(true);
      }
    );
  });

  test("skips stale/404 and non-HTTP saved attachments without breaking the /bgg reply", async () => {
    stubBggXml(BOARDGAME_WITH_IMAGE_XML, {
      attachmentResponses: {
        "https://cdn.example.test/expired.pdf": () =>
          new Response("Not Found", { status: 404 }),
        "https://cdn.example.test/timeout.pdf": () => {
          throw new Error("network unreachable");
        },
      },
    });
    await withHarness(
      {
        options: {
          strings: { game: "102794", details: BoardGameGeek.DetailsEnum.ALLPLUS },
        },
        clientExtras: { queryGameData: async () => [] },
      },
      async (harness) => {
        harness.seedCollection(
          "bgg",
          {
            links: [],
            attachments: [
              { id: "bad-scheme", url: "file:///etc/passwd" },
              { id: "stale", url: "https://cdn.example.test/expired.pdf" },
              { id: "boom", url: "https://cdn.example.test/timeout.pdf" },
              { id: "good", url: "https://cdn.example.test/working-aid.pdf" },
            ],
          },
          { channel: "102794" }
        );

        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        expect(harness.calls.editReply).toHaveLength(1);
        const payload = harness.calls.editReply[0];
        expect(payload.files.map((f) => f.name)).toEqual([
          "gameImage.png",
          "working-aid.pdf",
        ]);
        const container = getContainerJson(payload);
        const fileComponents = container.components.filter(
          (c) => c.type === ComponentType.File
        );
        expect(fileComponents).toHaveLength(1);
        expect(fileComponents[0].file.url).toBe("attachment://working-aid.pdf");
      }
    );
  });

  test("preserves BGG URL on very long game names, falls back to playingtime when min/max are 0, and preserves file extension on long colliding names", async () => {
    const longTitle = "Very Long Board Game Title ".repeat(15).trim();
    const edgeXml = `<?xml version="1.0" encoding="utf-8"?>
<boardgames>
  <boardgame objectid="55555">
    <yearpublished>2024</yearpublished>
    <minplayers>2</minplayers>
    <maxplayers>4</maxplayers>
    <minplaytime>0</minplaytime>
    <maxplaytime>0</maxplaytime>
    <playingtime>45</playingtime>
    <name primary="true">${longTitle}</name>
    <description>Short game.</description>
    <statistics>
      <ratings>
        <average>7.5</average>
        <averageweight>2.0</averageweight>
      </ratings>
    </statistics>
  </boardgame>
</boardgames>`;
    stubBggXml(edgeXml);

    const longFilename = `${"a".repeat(85)}.pdf`;
    await withHarness(
      {
        options: {
          strings: { game: "55555", details: BoardGameGeek.DetailsEnum.ALLPLUS },
        },
        clientExtras: { queryGameData: async () => [] },
      },
      async (harness) => {
        harness.seedCollection(
          "bgg",
          {
            links: [],
            attachments: [
              { id: "f1", url: `https://cdn.example.test/one/${longFilename}` },
              { id: "f2", url: `https://cdn.example.test/two/${longFilename}` },
            ],
          },
          { channel: "55555" }
        );

        const command = new BGG(harness.client);
        await command.execute(harness.interaction);

        const payload = harness.calls.editReply[0];
        const container = getContainerJson(payload);

        // Header link URL is intact despite >300 char game title
        const headerTitle = container.components[0].components[0].content;
        expect(headerTitle).toContain("(https://boardgamegeek.com/boardgame/55555)");
        expect(headerTitle.length).toBeLessThanOrEqual(300);

        // Playtime falls back to 45 min when minplaytime/maxplaytime are 0
        const statsDisplay = container.components.find(
          (c) => c.type === ComponentType.TextDisplay
        );
        expect(statsDisplay.content).toContain("45 min");

        // Both colliding >80-char filenames stay <= 80 chars and preserve .pdf extension
        const names = payload.files.map((f) => f.name);
        expect(names).toHaveLength(2);
        expect(new Set(names).size).toBe(2);
        for (const name of names) {
          expect(name.length).toBeLessThanOrEqual(80);
          expect(name.endsWith(".pdf")).toBe(true);
        }
      }
    );
  });
});
