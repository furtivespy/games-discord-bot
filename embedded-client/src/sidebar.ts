import type { OtherPlayer, StatusPlayer } from "./tableLayout";
import { initialsFromName, statusPlayerSeatName } from "./tableLayout";
import { hasOpenModalDialog, isEditableShortcutTarget } from "./utilityDrawer";

export const SIDEBAR_COLLAPSED_STORAGE_KEY = "gamebot.visual.sidebarCollapsed";
export const SIDEBAR_EXPANDED_MIN_WIDTH = 1100;
export const SIDEBAR_RAIL_MIN_WIDTH = 920;

export type SidebarViewportMode = "desktop" | "rail" | "topbar";

export type ActiveTurnRailSummary = {
  userId: string;
  name: string;
  initials: string;
  avatarUrl: string | null;
  isYou: boolean;
};

export type CompactScorePill = {
  text: string;
  tooltip: string;
};

export type SidebarRailState = {
  players: StatusPlayer[];
  otherPlayers?: OtherPlayer[];
  resolveAvatarSrc?: (avatarUrl: unknown) => string | null;
};

export type SidebarOptions = {
  onNextTurn?: () => void;
  onOpenSwitcher?: () => void;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  onCollapsedChange?: (collapsed: boolean) => void;
};

export type SidebarController = {
  setConnected: (connected: boolean) => void;
  setGameActive: (active: boolean) => void;
  setSwitcherVisible: (visible: boolean) => void;
  setCollapsed: (collapsed: boolean, options?: { persist?: boolean }) => void;
  toggle: () => void;
  isCollapsed: () => boolean;
  updateRailState: (state: SidebarRailState) => void;
  setNextTurnDisabled: (disabled: boolean) => void;
};

export function sidebarViewportMode(viewportWidth: number): SidebarViewportMode {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return "desktop";
  if (viewportWidth >= SIDEBAR_EXPANDED_MIN_WIDTH) return "desktop";
  if (viewportWidth >= SIDEBAR_RAIL_MIN_WIDTH) return "rail";
  return "topbar";
}

export function defaultSidebarCollapsed(viewportWidth: number): boolean {
  return sidebarViewportMode(viewportWidth) !== "desktop";
}

function getWindow(doc: Document): Window | null {
  return (
    (doc as { defaultView?: Window | null }).defaultView ??
    (typeof window !== "undefined" ? window : null)
  );
}

function defaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted iframe storage errors.
  }
  return null;
}

export function readSidebarCollapsedPreference(
  storage: Pick<Storage, "getItem"> | null = defaultStorage()
): boolean | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage errors in restricted iframes.
  }
  return null;
}

export function writeSidebarCollapsedPreference(
  collapsed: boolean,
  storage: Pick<Storage, "setItem"> | null = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? "true" : "false");
  } catch {
    // Ignore storage errors in restricted iframes.
  }
}

export function formatCompactScorePill(
  players: StatusPlayer[] | null | undefined
): CompactScorePill {
  if (!Array.isArray(players) || players.length === 0) {
    return { text: "", tooltip: "" };
  }
  const tokens: string[] = [];
  const parts: string[] = [];
  let hasAnyScore = false;
  for (const player of players) {
    if (!player || typeof player !== "object") continue;
    const rawScore = player.score == null ? "" : String(player.score).trim();
    if (rawScore) hasAnyScore = true;
    const compact = rawScore || "0";
    tokens.push(compact);
    parts.push(`${statusPlayerSeatName(player)} ${compact}`);
  }
  if (tokens.length === 0 || !hasAnyScore) return { text: "", tooltip: "" };
  return {
    text: tokens.join("·"),
    tooltip: `Scores: ${parts.join(" · ")}`,
  };
}

export function findActiveTurnPlayer(
  players: StatusPlayer[] | null | undefined,
  otherPlayers?: OtherPlayer[] | null
): ActiveTurnRailSummary | null {
  if (!Array.isArray(players) || players.length === 0) return null;
  const active = players.find((player) => Boolean(player?.isActiveTurn));
  if (!active) return null;
  const userId = String(active.userId || "").trim();
  const rawName = typeof active.name === "string" ? active.name.trim() : "";
  const name = rawName || "Player";
  const avatarMatch = Array.isArray(otherPlayers)
    ? otherPlayers.find(
        (other) => userId && String(other?.userId || "").trim() === userId
      )
    : undefined;
  const avatarUrl =
    typeof avatarMatch?.avatarUrl === "string" && avatarMatch.avatarUrl.trim()
      ? avatarMatch.avatarUrl.trim()
      : null;
  return {
    userId,
    name,
    initials: initialsFromName(name),
    avatarUrl,
    isYou: Boolean(active.isYou),
  };
}

function currentViewportWidth(doc: Document): number {
  const win = getWindow(doc);
  if (typeof win?.innerWidth === "number" && win.innerWidth > 0) {
    return win.innerWidth;
  }
  return SIDEBAR_EXPANDED_MIN_WIDTH;
}

export function bindSidebar(
  doc: Document,
  options: SidebarOptions = {}
): SidebarController {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const app = doc.getElementById("app");
  const sidePanel = doc.getElementById("side-panel");
  const collapseBtn = doc.getElementById(
    "sidebar-collapse-btn"
  ) as HTMLButtonElement | null;
  const expandBtn = doc.getElementById(
    "sidebar-expand-btn"
  ) as HTMLButtonElement | null;
  const railGame = doc.getElementById("sidebar-rail-game");
  const railTurn = doc.getElementById("sidebar-rail-turn");
  const railTurnAvatar = doc.getElementById(
    "sidebar-rail-turn-avatar"
  ) as HTMLImageElement | null;
  const railTurnInitials = doc.getElementById("sidebar-rail-turn-initials");
  const railTurnDot = doc.getElementById("sidebar-rail-turn-dot");
  const railScores = doc.getElementById("sidebar-rail-scores");
  const railNextTurnBtn = doc.getElementById(
    "sidebar-rail-next-turn"
  ) as HTMLButtonElement | null;
  const railSwitcherBtn = doc.getElementById(
    "sidebar-rail-switcher"
  ) as HTMLButtonElement | null;

  const savedPreference = readSidebarCollapsedPreference(storage);
  let hasUserPreference = savedPreference !== null;
  let collapsed =
    savedPreference !== null
      ? savedPreference
      : defaultSidebarCollapsed(currentViewportWidth(doc));
  let connected = false;
  let gameActive = false;
  let hasPlayers = false;
  let nextTurnLocked = false;
  let switcherVisible = false;
  let currentAvatarSrc: string | null = null;
  let failedAvatarSrc: string | null = null;

  function showRailTurnInitials(text: string) {
    currentAvatarSrc = null;
    if (railTurnAvatar) {
      railTurnAvatar.hidden = true;
      railTurnAvatar.removeAttribute?.("src");
    }
    if (railTurnInitials) {
      railTurnInitials.textContent = text;
      railTurnInitials.hidden = false;
    }
  }

  railTurnAvatar?.addEventListener("error", () => {
    if (!currentAvatarSrc) return;
    if (railTurnAvatar.complete === false) return;
    if (
      typeof railTurnAvatar.naturalWidth === "number" &&
      railTurnAvatar.naturalWidth > 0
    ) {
      return;
    }
    const attrSrc = railTurnAvatar.getAttribute?.("src");
    const activeSrc = attrSrc || railTurnAvatar.src || "";
    if (activeSrc === currentAvatarSrc) {
      failedAvatarSrc = currentAvatarSrc;
      railTurnAvatar.hidden = true;
      if (railTurnInitials) {
        railTurnInitials.hidden = false;
      }
    }
  });

  function syncNextTurnButton() {
    if (!railNextTurnBtn) return;
    railNextTurnBtn.hidden = !gameActive || !hasPlayers;
    railNextTurnBtn.disabled = nextTurnLocked || !gameActive || !hasPlayers;
  }

  function syncDom() {
    const effectiveCollapsed = connected && collapsed;
    app?.classList.toggle("sidebar-collapsed", effectiveCollapsed);
    sidePanel?.setAttribute(
      "data-collapsed",
      effectiveCollapsed ? "true" : "false"
    );
    collapseBtn?.setAttribute("aria-expanded", effectiveCollapsed ? "false" : "true");
    expandBtn?.setAttribute("aria-expanded", effectiveCollapsed ? "false" : "true");

    if (railGame) {
      railGame.hidden = !gameActive;
    }
    syncNextTurnButton();
    if (railSwitcherBtn) {
      railSwitcherBtn.hidden = !switcherVisible;
    }
  }

  function setCollapsed(
    nextCollapsed: boolean,
    opts: { persist?: boolean } = {}
  ) {
    const changed = collapsed !== nextCollapsed;
    collapsed = nextCollapsed;
    if (opts.persist) {
      hasUserPreference = true;
      writeSidebarCollapsedPreference(collapsed, storage);
    }
    syncDom();
    if (changed) {
      options.onCollapsedChange?.(collapsed);
    }
  }

  function toggle() {
    if (!connected) return;
    setCollapsed(!collapsed, { persist: true });
  }

  function setConnected(nextConnected: boolean) {
    connected = nextConnected;
    syncDom();
  }

  function setGameActive(active: boolean) {
    gameActive = active;
    if (!active) {
      hasPlayers = false;
      updateRailState({ players: [] });
    }
    syncDom();
  }

  function setSwitcherVisible(visible: boolean) {
    switcherVisible = visible;
    syncDom();
  }

  function setNextTurnDisabled(disabled: boolean) {
    nextTurnLocked = disabled;
    syncNextTurnButton();
  }

  function updateRailState(state: SidebarRailState) {
    const players = Array.isArray(state.players) ? state.players : [];
    hasPlayers = players.length > 0;
    const activeTurn = findActiveTurnPlayer(players, state.otherPlayers);

    if (railTurn) {
      if (activeTurn) {
        const mappedAvatar =
          activeTurn.avatarUrl && state.resolveAvatarSrc
            ? state.resolveAvatarSrc(activeTurn.avatarUrl)
            : activeTurn.avatarUrl;
        if (mappedAvatar !== failedAvatarSrc) {
          failedAvatarSrc = null;
        }
        if (railTurnInitials) {
          railTurnInitials.textContent = activeTurn.initials;
        }
        if (railTurnAvatar && mappedAvatar && mappedAvatar !== failedAvatarSrc) {
          if (currentAvatarSrc !== mappedAvatar) {
            currentAvatarSrc = mappedAvatar;
            railTurnAvatar.setAttribute?.("src", mappedAvatar);
            railTurnAvatar.src = mappedAvatar;
          }
          railTurnAvatar.alt = activeTurn.name;
          railTurnAvatar.hidden = false;
          if (railTurnInitials) railTurnInitials.hidden = true;
        } else {
          showRailTurnInitials(activeTurn.initials);
        }
        if (railTurnDot) {
          railTurnDot.hidden = !activeTurn.isYou;
        }
        railTurn.classList.toggle("is-active-turn", true);
        railTurn.classList.toggle("is-your-turn", activeTurn.isYou);
        const turnLabel = activeTurn.isYou
          ? `${activeTurn.name}'s turn (Your turn)`
          : `${activeTurn.name}'s turn`;
        railTurn.setAttribute("aria-label", turnLabel);
        railTurn.title = turnLabel;
      } else {
        showRailTurnInitials("—");
        if (railTurnDot) {
          railTurnDot.hidden = true;
        }
        railTurn.classList.toggle("is-active-turn", false);
        railTurn.classList.toggle("is-your-turn", false);
        railTurn.setAttribute("aria-label", "No active turn");
        railTurn.title = "No active turn";
      }
    }

    if (railScores) {
      const pill = formatCompactScorePill(players);
      if (pill.text) {
        railScores.textContent = pill.text;
        railScores.title = pill.tooltip;
        railScores.setAttribute("aria-label", pill.tooltip);
        railScores.hidden = false;
      } else {
        railScores.textContent = "";
        railScores.title = "";
        railScores.removeAttribute?.("aria-label");
        railScores.hidden = true;
      }
    }

    syncDom();
  }

  collapseBtn?.addEventListener("click", () => {
    setCollapsed(true, { persist: true });
    expandBtn?.focus?.();
  });

  expandBtn?.addEventListener("click", () => {
    setCollapsed(false, { persist: true });
    collapseBtn?.focus?.();
  });

  railNextTurnBtn?.addEventListener("click", () => {
    if (railNextTurnBtn.disabled) return;
    options.onNextTurn?.();
  });

  railSwitcherBtn?.addEventListener("click", () => {
    setCollapsed(false, { persist: false });
    options.onOpenSwitcher?.();
  });

  doc.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (!connected) return;
    if (hasOpenModalDialog(doc)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (
      isEditableShortcutTarget(event.target) ||
      isEditableShortcutTarget((doc as { activeElement?: unknown }).activeElement)
    ) {
      return;
    }
    if (event.key === "[") {
      event.preventDefault();
      toggle();
    }
  });

  const win = getWindow(doc);
  win?.addEventListener?.("resize", () => {
    if (hasUserPreference) return;
    const next = defaultSidebarCollapsed(currentViewportWidth(doc));
    if (next !== collapsed) {
      setCollapsed(next, { persist: false });
    }
  });

  syncDom();

  return {
    setConnected,
    setGameActive,
    setSwitcherVisible,
    setCollapsed,
    toggle,
    isCollapsed: () => collapsed,
    updateRailState,
    setNextTurnDisabled,
  };
}
