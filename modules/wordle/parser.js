const SQUARE_RE = "(?:🟩|🟨|⬛|⬜|🟧|🟦)\uFE0F?";
const GRID_PREFIX_RE = new RegExp(`^(${SQUARE_RE}){5}`);
const GRID_ONLY_RE = new RegExp(`^(${SQUARE_RE}){5}$`);

const SCOREDLE_HEADER_RE = /^Scoredle\s+([1-6Xx])\/6(\*)?$/i;
const NYT_HEADER_RE = /^Wordle\s+([\d,]+)\s+([1-6Xx])\/6(\*)?$/i;
const STARTING_COUNT_RE = /^(\d{1,3}(?:,\d{3})*|\d+)$/;

function parseScoreToken(token) {
  const upper = String(token).toUpperCase();
  if (upper === "X") return "X";
  return Number.parseInt(upper, 10);
}

function parseIntWithCommas(raw) {
  return Number.parseInt(String(raw).replace(/,/g, ""), 10);
}

function stripOuterSpoilers(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith("||") && trimmed.endsWith("||") && trimmed.length >= 4) {
    return trimmed.slice(2, -2).trim();
  }
  return trimmed;
}

function stripLeadingListMarker(line) {
  return line.replace(/^(?:[-*+]\s+|\d+\.\s+)/, "").trim();
}

function parseScoredleRow(rawLine) {
  const stripped = stripOuterSpoilers(stripLeadingListMarker(rawLine));
  const gridMatch = stripped.match(GRID_PREFIX_RE);
  if (!gridMatch) return null;

  let rest = stripped.slice(gridMatch[0].length).trim();

  // Extract optional trailing remaining count like `(233)` or `(1,234)`
  // (also tolerate spoiler bars around or after it).
  let count = null;
  const countMatch = rest.match(/\((\d{1,3}(?:,\d{3})*|\d+)\)\s*(?:\|\|)?\s*$/);
  if (countMatch) {
    count = parseIntWithCommas(countMatch[1]);
    rest = rest.slice(0, countMatch.index).trim();
  }

  // Strip spoiler bars, backticks, bold/italic markdown around the word.
  const cleanedWord = rest
    .replace(/\|\|/g, "")
    .replace(/[`*_~]/g, "")
    .trim();

  let word = null;
  if (/^[A-Za-z]{5}$/.test(cleanedWord)) {
    word = cleanedWord.toUpperCase();
  }

  return { word, count };
}

function parseScoredle(lines, headerIndex, match) {
  const score = parseScoreToken(match[1]);
  const hardMode = Boolean(match[2]);
  const expectedRows = score === "X" ? 6 : score;

  let i = headerIndex + 1;
  while (i < lines.length && lines[i].trim() === "") {
    i += 1;
  }

  let startingCount = null;
  if (i < lines.length && STARTING_COUNT_RE.test(lines[i].trim())) {
    startingCount = parseIntWithCommas(lines[i].trim());
    i += 1;
    while (i < lines.length && lines[i].trim() === "") {
      i += 1;
    }
  }

  const rows = [];
  while (i < lines.length && rows.length < 6) {
    const line = lines[i].trim();
    if (line === "") {
      if (rows.length > 0) break;
      i += 1;
      continue;
    }
    const parsedRow = parseScoredleRow(line);
    if (!parsedRow) break;
    rows.push(parsedRow);
    i += 1;
  }

  if (rows.length === 0) {
    return {
      ok: false,
      attempted: true,
      reason: "Scoredle header found without guess rows",
    };
  }

  if (rows.length !== expectedRows) {
    return {
      ok: false,
      attempted: true,
      reason: `Scoredle row count (${rows.length}) does not match score (${score}/6)`,
    };
  }

  const startWord = rows[0].word ?? null;
  const rowCounts = rows
    .map((row) => row.count)
    .filter((value) => value !== null);

  let remaining = null;
  if (rowCounts.length > 0) {
    remaining = [];
    if (startingCount !== null) remaining.push(startingCount);
    remaining.push(...rowCounts);
  }

  const afterGuess1 =
    score === 1 ? null : typeof rows[0].count === "number" ? rows[0].count : null;
  const afterGuess2 =
    score === 1 || score === 2
      ? null
      : typeof rows[1]?.count === "number"
        ? rows[1].count
        : null;

  return {
    ok: true,
    afterGuess1,
    afterGuess2,
    result: {
      source: "scoredle",
      score,
      hardMode,
      nytNumber: null,
      startWord,
      remaining,
    },
  };
}

function parseNyt(lines, headerIndex, match) {
  const nytNumber = parseIntWithCommas(match[1]);
  const score = parseScoreToken(match[2]);
  const hardMode = Boolean(match[3]);
  const expectedRows = score === "X" ? 6 : score;

  let i = headerIndex + 1;
  while (i < lines.length && lines[i].trim() === "") {
    i += 1;
  }

  let gridRows = 0;
  while (i < lines.length && gridRows < 6) {
    const line = stripOuterSpoilers(lines[i]);
    if (line === "") {
      if (gridRows > 0) break;
      i += 1;
      continue;
    }
    if (!GRID_ONLY_RE.test(line)) break;
    gridRows += 1;
    i += 1;
  }

  if (gridRows === 0) {
    return {
      ok: false,
      attempted: true,
      reason: "NYT Wordle header found without emoji grid",
    };
  }

  if (gridRows !== expectedRows) {
    return {
      ok: false,
      attempted: true,
      reason: `NYT Wordle grid rows (${gridRows}) do not match score (${score}/6)`,
    };
  }

  return {
    ok: true,
    result: {
      source: "nyt",
      score,
      hardMode,
      nytNumber,
      startWord: null,
      remaining: null,
    },
  };
}

function parseWordleMessageDetailed(content) {
  if (typeof content !== "string" || !content.trim()) {
    return { ok: false, attempted: false, reason: "empty" };
  }

  const lines = content.replace(/\r\n/g, "\n").split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const scoredleMatch = trimmed.match(SCOREDLE_HEADER_RE);
    if (scoredleMatch) {
      return parseScoredle(lines, i, scoredleMatch);
    }
    const nytMatch = trimmed.match(NYT_HEADER_RE);
    if (nytMatch) {
      return parseNyt(lines, i, nytMatch);
    }
  }

  return { ok: false, attempted: false, reason: "not_a_result" };
}

function parseWordleMessage(content) {
  const parsed = parseWordleMessageDetailed(content);
  return parsed.ok ? parsed.result : null;
}

module.exports = {
  parseWordleMessage,
  parseWordleMessageDetailed,
};
