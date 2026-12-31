export type UtilityTabId = "dice" | "chat" | "reference" | "bug" | "settings";

export const UTILITY_TAB_IDS: readonly UtilityTabId[] = [
  "dice",
  "chat",
  "reference",
  "bug",
  "settings",
];

export const UTILITY_TAB_TITLES: Record<UtilityTabId, string> = {
  dice: "Dice",
  chat: "Game Chat",
  reference: "Reference",
  bug: "Bug or Suggestion",
  settings: "Settings",
};

export type UtilityDrawerController = {
  setVisible: (visible: boolean) => void;
  setGameActive: (active: boolean) => void;
  setDicePoolBadge: (hasActivePools: boolean) => void;
  setReferenceCount: (count: number) => void;
  openTab: (tab: UtilityTabId) => void;
  toggleTab: (tab: UtilityTabId) => void;
  close: (options?: { restoreFocus?: boolean }) => void;
  isOpen: () => boolean;
  activeTab: () => UtilityTabId | null;
};

export type UtilityDrawerOptions = {
  onTabActivated?: (tab: UtilityTabId) => void;
  onClose?: () => void;
};

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function isEditableShortcutTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (EDITABLE_TAGS.has(tag)) return true;
  if (el.isContentEditable === true) return true;
  if (typeof el.closest === "function") {
    if (el.closest("input, textarea, select, [contenteditable='true']")) {
      return true;
    }
  }
  return false;
}

export function hasOpenModalDialog(doc: Document): boolean {
  if (typeof doc.querySelector !== "function") return false;
  return Boolean(doc.querySelector("dialog[open]"));
}

export function bindUtilityDrawer(
  doc: Document,
  options: UtilityDrawerOptions = {}
): UtilityDrawerController {
  const dock = doc.getElementById("utility-dock");
  const rail = doc.getElementById("utility-rail");
  const drawer = doc.getElementById("utility-drawer");
  const titleEl = doc.getElementById("utility-drawer-title");
  const closeBtn = doc.getElementById(
    "utility-drawer-close"
  ) as HTMLButtonElement | null;
  const dicePoolBadge = doc.getElementById("utility-dice-pool-badge");
  const referenceBadge = doc.getElementById("utility-reference-badge");

  const tabButtons: Record<UtilityTabId, HTMLButtonElement | null> = {
    dice: doc.getElementById("utility-tab-dice") as HTMLButtonElement | null,
    chat: doc.getElementById("utility-tab-chat") as HTMLButtonElement | null,
    reference: doc.getElementById(
      "utility-tab-reference"
    ) as HTMLButtonElement | null,
    bug: doc.getElementById("utility-tab-bug") as HTMLButtonElement | null,
    settings: doc.getElementById(
      "utility-tab-settings"
    ) as HTMLButtonElement | null,
  };

  const panels: Record<UtilityTabId, HTMLElement | null> = {
    dice: doc.getElementById("utility-panel-dice"),
    chat: doc.getElementById("utility-panel-chat"),
    reference: doc.getElementById("utility-panel-reference"),
    bug: doc.getElementById("utility-panel-bug"),
    settings: doc.getElementById("utility-panel-settings"),
  };

  let visible = false;
  let gameActive = false;
  let currentTab: UtilityTabId | null = null;
  let lastOpenedTab: UtilityTabId = "dice";

  function isGameOnlyTab(tab: UtilityTabId): boolean {
    return tab === "dice" || tab === "chat" || tab === "reference";
  }

  function isTabAvailable(tab: UtilityTabId): boolean {
    if (!visible) return false;
    if (isGameOnlyTab(tab) && !gameActive) return false;
    return true;
  }

  function syncDom() {
    const open = currentTab !== null;
    dock?.classList.toggle("is-open", open);
    drawer?.classList.toggle("is-open", open);
    if (drawer) {
      drawer.setAttribute("aria-hidden", open ? "false" : "true");
      if (open) {
        drawer.removeAttribute("inert");
      } else {
        drawer.setAttribute("inert", "");
      }
    }
    if (titleEl && currentTab) {
      titleEl.textContent = UTILITY_TAB_TITLES[currentTab];
    }
    for (const tab of UTILITY_TAB_IDS) {
      const btn = tabButtons[tab];
      const panel = panels[tab];
      const selected = currentTab === tab;
      if (btn) {
        btn.setAttribute("aria-selected", selected ? "true" : "false");
        btn.classList.toggle("is-active", selected);
        const gameOnly = isGameOnlyTab(tab);
        if (gameOnly) {
          btn.hidden = !gameActive;
          btn.disabled = !gameActive;
        }
      }
      if (panel) {
        panel.hidden = !selected;
      }
    }
  }

  function openTab(tab: UtilityTabId) {
    if (!isTabAvailable(tab)) return;
    currentTab = tab;
    lastOpenedTab = tab;
    syncDom();
    options.onTabActivated?.(tab);
  }

  function close({ restoreFocus = false } = {}) {
    if (currentTab === null) return;
    const prevTab = currentTab;
    currentTab = null;
    syncDom();
    options.onClose?.();
    if (restoreFocus) {
      const targetBtn = tabButtons[prevTab] ?? tabButtons[lastOpenedTab];
      if (targetBtn && !targetBtn.hidden && !targetBtn.disabled) {
        targetBtn.focus();
      }
    }
  }

  function toggleTab(tab: UtilityTabId) {
    if (!isTabAvailable(tab)) return;
    if (currentTab === tab) {
      close({ restoreFocus: false });
      return;
    }
    openTab(tab);
  }

  function setVisible(nextVisible: boolean) {
    visible = nextVisible;
    if (dock) {
      dock.hidden = !nextVisible;
    }
    if (!nextVisible && currentTab !== null) {
      close({ restoreFocus: false });
      return;
    }
    syncDom();
  }

  function setGameActive(active: boolean) {
    gameActive = active;
    if (!active && currentTab !== null && isGameOnlyTab(currentTab)) {
      close({ restoreFocus: false });
      return;
    }
    syncDom();
  }

  function setDicePoolBadge(hasActivePools: boolean) {
    if (!dicePoolBadge) return;
    dicePoolBadge.hidden = !hasActivePools;
  }

  function setReferenceCount(count: number) {
    if (!referenceBadge) return;
    const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
    referenceBadge.textContent = total > 0 ? String(total) : "";
    referenceBadge.hidden = total === 0;
  }

  for (const tab of UTILITY_TAB_IDS) {
    tabButtons[tab]?.addEventListener("click", () => {
      toggleTab(tab);
    });
  }

  closeBtn?.addEventListener("click", () => {
    close({ restoreFocus: true });
  });

  doc.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (hasOpenModalDialog(doc)) return;
    if (
      isEditableShortcutTarget(event.target) ||
      isEditableShortcutTarget((doc as { activeElement?: unknown }).activeElement)
    ) {
      return;
    }

    if (event.key === "Escape") {
      if (currentTab !== null) {
        event.preventDefault();
        close({ restoreFocus: true });
      }
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const key = typeof event.key === "string" ? event.key.toLowerCase() : "";
    if (key === "d" && isTabAvailable("dice")) {
      event.preventDefault();
      toggleTab("dice");
    } else if (key === "c" && isTabAvailable("chat")) {
      event.preventDefault();
      toggleTab("chat");
    } else if (key === "r" && isTabAvailable("reference")) {
      event.preventDefault();
      toggleTab("reference");
    }
  });

  function syncRailOrientation() {
    if (!rail) return;
    const win =
      (doc as { defaultView?: Window | null }).defaultView ??
      (typeof window !== "undefined" ? window : null);
    const isNarrow =
      typeof win?.matchMedia === "function"
        ? win.matchMedia("(max-width: 599px)").matches
        : typeof win?.innerWidth === "number" && win.innerWidth > 0
          ? win.innerWidth <= 599
          : false;
    rail.setAttribute("aria-orientation", isNarrow ? "horizontal" : "vertical");
  }

  syncRailOrientation();
  const win =
    (doc as { defaultView?: Window | null }).defaultView ??
    (typeof window !== "undefined" ? window : null);
  if (typeof win?.matchMedia === "function") {
    const mql = win.matchMedia("(max-width: 599px)");
    mql.addEventListener?.("change", syncRailOrientation);
  } else {
    win?.addEventListener?.("resize", syncRailOrientation);
  }

  syncDom();

  return {
    setVisible,
    setGameActive,
    setDicePoolBadge,
    setReferenceCount,
    openTab,
    toggleTab,
    close,
    isOpen: () => currentTab !== null,
    activeTab: () => currentTab,
  };
}
