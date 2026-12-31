const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  UTILITY_TAB_TITLES,
  bindUtilityDrawer,
  isEditableShortcutTarget,
} = require("../embedded-client/src/utilityDrawer.ts");
const {
  FEEDBACK_MAX_LENGTH,
  appendFeedbackContext,
  formatFeedbackContextChip,
} = require("../embedded-client/src/feedbackDrawer.ts");

function makeFakeElement(tag = "div") {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    hidden: false,
    disabled: false,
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

function makeUtilityDoc({ openDialog = false, narrow = false } = {}) {
  const elements = {
    "utility-dock": makeFakeElement("div"),
    "utility-rail": makeFakeElement("div"),
    "utility-drawer": makeFakeElement("aside"),
    "utility-drawer-title": makeFakeElement("h2"),
    "utility-drawer-close": makeFakeElement("button"),
    "utility-dice-pool-badge": makeFakeElement("span"),
    "utility-reference-badge": makeFakeElement("span"),
    "utility-tab-dice": makeFakeElement("button"),
    "utility-tab-chat": makeFakeElement("button"),
    "utility-tab-reference": makeFakeElement("button"),
    "utility-tab-bug": makeFakeElement("button"),
    "utility-tab-settings": makeFakeElement("button"),
    "utility-panel-dice": makeFakeElement("section"),
    "utility-panel-chat": makeFakeElement("section"),
    "utility-panel-reference": makeFakeElement("section"),
    "utility-panel-bug": makeFakeElement("section"),
    "utility-panel-settings": makeFakeElement("section"),
  };
  elements["utility-dock"].hidden = true;
  elements["utility-dice-pool-badge"].hidden = true;
  elements["utility-reference-badge"].hidden = true;
  elements["utility-drawer"].setAttribute("aria-hidden", "true");
  elements["utility-drawer"].setAttribute("inert", "");

  const docListeners = new Map();
  let dialogIsOpen = openDialog;
  let isNarrow = narrow;
  const mqListeners = [];
  const doc = {
    activeElement: null,
    defaultView: {
      matchMedia() {
        return {
          get matches() {
            return isNarrow;
          },
          addEventListener(_type, fn) {
            mqListeners.push(fn);
          },
        };
      },
    },
    setNarrow(next) {
      isNarrow = next;
      for (const fn of mqListeners) fn();
    },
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
  return { doc, elements };
}

describe("embedded unified tabbed utility drawer", () => {
  test("opens, switches tabs, closes on active rail click or Escape, and manages dice-pool badge", () => {
    const { doc, elements } = makeUtilityDoc();
    const activated = [];
    let closedCount = 0;

    const controller = bindUtilityDrawer(doc, {
      onTabActivated: (tab) => activated.push(tab),
      onClose: () => {
        closedCount += 1;
      },
    });

    controller.setVisible(true);
    expect(elements["utility-dock"].hidden).toBe(false);
    // Dice and Chat tabs stay hidden until a game is active
    expect(elements["utility-tab-dice"].hidden).toBe(true);
    expect(elements["utility-tab-chat"].hidden).toBe(true);
    expect(elements["utility-tab-bug"].hidden).toBe(false);
    expect(elements["utility-tab-settings"].hidden).toBe(false);

    // Activate game -> Dice and Chat tabs become available
    controller.setGameActive(true);
    expect(elements["utility-tab-dice"].hidden).toBe(false);
    expect(elements["utility-tab-chat"].hidden).toBe(false);

    // Click Dice rail icon -> opens Dice panel
    elements["utility-tab-dice"].dispatch("click");
    expect(controller.isOpen()).toBe(true);
    expect(controller.activeTab()).toBe("dice");
    expect(elements["utility-drawer"].classList.contains("is-open")).toBe(true);
    expect(elements["utility-drawer"].getAttribute("aria-hidden")).toBe("false");
    expect(elements["utility-drawer"].hasAttribute("inert")).toBe(false);
    expect(elements["utility-drawer-title"].textContent).toBe(UTILITY_TAB_TITLES.dice);
    expect(elements["utility-panel-dice"].hidden).toBe(false);
    expect(elements["utility-panel-chat"].hidden).toBe(true);
    expect(activated).toEqual(["dice"]);

    // Click Chat rail icon -> switches directly to Chat panel
    elements["utility-tab-chat"].dispatch("click");
    expect(controller.activeTab()).toBe("chat");
    expect(elements["utility-panel-dice"].hidden).toBe(true);
    expect(elements["utility-panel-chat"].hidden).toBe(false);
    expect(elements["utility-tab-dice"].getAttribute("aria-selected")).toBe("false");
    expect(elements["utility-tab-chat"].getAttribute("aria-selected")).toBe("true");
    expect(activated).toEqual(["dice", "chat"]);

    // Clicking active icon closes drawer
    elements["utility-tab-chat"].dispatch("click");
    expect(controller.isOpen()).toBe(false);
    expect(controller.activeTab()).toBeNull();
    expect(elements["utility-drawer"].hasAttribute("inert")).toBe(true);
    expect(closedCount).toBe(1);

    // Open Bug tab, then Escape closes and restores focus to Bug rail button
    elements["utility-tab-bug"].dispatch("click");
    expect(controller.activeTab()).toBe("bug");
    elements["utility-tab-bug"].focused = false;
    doc.dispatch("keydown", { key: "Escape" });
    expect(controller.isOpen()).toBe(false);
    expect(elements["utility-tab-bug"].focused).toBe(true);
    expect(closedCount).toBe(2);

    // Dice pool dot badge toggles cleanly
    controller.setDicePoolBadge(true);
    expect(elements["utility-dice-pool-badge"].hidden).toBe(false);
    controller.setDicePoolBadge(false);
    expect(elements["utility-dice-pool-badge"].hidden).toBe(true);

    // Closing game closes game-only tabs
    controller.openTab("dice");
    expect(controller.activeTab()).toBe("dice");
    controller.setGameActive(false);
    expect(controller.isOpen()).toBe(false);
  });

  test("keyboard shortcuts D and C toggle tabs and are ignored inside inputs, textareas, selects, or open dialogs", () => {
    const { doc } = makeUtilityDoc();
    const controller = bindUtilityDrawer(doc);
    controller.setVisible(true);
    controller.setGameActive(true);

    // D toggles Dice tab
    doc.dispatch("keydown", { key: "d", target: { tagName: "BODY" } });
    expect(controller.activeTab()).toBe("dice");

    // C switches to Chat tab
    doc.dispatch("keydown", { key: "C", target: { tagName: "DIV" } });
    expect(controller.activeTab()).toBe("chat");

    // C again closes drawer
    doc.dispatch("keydown", { key: "c", target: { tagName: "BODY" } });
    expect(controller.isOpen()).toBe(false);

    // Ignored when typing in input, textarea, select, or contentEditable (including Escape)
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      expect(isEditableShortcutTarget(target)).toBe(true);
      doc.dispatch("keydown", { key: "d", target });
      expect(controller.isOpen()).toBe(false);
      doc.dispatch("keydown", { key: "c", target });
      expect(controller.isOpen()).toBe(false);

      controller.openTab("dice");
      expect(controller.isOpen()).toBe(true);
      doc.dispatch("keydown", { key: "Escape", target });
      expect(controller.isOpen()).toBe(true);
      controller.close();
    }

    // Escape closes drawer when focus is outside form inputs
    controller.openTab("dice");
    doc.dispatch("keydown", { key: "Escape", target: { tagName: "BODY" } });
    expect(controller.isOpen()).toBe(false);

    // Ignored when modifier keys are pressed
    doc.dispatch("keydown", { key: "c", ctrlKey: true, target: { tagName: "BODY" } });
    doc.dispatch("keydown", { key: "d", metaKey: true, target: { tagName: "BODY" } });
    expect(controller.isOpen()).toBe(false);

    // Ignored when a modal dialog is open
    doc.setDialogOpen(true);
    doc.dispatch("keydown", { key: "d", target: { tagName: "BODY" } });
    expect(controller.isOpen()).toBe(false);
    doc.setDialogOpen(false);
  });

  test("utility rail syncs aria-orientation between desktop vertical and mobile horizontal", () => {
    const { doc, elements } = makeUtilityDoc({ narrow: false });
    bindUtilityDrawer(doc);
    expect(elements["utility-rail"].getAttribute("aria-orientation")).toBe("vertical");

    doc.setNarrow(true);
    expect(elements["utility-rail"].getAttribute("aria-orientation")).toBe("horizontal");

    doc.setNarrow(false);
    expect(elements["utility-rail"].getAttribute("aria-orientation")).toBe("vertical");
  });

  test("formatFeedbackContextChip and appendFeedbackContext format channel, viewport, and version safely", () => {
    const chip = formatFeedbackContextChip({
      channelLabel: "#inis-game",
      channelId: "12345",
      viewportWidth: 1280,
      viewportHeight: 800,
      snapshotVersion: "abcdef1234567890",
    });
    expect(chip).toBe("Channel: #inis-game · 1280×800 · vabcdef12");

    expect(
      formatFeedbackContextChip({
        channelLabel: "",
        channelId: "",
        viewportWidth: 390,
        viewportHeight: 844,
        snapshotVersion: null,
      })
    ).toBe("No active game · 390×844 · v—");

    expect(appendFeedbackContext("Cards overlap", chip)).toBe(
      `Cards overlap [${chip}]`
    );

    const maxText = "a".repeat(FEEDBACK_MAX_LENGTH);
    expect(appendFeedbackContext(maxText, chip)).toBe(maxText);
  });

  test("index.html and style.css define desktop right slide-over + 44px rail and <600px bottom sheet", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "index.html"),
      "utf8"
    );
    const css = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "style.css"),
      "utf8"
    );

    expect(html).toContain('id="utility-dock"');
    expect(html).toContain('id="utility-rail"');
    expect(html).toContain('class="utility-rail-cue" aria-hidden="true"');
    expect(html).toContain('id="utility-drawer"');
    expect(html).toContain('id="utility-tab-dice"');
    expect(html).toContain('id="utility-tab-chat"');
    expect(html).toContain('id="utility-tab-reference"');
    expect(html).toContain('id="utility-tab-bug"');
    expect(html).toContain('id="utility-tab-settings"');
    expect(html).toContain('id="utility-dice-pool-badge"');
    expect(html).toContain('id="utility-reference-badge"');
    expect(html).toContain('id="dice-recent-rolls"');
    expect(html).toContain('id="feedback-context-chip"');
    expect(html).toContain('id="setting-pin-dice-bar"');
    expect(html).not.toContain('id="drawer-dock"');
    expect(html).not.toContain('id="chat-widget"');
    expect(html).not.toContain('id="feedback-widget"');

    expect(css).toContain("--utility-drawer-width: 20.75rem;");
    expect(css).toContain("--utility-rail-width: 2.75rem;");
    expect(css).toContain("border-radius: 12px 0 0 12px;");
    expect(css).toContain(".utility-rail-cue");
    expect(css).toContain("transform: rotate(180deg);");
    expect(css).toContain("transform: rotate(90deg);");
    expect(css).toContain("@media (max-width: 599px)");
  });

  test("reference tab is game-only, updates count badge, and toggles with R shortcut", () => {
    const { doc, elements } = makeUtilityDoc();
    const drawer = bindUtilityDrawer(doc);
    drawer.setVisible(true);

    // Hidden when no game is active
    expect(elements["utility-tab-reference"].hidden).toBe(true);
    expect(elements["utility-tab-reference"].disabled).toBe(true);

    // Count badge hidden when 0, shown with count when > 0
    drawer.setReferenceCount(0);
    expect(elements["utility-reference-badge"].hidden).toBe(true);
    expect(elements["utility-reference-badge"].textContent).toBe("");

    drawer.setReferenceCount(3);
    expect(elements["utility-reference-badge"].hidden).toBe(false);
    expect(elements["utility-reference-badge"].textContent).toBe("3");

    // R shortcut does nothing when game is inactive
    doc.dispatch("keydown", { key: "r" });
    expect(drawer.activeTab()).toBeNull();

    // Activate game -> R toggles Reference tab
    drawer.setGameActive(true);
    expect(elements["utility-tab-reference"].hidden).toBe(false);
    expect(elements["utility-tab-reference"].disabled).toBe(false);

    doc.dispatch("keydown", { key: "r" });
    expect(drawer.activeTab()).toBe("reference");
    expect(elements["utility-drawer-title"].textContent).toBe(
      UTILITY_TAB_TITLES.reference
    );
    expect(elements["utility-panel-reference"].hidden).toBe(false);

    // Deactivating game closes the game-only Reference tab
    drawer.setGameActive(false);
    expect(drawer.isOpen()).toBe(false);
    expect(drawer.activeTab()).toBeNull();
  });
});
