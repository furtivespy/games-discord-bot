const { describe, expect, test } = require("bun:test");
const fs = require("fs");
const path = require("path");
const {
  CARD_ENTERING_CLASS,
  CARD_ENTER_MS,
  assignCardKeys,
  captureZoneCardKeys,
  cardBaseKey,
  clearCardEntrance,
  newZoneCardKeys,
} = require("../embedded-client/src/cardEntrance.ts");

describe("cardBaseKey and assignCardKeys", () => {
  test("prefers stable card ids and ignores pending optimistic placeholders", () => {
    expect(cardBaseKey({ id: " c1 ", name: "Copper" })).toBe("id:c1");
    expect(cardBaseKey({ id: "__optimistic-draw-0", name: "Drawing…", pending: true })).toBe("");
    expect(cardBaseKey({ name: "Ace of Spades", suit: "Spades", value: "A" })).toBe(
      "meta:Ace of Spades|Spades|A|"
    );
    expect(cardBaseKey({})).toBe("");
    expect(cardBaseKey(null)).toBe("");
  });

  test("disambiguates duplicate fallback keys while keeping array alignment", () => {
    const keys = assignCardKeys([
      { name: "Copper" },
      { id: "__optimistic-draw-0", name: "Drawing…", pending: true },
      { name: "Copper" },
      { id: "c1", name: "Silver" },
    ]);
    expect(keys).toEqual([
      "meta:Copper|||",
      "",
      "meta:Copper|||#1",
      "id:c1",
    ]);
  });
});

describe("newZoneCardKeys", () => {
  test("initial paint (no previous baseline) does not animate any cards", () => {
    const result = newZoneCardKeys(null, {
      gameBoard: [{ id: "b1", name: "Festival" }],
      playArea: [{ id: "p1", name: "Village" }],
      hand: [{ id: "h1", name: "Copper" }],
    });
    expect([...result.board]).toEqual([]);
    expect([...result.playArea]).toEqual([]);
    expect([...result.hand]).toEqual([]);
  });

  test("marks only newly arrived cards across Board, Play Area, and Hand", () => {
    const prev = captureZoneCardKeys({
      gameBoard: [],
      playArea: [{ id: "p1", name: "Village" }],
      hand: [
        { id: "h1", name: "Copper" },
        { id: "h2", name: "Silver" },
      ],
    });
    const next = {
      gameBoard: [{ id: "b1", name: "Market" }],
      playArea: [
        { id: "p1", name: "Village" },
        { id: "p2", name: "Smithy" },
      ],
      hand: [
        { id: "h2", name: "Silver" },
        { id: "h1", name: "Copper" },
        { id: "h3", name: "Gold" },
      ],
    };

    const entering = newZoneCardKeys(prev, next);
    expect([...entering.board]).toEqual(["id:b1"]);
    expect([...entering.playArea]).toEqual(["id:p2"]);
    expect([...entering.hand]).toEqual(["id:h3"]);
  });

  test("suppresses re-animation for cards already painted optimistically while still animating drawn or concurrent cards", () => {
    const authoritativeBefore = captureZoneCardKeys({
      gameBoard: [{ id: "b1", name: "Market" }],
      playArea: [],
      hand: [
        { id: "h1", name: "Copper" },
        { id: "h2", name: "Silver" },
      ],
    });

    // Optimistic render: player played h1 to gameBoard, and drew a pending placeholder.
    const optimisticRendered = captureZoneCardKeys({
      gameBoard: [
        { id: "b1", name: "Market" },
        { id: "h1", name: "Copper" },
      ],
      playArea: [],
      hand: [
        { id: "h2", name: "Silver" },
        { id: "__optimistic-draw-0", name: "Drawing…", pending: true },
      ],
    });

    // Authoritative response arrives with h1 on board, another player's b2 on board,
    // and the real drawn card h3 replacing the pending placeholder.
    const authoritativeNext = {
      gameBoard: [
        { id: "b1", name: "Market" },
        { id: "h1", name: "Copper" },
        { id: "b2", name: "Duchy" },
      ],
      playArea: [],
      hand: [
        { id: "h2", name: "Silver" },
        { id: "h3", name: "Gold" },
      ],
    };

    const entering = newZoneCardKeys(
      authoritativeBefore,
      authoritativeNext,
      optimisticRendered
    );
    expect([...entering.board]).toEqual(["id:b2"]);
    expect([...entering.playArea]).toEqual([]);
    expect([...entering.hand]).toEqual(["id:h3"]);
  });

  test("rollback to the previous authoritative snapshot does not animate any cards", () => {
    const baseSnapshot = {
      gameBoard: [{ id: "b1", name: "Market" }],
      playArea: [{ id: "p1", name: "Village" }],
      hand: [{ id: "h1", name: "Copper" }],
    };
    const prev = captureZoneCardKeys(baseSnapshot);
    const optimisticRendered = captureZoneCardKeys({
      gameBoard: [
        { id: "b1", name: "Market" },
        { id: "h1", name: "Copper" },
      ],
      playArea: [{ id: "p1", name: "Village" }],
      hand: [],
    });

    const entering = newZoneCardKeys(prev, baseSnapshot, optimisticRendered);
    expect([...entering.board]).toEqual([]);
    expect([...entering.playArea]).toEqual([]);
    expect([...entering.hand]).toEqual([]);
  });
});

describe("clearCardEntrance and entrance CSS", () => {
  test("removes card-entering class from all matching tiles", () => {
    const a = { classList: { removed: [], remove(name) { this.removed.push(name); } } };
    const b = { classList: { removed: [], remove(name) { this.removed.push(name); } } };
    const root = { querySelectorAll: () => [a, b] };
    clearCardEntrance(root);
    expect(a.classList.removed).toEqual([CARD_ENTERING_CLASS]);
    expect(b.classList.removed).toEqual([CARD_ENTERING_CLASS]);
  });

  test("CSS defines card-enter animation on .card-face without interfering with hover/drag/snap and disables under reduced motion", () => {
    const css = fs.readFileSync(
      path.join(__dirname, "..", "embedded-client", "src", "style.css"),
      "utf8"
    );
    expect(css).toContain(
      ".card-tile.card-entering:not(:hover):not(:focus-visible):not(.dragging):not(.snapping) .card-face"
    );
    expect(css).toContain("@keyframes card-enter");
    const reduced = css.match(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.card-tile\.card-entering:not\(:hover\):not\(:focus-visible\):not\(\.dragging\):not\(\.snapping\) \.card-face \{([^}]+)\}/
    );
    expect(reduced?.[1]).toContain("animation: none");
    expect(CARD_ENTER_MS).toBeGreaterThanOrEqual(260);
  });
});
