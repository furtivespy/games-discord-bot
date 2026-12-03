const { describe, expect, test } = require("bun:test");
const {
  parseWordleMessage,
  parseWordleMessageDetailed,
} = require("../modules/wordle/parser");

// Verbatim real Scoredle paste from the group (Will, Dec 3, 2026)
const REAL_SCOREDLE_PASTE = `Scoredle 5/6

14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
⬜🟨⬜⬜⬜ ||\`CRUMB\`|| (21)
🟩🟩⬜⬜🟨 ||\`DONOR\`|| (9)
🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
🟩🟩🟩🟩🟩 ||\`DORKY\`||`;

const REAL_SCOREDLE_HARD_MODE = `Scoredle 5/6*

14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
⬜🟨⬜⬜⬜ ||\`CRUMB\`|| (21)
🟩🟩⬜⬜🟨 ||\`DONOR\`|| (9)
🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
🟩🟩🟩🟩🟩 ||\`DORKY\`||`;

const REAL_SCOREDLE_LOSS = `Scoredle X/6

14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
⬜🟨⬜⬜⬜ ||\`CRUMB\`|| (21)
🟩🟩⬜⬜🟨 ||\`DONOR\`|| (9)
🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
🟩🟩🟩⬜🟩 ||\`DOGGY\`|| (1)
🟩🟩🟩⬜🟩 ||\`DODGY\`|| (1)`;

describe("Wordle & Scoredle parser (FUR-324)", () => {
  test("parses the real group Scoredle paste (white squares, word-only backtick spoilers, blank line, comma starting count)", () => {
    const parsed = parseWordleMessage(REAL_SCOREDLE_PASTE);
    expect(parsed).toEqual({
      source: "scoredle",
      score: 5,
      hardMode: false,
      nytNumber: null,
      startWord: "DEVIL",
      remaining: [14855, 233, 21, 9, 2],
    });
  });

  test("parses hard-mode (*) variant of the real group Scoredle paste", () => {
    const parsed = parseWordleMessage(REAL_SCOREDLE_HARD_MODE);
    expect(parsed).toEqual({
      source: "scoredle",
      score: 5,
      hardMode: true,
      nytNumber: null,
      startWord: "DEVIL",
      remaining: [14855, 233, 21, 9, 2],
    });
  });

  test("parses X/6 variant of the real group Scoredle paste", () => {
    const parsed = parseWordleMessage(REAL_SCOREDLE_LOSS);
    expect(parsed).toEqual({
      source: "scoredle",
      score: "X",
      hardMode: false,
      nytNumber: null,
      startWord: "DEVIL",
      remaining: [14855, 233, 21, 9, 2, 1, 1],
    });
  });

  test("parses fully spoilered dark-mode Scoredle rows", () => {
    const paste = `Scoredle 4/6*
14,855
||⬛⬛🟨⬛⬛ CRANE (78)||
||⬛🟩⬛🟨⬛ SLATE (12)||
||🟩🟩🟩⬛⬛ STAIR (2)||
||🟩🟩🟩🟩🟩 STALE||`;

    expect(parseWordleMessage(paste)).toEqual({
      source: "scoredle",
      score: 4,
      hardMode: true,
      nytNumber: null,
      startWord: "CRANE",
      remaining: [14855, 78, 12, 2],
    });
  });

  test("parses plain Scoredle rows without spoilers or backticks", () => {
    const paste = `Scoredle 3/6
14,855
⬛🟨⬛⬛🟩 audio (42)
🟩🟩⬛🟨🟩 arose (3)
🟩🟩🟩🟩🟩 alone`;

    expect(parseWordleMessage(paste)).toEqual({
      source: "scoredle",
      score: 3,
      hardMode: false,
      nytNumber: null,
      startWord: "AUDIO",
      remaining: [14855, 42, 3],
    });
  });

  test("parses Scoredle without words (counts only) and without counts", () => {
    const withoutWords = `Scoredle 3/6
14,855
⬛⬛🟨⬛⬛ (78)
🟩🟩⬛🟨⬛ (4)
🟩🟩🟩🟩🟩`;

    expect(parseWordleMessage(withoutWords)).toEqual({
      source: "scoredle",
      score: 3,
      hardMode: false,
      nytNumber: null,
      startWord: null,
      remaining: [14855, 78, 4],
    });

    const withoutCounts = `Scoredle 2/6
⬛🟨🟨⬛⬛ CRANE
🟩🟩🟩🟩🟩 REACT`;

    expect(parseWordleMessage(withoutCounts)).toEqual({
      source: "scoredle",
      score: 2,
      hardMode: false,
      nytNumber: null,
      startWord: "CRANE",
      remaining: null,
    });
  });

  test("parses NYT Wordle normal, hard mode, X/6, and high-contrast squares", () => {
    const normal = `Wordle 1,234 4/6

⬜⬜🟨⬜⬜
⬜🟩⬜🟨⬜
🟩🟩🟩⬜⬜
🟩🟩🟩🟩🟩`;

    expect(parseWordleMessage(normal)).toEqual({
      source: "nyt",
      score: 4,
      hardMode: false,
      nytNumber: 1234,
      startWord: null,
      remaining: null,
    });

    const hard = `Wordle 1,235 3/6*

⬛🟧⬛🟦⬛
🟧🟧🟦⬛⬛
🟧🟧🟧🟧🟧`;

    expect(parseWordleMessage(hard)).toEqual({
      source: "nyt",
      score: 3,
      hardMode: true,
      nytNumber: 1235,
      startWord: null,
      remaining: null,
    });

    const loss = `Wordle 1236 X/6*

⬛⬛⬛⬛⬛
⬛🟨⬛⬛⬛
⬛🟩⬛⬛⬛
🟩🟩⬛⬛⬛
🟩🟩🟩⬛⬛
🟩🟩🟩🟩⬛`;

    expect(parseWordleMessage(loss)).toEqual({
      source: "nyt",
      score: "X",
      hardMode: true,
      nytNumber: 1236,
      startWord: null,
      remaining: null,
    });
  });

  test("parses Markdown bullet Scoredle rows and returns null remaining when only starting count is present", () => {
    const bulletPaste = `Scoredle 3/6
14,855
- 🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
- 🟩🟩⬜🟨🟩 ||\`DOWRY\`|| (2)
- 🟩🟩🟩🟩🟩 ||\`DORKY\`||`;

    expect(parseWordleMessage(bulletPaste)).toEqual({
      source: "scoredle",
      score: 3,
      hardMode: false,
      nytNumber: null,
      startWord: "DEVIL",
      remaining: [14855, 233, 2],
    });

    const startCountOnly = `Scoredle 3/6
14,855
* ⬛🟨⬛⬛🟩 CRANE
* 🟩🟩⬛🟨🟩 SLATE
* 🟩🟩🟩🟩🟩 STALE`;

    expect(parseWordleMessage(startCountOnly)).toEqual({
      source: "scoredle",
      score: 3,
      hardMode: false,
      nytNumber: null,
      startWord: "CRANE",
      remaining: null,
    });
  });

  test("ignores regular chat messages and flags malformed attempted pastes", () => {
    const chat = parseWordleMessageDetailed("Tomorrow's word is CRANE!");
    expect(chat.ok).toBe(false);
    expect(chat.attempted).toBe(false);

    const malformed = parseWordleMessageDetailed("Scoredle 4/6\nnot a grid");
    expect(malformed.ok).toBe(false);
    expect(malformed.attempted).toBe(true);

    const wrongRowCount = parseWordleMessageDetailed(
      "Wordle 1,234 4/6\n🟩🟩🟩🟩🟩"
    );
    expect(wrongRowCount.ok).toBe(false);
    expect(wrongRowCount.attempted).toBe(true);
  });

  test("extracts afterGuess1 and afterGuess2 for Scoredle pastes including 2/6 and 1/6", () => {
    const detailed5 = parseWordleMessageDetailed(REAL_SCOREDLE_PASTE);
    expect(detailed5.ok).toBe(true);
    expect(detailed5.afterGuess1).toBe(233);
    expect(detailed5.afterGuess2).toBe(21);

    const detailedLoss = parseWordleMessageDetailed(REAL_SCOREDLE_LOSS);
    expect(detailedLoss.ok).toBe(true);
    expect(detailedLoss.afterGuess1).toBe(233);
    expect(detailedLoss.afterGuess2).toBe(21);

    const solvedIn2 = parseWordleMessageDetailed(`Scoredle 2/6
14,855
🟩⬜⬜⬜⬜ ||\`DEVIL\`|| (233)
🟩🟩🟩🟩🟩 ||\`DORKY\`||`);
    expect(solvedIn2.ok).toBe(true);
    expect(solvedIn2.afterGuess1).toBe(233);
    expect(solvedIn2.afterGuess2).toBeNull();

    const solvedIn1 = parseWordleMessageDetailed(`Scoredle 1/6
14,855
🟩🟩🟩🟩🟩 ||\`DORKY\`||`);
    expect(solvedIn1.ok).toBe(true);
    expect(solvedIn1.afterGuess1).toBeNull();
    expect(solvedIn1.afterGuess2).toBeNull();
  });
});
