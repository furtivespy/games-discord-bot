export type CardSizePreference = "compact" | "standard" | "large";

export type VisualPreferences = {
  cardSize: CardSizePreference;
  pinDiceBar: boolean;
  dice3d: boolean;
  cardAnimations: boolean;
};

export const PREFERENCES_STORAGE_KEY = "gamebot.visual.preferences";
export const LEGACY_PIN_DICE_BAR_STORAGE_KEY = "gamebot.visual.pinDiceBar";

export const CARD_SIZE_VALUES: readonly CardSizePreference[] = [
  "compact",
  "standard",
  "large",
];

export const CARD_SIZE_SCALES: Readonly<Record<CardSizePreference, number>> =
  Object.freeze({
    compact: 0.78,
    standard: 1,
    large: 1.22,
  });

export const DEFAULT_VISUAL_PREFERENCES: Readonly<VisualPreferences> =
  Object.freeze({
    cardSize: "standard",
    pinDiceBar: false,
    dice3d: true,
    cardAnimations: true,
  });

export type PreferencesStorage = Pick<Storage, "getItem" | "setItem">;

export type PreferencesControllerOptions = {
  storage?: PreferencesStorage | null;
  onChange?: (
    next: VisualPreferences,
    prev: VisualPreferences | null
  ) => void;
};

export type PreferencesController = {
  get: () => VisualPreferences;
  update: (patch: Partial<VisualPreferences>) => VisualPreferences;
  shouldAnimateCardEntrance: () => boolean;
};

function defaultStorage(): PreferencesStorage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted iframe storage errors.
  }
  return null;
}

function getWindow(doc: Document): Window | null {
  return (
    (doc as { defaultView?: Window | null }).defaultView ??
    (typeof window !== "undefined" ? window : null)
  );
}

export function parseCardSize(value: unknown): CardSizePreference {
  if (value === "compact" || value === "standard" || value === "large") {
    return value;
  }
  return DEFAULT_VISUAL_PREFERENCES.cardSize;
}

export function parseVisualPreferences(raw: unknown): VisualPreferences {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { ...DEFAULT_VISUAL_PREFERENCES };
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return { ...DEFAULT_VISUAL_PREFERENCES };
    }
  }
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return { ...DEFAULT_VISUAL_PREFERENCES };
  }
  const obj = candidate as Record<string, unknown>;
  return {
    cardSize: parseCardSize(obj.cardSize),
    pinDiceBar:
      typeof obj.pinDiceBar === "boolean"
        ? obj.pinDiceBar
        : DEFAULT_VISUAL_PREFERENCES.pinDiceBar,
    dice3d:
      typeof obj.dice3d === "boolean"
        ? obj.dice3d
        : DEFAULT_VISUAL_PREFERENCES.dice3d,
    cardAnimations:
      typeof obj.cardAnimations === "boolean"
        ? obj.cardAnimations
        : DEFAULT_VISUAL_PREFERENCES.cardAnimations,
  };
}

export function readVisualPreferences(
  storage: Pick<Storage, "getItem"> | null = defaultStorage()
): VisualPreferences {
  if (!storage) return { ...DEFAULT_VISUAL_PREFERENCES };
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (raw != null) {
      return parseVisualPreferences(raw);
    }
    const legacyPin = storage.getItem(LEGACY_PIN_DICE_BAR_STORAGE_KEY);
    if (legacyPin === "true" || legacyPin === "false") {
      return {
        ...DEFAULT_VISUAL_PREFERENCES,
        pinDiceBar: legacyPin === "true",
      };
    }
  } catch {
    // Ignore storage errors in restricted iframes.
  }
  return { ...DEFAULT_VISUAL_PREFERENCES };
}

export function writeVisualPreferences(
  prefs: VisualPreferences,
  storage: Pick<Storage, "setItem"> | null = defaultStorage()
): void {
  if (!storage) return;
  const normalized = parseVisualPreferences(prefs);
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage errors in restricted iframes.
  }
}

export function prefersReducedMotion(win?: Pick<Window, "matchMedia"> | null): boolean {
  const target = win ?? (typeof window !== "undefined" ? window : null);
  if (!target || typeof target.matchMedia !== "function") return false;
  try {
    return Boolean(target.matchMedia("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
  }
}

export function shouldAnimateCardEntrance(
  prefs: Pick<VisualPreferences, "cardAnimations">,
  win?: Pick<Window, "matchMedia"> | null
): boolean {
  return Boolean(prefs.cardAnimations) && !prefersReducedMotion(win);
}

export function applyVisualPreferencesToDocument(
  doc: Document,
  prefs: VisualPreferences
): void {
  const root = doc.documentElement;
  if (!root) return;
  const scale = CARD_SIZE_SCALES[prefs.cardSize] ?? CARD_SIZE_SCALES.standard;
  root.setAttribute("data-card-size", prefs.cardSize);
  root.setAttribute("data-pin-dice-bar", prefs.pinDiceBar ? "on" : "off");
  root.setAttribute("data-dice-3d", prefs.dice3d ? "on" : "off");
  root.setAttribute(
    "data-card-animations",
    prefs.cardAnimations ? "on" : "off"
  );
  root.style?.setProperty?.("--card-scale", String(scale));
}

export function bindPreferences(
  doc: Document,
  options: PreferencesControllerOptions = {}
): PreferencesController {
  const storage =
    options.storage === undefined ? defaultStorage() : options.storage;
  let current = readVisualPreferences(storage);

  const cardSizeInputs: Record<CardSizePreference, HTMLInputElement | null> = {
    compact: doc.getElementById(
      "setting-card-size-compact"
    ) as HTMLInputElement | null,
    standard: doc.getElementById(
      "setting-card-size-standard"
    ) as HTMLInputElement | null,
    large: doc.getElementById(
      "setting-card-size-large"
    ) as HTMLInputElement | null,
  };
  const pinDiceBarInput = doc.getElementById(
    "setting-pin-dice-bar"
  ) as HTMLInputElement | null;
  const dice3dInput = doc.getElementById(
    "setting-dice-3d"
  ) as HTMLInputElement | null;
  const cardAnimationsInput = doc.getElementById(
    "setting-card-animations"
  ) as HTMLInputElement | null;

  function syncControls() {
    for (const size of CARD_SIZE_VALUES) {
      const input = cardSizeInputs[size];
      if (!input) continue;
      input.checked = current.cardSize === size;
    }
    if (pinDiceBarInput) {
      pinDiceBarInput.checked = current.pinDiceBar;
    }
    if (dice3dInput) {
      dice3dInput.checked = current.dice3d;
    }
    if (cardAnimationsInput) {
      cardAnimationsInput.checked = current.cardAnimations;
    }
  }

  function apply(prev: VisualPreferences | null, persist: boolean) {
    applyVisualPreferencesToDocument(doc, current);
    syncControls();
    if (persist) {
      writeVisualPreferences(current, storage);
    }
    options.onChange?.({ ...current }, prev ? { ...prev } : null);
  }

  function update(patch: Partial<VisualPreferences>): VisualPreferences {
    const prev = current;
    const next = parseVisualPreferences({ ...current, ...patch });
    if (
      next.cardSize === prev.cardSize &&
      next.pinDiceBar === prev.pinDiceBar &&
      next.dice3d === prev.dice3d &&
      next.cardAnimations === prev.cardAnimations
    ) {
      syncControls();
      return { ...current };
    }
    current = next;
    apply(prev, true);
    return { ...current };
  }

  for (const size of CARD_SIZE_VALUES) {
    const input = cardSizeInputs[size];
    if (!input) continue;
    input.addEventListener("change", () => {
      if (input.checked) {
        update({ cardSize: size });
      }
    });
  }

  pinDiceBarInput?.addEventListener("change", () => {
    update({ pinDiceBar: Boolean(pinDiceBarInput.checked) });
  });

  dice3dInput?.addEventListener("change", () => {
    update({ dice3d: Boolean(dice3dInput.checked) });
  });

  cardAnimationsInput?.addEventListener("change", () => {
    update({ cardAnimations: Boolean(cardAnimationsInput.checked) });
  });

  apply(null, false);

  return {
    get: () => ({ ...current }),
    update,
    shouldAnimateCardEntrance: () =>
      shouldAnimateCardEntrance(current, getWindow(doc)),
  };
}
