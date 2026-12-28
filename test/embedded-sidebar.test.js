const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  SIDEBAR_EXPANDED_MIN_WIDTH,
  SIDEBAR_RAIL_MIN_WIDTH,
  bindSidebar,
  defaultSidebarCollapsed,
  findActiveTurnPlayer,
  formatCompactScorePill,
  readSidebarCollapsedPreference,
  sidebarViewportMode,
  writeSidebarCollapsedPreference,
} = require("../embedded-client/src/sidebar.ts");
const {
  ORDER_EDIT_BUTTON_CLASS,
  ORDER_EDITING_CLASS,
  SCORE_EDIT_BUTTON_CLASS,
  SCORE_EDITING_CLASS,
  renderPlayerScoreBlock,
} = require("../embedded-client/src/scoreEdit.ts");

function makeFakeElement(tag = "div") {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    hidden: false,
    disabled: false,
    open: false,
    src: "",
    alt: "",
    title: "",
    textContent: "",
    focused: false,
    classList: {
      toggle(name, force) {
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
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const evt = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...event,
      };
      for (const fn of listeners.get(type) || []) {
        fn(evt);
      }
      return evt;
    },
    focus() {
      this.focused = true;
    },
  };
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeSidebarDoc({ width = 1280, openDialog = false } = {}) {
  const elements = {
    app: makeFakeElement("div"),
    "side-panel": makeFakeElement("aside"),
    "sidebar-collapse-btn": makeFakeElement("button"),
    "sidebar-expand-btn": makeFakeElement("button"),
    "sidebar-rail-game": makeFakeElement("div"),
    "sidebar-rail-turn": makeFakeElement("div"),
    "sidebar-rail-turn-avatar": makeFakeElement("img"),
    "sidebar-rail-turn-initials": makeFakeElement("span"),
    "sidebar-rail-turn-dot": makeFakeElement("span"),
    "sidebar-rail-scores": makeFakeElement("div"),
    "sidebar-rail-next-turn": makeFakeElement("button"),
    "sidebar-rail-switcher": makeFakeElement("button"),
  };
  elements["sidebar-rail-game"].hidden = true;
  elements["sidebar-rail-turn-avatar"].hidden = true;
  elements["sidebar-rail-turn-dot"].hidden = true;
  elements["sidebar-rail-scores"].hidden = true;
  elements["sidebar-rail-next-turn"].hidden = true;
  elements["sidebar-rail-switcher"].hidden = true;

  const docListeners = new Map();
  const winListeners = new Map();
  let dialogIsOpen = openDialog;
  let currentWidth = width;

  const win = {
    get innerWidth() {
      return currentWidth;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    resizeTo(nextWidth) {
      currentWidth = nextWidth;
      for (const fn of winListeners.get("resize") || []) {
        fn();
      }
    },
  };

  const doc = {
    activeElement: null,
    defaultView: win,
    setDialogOpen(next) {
      dialogIsOpen = next;
    },
    getElementById(id) {
      return elements[id] || null;
    },
    querySelector(selector) {
      if (selector === "dialog[open]") {
        return dialogIsOpen ? { tagName: "DIALOG" } : null;
      }
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      const evt = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...event,
      };
      for (const fn of docListeners.get(type) || []) {
        fn(evt);
      }
      return evt;
    },
  };

  return { doc, win, elements };
}

describe("embedded collapsible left sidebar", () => {
  test("responsive defaults match >=1100px expanded, 920-1099px slim rail, <920px topbar", () => {
    expect(SIDEBAR_EXPANDED_MIN_WIDTH).toBe(1100);
    expect(SIDEBAR_RAIL_MIN_WIDTH).toBe(920);

    expect(sidebarViewportMode(1280)).toBe("desktop");
    expect(sidebarViewportMode(1100)).toBe("desktop");
    expect(defaultSidebarCollapsed(1100)).toBe(false);

    expect(sidebarViewportMode(1099)).toBe("rail");
    expect(sidebarViewportMode(920)).toBe("rail");
    expect(defaultSidebarCollapsed(1099)).toBe(true);
    expect(defaultSidebarCollapsed(920)).toBe(true);

    expect(sidebarViewportMode(919)).toBe("topbar");
    expect(sidebarViewportMode(540)).toBe("topbar");
    expect(defaultSidebarCollapsed(919)).toBe(true);
  });

  test("localStorage preference reads/writes cleanly and ignores storage errors", () => {
    const storage = makeMemoryStorage();
    expect(readSidebarCollapsedPreference(storage)).toBeNull();

    writeSidebarCollapsedPreference(true, storage);
    expect(storage.snapshot()[SIDEBAR_COLLAPSED_STORAGE_KEY]).toBe("true");
    expect(readSidebarCollapsedPreference(storage)).toBe(true);

    writeSidebarCollapsedPreference(false, storage);
    expect(readSidebarCollapsedPreference(storage)).toBe(false);

    const broken = {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    };
    expect(readSidebarCollapsedPreference(broken)).toBeNull();
    expect(() => writeSidebarCollapsedPreference(true, broken)).not.toThrow();
  });

  test("formatCompactScorePill joins player scores with middle dot and builds tooltip", () => {
    expect(formatCompactScorePill([])).toEqual({ text: "", tooltip: "" });
    const pill = formatCompactScorePill([
      { userId: "1", name: "Alice", score: "2" },
      { userId: "2", name: "Bob", score: "2" },
      { userId: "3", name: "Carol", score: "1" },
    ]);
    expect(pill.text).toBe("2·2·1");
    expect(pill.tooltip).toBe("Scores: Alice 2 · Bob 2 · Carol 1");

    const withEmpty = formatCompactScorePill([
      { userId: "1", name: "Alice", score: "" },
      { userId: "2", name: "Bob" },
    ]);
    expect(withEmpty).toEqual({ text: "", tooltip: "" });

    const partialScores = formatCompactScorePill([
      { userId: "1", name: "Alice", score: "5" },
      { userId: "2", name: "Bob", score: "" },
    ]);
    expect(partialScores.text).toBe("5·0");
  });

  test("findActiveTurnPlayer resolves active player avatar, initials, and isYou", () => {
    const players = [
      { userId: "u1", name: "Alice", order: 1, isActiveTurn: false, isYou: false },
      { userId: "u2", name: "Will Sullivan", order: 2, isActiveTurn: true, isYou: true },
    ];
    const otherPlayers = [
      { userId: "u2", name: "Will Sullivan", avatarUrl: "https://cdn.example/will.png" },
    ];
    const active = findActiveTurnPlayer(players, otherPlayers);
    expect(active).toEqual({
      userId: "u2",
      name: "Will Sullivan",
      initials: "WS",
      avatarUrl: "https://cdn.example/will.png",
      isYou: true,
    });

    const unnamed = findActiveTurnPlayer([
      { userId: "u3", name: "", order: 0, isActiveTurn: true },
    ]);
    expect(unnamed?.initials).toBe("PL");

    expect(
      findActiveTurnPlayer([{ userId: "u1", name: "Alice", isActiveTurn: false }])
    ).toBeNull();
  });

  test("toggle buttons, persistence, and `[` keyboard shortcut work as expected", () => {
    const { doc, elements } = makeSidebarDoc({ width: 1280 });
    const storage = makeMemoryStorage();
    const changes = [];
    const controller = bindSidebar(doc, {
      storage,
      onCollapsedChange: (c) => changes.push(c),
    });

    // Not connected yet: sidebar-collapsed class stays off, `[` is ignored.
    expect(elements.app.classList.contains("sidebar-collapsed")).toBe(false);
    doc.dispatch("keydown", { key: "[" });
    expect(controller.isCollapsed()).toBe(false);

    controller.setConnected(true);
    expect(controller.isCollapsed()).toBe(false);
    expect(elements["side-panel"].getAttribute("data-collapsed")).toBe("false");

    // Collapse via button
    elements["sidebar-collapse-btn"].dispatch("click");
    expect(controller.isCollapsed()).toBe(true);
    expect(elements.app.classList.contains("sidebar-collapsed")).toBe(true);
    expect(elements["side-panel"].getAttribute("data-collapsed")).toBe("true");
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe("true");
    expect(elements["sidebar-expand-btn"].focused).toBe(true);

    // Expand via `[` shortcut
    const evt = doc.dispatch("keydown", { key: "[" });
    expect(evt.defaultPrevented).toBe(true);
    expect(controller.isCollapsed()).toBe(false);
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe("false");

    // Ignored when typing in an input or with modifier or when dialog is open
    doc.dispatch("keydown", { key: "[", target: { tagName: "INPUT" } });
    expect(controller.isCollapsed()).toBe(false);

    doc.dispatch("keydown", { key: "[", ctrlKey: true });
    expect(controller.isCollapsed()).toBe(false);

    doc.setDialogOpen(true);
    doc.dispatch("keydown", { key: "[" });
    expect(controller.isCollapsed()).toBe(false);

    expect(changes).toEqual([true, false]);
  });

  test("slim rail renders active turn, green your-turn dot, compact scores, Next Turn, and Switch Game", () => {
    const { doc, elements } = makeSidebarDoc({ width: 1024 });
    const storage = makeMemoryStorage();
    let nextTurnClicks = 0;
    let switcherOpened = 0;
    const controller = bindSidebar(doc, {
      storage,
      onNextTurn: () => {
        nextTurnClicks += 1;
      },
      onOpenSwitcher: () => {
        switcherOpened += 1;
      },
    });
    controller.setConnected(true);
    controller.setSwitcherVisible(true);
    controller.setGameActive(true);

    // 1024px defaults to collapsed slim rail
    expect(controller.isCollapsed()).toBe(true);
    expect(elements.app.classList.contains("sidebar-collapsed")).toBe(true);

    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "2", isActiveTurn: true, isYou: true },
        { userId: "u2", name: "Bob", score: "2", isActiveTurn: false, isYou: false },
        { userId: "u3", name: "Carol", score: "1", isActiveTurn: false, isYou: false },
      ],
      otherPlayers: [],
    });

    expect(elements["sidebar-rail-turn-initials"].textContent).toBe("AL");
    expect(elements["sidebar-rail-turn-dot"].hidden).toBe(false);
    expect(elements["sidebar-rail-turn"].classList.contains("is-your-turn")).toBe(true);
    expect(elements["sidebar-rail-scores"].hidden).toBe(false);
    expect(elements["sidebar-rail-scores"].textContent).toBe("2·2·1");
    expect(elements["sidebar-rail-next-turn"].hidden).toBe(false);
    expect(elements["sidebar-rail-next-turn"].disabled).toBe(false);

    // 1-click Next Turn
    elements["sidebar-rail-next-turn"].dispatch("click");
    expect(nextTurnClicks).toBe(1);

    // Locked Next Turn does not fire
    controller.setNextTurnDisabled(true);
    elements["sidebar-rail-next-turn"].dispatch("click");
    expect(nextTurnClicks).toBe(1);

    // Opponent turn hides green dot and uses avatar when present
    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "2", isActiveTurn: false, isYou: true },
        { userId: "u2", name: "Bob", score: "3", isActiveTurn: true, isYou: false },
      ],
      otherPlayers: [{ userId: "u2", name: "Bob", avatarUrl: "https://cdn.example/bob.png" }],
    });
    expect(elements["sidebar-rail-turn-dot"].hidden).toBe(true);
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(false);
    expect(elements["sidebar-rail-turn-avatar"].src).toBe("https://cdn.example/bob.png");
    expect(elements["sidebar-rail-turn-initials"].textContent).toBe("BO");
    expect(elements["sidebar-rail-scores"].textContent).toBe("2·3");

    // Broken avatar image falls back to initials and stays on initials across repeated snapshots
    elements["sidebar-rail-turn-avatar"].dispatch("error");
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(true);
    expect(elements["sidebar-rail-turn-initials"].hidden).toBe(false);

    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "2", isActiveTurn: false, isYou: true },
        { userId: "u2", name: "Bob", score: "4", isActiveTurn: true, isYou: false },
      ],
      otherPlayers: [{ userId: "u2", name: "Bob", avatarUrl: "https://cdn.example/bob.png" }],
    });
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(true);
    expect(elements["sidebar-rail-turn-initials"].hidden).toBe(false);
    expect(elements["sidebar-rail-scores"].textContent).toBe("2·4");

    // Recovers when avatar URL changes to a valid image
    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "2", isActiveTurn: false, isYou: true },
        { userId: "u2", name: "Bob", score: "4", isActiveTurn: true, isYou: false },
      ],
      otherPlayers: [{ userId: "u2", name: "Bob", avatarUrl: "https://cdn.example/bob-v2.png" }],
    });
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(false);
    expect(elements["sidebar-rail-turn-avatar"].src).toBe("https://cdn.example/bob-v2.png");
    expect(elements["sidebar-rail-turn-initials"].hidden).toBe(true);

    // Stale error event while replacement image is still loading or already loaded is ignored
    elements["sidebar-rail-turn-avatar"].complete = false;
    elements["sidebar-rail-turn-avatar"].dispatch("error");
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(false);
    elements["sidebar-rail-turn-avatar"].complete = true;
    elements["sidebar-rail-turn-avatar"].naturalWidth = 64;
    elements["sidebar-rail-turn-avatar"].dispatch("error");
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(false);

    // Relative avatar URL falls back to initials even when DOM img.src resolves to an absolute URL
    elements["sidebar-rail-turn-avatar"].naturalWidth = 0;
    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "2", isActiveTurn: true, isYou: true },
        { userId: "u2", name: "Bob", score: "4", isActiveTurn: false, isYou: false },
      ],
      otherPlayers: [{ userId: "u1", name: "Alice", avatarUrl: "/api/card-image?u=a&s=1" }],
    });
    // Simulate browser resolving .src to absolute while attribute stays relative
    elements["sidebar-rail-turn-avatar"].src =
      "https://example.discordsays.com/api/card-image?u=a&s=1";
    elements["sidebar-rail-turn-avatar"].dispatch("error");
    expect(elements["sidebar-rail-turn-avatar"].hidden).toBe(true);
    expect(elements["sidebar-rail-turn-initials"].hidden).toBe(false);

    // Game switcher icon expands sidebar without persisting preference and invokes onOpenSwitcher
    elements["sidebar-rail-switcher"].dispatch("click");
    expect(controller.isCollapsed()).toBe(false);
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBeNull();
    expect(switcherOpened).toBe(1);

    // Switching games resets Next Turn lock cleanly when caller unlocks on new game
    controller.setNextTurnDisabled(true);
    controller.setGameActive(false);
    expect(elements["sidebar-rail-next-turn"].hidden).toBe(true);
    controller.setNextTurnDisabled(false);
    controller.setGameActive(true);
    controller.updateRailState({
      players: [
        { userId: "u1", name: "Alice", score: "1", isActiveTurn: true, isYou: true },
      ],
      otherPlayers: [],
    });
    expect(elements["sidebar-rail-next-turn"].hidden).toBe(false);
    expect(elements["sidebar-rail-next-turn"].disabled).toBe(false);
  });

  test("resize adapts default state when no user preference is saved, but respects saved preference", () => {
    const { doc, win } = makeSidebarDoc({ width: 1280 });
    const storage = makeMemoryStorage();
    const controller = bindSidebar(doc, { storage });
    controller.setConnected(true);
    expect(controller.isCollapsed()).toBe(false);

    win.resizeTo(1000);
    expect(controller.isCollapsed()).toBe(true);

    win.resizeTo(1200);
    expect(controller.isCollapsed()).toBe(false);

    // Non-persisting auto-expand (e.g. error notice) does not lock responsive resize behavior
    win.resizeTo(1000);
    expect(controller.isCollapsed()).toBe(true);
    controller.setCollapsed(false, { persist: false });
    expect(controller.isCollapsed()).toBe(false);
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBeNull();
    win.resizeTo(980);
    expect(controller.isCollapsed()).toBe(true);
    win.resizeTo(1200);
    expect(controller.isCollapsed()).toBe(false);

    // Explicit user toggle locks preference across resizes
    controller.toggle();
    expect(controller.isCollapsed()).toBe(true);
    win.resizeTo(1400);
    expect(controller.isCollapsed()).toBe(true);
  });

  test("index.html, style.css, and main.ts wire slim rail and disclosure sections", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "index.html"),
      "utf8"
    );
    const css = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "style.css"),
      "utf8"
    );
    const mainTs = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "main.ts"),
      "utf8"
    );

    expect(html).toContain('id="sidebar-rail"');
    expect(html).toContain('id="sidebar-expand-btn"');
    expect(html).toContain('id="sidebar-collapse-btn"');
    expect(html).toContain('id="sidebar-rail-turn"');
    expect(html).toContain('id="sidebar-rail-turn-dot"');
    expect(html).toContain('id="sidebar-rail-scores"');
    expect(html).toContain('id="sidebar-rail-next-turn"');
    expect(html).toContain('id="sidebar-rail-switcher"');
    expect(html).toContain('id="game-switcher-disclosure"');
    expect(html).toContain("Switch Game");

    expect(css).toContain("grid-template-columns: 244px minmax(0, 1fr);");
    expect(css).toContain("grid-template-columns: 54px minmax(0, 1fr);");
    expect(css).toContain("@media (max-width: 919px)");
    expect(css).toContain(".sidebar-disclosure");

    expect(mainTs).toContain("Recent Activity");
    expect(mainTs).toContain("recentActivityOpen");
    expect(mainTs).toContain("grid-template-columns");
    expect(mainTs).toContain("cancelEditing");
  });

  test("renderPlayerScoreBlock notifies onEditingChange and cancelEditing exits score/order edit modes", () => {
    class FakeScoreElement {
      constructor(tagName) {
        this.tagName = String(tagName).toUpperCase();
        this.className = "";
        this.textContent = "";
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.disabled = false;
        this.hidden = false;
        this.type = "";
        this.value = "";
        this.maxLength = 0;
        this.autocomplete = "";
        this.isConnected = true;
        this.listeners = new Map();
        this.attributes = new Map();
        this.classList = {
          add: (...names) => {
            const set = new Set(this.className.split(/\s+/).filter(Boolean));
            for (const n of names) set.add(n);
            this.className = [...set].join(" ");
          },
          remove: (...names) => {
            const set = new Set(this.className.split(/\s+/).filter(Boolean));
            for (const n of names) set.delete(n);
            this.className = [...set].join(" ");
          },
          contains: (name) =>
            this.className.split(/\s+/).filter(Boolean).includes(name),
        };
      }
      setAttribute(k, v) {
        this.attributes.set(k, v);
      }
      focus() {}
      select() {}
      append(...nodes) {
        this.children.push(...nodes);
      }
      replaceChildren(...nodes) {
        this.children = [...nodes];
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      click() {
        for (const fn of this.listeners.get("click") || []) {
          fn({ preventDefault() {} });
        }
      }
      querySelectorAll(selector) {
        const cls = selector.startsWith(".") ? selector.slice(1) : null;
        const out = [];
        const walk = (node) => {
          for (const child of node.children || []) {
            if (cls && child.classList?.contains(cls)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      }
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      }
    }

    const prevDocument = globalThis.document;
    globalThis.document = {
      createElement(tag) {
        return new FakeScoreElement(tag);
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector() {
        return null;
      },
    };
    try {
      const editingEvents = [];
      const block = renderPlayerScoreBlock(
        [
          { userId: "u1", name: "Alice", order: 0, score: "10", isYou: true, isActiveTurn: true },
          { userId: "u2", name: "Bob", order: 1, score: "5", isYou: false, isActiveTurn: false },
        ],
        {
          onSave: () => {},
          onSaveOrder: () => {},
          onNextTurn: () => {},
          onEditingChange: (editing) => editingEvents.push(editing),
        }
      );

      const editScoresBtn = block.querySelector(`.${SCORE_EDIT_BUTTON_CLASS}`);
      const editOrderBtn = block.querySelector(`.${ORDER_EDIT_BUTTON_CLASS}`);

      // Enter score edit, then cancelEditing() exits cleanly
      editScoresBtn.click();
      expect(block.classList.contains(SCORE_EDITING_CLASS)).toBe(true);
      block.cancelEditing();
      expect(block.classList.contains(SCORE_EDITING_CLASS)).toBe(false);

      // Enter order edit, ignore cancelEditing() while saving, then exit once not saving
      editOrderBtn.click();
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(true);
      block.setSaving(true);
      block.cancelEditing();
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(true);
      block.setSaving(false);
      block.cancelEditing();
      expect(block.classList.contains(ORDER_EDITING_CLASS)).toBe(false);

      expect(editingEvents).toEqual([true, false, true, false]);
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
