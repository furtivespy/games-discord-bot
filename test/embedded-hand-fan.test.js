const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  BASE_HAND_OVERLAP_REM,
  CARD_WIDTH_REM,
  FAN_ANGLE_VAR,
  FAN_DROP_VAR,
  FAN_MAX_DROP_PX,
  FAN_MAX_EDGE_ANGLE_DEG,
  FAN_MIN_EDGE_ANGLE_DEG,
  FAN_MIN_VISIBLE_PX,
  HAND_OVERLAP_VAR,
  applyHandFanLayout,
  dynamicHandOverlapPx,
  handFanCardMetrics,
  handFanEdgeAngle,
} = require("../embedded-client/src/handFan.ts");
const {
  HOVER_SHIFT_X_VAR,
  enableHoverZoomClamp,
} = require("../embedded-client/src/hoverZoom.ts");

const STYLE_PATH = path.join(__dirname, "..", "embedded-client", "src", "style.css");
const MAIN_PATH = path.join(__dirname, "..", "embedded-client", "src", "main.ts");

function makeFakeTile({ left = 4, top = 500, width = 128, height = 179 } = {}) {
  const properties = {};
  const listeners = new Map();
  const classSet = new Set(["card-tile"]);
  const view = {
    innerWidth: 800,
    innerHeight: 720,
    getComputedStyle: () => ({
      borderLeftWidth: "0px",
      borderTopWidth: "0px",
      getPropertyValue: (name) => (name === "--card-hover-scale" ? "1.48" : ""),
    }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) {
      return setTimeout(cb, 0);
    },
  };
  const tile = {
    style: {
      setProperty(name, value) {
        properties[name] = value;
      },
      removeProperty(name) {
        delete properties[name];
      },
      getPropertyValue(name) {
        return properties[name] || "";
      },
    },
    properties,
    classList: {
      contains: (name) => classSet.has(name),
      add: (...names) => {
        for (const n of names) classSet.add(n);
      },
      remove: (...names) => {
        for (const n of names) classSet.delete(n);
      },
    },
    isConnected: true,
    ownerDocument: { defaultView: view },
    closest: () => null,
    getBoundingClientRect: () => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
    }),
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      listeners.set(
        type,
        (listeners.get(type) || []).filter((h) => h !== fn)
      );
    },
    dispatchEvent(event) {
      for (const fn of [...(listeners.get(event.type) || [])]) {
        fn(event);
      }
      return true;
    },
  };
  return tile;
}

describe("hand fan arc geometry", () => {
  test("single or empty hand stays level with zero angle and zero drop", () => {
    expect(handFanEdgeAngle(0)).toBe(0);
    expect(handFanEdgeAngle(1)).toBe(0);
    expect(handFanCardMetrics(0, 1)).toEqual({ angleDeg: 0, dropPx: 0 });
  });

  test("edge angle stays within the gentle 2°–8° fan range for 2–16 cards", () => {
    for (let count = 2; count <= 16; count += 1) {
      const edge = handFanEdgeAngle(count);
      expect(edge).toBeGreaterThanOrEqual(FAN_MIN_EDGE_ANGLE_DEG);
      expect(edge).toBeLessThanOrEqual(FAN_MAX_EDGE_ANGLE_DEG);
    }
    expect(handFanEdgeAngle(2)).toBe(FAN_MIN_EDGE_ANGLE_DEG);
    expect(handFanEdgeAngle(12)).toBe(FAN_MAX_EDGE_ANGLE_DEG);
  });

  test("cards fan symmetrically around hand center with parabolic drop", () => {
    for (const count of [3, 4, 5, 6, 8, 12]) {
      const metrics = Array.from({ length: count }, (_, i) =>
        handFanCardMetrics(i, count)
      );
      for (let i = 0; i < count; i += 1) {
        const mirror = metrics[count - 1 - i];
        expect(metrics[i].angleDeg).toBeCloseTo(-mirror.angleDeg, 5);
        expect(metrics[i].dropPx).toBeCloseTo(mirror.dropPx, 5);
        expect(metrics[i].dropPx).toBeGreaterThanOrEqual(0);
        expect(metrics[i].dropPx).toBeLessThanOrEqual(FAN_MAX_DROP_PX);
      }
      if (count % 2 === 1) {
        const mid = metrics[(count - 1) / 2];
        expect(mid).toEqual({ angleDeg: 0, dropPx: 0 });
      }
      expect(metrics[0].angleDeg).toBeLessThan(0);
      expect(metrics[count - 1].angleDeg).toBeGreaterThan(0);
      expect(metrics[0].dropPx).toBeGreaterThan(metrics[Math.floor(count / 2)].dropPx);
    }
  });
});

describe("dynamic hand overlap scaling", () => {
  test("uses default CSS overlap for 1–6 cards when viewport has room", () => {
    for (let count = 1; count <= 6; count += 1) {
      expect(dynamicHandOverlapPx(count, { availableWidthPx: 800 })).toBeNull();
    }
  });

  test("tightens overlap dynamically for 7–16+ card hands so total width stays compact", () => {
    const cardWidthPx = CARD_WIDTH_REM * 16;
    const baseOverlapPx = BASE_HAND_OVERLAP_REM * 16;
    let previous = baseOverlapPx;

    for (const count of [8, 10, 12, 16]) {
      const overlap = dynamicHandOverlapPx(count, { availableWidthPx: 760 });
      expect(overlap).not.toBeNull();
      expect(overlap).toBeGreaterThan(previous);
      expect(overlap).toBeLessThanOrEqual(cardWidthPx - FAN_MIN_VISIBLE_PX);
      const totalWidth = cardWidthPx + (count - 1) * (cardWidthPx - overlap);
      expect(totalWidth).toBeLessThanOrEqual(760);
      previous = overlap;
    }
  });

  test("fits inside narrow viewports without horizontal overflow", () => {
    const cardWidthPx = CARD_WIDTH_REM * 16;
    const overlap = dynamicHandOverlapPx(6, { availableWidthPx: 420 });
    expect(overlap).not.toBeNull();
    const totalWidth = cardWidthPx + 5 * (cardWidthPx - overlap);
    expect(totalWidth).toBeLessThanOrEqual(420.1);
  });
});

describe("applyHandFanLayout DOM integration", () => {
  test("writes --fan-angle and --fan-drop on each tile and scales --hand-overlap on large hands", () => {
    const containerProps = {};
    const makeContainer = (count, clientWidth = 760) => {
      const children = Array.from({ length: count }, () => makeFakeTile());
      return {
        children,
        clientWidth,
        style: {
          setProperty(name, value) {
            containerProps[name] = value;
          },
          removeProperty(name) {
            delete containerProps[name];
          },
        },
        ownerDocument: {
          documentElement: {},
          defaultView: {
            getComputedStyle: () => ({
              fontSize: "16px",
              paddingLeft: "19.2px",
              paddingRight: "19.2px",
            }),
          },
        },
      };
    };

    const smallHand = makeContainer(5, 800);
    applyHandFanLayout(smallHand);
    expect(smallHand.children[0].properties[FAN_ANGLE_VAR]).toBe("-4.25deg");
    expect(smallHand.children[2].properties[FAN_ANGLE_VAR]).toBe("0deg");
    expect(smallHand.children[2].properties[FAN_DROP_VAR]).toBe("0px");
    expect(smallHand.children[4].properties[FAN_ANGLE_VAR]).toBe("4.25deg");
    expect(containerProps[HAND_OVERLAP_VAR]).toBeUndefined();

    const largeHand = makeContainer(12, 760);
    applyHandFanLayout(largeHand);
    expect(largeHand.children[0].properties[FAN_ANGLE_VAR]).toBe("-8deg");
    expect(largeHand.children[11].properties[FAN_ANGLE_VAR]).toBe("8deg");
    expect(containerProps[HAND_OVERLAP_VAR]).toMatch(/^\d+(\.\d+)?px$/);
  });
});

describe("hover zoom focus support and CSS contracts", () => {
  test("enableHoverZoomClamp clamps on keyboard focus and preserves shift until both hover and focus end", () => {
    const tile = makeFakeTile({ left: 4, top: 500 });
    enableHoverZoomClamp(tile);

    tile.dispatchEvent({ type: "focus" });
    const focusedShift = Number.parseFloat(tile.style.getPropertyValue(HOVER_SHIFT_X_VAR));
    expect(focusedShift).toBeGreaterThan(0);

    tile.dispatchEvent({ type: "pointerenter" });
    tile.dispatchEvent({ type: "pointerleave" });
    expect(tile.style.getPropertyValue(HOVER_SHIFT_X_VAR)).not.toBe("");

    tile.dispatchEvent({ type: "blur" });
    expect(tile.style.getPropertyValue(HOVER_SHIFT_X_VAR)).toBe("");
  });

  test("style.css and main.ts wire arched fan, hover/focus straightening, and reduced motion", () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const main = fs.readFileSync(MAIN_PATH, "utf8");

    expect(css).toMatch(
      /\.hand-fan \.card-tile \.card-face\s*\{[^}]*translateY\(var\(--fan-drop, 0px\)\)\s*rotate\(var\(--fan-angle, 0deg\)\)/
    );
    expect(css).toMatch(
      /\.hand-fan \.card-tile:focus-visible \.card-face\s*\{[^}]*translateY\(-38px\)[^}]*scale\(var\(--card-hover-scale\)\)/
    );
    expect(css).toMatch(
      /\.hand-fan \.card-tile\.snapping \.card-face\s*\{[^}]*rotate\(var\(--fan-angle, 0deg\)\)/
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.card-face[\s\S]*?transition:\s*none/
    );
    expect(main).toContain("applyHandFanLayout");
    expect(main).toContain('tile.setAttribute("tabindex", "0")');
  });
});
