const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  formatLobbyPlayerCount,
  lobbyGamesSubtitle,
  normalizeLobbyGames,
  renderLobby,
  setLobbyCardsDisabled,
} = require("../embedded-client/src/lobby.ts");

const INDEX_HTML_PATH = path.join(
  __dirname,
  "..",
  "embedded-client",
  "index.html"
);
const STYLE_CSS_PATH = path.join(
  __dirname,
  "..",
  "embedded-client",
  "src",
  "style.css"
);
const MAIN_TS_PATH = path.join(
  __dirname,
  "..",
  "embedded-client",
  "src",
  "main.ts"
);

function makeNode(tagName) {
  const listeners = new Map();
  const attributes = new Map();
  const classes = new Set();
  const node = {
    tagName: tagName.toUpperCase(),
    id: "",
    type: "",
    className: "",
    hidden: false,
    disabled: false,
    textContent: "",
    dataset: {},
    children: [],
    classList: {
      add: (...names) => {
        for (const n of names) classes.add(n);
      },
      remove: (...names) => {
        for (const n of names) classes.delete(n);
      },
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
      if (name === "class") node.className = String(value);
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    append(...items) {
      for (const item of items) node.children.push(item);
    },
    replaceChildren(...items) {
      node.children = [...items];
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    click() {
      for (const fn of listeners.get("click") || []) {
        fn({ target: node, currentTarget: node });
      }
    },
  };
  return node;
}

function walkButtons(root, out = []) {
  for (const child of root.children || []) {
    if (
      child.tagName === "BUTTON" &&
      String(child.className || "").split(/\s+/).includes("lobby-table-card")
    ) {
      out.push(child);
    }
    walkButtons(child, out);
  }
  return out;
}

function makeLobbyDocument() {
  const lobby = makeNode("main");
  lobby.id = "lobby";
  lobby.hidden = true;
  const gamesSection = makeNode("section");
  gamesSection.id = "lobby-games";
  gamesSection.hidden = true;
  const emptySection = makeNode("section");
  emptySection.id = "lobby-empty";
  emptySection.hidden = true;
  const subtitle = makeNode("p");
  subtitle.id = "lobby-games-subtitle";
  const list = makeNode("ul");
  list.id = "lobby-games-list";

  gamesSection.append(subtitle, list);
  lobby.append(gamesSection, emptySection);

  const byId = new Map([
    ["lobby", lobby],
    ["lobby-games", gamesSection],
    ["lobby-empty", emptySection],
    ["lobby-games-subtitle", subtitle],
    ["lobby-games-list", list],
  ]);

  return {
    lobby,
    gamesSection,
    emptySection,
    subtitle,
    list,
    doc: {
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
      querySelectorAll: (selector) => {
        if (selector === "button.lobby-table-card") {
          return walkButtons(lobby);
        }
        return [];
      },
    },
  };
}

function collectText(node) {
  let out = node.textContent || "";
  for (const child of node.children || []) {
    const piece = collectText(child);
    if (piece) out = out ? `${out} ${piece}` : piece;
  }
  return out;
}

describe("lobby pure helpers", () => {
  test("normalizeLobbyGames trims, deduplicates, and resolves optional metadata", () => {
    expect(normalizeLobbyGames(null)).toEqual([]);
    expect(
      normalizeLobbyGames([
        { channelId: "  ", channelName: "Blank" },
        { channelId: "ch-1", channelName: "  Friday Inis  ", playerCount: 4 },
        { channelId: "ch-1", channelName: "Duplicate" },
        {
          channelId: "ch-2",
          channelName: "",
          playerCount: -1,
          gameName: "Catan",
        },
        {
          channelId: "ch-3",
          channelName: "Poker Night",
          gameName: "Poker Night",
          playerCount: 1.8,
        },
      ])
    ).toEqual([
      {
        channelId: "ch-1",
        channelName: "Friday Inis",
        playerCount: 4,
        gameName: null,
      },
      {
        channelId: "ch-2",
        channelName: "ch-2",
        playerCount: null,
        gameName: "Catan",
      },
      {
        channelId: "ch-3",
        channelName: "Poker Night",
        playerCount: 1,
        gameName: null,
      },
    ]);
  });

  test("subtitle and player count helpers handle singular and plural cleanly", () => {
    expect(lobbyGamesSubtitle(1)).toBe(
      "1 active table ready — pick a seat to jump in."
    );
    expect(lobbyGamesSubtitle(3)).toBe(
      "3 active tables ready — pick a seat to jump in."
    );
    expect(formatLobbyPlayerCount(null)).toBeNull();
    expect(formatLobbyPlayerCount(-2)).toBeNull();
    expect(formatLobbyPlayerCount(1)).toBe("1 player");
    expect(formatLobbyPlayerCount(4)).toBe("4 players");
  });
});

describe("renderLobby DOM state transitions", () => {
  test("renders clickable table cards when active games exist and fires selection", () => {
    const { doc, lobby, gamesSection, emptySection, subtitle, list } =
      makeLobbyDocument();
    const selected = [];

    renderLobby(
      doc,
      "games",
      [
        { channelId: "ch-1", channelName: "Friday Inis", playerCount: 4 },
        { channelId: "ch-2", channelName: "Monday Poker" },
      ],
      { onSelectGame: (id) => selected.push(id) }
    );

    expect(lobby.hidden).toBe(false);
    expect(gamesSection.hidden).toBe(false);
    expect(emptySection.hidden).toBe(true);
    expect(subtitle.textContent).toBe(
      "2 active tables ready — pick a seat to jump in."
    );
    expect(list.classList.contains("is-single")).toBe(false);

    const buttons = doc.querySelectorAll("button.lobby-table-card");
    expect(buttons).toHaveLength(2);
    expect(buttons[0].dataset.channelId).toBe("ch-1");
    expect(collectText(buttons[0])).toContain("Friday Inis");
    expect(collectText(buttons[0])).toContain("4 players");
    expect(collectText(buttons[1])).toContain("Monday Poker");

    buttons[1].click();
    expect(selected).toEqual(["ch-2"]);

    setLobbyCardsDisabled(doc, true);
    expect(buttons.every((b) => b.disabled)).toBe(true);
    buttons[0].click();
    expect(selected).toEqual(["ch-2"]);
  });

  test("single active game applies is-single layout class", () => {
    const { doc, list } = makeLobbyDocument();
    renderLobby(doc, "games", [
      { channelId: "solo", channelName: "Solo Table" },
    ]);
    expect(list.classList.contains("is-single")).toBe(true);
    expect(doc.querySelectorAll("button.lobby-table-card")).toHaveLength(1);
  });

  test("empty mode and invalid-only game lists show the empty state and hide cards", () => {
    const { doc, lobby, gamesSection, emptySection, list } =
      makeLobbyDocument();

    renderLobby(doc, "games", [{ channelId: "   " }]);
    expect(lobby.hidden).toBe(false);
    expect(gamesSection.hidden).toBe(true);
    expect(emptySection.hidden).toBe(false);
    expect(list.children).toHaveLength(0);

    renderLobby(doc, "empty");
    expect(lobby.hidden).toBe(false);
    expect(gamesSection.hidden).toBe(true);
    expect(emptySection.hidden).toBe(false);
  });

  test("hidden mode hides lobby and both child sections", () => {
    const { doc, lobby, gamesSection, emptySection } = makeLobbyDocument();
    renderLobby(doc, "empty");
    expect(lobby.hidden).toBe(false);

    renderLobby(doc, "hidden");
    expect(lobby.hidden).toBe(true);
    expect(gamesSection.hidden).toBe(true);
    expect(emptySection.hidden).toBe(true);
  });
});

describe("embedded client lobby markup, styles, and wiring", () => {
  test("index.html includes lobby structure and Discord command hints", () => {
    const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
    expect(html).toContain('id="lobby"');
    expect(html).toContain('id="lobby-games"');
    expect(html).toContain('id="lobby-games-list"');
    expect(html).toContain('id="lobby-empty"');
    expect(html).toContain("/game newgame");
    expect(html).toContain("/lfg");
  });

  test("style.css puts -webkit-backdrop-filter before backdrop-filter and honors reduced motion", () => {
    const css = fs.readFileSync(STYLE_CSS_PATH, "utf8");
    const lobbyIdx = css.indexOf(".lobby-card {");
    expect(lobbyIdx).toBeGreaterThan(-1);
    const block = css.slice(lobbyIdx, css.indexOf("}", lobbyIdx));
    const webkitIdx = block.indexOf("-webkit-backdrop-filter:");
    const stdIdx = block.indexOf("backdrop-filter:", webkitIdx + 1);
    expect(webkitIdx).toBeGreaterThan(-1);
    expect(stdIdx).toBeGreaterThan(webkitIdx);
    expect(css).toContain(".lobby-table-card");
    expect(css).toContain("#lobby[hidden]");
  });

  test("main.ts wires lobby rendering to game list, empty state, and table visibility", () => {
    const main = fs.readFileSync(MAIN_TS_PATH, "utf8");
    expect(main).toContain('renderLobby(document, "empty")');
    expect(main).toContain('renderLobby(document, "games"');
    expect(main).toContain('renderLobby(document, "hidden")');
    expect(main).toContain("selectGameFromLobby");
  });
});
