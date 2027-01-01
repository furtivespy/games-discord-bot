const { afterEach, describe, expect, test } = require("bun:test");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const { removeUserDataDir, workingChromeBin } = require("./helpers/chrome.js");

const STYLE_PATH = path.join(__dirname, "..", "embedded-client", "src", "style.css");
const DRAG_PATH = path.join(__dirname, "..", "embedded-client", "src", "drag.ts");

/**
 * Headless Chrome's --window-size is the outer window. Inner CSS viewport is
 * shorter by window chrome (~80–150px). Pad the next outer size so a test that
 * asks for 800px gets 800px of innerHeight.
 */
function windowSizeForInnerViewport(requested, measured, outer) {
  return {
    width: Math.max(1, outer.width + (requested.width - measured.width)),
    height: Math.max(1, outer.height + (requested.height - measured.height)),
  };
}

const ROOT_FONT_PX = 16;
const OLD_REST_HEIGHT_PX = 7.55 * ROOT_FONT_PX;
const REST_WIDTH_PX = 7.992 * ROOT_FONT_PX;
const REST_HEIGHT_PX = 11.174 * ROOT_FONT_PX;

function pairOverlap(a, b) {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (x <= 0 || y <= 0) return { x: 0, y: 0 };
  return { x, y };
}

function maxIntersectingOverlapY(groupA = [], groupB = []) {
  let maxY = 0;
  for (const a of groupA) {
    for (const b of groupB) {
      const overlap = pairOverlap(a, b);
      if (overlap.x > 0 && overlap.y > 0) maxY = Math.max(maxY, overlap.y);
    }
  }
  return maxY;
}

function lowestBottom(boxes = []) {
  return boxes.reduce((max, box) => Math.max(max, box.bottom), Number.NEGATIVE_INFINITY);
}

function highestTop(boxes = []) {
  return boxes.reduce((min, box) => Math.min(min, box.top), Number.POSITIVE_INFINITY);
}

function clipRect(box, clip) {
  if (!box || !clip) return null;
  const left = Math.max(box.left, clip.left);
  const top = Math.max(box.top, clip.top);
  const right = Math.min(box.right, clip.right);
  const bottom = Math.min(box.bottom, clip.bottom);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

function clipRects(boxes = [], clip) {
  return boxes.map((box) => clipRect(box, clip)).filter(Boolean);
}

function namedTile(id, title) {
  return `<article class="card-tile" data-card-id="${id}" title="${title}"><div class="card-face named-card"><span class="card-name card-name-full">${title}</span></div></article>`;
}

function stackingHarness(css) {
  return `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel"><p>status</p></aside>
      <div id="table">
        <div id="table-main">
          <section id="board-row" class="row board-row">
            <section class="zone" data-zone="board">
              <h2>Game Board</h2>
              <div class="cards board-spread" id="board-cards">
                ${namedTile("board-1", "Province")}
                ${namedTile("board-2", "Duchy")}
                ${namedTile("board-3", "Estate")}
              </div>
            </section>
            <section class="zone play-drop-zone" data-zone="play" aria-label="Play"></section>
            <div id="pile-stack" class="pile-stack">
              <div class="pile-windows">
                <section class="zone decks-zone" data-zone="decks">
                  <h2>Decks</h2>
                  <div id="decks" class="decks"></div>
                </section>
                <section class="zone discards-zone" data-zone="discards">
                  <h2>Discard</h2>
                  <div id="discards" class="decks"></div>
                </section>
              </div>
            </div>
            <section class="zone" data-zone="play-area">
              <h2>Play Area</h2>
              <div class="cards board-spread" id="play-area-cards">
                ${namedTile("play-1", "Village")}
                ${namedTile("play-2", "Market")}
              </div>
            </section>
          </section>
        </div>
        <section class="zone hand-zone" data-zone="hand">
          <h2>Hand</h2>
          <div class="cards hand-fan" id="hand-cards">
            ${namedTile("hand-1", "Copper")}
            ${namedTile("hand-2", "Queen of Diamonds")}
          </div>
        </section>
      </div>
    </div>
    <script type="module" src="/harness.js"></script>
  </body>
</html>`;
}

const HARNESS_JS = `
function center(el) {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function drag(tile, toX, toY) {
  const from = center(tile);
  const pointerId = 1;
  tile.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    pointerId,
    button: 0,
    clientX: from.x,
    clientY: from.y,
  }));
  document.dispatchEvent(new PointerEvent("pointermove", {
    bubbles: true,
    pointerId,
    clientX: toX,
    clientY: toY,
  }));
  document.dispatchEvent(new PointerEvent("pointerup", {
    bubbles: true,
    pointerId,
    clientX: toX,
    clientY: toY,
  }));
}

function frame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function report(body) {
  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function waitSnap(tile) {
  return new Promise((resolve) => {
    const done = () => resolve();
    tile.addEventListener("transitionend", done, { once: true });
    setTimeout(done, 400);
  });
}

try {
  const { enableCardDrag } = await import("/drag.js");
  const positions = new Map();
  for (const tile of document.querySelectorAll(".card-tile[data-card-id]")) {
    enableCardDrag(tile, tile.dataset.cardId, positions);
  }
  await frame();
  await frame();

  const province = document.querySelector('[data-card-id="board-1"]');
  const village = document.querySelector('[data-card-id="play-1"]');
  const market = document.querySelector('[data-card-id="play-2"]');
  const hand = document.getElementById("hand-cards");
  if (!province || !village || !market || !hand) {
    throw new Error("missing cards");
  }

  const provinceHome = center(province);
  const villageCenter = center(village);
  drag(province, villageCenter.x, villageCenter.y);
  await waitSnap(province);

  const marketFrom = center(market);
  const marketHome = { ...marketFrom };
  const handBox = hand.getBoundingClientRect();
  drag(market, marketFrom.x, handBox.top + Math.min(40, handBox.height / 2));
  await waitSnap(market);

  const provinceNow = center(province);
  const marketNow = center(market);
  const hitNode = document.elementFromPoint(provinceHome.x, provinceHome.y);
  const hit = hitNode?.closest?.(".card-tile") || hitNode;
  await report({
    hitTitle: hit?.title || hit?.textContent || null,
    hitId: hit?.dataset?.cardId || null,
    tag: hitNode?.tagName || null,
    provinceZ: province.style.zIndex,
    villageZ: village.style.zIndex,
    marketZ: market.style.zIndex,
    boardZoneZ: getComputedStyle(province.closest(".zone")).zIndex,
    playZoneZ: getComputedStyle(village.closest(".zone")).zIndex,
    provinceDx: Math.abs(provinceNow.x - provinceHome.x),
    provinceDy: Math.abs(provinceNow.y - provinceHome.y),
    marketDx: Math.abs(marketNow.x - marketHome.x),
    marketDy: Math.abs(marketNow.y - marketHome.y),
    provinceDragging: province.classList.contains("dragging"),
    provinceMoved: province.classList.contains("moved"),
    provinceSnapping: province.classList.contains("snapping"),
    provinceTransform: province.style.transform,
  });
} catch (error) {
  await report({ error: String(error && error.stack ? error.stack : error) });
}
`;

const REGRAB_HARNESS_JS = `
function center(el) {
  const box = el.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function drag(tile, toX, toY) {
  const from = center(tile);
  const pointerId = 1;
  tile.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    pointerId,
    button: 0,
    clientX: from.x,
    clientY: from.y,
  }));
  document.dispatchEvent(new PointerEvent("pointermove", {
    bubbles: true,
    pointerId,
    clientX: toX,
    clientY: toY,
  }));
  document.dispatchEvent(new PointerEvent("pointerup", {
    bubbles: true,
    pointerId,
    clientX: toX,
    clientY: toY,
  }));
}

async function report(body) {
  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

try {
  const { enableCardDrag } = await import("/drag.js");
  const positions = new Map();
  for (const tile of document.querySelectorAll(".card-tile[data-card-id]")) {
    enableCardDrag(tile, tile.dataset.cardId, positions);
  }
  const king = document.querySelector('[data-card-id="hand-2"]');
  if (!king) throw new Error("missing hand card");
  const from = center(king);
  drag(king, from.x, from.y - 200);
  await new Promise((resolve) => setTimeout(resolve, 90));
  const mid = king.getBoundingClientRect();
  const grab = { x: mid.left + mid.width / 2, y: mid.top + mid.height / 2 };
  king.dispatchEvent(new PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    pointerId: 2,
    button: 0,
    clientX: grab.x,
    clientY: grab.y,
  }));
  await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  const after = king.getBoundingClientRect();
  await report({
    jumpX: Math.abs(after.left - mid.left),
    jumpY: Math.abs(after.top - mid.top),
    midTop: mid.top,
    afterTop: after.top,
    dragging: king.classList.contains("dragging"),
    snapping: king.classList.contains("snapping"),
  });
} catch (error) {
  await report({ error: String(error && error.stack ? error.stack : error) });
}
`;

describe("dropped cards snap back to their rest slot", () => {
  const chrome = workingChromeBin();
  let server;
  let chromeProc;
  let userDataDir;

  test("table isolates cards; zones do not set z-index", () => {
    const css = fs
      .readFileSync(STYLE_PATH, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const table = css.match(/#table\s*\{([^}]+)\}/);
    const zone = css.match(/\.zone\s*\{([^}]+)\}/);
    expect(table).toBeTruthy();
    expect(zone).toBeTruthy();
    expect(table[1]).toMatch(/isolation:\s*isolate/);
    expect(zone[1]).not.toMatch(/z-index\s*:/);
    expect(zone[1]).not.toMatch(/transform\s*:/);
  });

  afterEach(() => {
    try {
      chromeProc?.kill("SIGKILL");
    } catch {}
    chromeProc = null;
    try {
      server?.stop(true);
    } catch {}
    server = null;
    if (userDataDir) {
      removeUserDataDir(userDataDir);
      userDataDir = null;
    }
  });

  test.skipIf(!chrome)("QA: dropping Province and Market snaps each card home without leftover drag styling", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const built = await Bun.build({
      entrypoints: [DRAG_PATH],
      target: "browser",
      format: "esm",
    });
    expect(built.success).toBe(true);
    const dragJs = await built.outputs[0].text();

    let resolveResult;
    const resultPromise = new Promise((resolve) => {
      resolveResult = resolve;
    });

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "POST" && url.pathname === "/result") {
          resolveResult(await req.json());
          return new Response("ok");
        }
        if (url.pathname === "/drag.js") {
          return new Response(dragJs, {
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          });
        }
        if (url.pathname === "/harness.js") {
          return new Response(HARNESS_JS, {
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          });
        }
        return new Response(stackingHarness(css), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });

    userDataDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "card-stack-"));
    chromeProc = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--no-first-run",
        "--window-size=1280,800",
        `--user-data-dir=${userDataDir}`,
        String(server.url),
      ],
      { stdio: "ignore" }
    );

    const result = await Promise.race([
      resultPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for Chrome stacking result")), 20000)
      ),
    ]);

    expect(result.error).toBeUndefined();
    expect(result.hitId).toBe("board-1");
    expect(result.hitTitle).toBe("Province");
    expect(result.provinceDx).toBeLessThan(2);
    expect(result.provinceDy).toBeLessThan(2);
    expect(result.marketDx).toBeLessThan(2);
    expect(result.marketDy).toBeLessThan(2);
    expect(result.provinceDragging).toBe(false);
    expect(result.provinceMoved).toBe(false);
    expect(result.provinceSnapping).toBe(false);
    expect(result.provinceTransform === "" || result.provinceTransform === "none").toBe(true);
    expect(result.boardZoneZ).toBe("auto");
    expect(result.playZoneZ).toBe("auto");
  }, 30000);

  test.skipIf(!chrome)("QA: re-grabbing mid-snap keeps the card under the pointer", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const built = await Bun.build({
      entrypoints: [DRAG_PATH],
      target: "browser",
      format: "esm",
    });
    expect(built.success).toBe(true);
    const dragJs = await built.outputs[0].text();

    let resolveResult;
    const resultPromise = new Promise((resolve) => {
      resolveResult = resolve;
    });

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "POST" && url.pathname === "/result") {
          resolveResult(await req.json());
          return new Response("ok");
        }
        if (url.pathname === "/drag.js") {
          return new Response(dragJs, {
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          });
        }
        if (url.pathname === "/harness.js") {
          return new Response(REGRAB_HARNESS_JS, {
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          });
        }
        return new Response(stackingHarness(css), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });

    userDataDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "card-regrab-"));
    chromeProc = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--no-first-run",
        "--window-size=1280,800",
        `--user-data-dir=${userDataDir}`,
        String(server.url),
      ],
      { stdio: "ignore" }
    );

    const result = await Promise.race([
      resultPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for Chrome re-grab result")), 20000)
      ),
    ]);

    expect(result.error).toBeUndefined();
    expect(result.dragging).toBe(true);
    expect(result.snapping).toBe(false);
    expect(result.jumpX).toBeLessThan(8);
    expect(result.jumpY).toBeLessThan(8);
  }, 30000);
});

function populatedTableHarness(css, { boardCount = 3, handCount = 5 } = {}) {
  const deck = (name, count) =>
    `<article class="deck-tile" title="${name}"><div class="card-face deck-face"><span class="deck-name pile-label">${name}</span><span class="deck-count pile-label">${count}</span></div></article>`;
  const discard = (name, count) =>
    `<article class="deck-tile discard-tile" title="${name} discard"><div class="card-face deck-face discard-face"><div class="discard-overlay"><span class="discard-title pile-label">Discard</span><span class="discard-count pile-label">${count}</span></div></div></article>`;
  const player = (initials, name, count) =>
    `<div class="player-chip"><div class="player-initials">${initials}</div><span class="player-name">${name}</span><span class="player-count">${count}</span></div>`;
  const boardNames = [
    "Province",
    "Duchy",
    "Estate",
    "Gold",
    "Silver",
    "Copper",
    "Village",
    "Smithy",
    "Market",
    "Festival",
    "Laboratory",
  ];
  const boardTiles = boardNames
    .slice(0, boardCount)
    .map((name, index) => namedTile(`board-${index + 1}`, name))
    .join("");
  const defaultHands = [
    ["hand-1", "Copper"],
    ["hand-2", "Queen of Diamonds"],
    ["hand-3", "Jack of Clubs"],
    ["hand-4", "10 of Spades"],
    ["hand-5", "Ace of Hearts"],
  ];
  const handTiles = Array.from({ length: handCount }, (_, index) => {
    const preset = defaultHands[index];
    return preset
      ? namedTile(preset[0], preset[1])
      : namedTile(`hand-${index + 1}`, `Hand ${index + 1}`);
  }).join("");
  return `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel"><p>status</p></aside>
      <div id="table">
        <div id="table-main">
          <div class="table-top-row">
            <section id="other-players" class="row zone players-row">
              <h2>Players</h2>
              <div id="other-players-list" class="players-rail">
                ${player("R", "Riley", "1 card")}
                ${player("S", "Sam", "4 cards")}
              </div>
            </section>
            <section id="dice-toolbar" class="row zone dice-toolbar" aria-labelledby="dice-heading">
              <div class="dice-header">
                <h2 id="dice-heading">Dice</h2>
                <span id="dice-result" class="dice-result" aria-live="polite" hidden></span>
              </div>
              <div class="dice-controls" role="toolbar" aria-label="Roll dice">
                <div id="dice-buttons" class="dice-buttons">
                  <button type="button" class="die-btn" data-die-sides="4">4</button>
                  <button type="button" class="die-btn" data-die-sides="6">6</button>
                  <button type="button" class="die-btn" data-die-sides="8">8</button>
                  <button type="button" class="die-btn" data-die-sides="10">10</button>
                  <button type="button" class="die-btn" data-die-sides="12">12</button>
                  <button type="button" class="die-btn" data-die-sides="20">20</button>
                </div>
              </div>
            </section>
          </div>
          <section id="board-row" class="row board-row">
            <section class="zone" data-zone="board">
              <h2>Game Board</h2>
              <div class="cards board-spread" id="board-cards">
                ${boardTiles}
              </div>
            </section>
            <section class="zone play-drop-zone" data-zone="play" aria-label="Play"></section>
            <div id="pile-stack" class="pile-stack">
              <button type="button" class="deck-nav" aria-label="Previous decks">
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
              <div class="pile-windows">
                <section class="zone decks-zone" data-zone="decks">
                  <h2>Decks</h2>
                  <div id="decks" class="decks">${deck("Main", "30/42")}${deck("Events", "8/15")}</div>
                </section>
                <section class="zone discards-zone" data-zone="discards">
                  <h2>Discard</h2>
                  <div id="discards" class="decks">${discard("Main", "4 cards")}${discard("Events", "1 card")}</div>
                </section>
              </div>
              <button type="button" class="deck-nav" aria-label="Next decks">
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" /></svg>
              </button>
            </div>
            <section class="zone" data-zone="play-area">
              <h2>Play Area</h2>
              <div class="cards board-spread" id="play-area-cards">
                ${namedTile("play-1", "Village")}
                ${namedTile("play-2", "Market")}
              </div>
            </section>
          </section>
        </div>
        <section class="zone hand-zone" data-zone="hand">
          <h2>Hand</h2>
          <div class="cards hand-fan" id="hand-cards">
            ${handTiles}
          </div>
        </section>
      </div>
    </div>
    <script type="module" src="/harness.js"></script>
  </body>
</html>`;
}

const PIN_HARNESS_JS = `
async function report(body) {
  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function frame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function rect(el) {
  if (!el) return null;
  const box = el.getBoundingClientRect();
  return {
    top: box.top,
    right: box.right,
    bottom: box.bottom,
    left: box.left,
    width: box.width,
    height: box.height,
  };
}

function rects(selector) {
  return [...document.querySelectorAll(selector)].map(rect);
}

async function settled() {
  const table = document.getElementById("table");
  const started = performance.now();
  let last = "";
  let stable = 0;
  while (stable < 6 && performance.now() - started < 4000) {
    await frame();
    const now = window.innerWidth + "x" + window.innerHeight + ":" + table.getBoundingClientRect().height;
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
}

try {
  // headless Chrome can apply --window-size after the first frame. Wait until
  // the viewport and table height hold still so geometry and viewport agree.
  await settled();
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  const table = document.getElementById("table");
  const main = document.getElementById("table-main");
  const players = document.getElementById("other-players");
  const diceToolbar = document.getElementById("dice-toolbar");
  const hand = document.querySelector(".hand-zone");
  const play = document.querySelector('[data-zone="play-area"]');
  const board = document.querySelector('[data-zone="board"]');
  const decks = document.querySelector('[data-zone="decks"]');
  const discards = document.querySelector('[data-zone="discards"]');
  const deckName = document.querySelector(".deck-name");
  const drawTile = document.querySelector(".deck-tile:not(.discard-tile)");
  const tile = document.querySelector(".card-tile");
  const face = tile && tile.querySelector(".card-face");
  const tableBox = table.getBoundingClientRect();
  const mainBox = main.getBoundingClientRect();
  const playersBox = players ? players.getBoundingClientRect() : null;
  const diceBox = diceToolbar ? diceToolbar.getBoundingClientRect() : null;
  const handBox = hand.getBoundingClientRect();
  const playBox = play.getBoundingClientRect();
  const boardBox = board ? board.getBoundingClientRect() : null;
  const decksBox = decks ? decks.getBoundingClientRect() : null;
  const discardsBox = discards ? discards.getBoundingClientRect() : null;
  const deckNameBox = deckName ? deckName.getBoundingClientRect() : null;
  const drawTileBox = drawTile ? drawTile.getBoundingClientRect() : null;
  const rest = face.getBoundingClientRect();
  const pile = document.getElementById("pile-stack");
  const pileBox = pile.getBoundingClientRect();
  const pileWindows = document.querySelector(".pile-windows");
  const pileWindowsBox = pileWindows ? pileWindows.getBoundingClientRect() : null;
  const navVisible = [...document.querySelectorAll(".pile-stack > .deck-nav")].some(
    (el) => !el.hidden
  );
  const root = getComputedStyle(document.documentElement);
  const mainOverflow = main.scrollHeight > main.clientHeight + 1;
  const boardCards = rects("#board-cards .card-tile");
  const playCards = rects("#play-area-cards .card-tile");
  const handCards = rects("#hand-cards .card-tile");
  const deckTiles = rects(".deck-tile");
  const handOverlaps =
    handCards.length < 2 || handCards[1].left < handCards[0].right - 8;
  const handLeft = handCards.length ? Math.min(...handCards.map((box) => box.left)) : tableBox.left;
  const handRight = handCards.length ? Math.max(...handCards.map((box) => box.right)) : tableBox.right;
  const sheet = document.styleSheets[0];
  sheet.insertRule(
    ".card-tile.measure-zoom .card-face { transform: translateY(-38px) scale(var(--card-hover-scale)); transition: none; }",
    sheet.cssRules.length
  );
  tile.classList.add("measure-zoom");
  await frame();
  await frame();
  const zoomed = face.getBoundingClientRect();
  await report({
    viewportWidth,
    viewportHeight,
    tableHeight: tableBox.height,
    tableBottom: tableBox.bottom,
    tableTop: tableBox.top,
    mainTop: mainBox.top,
    mainBottom: mainBox.bottom,
    playersTop: playersBox && playersBox.top,
    diceTop: diceBox && diceBox.top,
    mainScrollHeight: main.scrollHeight,
    mainClientHeight: main.clientHeight,
    mainOverflow,
    overflowY: getComputedStyle(main).overflowY,
    tableOverflowY: getComputedStyle(table).overflowY,
    handTop: handBox.top,
    handBottom: handBox.bottom,
    playBottom: playBox.bottom,
    playLeft: playBox.left,
    playRight: playBox.right,
    playTop: playBox.top,
    playHeight: playBox.height,
    boardTop: boardBox && boardBox.top,
    boardBottom: boardBox && boardBox.bottom,
    boardHeight: boardBox && boardBox.height,
    decksTop: decksBox && decksBox.top,
    decksBottom: decksBox && decksBox.bottom,
    decksHeight: decksBox && decksBox.height,
    discardsTop: discardsBox && discardsBox.top,
    discardsBottom: discardsBox && discardsBox.bottom,
    discardsHeight: discardsBox && discardsBox.height,
    deckNameHeight: deckNameBox && deckNameBox.height,
    drawTileHeight: drawTileBox && drawTileBox.height,
    pileLeft: pileBox.left,
    pileRight: pileBox.right,
    pileTop: pileBox.top,
    pileWidth: pileBox.width,
    pileWindowsLeft: pileWindowsBox && pileWindowsBox.left,
    pileWindowsRight: pileWindowsBox && pileWindowsBox.right,
    navVisible,
    gapBelowHand: tableBox.bottom - handBox.bottom,
    spaceAboveHand: handBox.top - playBox.bottom,
    handOverlaps,
    handFitsTable: handLeft >= tableBox.left - 24 && handRight <= tableBox.right + 24,
    boardCards,
    playCards,
    handCards,
    deckTiles,
    cardWidth: rest.width,
    cardHeight: rest.height,
    zoomWidth: zoomed.width,
    zoomHeight: zoomed.height,
    hoverScale: Number.parseFloat(root.getPropertyValue("--card-hover-scale")),
    cssCardWidth: root.getPropertyValue("--card-width").trim(),
    cssCardHeight: root.getPropertyValue("--card-height").trim(),
  });
} catch (error) {
  await report({ error: String(error && error.stack ? error.stack : error) });
}
`;

function scanCssStringEnd(css, start) {
  const quote = css[start];
  let idx = start + 1;
  while (idx < css.length) {
    if (css[idx] === "\\") {
      idx += 2;
      continue;
    }
    if (css[idx] === quote) {
      return idx + 1;
    }
    idx += 1;
  }
  return idx;
}

function partitionCssMedia(css) {
  let outside = "";
  const mediaBlocks = [];
  let i = 0;

  while (i < css.length) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const next = scanCssStringEnd(css, i);
      outside += css.slice(i, next);
      i = next;
      continue;
    }

    if (
      ch === "@" &&
      css.slice(i, i + 6).toLowerCase() === "@media" &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(css[i - 1])) &&
      /[\s(]/.test(css[i + 6] || "")
    ) {
      let j = i + 6;
      let prelude = "";
      let foundOpen = false;
      while (j < css.length) {
        const c = css[j];
        if (c === "/" && css[j + 1] === "*") {
          const end = css.indexOf("*/", j + 2);
          j = end === -1 ? css.length : end + 2;
          continue;
        }
        if (c === '"' || c === "'") {
          const next = scanCssStringEnd(css, j);
          prelude += css.slice(j, next);
          j = next;
          continue;
        }
        if (c === "{") {
          foundOpen = true;
          j += 1;
          break;
        }
        if (c === ";") {
          j += 1;
          break;
        }
        prelude += c;
        j += 1;
      }

      if (!foundOpen) {
        outside += css.slice(i, j);
        i = j;
        continue;
      }

      let depth = 1;
      let body = "";
      while (j < css.length && depth > 0) {
        const c = css[j];
        if (c === "/" && css[j + 1] === "*") {
          const end = css.indexOf("*/", j + 2);
          j = end === -1 ? css.length : end + 2;
          continue;
        }
        if (c === '"' || c === "'") {
          const next = scanCssStringEnd(css, j);
          body += css.slice(j, next);
          j = next;
          continue;
        }
        if (c === "{") {
          depth += 1;
          body += c;
        } else if (c === "}") {
          depth -= 1;
          if (depth > 0) {
            body += c;
          }
        } else {
          body += c;
        }
        j += 1;
      }

      mediaBlocks.push({
        prelude: prelude.replace(/\s+/g, " ").trim(),
        body,
      });
      i = j;
      continue;
    }

    outside += ch;
    i += 1;
  }

  return { outside, mediaBlocks };
}

describe("narrow pile layout CSS", () => {
  test("narrow board-row (<= 920px) keeps play area left of the pile stack", () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const { mediaBlocks } = partitionCssMedia(css);
    const narrow = mediaBlocks
      .filter((block) => block.prelude === "(max-width: 920px)")
      .map((block) => block.body)
      .join("\n");
    expect(narrow.length).toBeGreaterThan(0);
    expect(narrow).toMatch(
      /\.board-row\s*>\s*\[data-zone="play-area"\]\s*\{[^}]*grid-column:\s*1/
    );
    expect(narrow).toMatch(
      /\.board-row\s*>\s*\.pile-stack\s*\{[^}]*grid-column:\s*2/
    );
    expect(narrow).toMatch(
      /\.board-row\s*>\s*\.pile-stack\s*\{[^}]*grid-template-rows:\s*auto auto/
    );
    expect(narrow).not.toContain("grid-column: auto");
  });

  test("desktop pile stack subgrids board/play rows and keeps the deck-name pill short", () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const { outside: desktop } = partitionCssMedia(css);
    expect(desktop).toMatch(
      /\.board-row\s*>\s*\.pile-stack\s*\{[^}]*grid-template-rows:\s*subgrid/
    );
    expect(desktop).toMatch(/\.pile-windows\s*\{[^}]*grid-template-rows:\s*subgrid/);
    expect(desktop).toMatch(/\.decks-zone\s*\{[^}]*grid-row:\s*1/);
    expect(desktop).toMatch(/\.discards-zone\s*\{[^}]*grid-row:\s*2/);
    expect(desktop).toMatch(/\.deck-name\s*\{[^}]*align-self:\s*start/);
    expect(desktop).toMatch(/\.pile-stack:has\(>\s*\.deck-nav:not\(\[hidden\]\)\)/);
    expect(desktop).toMatch(
      /\.pile-windows\s*\{[^}]*grid-column:\s*1/
    );
    expect(desktop).toMatch(
      /\.pile-stack:has\(>\s*\.deck-nav:not\(\[hidden\]\)\) \.pile-windows\s*\{[^}]*grid-column:\s*2/
    );
    expect(desktop).not.toMatch(/\.pile-windows\s*\{[^}]*justify-content:\s*space-between/);
  });

  test("ignores earlier @media (max-width: 920px) blocks when isolating desktop rules", () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const withEarlyMedia = `@media (max-width: 920px) { #lobby { padding: 1rem; } }\n${css}`;
    const { outside: desktop, mediaBlocks } = partitionCssMedia(withEarlyMedia);
    expect(desktop).toMatch(
      /\.board-row\s*>\s*\.pile-stack\s*\{[^}]*grid-template-rows:\s*subgrid/
    );
    expect(desktop).not.toContain("#lobby { padding: 1rem; }");
    const narrow = mediaBlocks
      .filter((block) => block.prelude === "(max-width: 920px)")
      .map((block) => block.body)
      .join("\n");
    expect(narrow).toContain("#lobby { padding: 1rem; }");
    expect(narrow).toMatch(
      /\.board-row\s*>\s*\.pile-stack\s*\{[^}]*grid-column:\s*2/
    );
  });
});

describe("visual-mode tile overlap math", () => {
  test("detects board/play/hand tile collisions without Chrome", () => {
    const board = [{ top: 100, right: 200, bottom: 280, left: 40 }];
    const play = [{ top: 227, right: 180, bottom: 400, left: 50 }];
    const clearPlay = [{ top: 280, right: 180, bottom: 400, left: 50 }];
    const hand = [{ top: 410, right: 300, bottom: 590, left: 80 }];

    expect(maxIntersectingOverlapY(board, play)).toBeCloseTo(53, 0);
    expect(maxIntersectingOverlapY(board, clearPlay)).toBe(0);
    expect(maxIntersectingOverlapY(play, hand)).toBe(0);
    expect(lowestBottom(board)).toBe(280);
    expect(highestTop(clearPlay)).toBe(280);
    expect(lowestBottom(board)).toBeLessThanOrEqual(highestTop(clearPlay));
  });
});

describe("headless Chrome window size", () => {
  test("pads outer --window-size by the inner viewport deficit", () => {
    expect(
      windowSizeForInnerViewport(
        { width: 1280, height: 800 },
        { width: 1280, height: 657 },
        { width: 1280, height: 800 }
      )
    ).toEqual({ width: 1280, height: 943 });
    expect(
      windowSizeForInnerViewport(
        { width: 1024, height: 768 },
        { width: 1024, height: 768 },
        { width: 1024, height: 768 }
      )
    ).toEqual({ width: 1024, height: 768 });
  });
});

describe("hand zone stays at the bottom of the table", () => {
  const chrome = workingChromeBin();
  let server;
  let chromeProc;
  let userDataDir;
  let windowPad = { width: 0, height: 0 };

  function cleanupLayoutRun() {
    try {
      chromeProc?.kill("SIGKILL");
    } catch {}
    chromeProc = null;
    try {
      server?.stop(true);
    } catch {}
    server = null;
    if (userDataDir) {
      removeUserDataDir(userDataDir);
      userDataDir = null;
    }
  }

  afterEach(() => {
    cleanupLayoutRun();
  });

  async function launchLayout(html, { width, height }) {
    cleanupLayoutRun();
    let resolveResult;
    const resultPromise = new Promise((resolve) => {
      resolveResult = resolve;
    });

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "POST" && url.pathname === "/result") {
          resolveResult(await req.json());
          return new Response("ok");
        }
        if (url.pathname === "/harness.js") {
          return new Response(PIN_HARNESS_JS, {
            headers: { "Content-Type": "text/javascript; charset=utf-8" },
          });
        }
        return new Response(html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });

    userDataDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "hand-pin-"));
    chromeProc = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--no-first-run",
        `--window-size=${width},${height}`,
        `--user-data-dir=${userDataDir}`,
        String(server.url),
      ],
      { stdio: "ignore" }
    );

    return Promise.race([
      resultPromise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("timed out waiting for Chrome hand-pin result")), 25000)
      ),
    ]);
  }

  async function measureLayout(html, requested) {
    const outer = {
      width: requested.width + windowPad.width,
      height: requested.height + windowPad.height,
    };
    let result = await launchLayout(html, outer);
    const measured = {
      width: result.viewportWidth,
      height: result.viewportHeight,
    };
    if (
      Math.abs(measured.width - requested.width) > 1 ||
      Math.abs(measured.height - requested.height) > 1
    ) {
      const padded = windowSizeForInnerViewport(requested, measured, outer);
      windowPad = {
        width: padded.width - requested.width,
        height: padded.height - requested.height,
      };
      result = await launchLayout(html, padded);
    }
    return result;
  }

  function expectRestSize(result, label) {
    expect({ label, cssCardWidth: result.cssCardWidth }).toEqual({
      label,
      cssCardWidth: "7.992rem",
    });
    expect(result.cssCardHeight).toBe("11.174rem");
    expect(result.hoverScale).toBeCloseTo(1.48, 2);
    expect(result.cardWidth).toBeGreaterThan(REST_WIDTH_PX - 4);
    expect(result.cardWidth).toBeLessThan(REST_WIDTH_PX + 4);
    expect(result.cardHeight).toBeGreaterThan(REST_HEIGHT_PX - 4);
    expect(result.cardHeight).toBeLessThan(REST_HEIGHT_PX + 4);
    expect(result.cardHeight).toBeGreaterThan(OLD_REST_HEIGHT_PX);
    expect(result.zoomWidth / result.cardWidth).toBeCloseTo(1.48, 1);
    expect(result.zoomHeight / result.cardHeight).toBeCloseTo(1.48, 1);
  }

  function expectNoTileOverlap(result, label) {
    const mainClip = {
      left: Number.NEGATIVE_INFINITY,
      right: Number.POSITIVE_INFINITY,
      top: result.mainTop,
      bottom: result.mainBottom,
    };
    const visibleBoard = clipRects(result.boardCards, mainClip);
    const visiblePlay = clipRects(result.playCards, mainClip);
    const visibleDecks = clipRects(result.deckTiles, mainClip);
    const boardPlay = maxIntersectingOverlapY(result.boardCards, result.playCards);
    const playHand = maxIntersectingOverlapY(visiblePlay, result.handCards);
    const boardHand = maxIntersectingOverlapY(visibleBoard, result.handCards);
    const deckPlay = maxIntersectingOverlapY(result.deckTiles, result.playCards);
    const deckHand = maxIntersectingOverlapY(visibleDecks, result.handCards);
    expect({
      label,
      boardPlayClear: boardPlay <= 1,
      playHandClear: playHand <= 1,
      boardHandClear: boardHand <= 1,
      deckPlayClear: deckPlay <= 1,
      deckHandClear: deckHand <= 1,
      boardPlay,
      playHand,
      boardHand,
      deckPlay,
      deckHand,
    }).toEqual({
      label,
      boardPlayClear: true,
      playHandClear: true,
      boardHandClear: true,
      deckPlayClear: true,
      deckHandClear: true,
      boardPlay,
      playHand,
      boardHand,
      deckPlay,
      deckHand,
    });
    expect(lowestBottom(result.boardCards)).toBeLessThanOrEqual(
      highestTop(result.playCards) + 1
    );
    if (visiblePlay.length && result.handCards.length) {
      expect(lowestBottom(visiblePlay)).toBeLessThanOrEqual(
        highestTop(result.handCards) + 1
      );
    }
  }

  function expectHandPinned(result, label) {
    try {
      assertHandPinned(result, label);
    } catch (error) {
      // Boolean flags hide the numbers behind them; show them on failure.
      const metrics = {
        handTop: result.handTop,
        handBottom: result.handBottom,
        viewportWidth: result.viewportWidth,
        viewportHeight: result.viewportHeight,
        tableTop: result.tableTop,
        tableBottom: result.tableBottom,
        tableHeight: result.tableHeight,
        mainBottom: result.mainBottom,
        gapBelowHand: result.gapBelowHand,
        windowPad,
      };
      error.message = `${error.message}\n\nmetrics for ${label}: ${JSON.stringify(metrics)}`;
      throw error;
    }
  }

  function assertHandPinned(result, label) {
    expect({
      label,
      error: result.error,
      tableOverflowY: result.tableOverflowY,
      mainOverflowY: result.overflowY,
      handTopVisible: result.handTop >= 0 && result.handTop < result.viewportHeight,
      handTuckedPastBottom: result.handBottom > result.tableBottom + 16,
    }).toEqual({
      label,
      error: undefined,
      tableOverflowY: "hidden",
      mainOverflowY: "auto",
      handTopVisible: true,
      handTuckedPastBottom: true,
    });
    expect(result.handTop).toBeGreaterThan(result.tableTop);
    expect(result.handTop).toBeGreaterThanOrEqual(result.mainBottom - 1);
    if (result.handCards.length) {
      const card = result.handCards[0];
      const visible = Math.min(card.bottom, result.tableBottom) - Math.max(card.top, 0);
      const ratio = visible / card.height;
      expect(ratio).toBeGreaterThan(0.55);
      expect(ratio).toBeLessThan(0.88);
    }
  }

  test.skipIf(!chrome)("QA: hand is tucked off the table bottom with slack above it", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(stackingHarness(css), {
      width: 1280,
      height: 800,
    });

    expect(result.error).toBeUndefined();
    expect(result.viewportWidth).toBe(1280);
    expect(result.viewportHeight).toBeGreaterThanOrEqual(799);
    expect(result.viewportHeight).toBeLessThanOrEqual(801);
    expect(result.tableHeight).toBeGreaterThan(result.viewportHeight - 2);
    expect(result.tableBottom).toBeLessThanOrEqual(result.viewportHeight + 1);
    expect(result.handBottom).toBeGreaterThan(result.playBottom);
    expect(result.handBottom).toBeGreaterThan(result.tableBottom + 16);
    expect(result.spaceAboveHand).toBeGreaterThan(8);
    expect(result.mainOverflow).toBe(false);
    expectHandPinned(result, "1280x800-pin");
    expect(result.navVisible).toBe(false);
    expect(Math.abs(result.pileWindowsLeft - result.pileLeft)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.pileWindowsRight - result.pileRight)).toBeLessThanOrEqual(2);
  }, 30000);

  test.skipIf(!chrome)("QA: at 820px play area stays left of the discard stack", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(populatedTableHarness(css), {
      width: 820,
      height: 800,
    });

    expect(result.error).toBeUndefined();
    expect(result.playLeft).toBeLessThan(result.pileLeft);
    expect(result.playRight).toBeLessThanOrEqual(result.pileLeft + 8);
    expect(result.playTop).toBeLessThan(result.pileTop + 48);
    expect(result.playTop).toBeGreaterThan(result.pileTop - 48);
  }, 30000);

  const overflowViewports = [
    { width: 1280, height: 800 },
    { width: 1280, height: 720 },
    { width: 1024, height: 768 },
    { width: 1920, height: 1080 },
  ];

  test.skipIf(!chrome)("QA: resting tiles keep hover-zoom size without overlapping", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const html = populatedTableHarness(css);

    for (const viewport of overflowViewports) {
      const result = await measureLayout(html, viewport);
      const label = `${viewport.width}x${viewport.height}`;
      expect({ label, error: result.error }).toEqual({ label, error: undefined });
      expectRestSize(result, label);
      expectNoTileOverlap(result, label);
      expectHandPinned(result, label);
      expect(Math.abs(result.playersTop - result.diceTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(result.playersTop - result.mainTop)).toBeLessThanOrEqual(2);
      expect(result.handOverlaps).toBe(true);
      expect(result.handFitsTable).toBe(true);
      if (result.mainOverflow) {
        expect(result.mainScrollHeight).toBeGreaterThan(result.mainClientHeight + 1);
      } else {
        expect(result.spaceAboveHand).toBeGreaterThan(8);
      }
    }
  }, 120000);

  test.skipIf(!chrome)("QA: eleven board cards at 1024x768 do not collide with play or hand", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(populatedTableHarness(css, { boardCount: 11 }), {
      width: 1024,
      height: 768,
    });

    expect(result.error).toBeUndefined();
    expect(result.boardCards).toHaveLength(11);
    expectRestSize(result, "1024x768x11");
    expectNoTileOverlap(result, "1024x768x11");
    expectHandPinned(result, "1024x768x11");
    expect(result.mainOverflow).toBe(true);
  }, 30000);

  test.skipIf(!chrome)("QA: ten hand cards at 1024x768 keep rest width", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(populatedTableHarness(css, { handCount: 10 }), {
      width: 1024,
      height: 768,
    });

    expect(result.error).toBeUndefined();
    expect(result.handCards).toHaveLength(10);
    expectRestSize(result, "1024x768x10hand");
    expectHandPinned(result, "1024x768x10hand");
    for (const card of result.handCards) {
      expect(card.width).toBeGreaterThan(REST_WIDTH_PX - 4);
      expect(card.width).toBeLessThan(REST_WIDTH_PX + 4);
      expect(card.height).toBeGreaterThan(REST_HEIGHT_PX - 4);
      expect(card.height).toBeLessThan(REST_HEIGHT_PX + 4);
    }
  }, 30000);

  test.skipIf(!chrome)("QA: 6 board and 7 hand at 1280x800 keep the hand tucked on screen", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(
      populatedTableHarness(css, { boardCount: 6, handCount: 7 }),
      { width: 1280, height: 800 }
    );

    expect(result.error).toBeUndefined();
    expect(result.boardCards).toHaveLength(6);
    expect(result.handCards).toHaveLength(7);
    expectRestSize(result, "1280x800-dune");
    expectNoTileOverlap(result, "1280x800-dune");
    expectHandPinned(result, "1280x800-dune");
    expect(result.handFitsTable).toBe(true);
  }, 30000);

  test.skipIf(!chrome)("QA: board matches decks height and play matches discard", async () => {
    const css = fs.readFileSync(STYLE_PATH, "utf8");
    const result = await measureLayout(populatedTableHarness(css), {
      width: 1280,
      height: 800,
    });

    expect(result.error).toBeUndefined();
    expect(result.boardHeight).toBeGreaterThan(0);
    expect(result.decksHeight).toBeGreaterThan(0);
    expect(result.playHeight).toBeGreaterThan(0);
    expect(result.discardsHeight).toBeGreaterThan(0);
    expect(Math.abs(result.boardHeight - result.decksHeight)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.playHeight - result.discardsHeight)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.boardTop - result.decksTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(result.playTop - result.discardsTop)).toBeLessThanOrEqual(2);
    expect(result.deckNameHeight).toBeGreaterThan(8);
    expect(result.drawTileHeight).toBeGreaterThan(result.deckNameHeight * 2);
    expect(result.deckNameHeight).toBeLessThan(result.drawTileHeight * 0.45);
    expect(result.navVisible).toBe(true);
    expect(result.pileWindowsLeft).toBeGreaterThan(result.pileLeft + 8);
    expect(result.pileRight).toBeGreaterThan(result.pileWindowsRight + 8);
  }, 30000);

  test.skipIf(!chrome)(
    "QA: stacked dice toolbar keeps teams on one row at 1280 and stays width-locked for long results/errors",
    async () => {
      const css = fs.readFileSync(STYLE_PATH, "utf8");
      const diceToolbarMarkup = `
            <section id="dice-toolbar" class="row zone dice-toolbar" aria-labelledby="dice-heading">
              <div class="dice-header">
                <h2 id="dice-heading">Dice</h2>
                <span id="dice-result" class="dice-result" aria-live="polite" hidden></span>
              </div>
              <div class="dice-controls" role="toolbar" aria-label="Roll dice">
                <div id="dice-buttons" class="dice-buttons">
                  <input id="dice-multiplier-input" class="dice-multiplier-input" type="text" value="1" />
                  <span class="dice-multiplier-sep" aria-hidden="true">x</span>
                  <button type="button" class="die-btn" data-die-sides="4">4</button>
                  <button type="button" class="die-btn" data-die-sides="6">6</button>
                  <button type="button" class="die-btn" data-die-sides="8">8</button>
                  <button type="button" class="die-btn" data-die-sides="10">10</button>
                  <button type="button" class="die-btn" data-die-sides="12">12</button>
                  <button type="button" class="die-btn" data-die-sides="20">20</button>
                </div>
                <form id="dice-custom-form" class="dice-custom-form">
                  <input id="dice-expression-input" class="dice-expression-input" type="text" placeholder="4d6, d20+5…" />
                  <button type="submit" id="dice-expression-submit" class="dice-roll-btn">Roll</button>
                </form>
                <form id="dice-custom-die-form" class="dice-custom-die-form">
                  <select id="dice-custom-select" class="dice-custom-select"><option>Weather</option></select>
                  <button type="submit" id="dice-custom-submit" class="dice-roll-btn">Roll</button>
                </form>
              </div>
              <p id="dice-error" class="dice-error" role="alert" hidden></p>
            </section>`;

      const chip = (initials, name, count, isYou = false) => `
        <div class="player-chip${isYou ? " is-you" : ""}">
          <div class="player-initials">${initials}</div>
          <div class="player-name">${name}</div>
          <div class="player-count">${count}</div>
        </div>`;

      const buildHtml = (playersBody, { tallSidePanel = false } = {}) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel">${tallSidePanel ? '<div style="height: 360px">status</div>' : "<p>status</p>"}</aside>
      <div id="table">
        <div id="table-main">
          <div class="table-top-row">
            <section id="other-players" class="row zone players-row">
              <h2>Players</h2>
              ${playersBody}
            </section>
            ${diceToolbarMarkup}
          </div>
          <section id="board-row" class="row board-row">
            <section class="zone" data-zone="board">
              <h2>Game Board</h2>
              <div class="cards board-spread" id="board-cards">
                <div class="card-tile"><div class="card-face">Province</div></div>
              </div>
            </section>
            <div id="pile-stack" class="pile-stack">
              <div class="pile-windows">
                <section class="zone decks-zone" data-zone="decks">
                  <h2>Decks</h2>
                  <div id="decks" class="decks"></div>
                </section>
                <section class="zone discards-zone" data-zone="discards">
                  <h2>Discard</h2>
                  <div id="discards" class="decks"></div>
                </section>
              </div>
            </div>
            <section class="zone" data-zone="play-area">
              <h2>Play Area</h2>
              <div class="cards board-spread" id="play-area-cards">
                <div class="card-tile"><div class="card-face">Village</div></div>
              </div>
            </section>
          </section>
        </div>
        <section class="zone hand-zone" data-zone="hand">
          <h2>Hand</h2>
          <div class="cards hand-fan" id="hand-cards">
            <div class="card-tile"><div class="card-face">Ace</div></div>
          </div>
        </section>
      </div>
    </div>
    <script type="module">
      function frame() { return new Promise((r) => requestAnimationFrame(() => r())); }
      const table = document.getElementById("table");
      let last = "", stable = 0;
      const started = performance.now();
      while (stable < 6 && performance.now() - started < 4000) {
        await frame();
        const now = window.innerWidth + "x" + window.innerHeight + ":" + table.getBoundingClientRect().height;
        stable = now === last ? stable + 1 : 0;
        last = now;
      }
      const measure = () => {
        const players = document.getElementById("other-players").getBoundingClientRect();
        const dice = document.getElementById("dice-toolbar").getBoundingClientRect();
        const board = document.querySelector('[data-zone="board"]').getBoundingClientRect();
        const teams = [...document.querySelectorAll(".player-team-group")].map((el) => el.getBoundingClientRect());
        const chips = [...document.querySelectorAll(".player-chip")].map((el) => el.getBoundingClientRect());
        return {
          playersTop: players.top,
          diceTop: dice.top,
          diceWidth: dice.width,
          boardTop: board.top,
          teamsSameRow: teams.length >= 2 ? Math.abs(teams[0].top - teams[1].top) <= 2 : null,
          chipRows: new Set(chips.map((c) => Math.round(c.top / 10))).size,
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        };
      };
      const idle = measure();
      const resultEl = document.getElementById("dice-result");
      resultEl.textContent = "100d10000 → 519933 (621, 1862, 5680, 6075, 4606, 4136, 167, 6627, …)";
      resultEl.hidden = false;
      await frame();
      await frame();
      const withLongResult = measure();
      resultEl.hidden = true;
      const errorEl = document.getElementById("dice-error");
      errorEl.textContent = "Enter a valid dice roll like 4d6 or d20+5 (up to 100 dice).";
      errorEl.hidden = false;
      await frame();
      await frame();
      const withError = measure();
      await fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          idle,
          withLongResult,
          withError,
        }),
      });
    </script>
  </body>
</html>`;

      const teamPlayersBody = `
        <div id="other-players-list" class="players-rail has-teams">
          <div class="player-team-group">
            <p class="player-team-label">Team A</p>
            <div class="player-team-members">
              ${chip("QT", "QA Tester", "5 cards", true)}
              ${chip("RI", "Riley", "1 card")}
              ${chip("SA", "Sam", "4 cards")}
            </div>
          </div>
          <div class="player-team-group">
            <p class="player-team-label">Team B</p>
            <div class="player-team-members">
              ${chip("AL", "Alex", "1 card")}
              ${chip("JO", "Jordan", "2 cards")}
              ${chip("CA", "Casey", "0 cards")}
            </div>
          </div>
        </div>`;

      const team1280 = await measureLayout(buildHtml(teamPlayersBody), { width: 1280, height: 800 });
      expect(team1280.idle.teamsSameRow).toBe(true);
      expect(Math.abs(team1280.idle.diceTop - team1280.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(team1280.withLongResult.diceWidth - team1280.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(team1280.withError.diceWidth - team1280.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(team1280.withLongResult.teamsSameRow).toBe(true);
      expect(team1280.withError.teamsSameRow).toBe(true);
      expect(team1280.withLongResult.overflowX).toBe(false);
      expect(team1280.withError.overflowX).toBe(false);

      const team700 = await measureLayout(
        buildHtml(teamPlayersBody, { tallSidePanel: true }),
        { width: 700, height: 800 }
      );
      expect(team700.idle.boardTop).toBeLessThan(800);
      expect(Math.abs(team700.idle.diceTop - team700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(team700.withLongResult.diceWidth - team700.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(team700.withLongResult.diceTop - team700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(team700.withLongResult.boardTop).toBeLessThan(800);
      expect(Math.abs(team700.withError.diceWidth - team700.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(team700.withError.diceTop - team700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(team700.withLongResult.overflowX).toBe(false);
      expect(team700.withError.overflowX).toBe(false);

      const populatedHtml = buildHtml(
        `
        <div id="other-players-list" class="players-rail">
          ${chip("QT", "QA Tester", "5 cards", true)}
          ${chip("RI", "Riley", "1 card")}
          ${chip("SA", "Sam", "4 cards")}
        </div>`,
        { tallSidePanel: true }
      );

      const populated700 = await measureLayout(populatedHtml, { width: 700, height: 800 });
      expect(populated700.idle.chipRows).toBe(1);
      expect(Math.abs(populated700.idle.diceTop - populated700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(populated700.withLongResult.diceWidth - populated700.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(populated700.withLongResult.diceTop - populated700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(populated700.withError.diceWidth - populated700.idle.diceWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(populated700.withError.diceTop - populated700.idle.playersTop)).toBeLessThanOrEqual(2);
      expect(populated700.withLongResult.overflowX).toBe(false);
      expect(populated700.withError.overflowX).toBe(false);
    },
    30000
  );

  test.skipIf(!chrome)(
    "QA: players and dice share zone treatment and column widths with board and fixed two-deck piles",
    async () => {
      const css = fs.readFileSync(STYLE_PATH, "utf8");
      const deckTile = (name, count) =>
        `<article class="deck-tile"><div class="card-face deck-face"><span class="deck-name pile-label">${name}</span><span class="deck-count pile-label">${count}</span></div></article>`;
      const discardTile = (count) =>
        `<article class="deck-tile discard-tile"><div class="card-face deck-face discard-face"><div class="discard-overlay"><span class="discard-title pile-label">Discard</span><span class="discard-count pile-label">${count}</span></div></div></article>`;

      const buildAlignmentHtml = ({ deckCount, hidePlayers = false }) => {
        const shown = Math.min(deckCount, 2);
        const navHidden = deckCount > 2 ? "" : " hidden";
        const decksMarkup = Array.from({ length: shown }, (_, i) =>
          deckTile(`Deck ${i + 1}`, "20/40")
        ).join("");
        const discardsMarkup = Array.from({ length: shown }, () =>
          discardTile("3 cards")
        ).join("");
        return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel"><p>status</p></aside>
      <div id="table">
        <div id="table-main">
          <div class="table-top-row">
            <section id="other-players" class="row zone players-row"${hidePlayers ? " hidden" : ""}>
              <h2>Players</h2>
              <div id="other-players-list" class="players-rail">
                <div class="player-chip is-you">
                  <div class="player-initials">QT</div>
                  <div class="player-name">QA Tester</div>
                  <div class="player-count">5 cards</div>
                </div>
                <div class="player-chip">
                  <div class="player-initials">RI</div>
                  <div class="player-name">Riley</div>
                  <div class="player-count">1 card</div>
                </div>
              </div>
            </section>
            <section id="dice-toolbar" class="row zone dice-toolbar" aria-labelledby="dice-heading">
              <div class="dice-header">
                <h2 id="dice-heading">Dice</h2>
                <span id="dice-result" class="dice-result" aria-live="polite" hidden></span>
              </div>
              <div class="dice-controls" role="toolbar" aria-label="Roll dice">
                <div id="dice-buttons" class="dice-buttons">
                  <input id="dice-multiplier-input" class="dice-multiplier-input" type="text" value="1" />
                  <span class="dice-multiplier-sep" aria-hidden="true">x</span>
                  <button type="button" class="die-btn" data-die-sides="4">4</button>
                  <button type="button" class="die-btn" data-die-sides="6">6</button>
                  <button type="button" class="die-btn" data-die-sides="8">8</button>
                  <button type="button" class="die-btn" data-die-sides="10">10</button>
                  <button type="button" class="die-btn" data-die-sides="12">12</button>
                  <button type="button" class="die-btn" data-die-sides="20">20</button>
                </div>
                <form id="dice-custom-form" class="dice-custom-form">
                  <input id="dice-expression-input" class="dice-expression-input" type="text" placeholder="4d6, d20+5…" />
                  <button type="submit" id="dice-expression-submit" class="dice-roll-btn">Roll</button>
                </form>
              </div>
              <p id="dice-error" class="dice-error" role="alert" hidden></p>
            </section>
          </div>
          <section id="board-row" class="row board-row">
            <section class="zone" data-zone="board">
              <h2>Game Board</h2>
              <div class="cards board-spread" id="board-cards">
                ${namedTile("board-1", "Province")}
              </div>
            </section>
            <section class="zone play-drop-zone" data-zone="play" aria-hidden="true"></section>
            <div id="pile-stack" class="pile-stack">
              <button type="button" id="deck-nav-prev" class="deck-nav" aria-label="Previous decks"${navHidden}></button>
              <div class="pile-windows">
                <section class="zone decks-zone" data-zone="decks">
                  <h2>Decks</h2>
                  <div id="decks" class="decks">${decksMarkup}</div>
                </section>
                <section class="zone discards-zone" data-zone="discards">
                  <h2>Discard</h2>
                  <div id="discards" class="decks">${discardsMarkup}</div>
                </section>
              </div>
              <button type="button" id="deck-nav-next" class="deck-nav" aria-label="Next decks"${navHidden}></button>
            </div>
            <section class="zone" data-zone="play-area">
              <h2>Play Area</h2>
              <div class="cards board-spread" id="play-area-cards">
                ${namedTile("play-1", "Village")}
              </div>
            </section>
          </section>
        </div>
        <section class="zone hand-zone" data-zone="hand">
          <h2>Hand</h2>
          <div class="cards hand-fan" id="hand-cards">${namedTile("hand-1", "Ace")}</div>
        </section>
      </div>
    </div>
    <script type="module">
      function frame() { return new Promise((r) => requestAnimationFrame(() => r())); }
      const table = document.getElementById("table");
      let last = "", stable = 0;
      const started = performance.now();
      while (stable < 6 && performance.now() - started < 4000) {
        await frame();
        const now = window.innerWidth + "x" + window.innerHeight + ":" + table.getBoundingClientRect().height;
        stable = now === last ? stable + 1 : 0;
        last = now;
      }
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const chromeStyle = (el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, border: s.borderTopColor, radius: s.borderTopLeftRadius };
      };
      const tableMain = document.getElementById("table-main");
      const players = document.getElementById("other-players");
      const dice = document.getElementById("dice-toolbar");
      const rollButton = document.getElementById("dice-expression-submit");
      const board = document.querySelector('[data-zone="board"]');
      const playArea = document.querySelector('[data-zone="play-area"]');
      const pileStack = document.getElementById("pile-stack");
      const decks = document.querySelector('[data-zone="decks"]');
      const discards = document.querySelector('[data-zone="discards"]');
      const navPrev = document.getElementById("deck-nav-prev");
      const navNext = document.getElementById("deck-nav-next");
      await fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
          tableMain: {
            ...box(tableMain),
            clientWidth: tableMain.clientWidth,
            scrollWidth: tableMain.scrollWidth,
          },
          players: players.hidden ? null : box(players),
          dice: box(dice),
          rollButton: box(rollButton),
          board: box(board),
          playArea: box(playArea),
          pileStack: box(pileStack),
          decks: box(decks),
          discards: box(discards),
          navPrev: navPrev.hidden ? null : box(navPrev),
          navNext: navNext.hidden ? null : box(navNext),
          playersStyle: players.hidden ? null : chromeStyle(players),
          diceStyle: chromeStyle(dice),
          boardStyle: chromeStyle(board),
          decksStyle: chromeStyle(decks),
        }),
      });
    </script>
  </body>
</html>`;
      };

      const zero = await measureLayout(buildAlignmentHtml({ deckCount: 0 }), { width: 1280, height: 800 });
      const one = await measureLayout(buildAlignmentHtml({ deckCount: 1 }), { width: 1280, height: 800 });
      const two = await measureLayout(buildAlignmentHtml({ deckCount: 2 }), { width: 1280, height: 800 });
      const three = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), { width: 1280, height: 800 });
      const noPlayers = await measureLayout(
        buildAlignmentHtml({ deckCount: 1, hidePlayers: true }),
        { width: 1280, height: 800 }
      );

      // Players and Dice share the .zone panel treatment with Game Board and Decks.
      expect(one.playersStyle).toEqual(one.boardStyle);
      expect(one.diceStyle).toEqual(one.boardStyle);
      expect(one.decksStyle).toEqual(one.boardStyle);

      // Decks and Discard always stay at the two-deck width across 0, 1, 2, and 3+ decks.
      for (const sample of [zero, one, two, three]) {
        expect(Math.abs(sample.decks.width - sample.discards.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.decks.width - two.decks.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.discards.width - two.discards.width)).toBeLessThanOrEqual(1);

        // Players aligns with Game Board and Play Area below; Dice aligns with the pile column.
        expect(Math.abs(sample.players.left - sample.board.left)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.players.right - sample.board.right)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.players.width - sample.board.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.players.width - sample.playArea.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.left - sample.pileStack.left)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.right - sample.pileStack.right)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.width - sample.pileStack.width)).toBeLessThanOrEqual(1);
      }

      // Without nav arrows (0, 1, 2 decks), Dice directly matches Decks and Discard edges.
      for (const sample of [zero, one, two]) {
        expect(Math.abs(sample.dice.left - sample.decks.left)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.right - sample.decks.right)).toBeLessThanOrEqual(1);
      }

      // Even when Players is hidden, Dice stays in the right column above Decks/Discard.
      expect(noPlayers.players).toBeNull();
      expect(Math.abs(noPlayers.dice.left - noPlayers.pileStack.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(noPlayers.dice.right - noPlayers.pileStack.right)).toBeLessThanOrEqual(1);

      // Narrow phone widths (<= 600px) stack #table-main into a single full-width column
      // (with deck nav buttons in a top row above Decks/Discard) so Roll and > never clip
      // and #table-main never scrolls horizontally; 601px, 850px, and 921px keep the
      // two-column subgrid with zero horizontal overflow and aligned columns.
      const narrow400TwoDecks = await measureLayout(buildAlignmentHtml({ deckCount: 2 }), {
        width: 400,
        height: 800,
      });
      const narrow400ThreeDecks = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), {
        width: 400,
        height: 800,
      });
      const narrow580ThreeDecks = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), {
        width: 580,
        height: 800,
      });
      const twoColBoundary620 = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), {
        width: 620,
        height: 800,
      });
      const tightDesktop850 = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), {
        width: 850,
        height: 800,
      });
      const desktopBoundary921 = await measureLayout(buildAlignmentHtml({ deckCount: 3 }), {
        width: 921,
        height: 800,
      });

      for (const sample of [narrow400TwoDecks, narrow400ThreeDecks, narrow580ThreeDecks]) {
        expect(sample.tableMain.scrollWidth).toBeLessThanOrEqual(sample.tableMain.clientWidth + 1);
        expect(sample.rollButton.right).toBeLessThanOrEqual(sample.tableMain.right + 1);
        expect(sample.players.bottom).toBeLessThanOrEqual(sample.dice.top + 1);
        expect(sample.playArea.bottom).toBeLessThanOrEqual(sample.pileStack.top + 1);
        expect(Math.abs(sample.players.width - sample.board.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.players.width - sample.playArea.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.width - sample.pileStack.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.dice.width - sample.players.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.decks.width - sample.discards.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.decks.width - sample.pileStack.width)).toBeLessThanOrEqual(1);
        expect(sample.decks.width).toBeGreaterThanOrEqual(two.decks.width - 1);
      }
      for (const sample of [narrow400ThreeDecks, narrow580ThreeDecks]) {
        expect(sample.navPrev).not.toBeNull();
        expect(sample.navNext).not.toBeNull();
        expect(sample.navPrev.left).toBeGreaterThanOrEqual(sample.tableMain.left - 1);
        expect(sample.navNext.right).toBeLessThanOrEqual(sample.tableMain.right + 1);
        expect(sample.navPrev.right).toBeLessThanOrEqual(sample.navNext.left + 1);
        expect(sample.navPrev.bottom).toBeLessThanOrEqual(sample.decks.top + 1);
        expect(sample.navNext.bottom).toBeLessThanOrEqual(sample.decks.top + 1);
      }

      for (const sample of [twoColBoundary620, tightDesktop850, desktopBoundary921]) {
        expect(sample.tableMain.scrollWidth).toBeLessThanOrEqual(sample.tableMain.clientWidth + 1);
        expect(sample.rollButton.right).toBeLessThanOrEqual(sample.tableMain.right + 1);
        expect(sample.navNext.right).toBeLessThanOrEqual(sample.tableMain.right + 1);
        expect(sample.board.width).toBeGreaterThanOrEqual(REST_WIDTH_PX);
        expect(sample.players.width).toBeGreaterThanOrEqual(REST_WIDTH_PX);
        expect(sample.playArea.width).toBeGreaterThanOrEqual(REST_WIDTH_PX);
        expect(sample.players.right).toBeLessThanOrEqual(sample.dice.left + 1);
        expect(sample.playArea.right).toBeLessThanOrEqual(sample.pileStack.left + 1);
        expect(Math.abs(sample.dice.width - sample.pileStack.width)).toBeLessThanOrEqual(1);
        expect(sample.decks.right).toBeLessThanOrEqual(sample.pileStack.right + 1);
        expect(sample.discards.right).toBeLessThanOrEqual(sample.pileStack.right + 1);
        expect(Math.abs(sample.decks.width - two.decks.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(sample.discards.width - two.discards.width)).toBeLessThanOrEqual(1);
        expect(sample.navPrev).not.toBeNull();
        expect(sample.navNext).not.toBeNull();
        expect(sample.navPrev.right).toBeLessThanOrEqual(sample.decks.left + 1);
        expect(sample.decks.right).toBeLessThanOrEqual(sample.navNext.left + 1);
        expect(sample.discards.right).toBeLessThanOrEqual(sample.navNext.left + 1);
      }
      expect(Math.abs(twoColBoundary620.players.width - twoColBoundary620.playArea.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(tightDesktop850.players.width - tightDesktop850.playArea.width)).toBeLessThanOrEqual(1);
      expect(desktopBoundary921.board.right).toBeLessThanOrEqual(desktopBoundary921.pileStack.left + 1);
      expect(Math.abs(desktopBoundary921.players.width - desktopBoundary921.board.width)).toBeLessThanOrEqual(1);
    },
    60000
  );

  test.skipIf(!chrome)(
    "turn marker sits above the active player's avatar without misaligning a 4-player strip or team layout",
    async () => {
      const css = fs.readFileSync(STYLE_PATH, "utf8");
      const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <aside id="side-panel"><p>status</p></aside>
      <div id="table">
        <div id="table-main">
          <div class="table-top-row">
            <section id="other-players" class="row zone players-row">
              <h2>Players</h2>
              <div id="other-players-list" class="players-rail"></div>
            </section>
          </div>
          <section id="team-players" class="row zone players-row" style="margin-top: 1rem">
            <h2>Teams</h2>
            <div id="team-players-list" class="players-rail has-teams">
              <section class="player-team-group">
                <h3 class="player-team-label">Team A</h3>
                <div class="player-team-members">
                  <article class="player-chip is-you">
                    <div class="player-initials">WI</div>
                    <div class="player-name">Willuminati</div>
                    <div class="player-count">8 cards</div>
                    <div class="player-tricks">2 tricks</div>
                  </article>
                  <article class="player-chip is-active-turn">
                    <span class="player-turn-badge">▶ Turn</span>
                    <div class="player-initials">AT</div>
                    <div class="player-name">Ananab Tilps</div>
                    <div class="player-count">8 cards</div>
                    <div class="player-tricks">1 trick</div>
                  </article>
                </div>
              </section>
              <section class="player-team-group">
                <h3 class="player-team-label">Team B</h3>
                <div class="player-team-members">
                  <article class="player-chip">
                    <div class="player-initials">RO</div>
                    <div class="player-name">Robert</div>
                    <div class="player-count">8 cards</div>
                    <div class="player-tricks">0 tricks</div>
                  </article>
                  <article class="player-chip">
                    <div class="player-initials">ST</div>
                    <div class="player-name">stevenjson</div>
                    <div class="player-count">8 cards</div>
                    <div class="player-tricks">3 tricks</div>
                  </article>
                </div>
              </section>
            </div>
          </section>
        </div>
      </div>
    </div>
    <script type="module">
      function frame() { return new Promise((r) => requestAnimationFrame(() => r())); }
      const players = [
        { initials: "RO", name: "Robert", count: "8 cards", isYou: false },
        { initials: "AT", name: "Ananab Tilps", count: "8 cards", isYou: false },
        { initials: "WI", name: "Willuminati", count: "8 cards", isYou: true },
        { initials: "ST", name: "stevenjson", count: "8 cards", isYou: false },
      ];
      const list = document.getElementById("other-players-list");
      const heading = document.querySelector("#other-players > h2");
      function renderStrip(activeIndex) {
        list.replaceChildren();
        players.forEach((p, idx) => {
          const isActive = idx === activeIndex;
          const chip = document.createElement("article");
          chip.className = "player-chip" + (p.isYou ? " is-you" : "") + (isActive ? " is-active-turn" : "");
          if (isActive) {
            const badge = document.createElement("span");
            badge.className = "player-turn-badge";
            badge.textContent = "▶ Turn";
            chip.append(badge);
          }
          const avatar = document.createElement("div");
          avatar.className = "player-initials";
          avatar.textContent = p.initials;
          const name = document.createElement("div");
          name.className = "player-name";
          name.textContent = p.name;
          const count = document.createElement("div");
          count.className = "player-count";
          count.textContent = p.count;
          chip.append(avatar, name, count);
          list.append(chip);
        });
      }
      function measureStrip(root) {
        const chips = [...root.querySelectorAll(".player-chip")].map((chip) => {
          const rect = chip.getBoundingClientRect();
          const badge = chip.querySelector(".player-turn-badge");
          const avatar = chip.querySelector(".player-avatar, .player-initials");
          const name = chip.querySelector(".player-name");
          const count = chip.querySelector(".player-count");
          const tricks = chip.querySelector(".player-tricks");
          const r = (el) => el ? { top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right } : null;
          return {
            rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height },
            badge: r(badge),
            avatar: r(avatar),
            name: r(name),
            count: r(count),
            tricks: r(tricks),
          };
        });
        const rowRect = root.getBoundingClientRect();
        return {
          rowHeight: rowRect.height,
          headingBottom: heading.getBoundingClientRect().bottom,
          chips,
        };
      }
      await frame();
      await frame();
      renderStrip(1);
      await frame();
      await frame();
      const middleActive = measureStrip(list);
      renderStrip(2);
      await frame();
      await frame();
      const youActive = measureStrip(list);
      renderStrip(-1);
      await frame();
      await frame();
      const noneActive = measureStrip(list);
      const teamLabelBottom = document.querySelector("#team-players-list .player-team-label").getBoundingClientRect().bottom;
      const teamStrip = measureStrip(document.getElementById("team-players-list"));
      await fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          middleActive,
          youActive,
          noneActive,
          teamLabelBottom,
          teamStrip,
        }),
      });
    </script>
  </body>
</html>`;

      const res = await measureLayout(html, { width: 1280, height: 800 });

      // 4-player strip with turn on middle player (index 1: Ananab Tilps)
      expect(res.middleActive.chips).toHaveLength(4);
      const activeMiddle = res.middleActive.chips[1];
      expect(activeMiddle.badge).not.toBeNull();
      expect(res.middleActive.chips[0].badge).toBeNull();
      expect(res.middleActive.chips[2].badge).toBeNull();
      expect(res.middleActive.chips[3].badge).toBeNull();
      // Badge sits below heading and strictly above the avatar (with clearance for the 3.5px turn ring)
      expect(activeMiddle.badge.top).toBeGreaterThanOrEqual(res.middleActive.headingBottom - 1);
      expect(activeMiddle.badge.bottom).toBeLessThanOrEqual(activeMiddle.avatar.top - 4);
      // Badge stays clear of neighboring chips
      expect(activeMiddle.badge.left).toBeGreaterThanOrEqual(res.middleActive.chips[0].rect.right);
      expect(activeMiddle.badge.right).toBeLessThanOrEqual(res.middleActive.chips[2].rect.left);
      // All 4 players' avatars, names, and card counts line up horizontally
      for (const chip of res.middleActive.chips) {
        expect(Math.abs(chip.avatar.top - activeMiddle.avatar.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(chip.name.top - activeMiddle.name.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(chip.count.top - activeMiddle.count.top)).toBeLessThanOrEqual(1);
      }

      // Moving turn to "(you)" player and clearing turn causes zero row jump
      expect(res.youActive.chips[2].badge).not.toBeNull();
      expect(res.youActive.chips[2].badge.bottom).toBeLessThanOrEqual(res.youActive.chips[2].avatar.top - 4);
      expect(res.noneActive.chips.every((c) => c.badge === null)).toBe(true);
      expect(Math.abs(res.youActive.rowHeight - res.middleActive.rowHeight)).toBeLessThanOrEqual(1);
      expect(Math.abs(res.noneActive.rowHeight - res.middleActive.rowHeight)).toBeLessThanOrEqual(1);
      for (let i = 0; i < 4; i++) {
        expect(Math.abs(res.youActive.chips[i].avatar.top - res.middleActive.chips[i].avatar.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(res.noneActive.chips[i].avatar.top - res.middleActive.chips[i].avatar.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(res.noneActive.chips[i].count.top - res.middleActive.chips[i].count.top)).toBeLessThanOrEqual(1);
      }

      // Team layout with tricks: badge sits below team label and above avatar, and teammates stay aligned
      const teamActive = res.teamStrip.chips[1];
      expect(teamActive.badge).not.toBeNull();
      expect(teamActive.badge.top).toBeGreaterThanOrEqual(res.teamLabelBottom - 1);
      expect(teamActive.badge.bottom).toBeLessThanOrEqual(teamActive.avatar.top - 4);
      for (const chip of res.teamStrip.chips) {
        expect(Math.abs(chip.avatar.top - teamActive.avatar.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(chip.name.top - teamActive.name.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(chip.count.top - teamActive.count.top)).toBeLessThanOrEqual(1);
        expect(Math.abs(chip.tricks.top - teamActive.tricks.top)).toBeLessThanOrEqual(1);
      }
    },
    60000
  );

  test(
    "QA: 4-action deck tiles stay clear of .deck-name and .deck-count across compact, standard, and large card sizes",
    async () => {
      const chromeBin = workingChromeBin();
      if (!chromeBin) return;

      const css = fs.readFileSync(STYLE_PATH, "utf8");
      const html = `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <style>${css}</style>
  </head>
  <body>
    <div id="app" class="connected">
      <div id="table">
        <div id="table-main">
          <div class="cards" id="decks">
            <article class="deck-tile is-actions-open" title="Main">
              <div class="card-face deck-face">
                <span class="deck-name pile-label">Main</span>
                <span class="deck-count pile-label">24/24</span>
                <div class="deck-actions">
                  <button type="button" class="deck-action" data-deck-action="deal">Deal</button>
                  <button type="button" class="deck-action" data-deck-action="draw">Draw</button>
                  <button type="button" class="deck-action" data-deck-action="draft">Draft</button>
                  <button type="button" class="deck-action" data-deck-action="review">Review</button>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </div>
    <script>
      (async () => {
        const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
        const r = (el) => {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
        };
        const results = {};
        for (const size of ["compact", "standard", "large"]) {
          document.documentElement.dataset.cardSize = size;
          await frame();
          await frame();
          const face = document.querySelector(".deck-face");
          const name = document.querySelector(".deck-name");
          const actions = document.querySelector(".deck-actions");
          const count = document.querySelector(".deck-count");
          const buttons = [...document.querySelectorAll(".deck-action")].map(r);
          results[size] = {
            face: r(face),
            name: r(name),
            actions: r(actions),
            count: r(count),
            buttons,
          };
        }
        await fetch("/result", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(results),
        });
      })();
    </script>
  </body>
</html>`;

      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 480, height: 800 },
      ]) {
        const res = await measureLayout(html, viewport);
        for (const size of ["compact", "standard", "large"]) {
          const m = res[size];
          expect(m.buttons).toHaveLength(4);
          // Actions sit strictly below .deck-name and strictly above .deck-count
          expect(m.actions.top - m.name.bottom).toBeGreaterThanOrEqual(1);
          expect(m.count.top - m.actions.bottom).toBeGreaterThanOrEqual(1);
          // Every action button stays inside the card face
          for (const btn of m.buttons) {
            expect(btn.left).toBeGreaterThanOrEqual(m.face.left);
            expect(btn.right).toBeLessThanOrEqual(m.face.right);
            expect(btn.top).toBeGreaterThanOrEqual(m.face.top);
            expect(btn.bottom).toBeLessThanOrEqual(m.face.bottom);
          }
        }
      }
    },
    60000
  );
});
