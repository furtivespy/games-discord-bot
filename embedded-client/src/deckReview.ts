import type { InspectSequenceItem } from "./cardInspect";
import { suitColorClass, suitGlyph } from "./tableLayout";

export type DeckReviewCard = {
  id?: string;
  name?: string;
  type?: string;
  suit?: string;
  value?: string;
  description?: string;
  imageUrl?: string;
};

export type DeckReviewPayload = {
  deckName: string;
  totalCount: number;
  cards: DeckReviewCard[];
};

export type DeckReviewFetchResult =
  | { ok: true; payload: DeckReviewPayload }
  | { ok: false; error?: string; message?: string };

export type DeckReviewController = {
  open: (deckName: string) => void;
  close: () => void;
  isOpen: () => boolean;
};

const DIALOG_ID = "deck-review-dialog";
const TITLE_ID = "deck-review-title";
const COUNT_ID = "deck-review-count";
const CLOSE_ID = "deck-review-close";
const SEARCH_ROW_ID = "deck-review-search-row";
const SEARCH_INPUT_ID = "deck-review-search";
const SEARCH_CLEAR_ID = "deck-review-search-clear";
const BODY_ID = "deck-review-body";
const STATUS_ID = "deck-review-status";
const GRID_ID = "deck-review-grid";

const DECK_REVIEW_ERRORS: Record<string, string> = {
  missing_deck: "Pick a deck first.",
  unknown_deck: "That deck was not found in this game.",
  no_game: "No game for that channel.",
  not_a_player: "You're not a player in this game.",
  unauthorized: "Session expired. Reopen visual mode to reconnect.",
};

export function isDeckReviewAction(
  dataset: { deckAction?: string; deckName?: string } | null | undefined
): { deckName: string } | null {
  const action = String(dataset?.deckAction || "").trim();
  const deckName = String(dataset?.deckName || "").trim();
  if (action !== "review" || !deckName) return null;
  return { deckName };
}

export function deckReviewErrorMessage(
  error: unknown,
  fallback?: string | null
): string {
  const custom = typeof fallback === "string" ? fallback.trim() : "";
  if (custom) return custom;
  const code = String(error || "").trim();
  if (code && DECK_REVIEW_ERRORS[code]) return DECK_REVIEW_ERRORS[code];
  return "Could not load deck cards.";
}

export function parseDeckReviewPayload(raw: unknown): DeckReviewPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const deckName = typeof obj.deckName === "string" ? obj.deckName.trim() : "";
  if (!deckName || !Array.isArray(obj.cards)) return null;
  const cards: DeckReviewCard[] = [];
  for (const item of obj.cards) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const card: DeckReviewCard = {};
    if (typeof row.id === "string" && row.id.trim()) card.id = row.id.trim();
    if (typeof row.name === "string" && row.name.trim()) card.name = row.name.trim();
    if (typeof row.type === "string" && row.type.trim()) card.type = row.type.trim();
    if (typeof row.suit === "string" && row.suit.trim()) card.suit = row.suit.trim();
    if (typeof row.value === "string" && row.value.trim()) card.value = row.value.trim();
    if (typeof row.description === "string" && row.description.trim()) {
      card.description = row.description.trim();
    }
    if (typeof row.imageUrl === "string" && row.imageUrl.trim()) {
      card.imageUrl = row.imageUrl.trim();
    }
    cards.push(card);
  }
  const totalCount =
    typeof obj.totalCount === "number" && Number.isFinite(obj.totalCount)
      ? Math.max(cards.length, Math.trunc(obj.totalCount))
      : cards.length;
  return { deckName, totalCount, cards };
}

export function filterDeckReviewCards(
  cards: readonly DeckReviewCard[],
  query: string
): DeckReviewCard[] {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle) return [...cards];
  return cards.filter((card) => {
    const haystack = [
      card.name || "",
      card.type || "",
      card.suit || "",
      card.value || "",
      card.description || "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export function deckReviewCountLabel(
  shownCount: number,
  totalCount: number,
  filtered: boolean
): string {
  const total = Math.max(0, Math.trunc(totalCount));
  const shown = Math.max(0, Math.trunc(shownCount));
  const noun = total === 1 ? "card" : "cards";
  if (filtered) return `${shown} of ${total} ${noun}`;
  return `${total} ${noun}`;
}

export function shouldShowDeckReviewSearch(totalCount: number): boolean {
  return Number.isFinite(totalCount) && totalCount > 0;
}

export type DeckReviewDialogDeps = {
  fetchDeckReview: (deckName: string) => Promise<DeckReviewFetchResult>;
  resolveImageSrc: (imageUrl: unknown) => string | null;
  onInspectCard: (
    card: DeckReviewCard,
    imageSrc: string | null,
    tile: HTMLElement,
    sequence: InspectSequenceItem[]
  ) => void;
  onClose?: () => void;
};

export function bindDeckReviewDialog(
  doc: Document,
  deps: DeckReviewDialogDeps
): DeckReviewController {
  const dialog = doc.getElementById(DIALOG_ID) as HTMLDialogElement | null;
  const titleEl = doc.getElementById(TITLE_ID);
  const countEl = doc.getElementById(COUNT_ID);
  const closeBtn = doc.getElementById(CLOSE_ID) as HTMLButtonElement | null;
  const searchRow = doc.getElementById(SEARCH_ROW_ID);
  const searchInput = doc.getElementById(SEARCH_INPUT_ID) as HTMLInputElement | null;
  const searchClear = doc.getElementById(SEARCH_CLEAR_ID) as HTMLButtonElement | null;
  const bodyEl =
    doc.getElementById(BODY_ID) ??
    (dialog?.querySelector?.(".deck-review-body") as HTMLElement | null) ??
    null;
  const statusEl = doc.getElementById(STATUS_ID);
  const gridEl = doc.getElementById(GRID_ID);

  let requestSeq = 0;
  let currentCards: DeckReviewCard[] = [];
  let currentTotal = 0;

  function isOpen(): boolean {
    if (!dialog) return false;
    return Boolean(dialog.open) || dialog.hasAttribute("open");
  }

  function setStatus(text: string | null, isError = false) {
    if (!statusEl) return;
    const value = typeof text === "string" ? text.trim() : "";
    statusEl.textContent = value;
    statusEl.classList.toggle("is-error", isError && Boolean(value));
    statusEl.hidden = !value;
  }

  function updateSearchClear(query: string) {
    if (searchClear) searchClear.hidden = query.trim().length === 0;
  }

  function resetScroll() {
    if (bodyEl) bodyEl.scrollTop = 0;
  }

  function buildReviewCardFace(
    card: DeckReviewCard,
    name: string,
    imageSrc: string | null
  ): HTMLElement {
    const face = doc.createElement("div");
    if (imageSrc) {
      face.className = "card-face has-art";
      const img = doc.createElement("img");
      img.src = imageSrc;
      img.alt = name;
      img.loading = "lazy";
      img.draggable = false;
      face.append(img);
      return face;
    }
    const glyph = suitGlyph(card.suit);
    const value = card.value || "";
    if (glyph || value) {
      face.className = `card-face standard-card ${suitColorClass(glyph)}`.trim();
      const buildCorner = (extraClass: string) => {
        const corner = doc.createElement("span");
        corner.className = `card-corner ${extraClass}`.trim();
        if (value) {
          const rank = doc.createElement("span");
          rank.className = "card-index";
          rank.textContent = value;
          corner.append(rank);
        }
        if (glyph) {
          const cornerPip = doc.createElement("span");
          cornerPip.className = "card-corner-pip";
          cornerPip.textContent = glyph;
          corner.append(cornerPip);
        }
        return corner;
      };
      const topCorner = buildCorner("card-corner-top");
      const pip = doc.createElement("span");
      pip.className = "card-pip";
      pip.textContent = glyph || "◆";
      const bottomCorner = buildCorner("card-corner-bottom");
      bottomCorner.setAttribute("aria-hidden", "true");
      const label = doc.createElement("span");
      label.className = "card-name";
      label.textContent = name;
      face.append(topCorner, pip, label, bottomCorner);
      return face;
    }
    face.className = "card-face named-card";
    const label = doc.createElement("span");
    label.className = "card-name card-name-full";
    label.textContent = name;
    face.append(label);
    return face;
  }

  function renderGrid() {
    if (!gridEl) return;
    resetScroll();
    const query = searchInput?.value || "";
    const filtered = query.trim().length > 0;
    const matches = filterDeckReviewCards(currentCards, query);
    updateSearchClear(query);
    if (countEl) {
      countEl.textContent = deckReviewCountLabel(matches.length, currentTotal, filtered);
      countEl.hidden = false;
    }
    gridEl.replaceChildren();
    if (currentTotal === 0) {
      setStatus("This deck has no cards.");
      return;
    }
    if (matches.length === 0) {
      setStatus("No cards match your filter.");
      return;
    }
    setStatus(null);
    const sequence: InspectSequenceItem[] = [];
    for (const card of matches) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "deck-review-card";
      const name = card.name || "Card";
      const imageSrc = deps.resolveImageSrc(card.imageUrl);

      const media = doc.createElement("div");
      media.className = "deck-review-card-media";
      media.append(buildReviewCardFace(card, name, imageSrc));

      const body = doc.createElement("div");
      body.className = "deck-review-card-body";
      const nameEl = doc.createElement("span");
      nameEl.className = "deck-review-card-name";
      nameEl.textContent = name;
      body.append(nameEl);

      if (card.type) {
        const typeEl = doc.createElement("span");
        typeEl.className = "deck-review-card-type";
        typeEl.textContent = card.type;
        body.append(typeEl);
      }

      if (card.description) {
        const descEl = doc.createElement("span");
        descEl.className = "deck-review-card-desc";
        descEl.textContent = card.description;
        body.append(descEl);
      }

      button.append(media, body);
      sequence.push({
        card,
        imageSrc,
        tile: button,
        handActions: false,
        draftActions: false,
        dockAboveHand: false,
      });
      button.addEventListener("click", () => {
        deps.onInspectCard(card, imageSrc, button, sequence);
      });
      gridEl.append(button);
    }
  }

  function close() {
    requestSeq += 1;
    if (!dialog) return;
    if (typeof dialog.close === "function" && dialog.open) {
      dialog.close();
    } else if (dialog.hasAttribute("open")) {
      dialog.removeAttribute("open");
      deps.onClose?.();
    }
  }

  function open(deckName: string) {
    const cleanDeck = String(deckName || "").trim();
    if (!dialog || !cleanDeck) return;
    requestSeq += 1;
    const seq = requestSeq;
    currentCards = [];
    currentTotal = 0;

    if (titleEl) titleEl.textContent = cleanDeck;
    if (countEl) {
      countEl.textContent = "";
      countEl.hidden = true;
    }
    if (searchInput) searchInput.value = "";
    updateSearchClear("");
    if (searchRow) searchRow.hidden = true;
    gridEl?.replaceChildren();
    setStatus("Loading deck…");

    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    resetScroll();

    void deps
      .fetchDeckReview(cleanDeck)
      .then((result) => {
        if (seq !== requestSeq || !isOpen()) return;
        if (!result.ok) {
          setStatus(deckReviewErrorMessage(result.error, result.message), true);
          return;
        }
        currentCards = result.payload.cards;
        currentTotal = result.payload.totalCount;
        if (titleEl) titleEl.textContent = result.payload.deckName;
        if (searchRow) {
          searchRow.hidden = !shouldShowDeckReviewSearch(currentTotal);
        }
        renderGrid();
      })
      .catch(() => {
        if (seq !== requestSeq || !isOpen()) return;
        setStatus(deckReviewErrorMessage("fetch_failed"), true);
      });
  }

  closeBtn?.addEventListener("click", () => {
    close();
  });

  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) {
      close();
    }
  });

  dialog?.addEventListener("close", () => {
    requestSeq += 1;
    deps.onClose?.();
  });

  searchInput?.addEventListener("input", () => {
    renderGrid();
  });

  searchClear?.addEventListener("click", () => {
    if (!searchInput) return;
    searchInput.value = "";
    renderGrid();
    searchInput.focus();
  });

  return { open, close, isOpen };
}
