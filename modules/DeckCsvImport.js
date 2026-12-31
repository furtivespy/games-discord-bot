const DeckRecipeHelper = require("./DeckRecipeHelper");

const MAX_FILE_BYTES = 512 * 1024;
const MAX_CARDS = 500;
const FETCH_TIMEOUT_MS = 10_000;

const FIELD_MAX = {
  name: 100,
  description: 1000,
  type: 100,
  suit: 100,
  value: 100,
  url: 2048,
};

const ALLOWED_CDN_HOSTS = new Set([
  "cdn.discordapp.com",
  "media.discordapp.net",
]);

const ALLOWED_CSV_MIME_TYPES = new Set([
  "text/csv",
  "text/plain",
  "application/csv",
  "application/vnd.ms-excel",
]);

const ALLOWED_TXT_MIME_TYPES = new Set(["text/plain", "text/csv"]);

const HEADER_ALIASES = {
  name: "name",
  description: "description",
  desc: "description",
  type: "type",
  suit: "suit",
  value: "value",
  url: "url",
  image: "url",
  image_url: "url",
  imageurl: "url",
  format: "format",
  count: "count",
  qty: "count",
  quantity: "count",
  copies: "count",
};

const VALID_FORMATS = new Set(["A", "B", "C"]);

function stripBom(text) {
  if (typeof text !== "string") return "";
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * RFC 4180 CSV parser that preserves 1-based physical line numbers for each row.
 * Supports quoted fields, embedded commas/newlines, escaped double-quotes (""),
 * CRLF/LF/CR line endings, and UTF-8 BOM stripping.
 */
function parseCsvRows(rawText) {
  const text = stripBom(rawText);
  const rows = [];
  const errors = [];

  let row = [];
  let field = "";
  let inQuotes = false;
  let fieldStart = true;
  let line = 1;
  let rowStartLine = 1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\r") {
          if (text[i + 1] === "\n") {
            field += "\n";
            i++;
          } else {
            field += "\n";
          }
          line++;
        } else if (ch === "\n") {
          field += "\n";
          line++;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if (fieldStart && ch === '"') {
      inQuotes = true;
      fieldStart = false;
      continue;
    }

    if (ch === ",") {
      row.push(field);
      field = "";
      fieldStart = true;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") {
        i++;
      }
      row.push(field);
      if (row.some((cell) => cell.trim().length > 0)) {
        rows.push({ rowNumber: rowStartLine, cells: row });
      }
      row = [];
      field = "";
      fieldStart = true;
      line++;
      rowStartLine = line;
      continue;
    }

    if (fieldStart && (ch === " " || ch === "\t")) {
      // Preserve leading whitespace unless followed by an opening quote on an otherwise empty field
      let j = i;
      while (j < text.length && (text[j] === " " || text[j] === "\t")) {
        j++;
      }
      if (text[j] === '"') {
        i = j;
        inQuotes = true;
        fieldStart = false;
        continue;
      }
    }

    field += ch;
    fieldStart = false;
  }

  if (inQuotes) {
    errors.push(`Row ${rowStartLine}: unclosed quoted field.`);
    return { rows, errors };
  }

  if (row.length > 0 || field.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim().length > 0)) {
      rows.push({ rowNumber: rowStartLine, cells: row });
    }
  }

  return { rows, errors };
}

function detectHeaderRow(rows) {
  if (!rows.length) return null;

  const first = rows[0];
  const normalized = first.cells.map((cell) => cell.trim().toLowerCase());
  const mapped = normalized.map((key) => HEADER_ALIASES[key] || null);
  const recognizedCount = mapped.filter(Boolean).length;
  const hasName = mapped.includes("name");

  if (!hasName) {
    return null;
  }

  const nonEmptyCount = normalized.filter((k) => k.length > 0).length;
  if (recognizedCount >= 2 || (nonEmptyCount === 1 && rows.length >= 2)) {
    const columnIndex = {};
    const warnings = [];
    for (let i = 0; i < mapped.length; i++) {
      const canonical = mapped[i];
      const raw = first.cells[i].trim();
      if (!canonical) {
        if (raw.length > 0) {
          warnings.push(`Row ${first.rowNumber}: unrecognized column "${raw}" ignored.`);
        }
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(columnIndex, canonical)) {
        warnings.push(
          `Row ${first.rowNumber}: duplicate column "${raw}" ignored (using first "${canonical}" column).`
        );
        continue;
      }
      columnIndex[canonical] = i;
    }
    return { columnIndex, warnings };
  }

  return null;
}

function parsePositiveInt(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { ok: true, value: 1 };
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return { ok: false };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

function parseDeckCsv(rawText, options = {}) {
  const maxCards = Number.isInteger(options.maxCards) && options.maxCards > 0
    ? options.maxCards
    : MAX_CARDS;

  const { rows, errors: parseErrors } = parseCsvRows(rawText);
  const warnings = [];
  const errors = [...parseErrors];
  const cards = [];

  if (errors.length > 0) {
    return { ok: false, mode: "simple", cards: [], warnings, errors };
  }

  if (rows.length === 0) {
    return {
      ok: false,
      mode: "simple",
      cards: [],
      warnings,
      errors: ["CSV file contains no cards."],
    };
  }

  const header = detectHeaderRow(rows);

  if (header) {
    warnings.push(...header.warnings);
    const cols = header.columnIndex;
    const dataRows = rows.slice(1);
    let exceededCap = false;

    for (const { rowNumber, cells } of dataRows) {
      const get = (field) => {
        const idx = cols[field];
        return idx === undefined ? "" : String(cells[idx] ?? "").trim();
      };

      const name = get("name");
      if (!name) {
        errors.push(`Row ${rowNumber}: missing card name.`);
        continue;
      }

      const description = get("description");
      const type = get("type");
      const suit = get("suit");
      const value = get("value");
      const rawUrl = get("url");
      const rawFormat = get("format");
      const rawCount = get("count");

      let rowHasError = false;

      if (name.length > FIELD_MAX.name) {
        errors.push(`Row ${rowNumber}: card name exceeds maximum length of ${FIELD_MAX.name} characters.`);
        rowHasError = true;
      }
      if (description.length > FIELD_MAX.description) {
        errors.push(`Row ${rowNumber}: description exceeds maximum length of ${FIELD_MAX.description} characters.`);
        rowHasError = true;
      }
      if (type.length > FIELD_MAX.type) {
        errors.push(`Row ${rowNumber}: type exceeds maximum length of ${FIELD_MAX.type} characters.`);
        rowHasError = true;
      }
      if (suit.length > FIELD_MAX.suit) {
        errors.push(`Row ${rowNumber}: suit exceeds maximum length of ${FIELD_MAX.suit} characters.`);
        rowHasError = true;
      }
      if (value.length > FIELD_MAX.value) {
        errors.push(`Row ${rowNumber}: value exceeds maximum length of ${FIELD_MAX.value} characters.`);
        rowHasError = true;
      }

      let url = null;
      if (rawUrl) {
        if (!DeckRecipeHelper.isEmbedImageUrl(rawUrl)) {
          errors.push(`Row ${rowNumber}: invalid image URL.`);
          rowHasError = true;
        } else {
          url = rawUrl;
        }
      }

      let format = "A";
      if (rawFormat) {
        const upper = rawFormat.toUpperCase();
        if (!VALID_FORMATS.has(upper)) {
          errors.push(
            `Row ${rowNumber}: invalid format "${rawFormat}" (expected A, B, or C).`
          );
          rowHasError = true;
        } else {
          format = upper;
        }
      }

      const countResult = parsePositiveInt(rawCount);
      if (!countResult.ok) {
        errors.push(
          `Row ${rowNumber}: invalid count "${rawCount}" (expected a positive integer).`
        );
        rowHasError = true;
      }

      if (rowHasError) {
        continue;
      }

      if (cards.length + countResult.value > maxCards) {
        if (!exceededCap) {
          errors.push(`Import exceeds maximum of ${maxCards} cards.`);
          exceededCap = true;
        }
        continue;
      }

      for (let i = 0; i < countResult.value; i++) {
        cards.push({
          name,
          description,
          type,
          suit,
          value,
          url,
          format,
        });
      }
    }

    if (cards.length === 0 && errors.length === 0) {
      errors.push("CSV file contains no cards.");
    }

    return {
      ok: errors.length === 0 && cards.length > 0,
      mode: "header",
      cards: errors.length === 0 ? cards : [],
      warnings,
      errors,
    };
  }

  // Simple fallback mode:
  // - Single row with multiple columns (and col 4 not a URL): comma-separated card names.
  // - Otherwise: positional (name, description, type, url) per row.
  const isSingleRowNameList =
    rows.length === 1 &&
    rows[0].cells.length > 1 &&
    !DeckRecipeHelper.isEmbedImageUrl(rows[0].cells[3]);

  if (isSingleRowNameList) {
    const { rowNumber, cells } = rows[0];
    for (const rawCell of cells) {
      const name = rawCell.trim();
      if (!name) continue;
      if (name.length > FIELD_MAX.name) {
        errors.push(`Row ${rowNumber}: card name exceeds maximum length of ${FIELD_MAX.name} characters.`);
        continue;
      }
      if (cards.length + 1 > maxCards) {
        errors.push(`Import exceeds maximum of ${maxCards} cards.`);
        break;
      }
      cards.push({
        name,
        description: "",
        type: "",
        suit: "",
        value: "",
        url: null,
        format: "A",
      });
    }
  } else {
    let exceededCap = false;
    for (const { rowNumber, cells } of rows) {
      const name = String(cells[0] ?? "").trim();
      if (!name) {
        errors.push(`Row ${rowNumber}: missing card name.`);
        continue;
      }
      const description = String(cells[1] ?? "").trim();
      const type = String(cells[2] ?? "").trim();
      const rawUrl = String(cells[3] ?? "").trim();

      let rowHasError = false;
      if (name.length > FIELD_MAX.name) {
        errors.push(`Row ${rowNumber}: card name exceeds maximum length of ${FIELD_MAX.name} characters.`);
        rowHasError = true;
      }
      if (description.length > FIELD_MAX.description) {
        errors.push(`Row ${rowNumber}: description exceeds maximum length of ${FIELD_MAX.description} characters.`);
        rowHasError = true;
      }
      if (type.length > FIELD_MAX.type) {
        errors.push(`Row ${rowNumber}: type exceeds maximum length of ${FIELD_MAX.type} characters.`);
        rowHasError = true;
      }

      let url = null;
      if (rawUrl) {
        if (!DeckRecipeHelper.isEmbedImageUrl(rawUrl)) {
          errors.push(`Row ${rowNumber}: invalid image URL.`);
          rowHasError = true;
        } else {
          url = rawUrl;
        }
      }

      if (rowHasError) {
        continue;
      }

      if (cards.length + 1 > maxCards) {
        if (!exceededCap) {
          errors.push(`Import exceeds maximum of ${maxCards} cards.`);
          exceededCap = true;
        }
        continue;
      }

      cards.push({
        name,
        description,
        type,
        suit: "",
        value: "",
        url,
        format: "A",
      });
    }
  }

  if (cards.length === 0 && errors.length === 0) {
    errors.push("CSV file contains no cards.");
  }

  return {
    ok: errors.length === 0 && cards.length > 0,
    mode: "simple",
    cards: errors.length === 0 ? cards : [],
    warnings,
    errors,
  };
}

function normalizeContentType(contentType) {
  if (!contentType || typeof contentType !== "string") return "";
  return contentType.split(";")[0].trim().toLowerCase();
}

function fileExtension(fileName) {
  if (!fileName || typeof fileName !== "string") return "";
  const trimmed = fileName.trim().toLowerCase();
  const dot = trimmed.lastIndexOf(".");
  return dot >= 0 ? trimmed.slice(dot) : "";
}

function validateCsvAttachment(attachment, options = {}) {
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : MAX_FILE_BYTES;

  if (!attachment || typeof attachment !== "object") {
    return { ok: false, error: "No CSV file was uploaded." };
  }

  const ext = fileExtension(attachment.name);
  if (ext !== ".csv" && ext !== ".txt") {
    return {
      ok: false,
      error: `Unsupported file type "${attachment.name || "unknown"}". Upload a .csv (or .txt) file.`,
    };
  }

  const mime = normalizeContentType(attachment.contentType);
  if (mime) {
    const allowed = ext === ".csv" ? ALLOWED_CSV_MIME_TYPES : ALLOWED_TXT_MIME_TYPES;
    if (!allowed.has(mime)) {
      return {
        ok: false,
        error: `Unsupported content type "${mime}". Upload a plain-text .csv file.`,
      };
    }
  }

  if (typeof attachment.size === "number") {
    if (attachment.size <= 0) {
      return { ok: false, error: "Uploaded CSV file is empty." };
    }
    if (attachment.size > maxBytes) {
      const kb = Math.ceil(maxBytes / 1024);
      return {
        ok: false,
        error: `Uploaded file is too large (${attachment.size} bytes). Maximum size is ${kb} KB.`,
      };
    }
  }

  if (!attachment.url || typeof attachment.url !== "string") {
    return { ok: false, error: "Uploaded file is missing a download URL." };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(attachment.url);
  } catch {
    return { ok: false, error: "Uploaded file has an invalid download URL." };
  }

  if (parsedUrl.protocol !== "https:") {
    return { ok: false, error: "Uploaded file URL must use https." };
  }

  if (!ALLOWED_CDN_HOSTS.has(parsedUrl.hostname.toLowerCase()) || parsedUrl.port) {
    return {
      ok: false,
      error: "Uploaded file must be hosted on Discord CDN.",
    };
  }

  return { ok: true };
}

async function readResponseBytesWithLimit(response, maxBytes) {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      const kb = Math.ceil(maxBytes / 1024);
      return {
        ok: false,
        error: `Uploaded file is too large (${declared} bytes). Maximum size is ${kb} KB.`,
      };
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          const kb = Math.ceil(maxBytes / 1024);
          return {
            ok: false,
            error: `Uploaded file exceeds maximum size of ${kb} KB.`,
          };
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, bytes: combined };
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    const kb = Math.ceil(maxBytes / 1024);
    return {
      ok: false,
      error: `Uploaded file exceeds maximum size of ${kb} KB.`,
    };
  }
  return { ok: true, bytes: new Uint8Array(buffer) };
}

async function downloadCsvAttachment(attachment, options = {}) {
  const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
    ? options.maxBytes
    : MAX_FILE_BYTES;
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : FETCH_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const validation = validateCsvAttachment(attachment, { maxBytes });
  if (!validation.ok) {
    return validation;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(attachment.url, {
      signal: controller.signal,
      redirect: "error",
    });

    if (!response || !response.ok) {
      return {
        ok: false,
        error: `Failed to download CSV file (HTTP ${response?.status ?? "unknown"}).`,
      };
    }

    const readResult = await readResponseBytesWithLimit(response, maxBytes);
    if (!readResult.ok) {
      return readResult;
    }

    if (readResult.bytes.byteLength === 0) {
      return { ok: false, error: "Uploaded CSV file is empty." };
    }

    if (readResult.bytes.includes(0)) {
      return {
        ok: false,
        error: "Uploaded file appears to be binary rather than plain-text CSV.",
      };
    }

    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(readResult.bytes);
    } catch {
      return {
        ok: false,
        error: "Uploaded file is not valid UTF-8 text.",
      };
    }
    return { ok: true, text };
  } catch (error) {
    if (error?.name === "AbortError") {
      return {
        ok: false,
        error: "Timed out downloading the CSV file from Discord. Please try again.",
      };
    }
    return {
      ok: false,
      error: "Failed to download the CSV file from Discord. Please try again.",
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  MAX_FILE_BYTES,
  MAX_CARDS,
  FETCH_TIMEOUT_MS,
  FIELD_MAX,
  ALLOWED_CDN_HOSTS,
  parseCsvRows,
  parseDeckCsv,
  validateCsvAttachment,
  downloadCsvAttachment,
};
