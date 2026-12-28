const CARD_REVEAL_STYLE_KEY = "cardRevealStyle";

const CARD_REVEAL_STYLES = Object.freeze({
  GALLERY: "gallery",
  IMAGE: "image",
});

const DEFAULT_CARD_REVEAL_STYLE = CARD_REVEAL_STYLES.IMAGE;

function normalizeCardRevealStyle(raw) {
  if (raw == null) return null;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === CARD_REVEAL_STYLES.GALLERY) {
    return CARD_REVEAL_STYLES.GALLERY;
  }
  if (normalized === CARD_REVEAL_STYLES.IMAGE) {
    return CARD_REVEAL_STYLES.IMAGE;
  }
  return null;
}

class UserPreferences {
  static CARD_REVEAL_STYLE_KEY = CARD_REVEAL_STYLE_KEY;
  static CARD_REVEAL_STYLES = CARD_REVEAL_STYLES;
  static DEFAULT_CARD_REVEAL_STYLE = DEFAULT_CARD_REVEAL_STYLE;

  static getUserPrefs(client, userId) {
    const prefsStore = client?.userPreferences;
    if (!prefsStore || typeof prefsStore.get !== "function" || !userId) {
      return {};
    }
    const existing = prefsStore.get(String(userId));
    return existing && typeof existing === "object" ? existing : {};
  }

  static getCardRevealStyle(client, userId) {
    const prefs = this.getUserPrefs(client, userId);
    return (
      normalizeCardRevealStyle(prefs[CARD_REVEAL_STYLE_KEY]) ||
      DEFAULT_CARD_REVEAL_STYLE
    );
  }

  static isMediaGalleryCardRevealEnabled(client, userId) {
    return this.getCardRevealStyle(client, userId) === CARD_REVEAL_STYLES.GALLERY;
  }

  static setCardRevealStyle(client, userId, style) {
    const normalized = normalizeCardRevealStyle(style);
    if (!normalized) {
      throw new Error(
        `Invalid card reveal style: "${style}". Expected "${CARD_REVEAL_STYLES.GALLERY}" or "${CARD_REVEAL_STYLES.IMAGE}".`
      );
    }
    const prefsStore = client?.userPreferences;
    if (!prefsStore || typeof prefsStore.set !== "function") {
      throw new Error("User preferences storage is not available.");
    }
    const key = String(userId);
    const existing = this.getUserPrefs(client, key);
    const updated = {
      ...existing,
      [CARD_REVEAL_STYLE_KEY]: normalized,
    };
    prefsStore.set(key, updated);
    return normalized;
  }

  static cardRevealStyleLabel(style) {
    return normalizeCardRevealStyle(style) === CARD_REVEAL_STYLES.GALLERY
      ? "Native Media Gallery (Components V2)"
      : "Classic Stitched Image (PNG)";
  }

  static cardRevealStyleStatusLine(style) {
    const normalized =
      normalizeCardRevealStyle(style) || DEFAULT_CARD_REVEAL_STYLE;
    if (normalized === CARD_REVEAL_STYLES.GALLERY) {
      return "Card reveals: **Native Media Gallery** (Components V2 for up to 10 URL-backed cards; automatically falls back to classic stitched PNG for >10 cards or text-only cards)";
    }
    return "Card reveals: **Classic Stitched Image** (stitched PNG)";
  }
}

module.exports = UserPreferences;
