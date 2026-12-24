export const CARD_ENTERING_CLASS = "card-entering";
export const CARD_ENTER_MS = 320;

export type CardLike = {
  id?: string;
  name?: string;
  imageUrl?: string;
  suit?: string;
  value?: string;
  pending?: boolean;
};

export type CardZonesInput = {
  gameBoard?: CardLike[];
  playArea?: CardLike[];
  hand?: CardLike[];
};

export type ZoneCardKeys = {
  board: Set<string>;
  playArea: Set<string>;
  hand: Set<string>;
};

export function cardBaseKey(card: CardLike | null | undefined): string {
  if (!card || typeof card !== "object" || card.pending) return "";
  const id = typeof card.id === "string" ? card.id.trim() : "";
  if (id) return `id:${id}`;
  const name = typeof card.name === "string" ? card.name.trim() : "";
  const suit = typeof card.suit === "string" ? card.suit.trim() : "";
  const value = typeof card.value === "string" ? card.value.trim() : "";
  const imageUrl = typeof card.imageUrl === "string" ? card.imageUrl.trim() : "";
  if (!name && !suit && !value && !imageUrl) return "";
  return `meta:${name}|${suit}|${value}|${imageUrl}`;
}

/**
 * Assigns a deterministic key per card in `cards` (same length as `cards`),
 * disambiguating duplicate fallback keys with `#<n>` while ignoring pending
 * optimistic placeholders.
 */
export function assignCardKeys(cards: CardLike[] | null | undefined): string[] {
  if (!Array.isArray(cards) || cards.length === 0) return [];
  const counts = new Map<string, number>();
  return cards.map((card) => {
    const base = cardBaseKey(card);
    if (!base) return "";
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return seen === 0 ? base : `${base}#${seen}`;
  });
}

function keySetForList(cards: CardLike[] | null | undefined): Set<string> {
  const keys = new Set<string>();
  for (const key of assignCardKeys(cards)) {
    if (key) keys.add(key);
  }
  return keys;
}

export function captureZoneCardKeys(
  zones: CardZonesInput | null | undefined
): ZoneCardKeys {
  return {
    board: keySetForList(zones?.gameBoard),
    playArea: keySetForList(zones?.playArea),
    hand: keySetForList(zones?.hand),
  };
}

function diffZoneKeys(
  previous: Set<string>,
  nextCards: CardLike[] | null | undefined,
  extraSeen?: Set<string>
): Set<string> {
  const fresh = new Set<string>();
  for (const key of assignCardKeys(nextCards)) {
    if (key && !previous.has(key) && !extraSeen?.has(key)) {
      fresh.add(key);
    }
  }
  return fresh;
}

/**
 * Computes newly arrived card keys for Board, Play Area, and Hand.
 * When `previous` is null/undefined (initial paint or channel switch), returns
 * empty sets so initial cards never animate.
 * `extraSeen` lets callers pass non-pending keys already painted optimistically
 * so the subsequent authoritative snapshot does not re-animate them.
 */
export function newZoneCardKeys(
  previous: ZoneCardKeys | null | undefined,
  next: CardZonesInput | null | undefined,
  extraSeen?: ZoneCardKeys | null
): ZoneCardKeys {
  if (!previous) {
    return {
      board: new Set(),
      playArea: new Set(),
      hand: new Set(),
    };
  }
  return {
    board: diffZoneKeys(previous.board, next?.gameBoard, extraSeen?.board),
    playArea: diffZoneKeys(previous.playArea, next?.playArea, extraSeen?.playArea),
    hand: diffZoneKeys(previous.hand, next?.hand, extraSeen?.hand),
  };
}

export function clearCardEntrance(root: ParentNode | null | undefined): void {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll(`.${CARD_ENTERING_CLASS}`).forEach((item) => {
    item.classList.remove(CARD_ENTERING_CLASS);
  });
}
