const { afterEach, describe, expect, test } = require("bun:test");
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { removeUserDataDir, workingChromeBin } = require("./helpers/chrome.js");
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
const HAND_FAN_PATH = path.join(__dirname, "..", "embedded-client", "src", "handFan.ts");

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
  test("single, empty, or fractional < 2 hand stays level with zero angle and zero drop", () => {
    for (const count of [-2, 0, 1, 1.5, 1.9, Number.NaN]) {
      expect(handFanEdgeAngle(count)).toBe(0);
      expect(handFanCardMetrics(0, count)).toEqual({ angleDeg: 0, dropPx: 0 });
      expect(dynamicHandOverlapPx(count, { availableWidthPx: 200 })).toBeNull();
    }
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
      /\.hand-fan \.card-tile:focus-visible:not\(\.dragging\):not\(\.snapping\) \.card-face\s*\{[^}]*translateY\(-38px\)[^}]*scale\(var\(--card-hover-scale\)\)/
    );
    expect(css).toContain(
      ".card-tile.card-entering:not(:hover):not(:focus-visible):not(.dragging):not(.snapping) .card-face"
    );
    expect(css).toMatch(
      /\.hand-fan \.card-tile\.snapping \.card-face\s*\{[^}]*rotate\(var\(--fan-angle, 0deg\)\)/
    );
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.card-face[\s\S]*?transition:\s*none/
    );
    expect(main).toContain("applyHandFanLayout");
    expect(main).toContain('tile.setAttribute("tabindex", "0")');
    expect(main).toContain("event.repeat");
  });
});

const chromeBin = workingChromeBin();
const cleanups = [];
afterEach(() => {
  while (cleanups.length) {
    try {
      cleanups.pop()();
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("hand fan browser layout and focus-vs-drag regression", () => {
  const browserTest = chromeBin ? test : test.skip;

  browserTest(
    "12-card hand fits inside #table and dragging a focused edge card drops hover-shift",
    async () => {
      const transpiler = new Bun.Transpiler({ loader: "ts" });
      const handFanJs = transpiler.transformSync(fs.readFileSync(HAND_FAN_PATH, "utf8"));
      const css = fs.readFileSync(STYLE_PATH, "utf8");
      const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <link rel="stylesheet" href="/style.css" />
    <style>
      html, body { height: 100%; margin: 0; }
      #app.connected { height: 100%; }
      .card-face { transition: none !important; }
    </style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel"><p>status</p></aside>
      <div id="table">
        <div id="table-main"></div>
        <section class="zone hand-zone" data-zone="hand">
          <h2>Hand</h2>
          <div class="cards hand-fan" id="hand-cards"></div>
        </section>
      </div>
    </div>
    <script type="module">
      import { applyHandFanLayout } from "/handFan.js";

      function parseMatrix(t) {
        if (!t || t === "none") return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        const nums = t.slice(7, -1).split(",").map(Number);
        return { a: nums[0], b: nums[1], c: nums[2], d: nums[3], e: nums[4], f: nums[5] };
      }

      const hand = document.getElementById("hand-cards");
      for (let i = 0; i < 12; i += 1) {
        const tile = document.createElement("article");
        tile.className = "card-tile";
        tile.setAttribute("tabindex", "0");
        const face = document.createElement("div");
        face.className = "card-face named-card";
        face.textContent = "Card " + (i + 1);
        tile.append(face);
        hand.append(tile);
      }
      applyHandFanLayout(hand);

      const tableRect = document.getElementById("table").getBoundingClientRect();
      const tiles = Array.from(hand.querySelectorAll(".card-tile"));
      const firstFace = tiles[0].querySelector(".card-face");
      const lastFace = tiles[11].querySelector(".card-face");
      const firstRest = parseMatrix(getComputedStyle(firstFace).transform);
      const lastRest = parseMatrix(getComputedStyle(lastFace).transform);
      const firstFaceRect = firstFace.getBoundingClientRect();
      const lastFaceRect = lastFace.getBoundingClientRect();

      // Verify focused entering hand card suppresses card-enter animation.
      tiles[1].classList.add("card-entering");
      tiles[1].focus({ focusVisible: true });
      const focusedEnteringAnim = getComputedStyle(
        tiles[1].querySelector(".card-face")
      ).animationName;
      tiles[1].classList.remove("card-entering");

      // Simulate a focused outer card with hover-shift, then start dragging it.
      tiles[0].style.setProperty("--hover-shift-x", "42px");
      tiles[0].style.setProperty("--hover-shift-y", "-14px");
      tiles[0].focus({ focusVisible: true });
      tiles[0].classList.add("dragging");
      const draggingMatrix = parseMatrix(getComputedStyle(firstFace).transform);

      await fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tableLeft: tableRect.left,
          tableRight: tableRect.right,
          firstFaceLeft: firstFaceRect.left,
          lastFaceRight: lastFaceRect.right,
          firstRestB: firstRest.b,
          lastRestB: lastRest.b,
          focusedEnteringAnim,
          draggingE: draggingMatrix.e,
          draggingB: draggingMatrix.b,
        }),
      });
    </script>
  </body>
</html>`;

      let resolveResult;
      const resultPromise = new Promise((resolve) => {
        resolveResult = resolve;
      });

      const server = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/") {
            return new Response(html, { headers: { "content-type": "text/html" } });
          }
          if (url.pathname === "/style.css") {
            return new Response(css, { headers: { "content-type": "text/css" } });
          }
          if (url.pathname === "/handFan.js") {
            return new Response(handFanJs, {
              headers: { "content-type": "application/javascript" },
            });
          }
          if (url.pathname === "/result" && req.method === "POST") {
            resolveResult(await req.json());
            return new Response("ok");
          }
          return new Response("not found", { status: 404 });
        },
      });
      cleanups.push(() => server.stop(true));

      const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-fan-qa-"));
      cleanups.push(() => removeUserDataDir(userDataDir));

      const chrome = spawn(
        chromeBin,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-sandbox",
          `--user-data-dir=${userDataDir}`,
          "--window-size=1100,720",
          `http://127.0.0.1:${server.port}/`,
        ],
        { stdio: "ignore" }
      );
      cleanups.push(() => {
        try {
          chrome.kill("SIGKILL");
        } catch {
          // already exited
        }
      });

      const result = await Promise.race([
        resultPromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Chrome hand-fan test timed out")), 15000)
        ),
      ]);

      expect(result.firstFaceLeft).toBeGreaterThanOrEqual(result.tableLeft - 1);
      expect(result.lastFaceRight).toBeLessThanOrEqual(result.tableRight + 1);
      expect(result.firstRestB).toBeLessThan(-0.05);
      expect(result.lastRestB).toBeGreaterThan(0.05);
      expect(result.focusedEnteringAnim).toBe("none");
      expect(Math.abs(result.draggingB)).toBeLessThan(0.001);
      expect(Math.abs(result.draggingE)).toBeLessThan(0.5);
    },
    20000
  );
});
