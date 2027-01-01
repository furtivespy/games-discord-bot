const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  CARD_SIZE_SCALES,
  DEFAULT_VISUAL_PREFERENCES,
  LEGACY_PIN_DICE_BAR_STORAGE_KEY,
  PREFERENCES_STORAGE_KEY,
  applyVisualPreferencesToDocument,
  bindPreferences,
  parseCardSize,
  parseVisualPreferences,
  readVisualPreferences,
  shouldAnimateCardEntrance,
  writeVisualPreferences,
} = require("../embedded-client/src/preferences.ts");
const {
  BASE_HAND_OVERLAP_REM,
  CARD_WIDTH_REM,
  applyHandFanLayout,
} = require("../embedded-client/src/handFan.ts");

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeFakeElement(tag = "div") {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const styleProps = new Map();
  return {
    tagName: tag.toUpperCase(),
    checked: false,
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
    style: {
      setProperty(name, value) {
        styleProps.set(name, String(value));
      },
      getPropertyValue(name) {
        return styleProps.get(name) || "";
      },
      removeProperty(name) {
        styleProps.delete(name);
      },
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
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

function makePreferencesDoc({ reducedMotion = false } = {}) {
  const root = makeFakeElement("html");
  const elements = {
    "setting-card-size-compact": makeFakeElement("input"),
    "setting-card-size-standard": makeFakeElement("input"),
    "setting-card-size-large": makeFakeElement("input"),
    "setting-pin-dice-bar": makeFakeElement("input"),
    "setting-dice-3d": makeFakeElement("input"),
    "setting-card-animations": makeFakeElement("input"),
  };
  let prefersReduced = reducedMotion;
  const doc = {
    documentElement: root,
    defaultView: {
      matchMedia(query) {
        return {
          get matches() {
            return query === "(prefers-reduced-motion: reduce)" && prefersReduced;
          },
        };
      },
    },
    setReducedMotion(next) {
      prefersReduced = Boolean(next);
    },
    getElementById(id) {
      return elements[id] || null;
    },
  };
  return { doc, root, elements };
}

describe("embedded visual preferences", () => {
  test("parseCardSize and parseVisualPreferences fall back cleanly on missing or corrupt input", () => {
    expect(parseCardSize("compact")).toBe("compact");
    expect(parseCardSize("standard")).toBe("standard");
    expect(parseCardSize("large")).toBe("large");
    expect(parseCardSize("giant")).toBe("standard");
    expect(parseCardSize(null)).toBe("standard");
    expect(parseCardSize(42)).toBe("standard");

    expect(parseVisualPreferences(null)).toEqual(DEFAULT_VISUAL_PREFERENCES);
    expect(parseVisualPreferences(undefined)).toEqual(DEFAULT_VISUAL_PREFERENCES);
    expect(parseVisualPreferences("")).toEqual(DEFAULT_VISUAL_PREFERENCES);
    expect(parseVisualPreferences("{not valid json")).toEqual(
      DEFAULT_VISUAL_PREFERENCES
    );
    expect(parseVisualPreferences("[]")).toEqual(DEFAULT_VISUAL_PREFERENCES);
    expect(parseVisualPreferences("123")).toEqual(DEFAULT_VISUAL_PREFERENCES);

    expect(
      parseVisualPreferences(
        JSON.stringify({
          cardSize: "huge",
          pinDiceBar: "true",
          dice3d: 0,
          cardAnimations: null,
        })
      )
    ).toEqual(DEFAULT_VISUAL_PREFERENCES);

    expect(
      parseVisualPreferences(
        JSON.stringify({
          cardSize: "compact",
          pinDiceBar: true,
          dice3d: false,
          cardAnimations: false,
        })
      )
    ).toEqual({
      cardSize: "compact",
      pinDiceBar: true,
      dice3d: false,
      cardAnimations: false,
    });
  });

  test("readVisualPreferences and writeVisualPreferences persist safely and handle legacy or failing storage", () => {
    expect(readVisualPreferences(null)).toEqual(DEFAULT_VISUAL_PREFERENCES);

    const storage = makeMemoryStorage();
    expect(readVisualPreferences(storage)).toEqual(DEFAULT_VISUAL_PREFERENCES);

    writeVisualPreferences(
      {
        cardSize: "large",
        pinDiceBar: true,
        dice3d: false,
        cardAnimations: false,
      },
      storage
    );
    expect(readVisualPreferences(storage)).toEqual({
      cardSize: "large",
      pinDiceBar: true,
      dice3d: false,
      cardAnimations: false,
    });

    // Legacy pinDiceBar key migrates when unified key is absent
    const legacyStorage = makeMemoryStorage({
      [LEGACY_PIN_DICE_BAR_STORAGE_KEY]: "true",
    });
    expect(readVisualPreferences(legacyStorage)).toEqual({
      ...DEFAULT_VISUAL_PREFERENCES,
      pinDiceBar: true,
    });

    // Unified key takes precedence over legacy key
    const mixedStorage = makeMemoryStorage({
      [LEGACY_PIN_DICE_BAR_STORAGE_KEY]: "true",
      [PREFERENCES_STORAGE_KEY]: JSON.stringify({ pinDiceBar: false }),
    });
    expect(readVisualPreferences(mixedStorage).pinDiceBar).toBe(false);

    // Corrupt stored string falls back cleanly to defaults
    const corruptStorage = makeMemoryStorage({
      [PREFERENCES_STORAGE_KEY]: "{broken",
    });
    expect(readVisualPreferences(corruptStorage)).toEqual(
      DEFAULT_VISUAL_PREFERENCES
    );

    // Restricted iframe storage errors do not throw
    const throwingStorage = {
      getItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("QuotaExceededError");
      },
    };
    expect(readVisualPreferences(throwingStorage)).toEqual(
      DEFAULT_VISUAL_PREFERENCES
    );
    expect(() =>
      writeVisualPreferences(DEFAULT_VISUAL_PREFERENCES, throwingStorage)
    ).not.toThrow();
  });

  test("shouldAnimateCardEntrance honors both user toggle and prefers-reduced-motion", () => {
    const reducedWin = {
      matchMedia: (q) => ({ matches: q === "(prefers-reduced-motion: reduce)" }),
    };
    const normalWin = {
      matchMedia: () => ({ matches: false }),
    };

    expect(shouldAnimateCardEntrance({ cardAnimations: true }, normalWin)).toBe(true);
    expect(shouldAnimateCardEntrance({ cardAnimations: false }, normalWin)).toBe(false);
    expect(shouldAnimateCardEntrance({ cardAnimations: true }, reducedWin)).toBe(false);
    expect(shouldAnimateCardEntrance({ cardAnimations: false }, reducedWin)).toBe(false);
  });

  test("applyVisualPreferencesToDocument sets root attributes and --card-scale", () => {
    const { doc, root } = makePreferencesDoc();
    applyVisualPreferencesToDocument(doc, {
      cardSize: "compact",
      pinDiceBar: true,
      dice3d: false,
      cardAnimations: false,
    });
    expect(root.getAttribute("data-card-size")).toBe("compact");
    expect(root.getAttribute("data-pin-dice-bar")).toBe("on");
    expect(root.getAttribute("data-dice-3d")).toBe("off");
    expect(root.getAttribute("data-card-animations")).toBe("off");
    expect(root.style.getPropertyValue("--card-scale")).toBe(
      String(CARD_SIZE_SCALES.compact)
    );
  });

  test("bindPreferences wires controls, updates DOM live, and persists", () => {
    const storage = makeMemoryStorage({
      [PREFERENCES_STORAGE_KEY]: JSON.stringify({
        cardSize: "large",
        pinDiceBar: false,
        dice3d: true,
        cardAnimations: true,
      }),
    });
    const { doc, root, elements } = makePreferencesDoc();
    const changes = [];

    const controller = bindPreferences(doc, {
      storage,
      onChange: (next, prev) => changes.push({ next, prev }),
    });

    // Initial sync from storage
    expect(controller.get()).toEqual({
      cardSize: "large",
      pinDiceBar: false,
      dice3d: true,
      cardAnimations: true,
    });
    expect(root.getAttribute("data-card-size")).toBe("large");
    expect(root.style.getPropertyValue("--card-scale")).toBe(
      String(CARD_SIZE_SCALES.large)
    );
    expect(elements["setting-card-size-large"].checked).toBe(true);
    expect(elements["setting-card-size-standard"].checked).toBe(false);
    expect(elements["setting-card-size-compact"].checked).toBe(false);
    expect(elements["setting-pin-dice-bar"].checked).toBe(false);
    expect(elements["setting-dice-3d"].checked).toBe(true);
    expect(elements["setting-card-animations"].checked).toBe(true);
    expect(changes).toHaveLength(1);
    expect(changes[0].prev).toBeNull();

    // Select Compact radio
    elements["setting-card-size-compact"].checked = true;
    elements["setting-card-size-compact"].dispatch("change");
    expect(controller.get().cardSize).toBe("compact");
    expect(root.getAttribute("data-card-size")).toBe("compact");
    expect(root.style.getPropertyValue("--card-scale")).toBe(
      String(CARD_SIZE_SCALES.compact)
    );
    expect(elements["setting-card-size-compact"].checked).toBe(true);
    expect(elements["setting-card-size-large"].checked).toBe(false);
    expect(readVisualPreferences(storage).cardSize).toBe("compact");

    // Select Standard radio, then Large via controller.update
    elements["setting-card-size-standard"].checked = true;
    elements["setting-card-size-standard"].dispatch("change");
    expect(controller.get().cardSize).toBe("standard");
    expect(elements["setting-card-size-standard"].checked).toBe(true);

    controller.update({ cardSize: "large" });
    expect(controller.get().cardSize).toBe("large");
    expect(elements["setting-card-size-large"].checked).toBe(true);

    // Toggle switches update live and persist
    elements["setting-pin-dice-bar"].checked = true;
    elements["setting-pin-dice-bar"].dispatch("change");
    expect(controller.get().pinDiceBar).toBe(true);
    expect(root.getAttribute("data-pin-dice-bar")).toBe("on");

    elements["setting-dice-3d"].checked = false;
    elements["setting-dice-3d"].dispatch("change");
    expect(controller.get().dice3d).toBe(false);
    expect(root.getAttribute("data-dice-3d")).toBe("off");

    elements["setting-card-animations"].checked = false;
    elements["setting-card-animations"].dispatch("change");
    expect(controller.get().cardAnimations).toBe(false);
    expect(root.getAttribute("data-card-animations")).toBe("off");
    expect(controller.shouldAnimateCardEntrance()).toBe(false);

    // Re-enabling cardAnimations still respects prefers-reduced-motion
    elements["setting-card-animations"].checked = true;
    elements["setting-card-animations"].dispatch("change");
    expect(controller.shouldAnimateCardEntrance()).toBe(true);
    doc.setReducedMotion(true);
    expect(controller.shouldAnimateCardEntrance()).toBe(false);

    // Re-loading from storage preserves every preference
    expect(readVisualPreferences(storage)).toEqual({
      cardSize: "large",
      pinDiceBar: true,
      dice3d: false,
      cardAnimations: true,
    });
  });

  test("applyHandFanLayout respects --card-scale on documentElement on narrow and wide viewports", () => {
    function runFanAtScale(scale, clientWidth) {
      const styleMap = new Map();
      const root = {
        style: {
          getPropertyValue(name) {
            return name === "--card-scale" ? String(scale) : "";
          },
        },
      };
      const tiles = Array.from({ length: 8 }, () => ({
        classList: { contains: (c) => c === "card-tile" },
        style: { setProperty() {} },
      }));
      const container = {
        children: tiles,
        clientWidth,
        ownerDocument: {
          documentElement: root,
          defaultView: {
            getComputedStyle(el) {
              if (el === root) {
                return {
                  fontSize: "16px",
                  getPropertyValue: (name) =>
                    name === "--card-scale" ? String(scale) : "",
                };
              }
              return { paddingLeft: "0px", paddingRight: "0px" };
            },
          },
        },
        style: {
          setProperty(name, value) {
            styleMap.set(name, value);
          },
          removeProperty(name) {
            styleMap.delete(name);
          },
        },
      };
      applyHandFanLayout(container);
      return styleMap.get("--hand-overlap") || null;
    }

    const compactOverlap = runFanAtScale(CARD_SIZE_SCALES.compact, 640);
    const largeOverlap = runFanAtScale(CARD_SIZE_SCALES.large, 640);
    // Large cards require tighter overlap than compact cards at the same narrow container width
    expect(largeOverlap).not.toBeNull();
    const compactPx = compactOverlap ? Number.parseFloat(compactOverlap) : 0;
    const largePx = Number.parseFloat(largeOverlap);
    expect(largePx).toBeGreaterThan(compactPx);

    // On a wide viewport with >6 cards, Large cards scale target fan width with --card-scale
    // so each card's visible sliver is wider than Standard rather than crushed narrower.
    const standardWideOverlap = runFanAtScale(CARD_SIZE_SCALES.standard, 1600);
    const largeWideOverlap = runFanAtScale(CARD_SIZE_SCALES.large, 1600);
    const standardCardWidthPx = CARD_WIDTH_REM * CARD_SIZE_SCALES.standard * 16;
    const largeCardWidthPx = CARD_WIDTH_REM * CARD_SIZE_SCALES.large * 16;
    const standardOverlapPx = standardWideOverlap
      ? Number.parseFloat(standardWideOverlap)
      : BASE_HAND_OVERLAP_REM * CARD_SIZE_SCALES.standard * 16;
    const largeOverlapPx = largeWideOverlap
      ? Number.parseFloat(largeWideOverlap)
      : BASE_HAND_OVERLAP_REM * CARD_SIZE_SCALES.large * 16;
    expect(largeCardWidthPx - largeOverlapPx).toBeGreaterThan(
      standardCardWidthPx - standardOverlapPx
    );
  });

  test("index.html and style.css wire all Settings controls and preference hooks", () => {
    const html = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "index.html"),
      "utf8"
    );
    const css = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "style.css"),
      "utf8"
    );

    expect(html).toContain('id="setting-card-size-group"');
    expect(html).toContain('name="card-size"');
    expect(html).toContain('id="setting-card-size-compact"');
    expect(html).toContain('id="setting-card-size-standard"');
    expect(html).toContain('id="setting-card-size-large"');
    expect(html).toContain('id="setting-pin-dice-bar"');
    expect(html).toContain('id="setting-dice-3d"');
    expect(html).toContain('id="setting-card-animations"');
    expect(html).not.toContain("settings-coming-soon");

    expect(css).toContain("--card-scale: 1;");
    expect(css).toContain(':root[data-card-size="compact"]');
    expect(css).toContain(':root[data-card-size="standard"]');
    expect(css).toContain(':root[data-card-size="large"]');
    expect(css).toContain(':root[data-card-animations="off"]');
    expect(css).toContain(':root[data-card-size="compact"] .deck-actions');
    expect(css).toContain(".settings-segmented");
    expect(css).toContain(".settings-segment-label");
  });
});
