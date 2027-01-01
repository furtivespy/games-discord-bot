import {
  attemptRemap,
  DiscordSDK,
  patchUrlMappings,
} from "@discord/embedded-app-sdk";
import {
  actionRequestUrl,
  chatRequestUrl,
  deckReviewRequestUrl,
  resolveCardImageUrl,
  firstNonEmptyName,
  GAMES_EMPTY_MESSAGE,
  GAMES_ERROR_MESSAGE,
  GAMES_LOADING_MESSAGE,
  GAMES_SELECT_PLACEHOLDER,
  SNAPSHOT_LOADING_MESSAGE,
  SNAPSHOT_STALE_MESSAGE,
  gamesRequestUrl,
  originLine,
  OUTSIDE_DISCORD_FALLBACK,
  snapshotRequestUrl,
  suggestionsRequestUrl,
  tokenRequestUrl,
  urlMappingsForApiHost,
  versionRequestUrl,
} from "./handshake";
import {
  appendFeedbackContext,
  bindFeedbackDrawer,
  feedbackErrorMessage,
  type FeedbackDrawerController,
  type FeedbackSubmitResult,
} from "./feedbackDrawer";
import {
  bindChatDrawer,
  chatErrorMessage,
  type ChatDrawerController,
  type ChatSubmitResult,
} from "./chatDrawer";
import {
  bindUtilityDrawer,
  type UtilityDrawerController,
} from "./utilityDrawer";
import {
  bindPreferences,
  type PreferencesController,
} from "./preferences";
import {
  bindSidebar,
  type SidebarController,
} from "./sidebar";
import {
  HISTORY_CHANGED_CLASS,
  HISTORY_FLASH_MS,
  captureScrollTop,
  clearHistoryFlash,
  createSnapshotPoller,
  etagFromVersion,
  historyEntryKey,
  isSnapshotPollBlocked,
  newHistoryKeys,
  restoreScrollTop,
  retryAfterMsFromHeader,
  type SnapshotRefreshResult,
  type VersionPollResult,
} from "./snapshotPoll";
import { applyHandFanLayout } from "./handFan";
import {
  CARD_ENTERING_CLASS,
  CARD_ENTER_MS,
  assignCardKeys,
  captureZoneCardKeys,
  clearCardEntrance,
  newZoneCardKeys,
  type ZoneCardKeys,
} from "./cardEntrance";
import {
  ACTION_COUNT_MAX,
  ACTION_COUNT_MIN,
  ACTION_ERROR_MESSAGES,
  ACTION_IN_FLIGHT_NOTICE,
  CHANNEL_POST_FAILED_NOTICE,
  DEFAULT_ACTION_COUNT,
  DEFAULT_DICE_MULTIPLIER,
  GAME_CHANNEL_LINK_LABEL,
  actionDialogCopy,
  deckActionFromDataset,
  dieButtonRollRequest,
  dieSidesFromDataset,
  formatVisualRollSummary,
  gameChannelUrl,
  invalidDiceControlForError,
  newActionRequestId,
  parseActionCount,
  parseDiceMultiplier,
  readVisualActionResponse,
  readVisualRollResponse,
  sanitizeDiceMultiplierInput,
  shouldUseOpenExternalLink,
  tryOpenExternalLink,
  visualActionBody,
  visualActionErrorMessage,
  visualCollectTrickBody,
  visualDicePoolMoveBody,
  visualDicePoolResetBody,
  visualDicePoolRollBody,
  visualDraftCardActionBody,
  visualDraftPassBody,
  visualNextTurnBody,
  visualRollActionBody,
  visualRollDiceRequests,
  visualSetOrderBody,
  visualSetTurnBody,
  visualUndoTrickBody,
  type DeckActionKind,
  type DiceRollSource,
  type DraftDirection,
  type HandActionKind,
  type InspectCardActionKind,
  type StandardDieSides,
} from "./visualActions";
import type { DiceSceneController } from "./diceScene";
import { renderDicePoolTrayElement } from "./dicePoolTray";
import {
  applyOptimisticDeckAction,
  applyOptimisticDraftReturn,
  applyOptimisticDraftTake,
  applyOptimisticHandAction,
} from "./optimisticState";
import { submitHandCardAction as postHandCardAction } from "./submitHandCardAction";
import {
  SNAP_BACK_DURATION_MS,
  enableCardDrag,
  type CardDropHooks,
  type CardOffset,
} from "./drag";
import {
  collectDraftDropZones,
  collectDropZones,
  dropZoneAtPoint,
  hideDropLayer,
  paintDropZones,
  type DropZone,
} from "./dropZones";
import { enableHoverZoomClamp } from "./hoverZoom";
import {
  REFERENCE_SHEET_ID_PREFIX,
  closeCardInspect,
  closeDockedBoardInspect,
  closeInspectAfterFailedAction,
  enableCardInspectDialog,
  openCardInspect,
  setInspectActionButtonsLocked,
  setInspectActionError,
  setInspectCardActionHandler,
  type InspectableCard,
  type InspectSequenceItem,
} from "./cardInspect";
import {
  bindDeckReviewDialog,
  isDeckReviewAction,
  parseDeckReviewPayload,
  type DeckReviewController,
  type DeckReviewFetchResult,
} from "./deckReview";
import {
  clearOrderEditLock,
  clearScoreEditLock,
  renderPlayerScoreBlock,
  visualScoreBody,
  type PlayerScoreBlock,
  type ScoreMap,
} from "./scoreEdit";
import {
  renderLobby,
  setLobbyCardsDisabled,
  type LobbyGame,
} from "./lobby";
import { isPickerFixture, isSnapshotFixture } from "./mockFixtures";
import { MockDiscordSDK } from "./mockSdk";
import { asCardList, createSnapshotLoader, shouldApplySnapshot } from "./requestSeq";
import {
  applyPileBackImage,
  asRecordList,
  autoSelectGameId,
  boardZoneDisplayState,
  clearOpenDeckActions,
  deckActionsFor,
  deckCountLabel,
  deckNavDirectionFromDataset,
  deckNavNeeded,
  deckWindowStart,
  draftBadgeText,
  draftPassConfirmCopy,
  groupPlayersByTeam,
  handCountLabel,
  initialsFromName,
  isPileEmpty,
  rotateDeckWindow,
  syncCustomDiceSelect,
  tablePlayersInSeatOrder,
  toggleDeckActionsTile,
  tricksCountLabel,
  suitColorClass,
  suitGlyph,
  visibleDecks,
  type CustomDieOption,
  type GameStatus,
  type OtherPlayer,
  type SnapshotDeck,
  type SnapshotDicePool,
  type SnapshotDraft,
  type SnapshotDraftPlayer,
  type SnapshotReferenceSheet,
  type SnapshotTricks,
  type StatusHistory,
  type StatusPile,
  type StatusPlayer,
  type StatusTeam,
  type StatusToken,
} from "./tableLayout";
import "./style.css";

const snapshotLoader = createSnapshotLoader();
// patchUrlMappings only rewrites fetch/XHR/WebSocket, not <img src>.
let activeUrlMappings: ReturnType<typeof urlMappingsForApiHost> = [];
let activeSession: {
  config: EmbeddedConfig;
  accessToken: string;
  guildId: string;
  discordSdk?: {
    commands?: {
      openExternalLink?: (args: { url: string }) => Promise<unknown>;
    };
  };
} | null = null;
let actionDialogBound = false;
let deckReviewDialog: DeckReviewController | null = null;
let trickDialogBound = false;
let draftPassControlsBound = false;
let lastTricksSnapshot: SnapshotTricks | null = null;
let lastDraftSnapshot: SnapshotDraft | null = null;
let pendingDraftPassDirection: DraftDirection | null = null;
let lastSeatedPlayers: OtherPlayer[] = [];
let deckNavBound = false;
let deckActionDismissBound = false;
let diceToolbarBound = false;
let diceRollInFlight = false;
let diceScene: DiceSceneController | null = null;
let diceResultTimer: number | null = null;
let diceRollSeq = 0;
let pendingDiceResult: { token: number; summary: string } | null = null;
let deckWindowStartIndex = 0;
let lastDeckRender: { config: EmbeddedConfig; decks: SnapshotDeck[] } | null = null;
let actionInFlight = false;
let actionRequestId: string | null = null;
let appliedVersion = "";
let appliedChannelId = "";
let appliedHistoryKeys: string[] = [];
let appliedCardKeys: ZoneCardKeys | null = null;
let optimisticCardKeys: ZoneCardKeys | null = null;
let lastAuthoritativeSnapshot: { config: EmbeddedConfig; payload: GameSnapshot } | null =
  null;
let cardPositions = new Map<string, CardOffset>();
let pendingSnapshot: { config: EmbeddedConfig; payload: GameSnapshot } | null = null;
let playerScoreBlock: PlayerScoreBlock | null = null;
let historyFlashTimer: number | null = null;
let cardEnterTimer: number | null = null;
let snapshotPoller: ReturnType<typeof createSnapshotPoller> | null = null;
let snapshotPollVisibilityBound = false;
let snapshotApplyResumeBound = false;
let feedbackDrawer: FeedbackDrawerController | null = null;
let chatDrawer: ChatDrawerController | null = null;
let utilityDrawer: UtilityDrawerController | null = null;
let preferencesController: PreferencesController | null = null;
let sidebarController: SidebarController | null = null;
let recentActivityOpen = false;
let feedbackContextResizeBound = false;
let recentDiceRolls: string[] = [];
const MAX_RECENT_DICE_ROLLS = 8;
let lastDicePools: SnapshotDicePool[] = [];
let selectedDicePoolId: string | null = null;
let rollingDicePoolId: string | null = null;
let rollingDicePoolDieIds: Set<string> | null = null;
let rollingDicePoolTimer: number | null = null;
let lastLoadedGames: PickerGame[] = [];

type EmbeddedConfig = {
  clientId: string;
  apiHost: string;
  mock: boolean;
  channelId: string;
  guildId: string;
};

type SnapshotCard = {
  id?: string;
  name?: string;
  description?: string;
  imageUrl?: string;
  suit?: string;
  value?: string;
  pending?: boolean;
};

type GameSnapshot = {
  gameName?: string;
  channelId?: string;
  guildId?: string;
  hand?: SnapshotCard[];
  playArea?: SnapshotCard[];
  gameBoard?: SnapshotCard[];
  hostBoardImages?: SnapshotCard[];
  referenceSheets?: SnapshotReferenceSheet[];
  otherPlayers?: OtherPlayer[];
  decks?: SnapshotDeck[];
  customDice?: CustomDieOption[];
  dicePools?: SnapshotDicePool[];
  draft?: SnapshotDraft;
  tricks?: SnapshotTricks;
  status?: GameStatus;
  error?: string;
  channelPosted?: boolean;
  version?: string;
};

type PickerGame = LobbyGame;

function readSearchParams(): URLSearchParams {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function readConfig(): EmbeddedConfig {
  const injected = window.__GAMEBOT_EMBEDDED_CONFIG__;
  const query = readSearchParams();
  const mock = injected?.mock === true;
  return {
    clientId:
      injected?.clientId ||
      import.meta.env.VITE_CLIENT_ID ||
      (mock ? "mock-client-id" : ""),
    apiHost: injected?.apiHost || import.meta.env.VITE_API_HOST || "",
    mock,
    channelId: query.get("channelId") || injected?.channelId || "",
    guildId: query.get("guildId") || injected?.guildId || "",
  };
}

function readFixture(): string {
  const raw = readSearchParams().get("fixture");
  if (raw == null || !String(raw).trim()) return "several-games";
  return String(raw).trim();
}

function setGreeting(text: string | null) {
  const el = document.getElementById("greeting");
  if (!el) return;
  const value = typeof text === "string" ? text.trim() : "";
  el.textContent = value;
  el.hidden = !value;
}

function setConnected(connected: boolean) {
  document.getElementById("app")?.classList.toggle("connected", connected);
  sidebarController?.setConnected(connected);
  utilityDrawer?.setVisible(connected);
  if (!connected) {
    sidebarController?.setGameActive(false);
    sidebarController?.setSwitcherVisible(false);
    utilityDrawer?.setGameActive(false);
    utilityDrawer?.setDicePoolBadge(false);
    utilityDrawer?.setReferenceCount(0);
    lastReferenceSheetsSignature = "";
    renderLobby(document, "hidden");
  }
  updateFeedbackContext();
}

function setOrigin(text: string | null) {
  const el = document.getElementById("origin");
  if (!el) return;
  if (text) {
    el.textContent = text;
    el.hidden = false;
    return;
  }
  el.textContent = "";
  el.hidden = true;
}

function setSnapshotStatus(text: string | null) {
  const el = document.getElementById("snapshot-status");
  if (!el) return;
  if (text) {
    el.textContent = text;
    el.hidden = false;
    return;
  }
  el.textContent = "";
  el.hidden = true;
}

function expandSidebarIfCollapsed() {
  if (sidebarController?.isCollapsed()) {
    sidebarController.setCollapsed(false, { persist: false });
  }
}

function setActionNotice(text: string | null) {
  const el = document.getElementById("action-notice");
  if (!el) return;
  const value = typeof text === "string" ? text.trim() : "";
  el.textContent = value;
  el.hidden = !value;
  if (value) expandSidebarIfCollapsed();
}

function isEditingSidebarBlock(): boolean {
  return Boolean(
    document.querySelector(".status-scores-editing, .status-order-editing")
  );
}

function setDeckActionsLocked(locked: boolean) {
  actionInFlight = locked;
  playerScoreBlock?.setSaving(locked);
  document
    .querySelectorAll<HTMLButtonElement>(
      'button.deck-action:not([data-deck-action="review"])'
    )
    .forEach((button) => {
      button.disabled = locked;
    });
  document.querySelectorAll<HTMLButtonElement>("button.deck-nav").forEach((button) => {
    button.disabled = locked;
  });
  const editingScores = Boolean(document.querySelector(".status-scores-editing"));
  const editingOrder = Boolean(document.querySelector(".status-order-editing"));
  document
    .querySelectorAll<HTMLButtonElement>("button.status-edit-scores")
    .forEach((button) => {
      button.disabled = locked || editingOrder;
    });
  document
    .querySelectorAll<HTMLButtonElement>("button.status-edit-order")
    .forEach((button) => {
      button.disabled = locked || editingScores;
    });
  document
    .querySelectorAll<HTMLButtonElement>("button.status-cancel-order")
    .forEach((button) => {
      button.disabled = locked;
    });
  document
    .querySelectorAll<HTMLButtonElement>(
      "button.status-order-up, button.status-order-down"
    )
    .forEach((button) => {
      const boundaryDisabled = button.dataset.boundaryDisabled === "true";
      button.disabled = locked || boundaryDisabled;
    });
  document
    .querySelectorAll<HTMLButtonElement>(
      "button.status-turn-next, button.status-turn-btn"
    )
    .forEach((button) => {
      button.disabled = locked || editingScores || editingOrder;
    });
  sidebarController?.setNextTurnDisabled(locked || editingScores || editingOrder);
  setInspectActionButtonsLocked(locked);
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (select) select.disabled = locked;
  setLobbyCardsDisabled(document, locked);
  const { confirm } = actionDialogElements();
  if (confirm) confirm.disabled = locked;
  const collectBtn = document.getElementById("collect-trick-btn") as HTMLButtonElement | null;
  if (collectBtn) collectBtn.disabled = locked;
  const undoBtn = document.getElementById("undo-trick-btn") as HTMLButtonElement | null;
  if (undoBtn) undoBtn.disabled = locked;
  const draftPassCw = document.getElementById("draft-pass-cw") as HTMLButtonElement | null;
  if (draftPassCw) draftPassCw.disabled = locked;
  const draftPassCcw = document.getElementById("draft-pass-ccw") as HTMLButtonElement | null;
  if (draftPassCcw) draftPassCcw.disabled = locked;
  const draftPassConfirm = document.getElementById("draft-pass-confirm-submit") as HTMLButtonElement | null;
  if (draftPassConfirm) draftPassConfirm.disabled = locked;
  renderDicePoolTray(lastDicePools);
  const trickConfirm = document.getElementById("trick-confirm") as HTMLButtonElement | null;
  if (trickConfirm) trickConfirm.disabled = locked;
}

function setTableVisible(visible: boolean) {
  if (visible) {
    renderLobby(document, "hidden");
  } else {
    deckReviewDialog?.close();
    closeCardInspect();
    hideDropLayer(document);
  }
  const table = document.getElementById("table");
  if (table) table.hidden = !visible;
  sidebarController?.setGameActive(visible);
  utilityDrawer?.setGameActive(visible);
  if (!visible) {
    chatDrawer?.reset();
    clearRecentDiceRolls();
    utilityDrawer?.setDicePoolBadge(false);
    utilityDrawer?.setReferenceCount(0);
    lastReferenceSheetsSignature = "";
    const refList = document.getElementById("reference-list");
    if (refList) refList.replaceChildren();
    const refEmpty = document.getElementById("reference-empty");
    if (refEmpty) refEmpty.hidden = false;
    stopSnapshotPolling();
    pendingSnapshot = null;
    resetHistoryHighlightState();
    pendingDiceResult = null;
    setDiceResult(null);
    setDiceError(null);
    playerScoreBlock?.cancelEditing();
    playerScoreBlock = null;
    sidebarController?.setNextTurnDisabled(actionInFlight);
    const status = document.getElementById("game-status");
    if (status) {
      status.hidden = true;
      status.replaceChildren();
    }
    const others = document.getElementById("other-players");
    if (others) others.hidden = true;
    const draftZone = document.getElementById("draft-zone");
    if (draftZone) draftZone.hidden = true;
    lastDraftSnapshot = null;
    renderGameChannelLink(null, null);
    setActionNotice(null);
  }
  updateFeedbackContext();
}

function setPickerVisible(visible: boolean) {
  const picker = document.getElementById("game-picker");
  if (picker) picker.hidden = !visible;
  const disclosure = document.getElementById("game-switcher-disclosure");
  if (disclosure) disclosure.hidden = !visible;
  sidebarController?.setSwitcherVisible(visible);
}

function setGameSwitcherOpen(open: boolean) {
  const disclosure = document.getElementById(
    "game-switcher-disclosure"
  ) as HTMLDetailsElement | null;
  if (disclosure) disclosure.open = open;
}

function setHidden(id: string, hidden: boolean) {
  const el = document.getElementById(id);
  if (el) el.hidden = hidden;
}

function setGamesStatus(text: string | null) {
  const el = document.getElementById("games-status");
  if (!el) return;
  if (text) {
    el.textContent = text;
    el.hidden = false;
    return;
  }
  el.textContent = "";
  el.hidden = true;
}

function liveSelectedChannelId(requestedChannelId: string): string {
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (!select || select.hidden) return requestedChannelId;
  return String(select.value || "").trim();
}

function cancelSnapshotLoad() {
  snapshotLoader.clear();
  stopSnapshotPolling();
  resetHistoryHighlightState();
}

function resetHistoryHighlightState() {
  appliedVersion = "";
  appliedChannelId = "";
  appliedHistoryKeys = [];
  appliedCardKeys = null;
  optimisticCardKeys = null;
  lastAuthoritativeSnapshot = null;
  cardPositions = new Map();
  if (historyFlashTimer != null) {
    clearTimeout(historyFlashTimer);
    historyFlashTimer = null;
  }
  if (cardEnterTimer != null) {
    clearTimeout(cardEnterTimer);
    cardEnterTimer = null;
  }
}

function snapshotPollHidden(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState === "hidden") return true;
  return Boolean(document.getElementById("table")?.hidden);
}

function snapshotPollBlocked(): boolean {
  if (actionInFlight) return true;
  if (snapshotLoader.isInFlight()) return true;
  return isSnapshotPollBlocked(document);
}

function setTableStale(stale: boolean) {
  document.getElementById("app")?.classList.toggle("is-stale", stale);
  if (stale) {
    setSnapshotStatus(SNAPSHOT_STALE_MESSAGE);
    expandSidebarIfCollapsed();
  }
}

async function fetchSnapshotVersion(): Promise<VersionPollResult> {
  const session = activeSession;
  if (!session) return { kind: "error" };
  const channelId = liveSelectedChannelId(session.config.channelId);
  if (!channelId) return { kind: "error" };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.accessToken}`,
  };
  if (appliedVersion) headers["If-None-Match"] = etagFromVersion(appliedVersion);
  const response = await fetch(
    versionRequestUrl(session.config.apiHost, window.location.protocol, {
      fixture: session.config.mock ? readFixture() : undefined,
      channelId,
      guildId: session.guildId || session.config.guildId,
    }),
    { headers }
  );
  if (response.status === 304) return { kind: "unchanged" };
  if (response.status === 401) return { kind: "unauthorized" };
  if (response.status === 429) {
    return {
      kind: "rate_limited",
      retryAfterMs: retryAfterMsFromHeader(response.headers.get("retry-after")),
    };
  }
  if (!response.ok) return { kind: "error" };
  let payload: { version?: string } = {};
  try {
    payload = (await response.json()) as { version?: string };
  } catch {
    return { kind: "error" };
  }
  const version = typeof payload.version === "string" ? payload.version.trim() : "";
  if (!version) return { kind: "error" };
  if (version === appliedVersion) return { kind: "unchanged" };
  return { kind: "changed", version };
}

async function refreshSnapshotFromPoll(): Promise<SnapshotRefreshResult> {
  const session = activeSession;
  if (!session) return { kind: "failed" };
  const channelId = liveSelectedChannelId(session.config.channelId);
  if (!channelId) return { kind: "failed" };
  return loadSnapshot(
    session.config,
    session.accessToken,
    { channelId, guildId: session.guildId || session.config.guildId },
    { silent: true }
  );
}

function flushDeferredSnapshot() {
  if (snapshotPollBlocked()) return;
  const pending = pendingSnapshot;
  if (pending) {
    pendingSnapshot = null;
    applySnapshot(pending.config, pending.payload);
  }
  void snapshotPoller?.pollNow();
}

function bindSnapshotApplyResume() {
  if (snapshotApplyResumeBound || typeof document === "undefined") return;
  snapshotApplyResumeBound = true;
  document.addEventListener(
    "pointerup",
    () => {
      window.setTimeout(() => {
        flushDeferredSnapshot();
      }, SNAP_BACK_DURATION_MS + 60);
    },
    true
  );
  document.addEventListener("pointercancel", () => {
    window.setTimeout(() => {
      flushDeferredSnapshot();
    }, SNAP_BACK_DURATION_MS + 60);
  });
  document.addEventListener(
    "close",
    () => {
      flushDeferredSnapshot();
    },
    true
  );
}

function bindSnapshotPoller() {
  if (snapshotPoller) return;
  snapshotPoller = createSnapshotPoller({
    fetchVersion: fetchSnapshotVersion,
    refresh: refreshSnapshotFromPoll,
    isHidden: snapshotPollHidden,
    isBlocked: snapshotPollBlocked,
    onUnauthorized: () => {
      setTableStale(true);
    },
  });
  bindSnapshotApplyResume();
  if (snapshotPollVisibilityBound || typeof document === "undefined") return;
  snapshotPollVisibilityBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void snapshotPoller?.pollNow();
  });
}

function startSnapshotPolling(version?: string) {
  bindSnapshotPoller();
  if (typeof version === "string" && version) {
    snapshotPoller?.setVersion(version);
  } else if (appliedVersion) {
    snapshotPoller?.setVersion(appliedVersion);
  }
  snapshotPoller?.start(version || appliedVersion);
}

function stopSnapshotPolling() {
  snapshotPoller?.stop();
}

function showSelectedChannel(name: string | null) {
  const el = document.getElementById("selected-channel");
  if (!el) return;
  const text = typeof name === "string" ? name.trim() : "";
  if (!text) {
    el.textContent = "";
    el.hidden = true;
    return;
  }
  el.textContent = text;
  el.hidden = false;
}

function renderGameChannelLink(guildId: unknown, channelId: unknown) {
  const el = document.getElementById("game-channel-link");
  if (!el) return;
  const href = gameChannelUrl(guildId, channelId);
  if (!href) {
    el.replaceChildren();
    el.hidden = true;
    return;
  }
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  anchor.textContent = GAME_CHANNEL_LINK_LABEL;
  const openExternal = activeSession?.discordSdk?.commands?.openExternalLink;
  if (shouldUseOpenExternalLink(Boolean(activeSession?.config.mock), openExternal)) {
    const openLink = openExternal as (args: { url: string }) => Promise<unknown>;
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
      void tryOpenExternalLink(href, openLink).then((status) => {
        if (status === "failed") {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      });
    });
  }
  el.replaceChildren(anchor);
  el.hidden = false;
}

function actionDialogElements() {
  return {
    dialog: document.getElementById("action-dialog") as HTMLDialogElement | null,
    title: document.getElementById("action-dialog-title"),
    label: document.getElementById("action-count-label"),
    input: document.getElementById("action-count") as HTMLInputElement | null,
    confirm: document.getElementById("action-confirm") as HTMLButtonElement | null,
    cancel: document.getElementById("action-cancel") as HTMLButtonElement | null,
    error: document.getElementById("action-dialog-error"),
    form: document.getElementById("action-form") as HTMLFormElement | null,
  };
}

function setActionDialogError(message: string | null) {
  const { error } = actionDialogElements();
  if (!error) return;
  const text = typeof message === "string" ? message.trim() : "";
  error.textContent = text;
  error.hidden = !text;
}

function closeActionDialog() {
  const { dialog, confirm } = actionDialogElements();
  if (confirm && !actionInFlight) confirm.disabled = false;
  setActionDialogError(null);
  dialog?.close?.();
}

function openActionDialog(
  kind: DeckActionKind,
  deckName: string,
  count: number = DEFAULT_ACTION_COUNT
) {
  if (actionInFlight) return;
  const els = actionDialogElements();
  if (!els.dialog || !els.input || !els.form) return;
  const copy = actionDialogCopy(kind);
  if (els.title) els.title.textContent = copy.title;
  if (els.label) els.label.textContent = copy.label;
  if (els.confirm) {
    els.confirm.textContent = copy.confirm;
    els.confirm.disabled = actionInFlight;
  }
  els.dialog.dataset.action = kind;
  els.dialog.dataset.deckName = deckName;
  els.input.min = String(ACTION_COUNT_MIN);
  els.input.max = String(ACTION_COUNT_MAX);
  const restored = parseActionCount(count);
  els.input.value = String(restored ?? DEFAULT_ACTION_COUNT);
  setActionDialogError(null);
  if (typeof els.dialog.showModal === "function") {
    if (!els.dialog.open) els.dialog.showModal();
  } else {
    els.dialog.setAttribute("open", "");
  }
  els.input.focus();
  els.input.select?.();
}

async function submitDeckAction(kind: DeckActionKind, deckName: string, count: number) {
  const session = activeSession;
  if (!session) {
    setActionDialogError("Could not reach the game.");
    return;
  }
  if (actionInFlight) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  setActionDialogError(null);
  closeActionDialog();
  const baseSnapshot = lastAuthoritativeSnapshot;
  const optimistic =
    kind !== "draft_deal" &&
    baseSnapshot &&
    baseSnapshot.payload.channelId === channelId
      ? applyOptimisticDeckAction(baseSnapshot.payload, {
          action: kind,
          deckName,
          count,
        })
      : null;
  if (optimistic) {
    applySnapshot(session.config, optimistic as GameSnapshot, { optimistic: true });
  }
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  const reopenWithError = (message: string) => {
    if (!stillThisGame()) return;
    if (optimistic && baseSnapshot) {
      applySnapshot(baseSnapshot.config, baseSnapshot.payload, { force: true });
    }
    setDeckActionsLocked(false);
    openActionDialog(kind, deckName, count);
    setActionDialogError(message);
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          visualActionBody({
            action: kind,
            deck: deckName,
            count,
            channelId,
            guildId,
            requestId: actionRequestId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      reopenWithError(visualActionErrorMessage(payload.error, payload.message));
      return;
    }
    if (!stillThisGame()) return;
    applySnapshot(session.config, payload);
    setActionNotice(payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null);
  } catch {
    reopenWithError(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

async function submitScoreEdits(scores: ScoreMap) {
  const session = activeSession;
  const block = playerScoreBlock;
  if (!session) {
    block?.setError("Could not reach the game.");
    return;
  }
  if (actionInFlight) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  block?.setSaving(true);
  block?.setError(null);
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  const failWith = (message: string) => {
    if (!stillThisGame()) return;
    setDeckActionsLocked(false);
    block?.setSaving(false);
    block?.setError(message);
    expandSidebarIfCollapsed();
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          visualScoreBody({
            scores,
            channelId,
            guildId,
            requestId: actionRequestId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      failWith(visualActionErrorMessage(payload.error, payload.message));
      return;
    }
    if (!stillThisGame()) return;
    clearScoreEditLock(document);
    closeDockedBoardInspect();
    applySnapshot(session.config, payload);
    setActionNotice(payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null);
  } catch {
    failWith(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

async function submitOrderEdits(orderedUserIds: string[]) {
  const session = activeSession;
  const block = playerScoreBlock;
  if (!session) {
    block?.setError("Could not reach the game.");
    return;
  }
  if (actionInFlight) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  block?.setSaving(true);
  block?.setError(null);
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  const failWith = (message: string) => {
    if (!stillThisGame()) return;
    setDeckActionsLocked(false);
    block?.setSaving(false);
    block?.setError(message);
    expandSidebarIfCollapsed();
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          visualSetOrderBody({
            orderedUserIds,
            channelId,
            guildId,
            requestId: actionRequestId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      failWith(visualActionErrorMessage(payload.error, payload.message));
      return;
    }
    if (!stillThisGame()) return;
    clearOrderEditLock(document);
    closeDockedBoardInspect();
    applySnapshot(session.config, payload);
    setActionNotice(
      payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    failWith(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

async function submitTurnAction(body: Record<string, string | null>) {
  const session = activeSession;
  const block = playerScoreBlock;
  if (!session) {
    setActionNotice("Could not reach the game.");
    return;
  }
  if (actionInFlight) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  block?.setSaving(true);
  block?.setError(null);
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  const failWith = (message: string) => {
    if (!stillThisGame()) return;
    setDeckActionsLocked(false);
    block?.setSaving(false);
    setActionNotice(message);
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...body, requestId: actionRequestId }),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      failWith(visualActionErrorMessage(payload.error, payload.message));
      return;
    }
    if (!stillThisGame()) return;
    closeDockedBoardInspect();
    applySnapshot(session.config, payload);
    setActionNotice(
      payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    failWith(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

async function submitDroppedHandAction(zone: DropZone, card: SnapshotCard) {
  const action = zone.action;
  if (action.kind === "draft_return") {
    await submitDraftCardAction("draft_return", card);
    return;
  }
  if (action.kind === "draft_take") {
    await submitDraftCardAction("draft_take", card);
    return;
  }
  await submitHandCardAction(action.kind, card, {
    destination: action.kind === "play" ? action.destination : undefined,
    targetUserId: action.kind === "pass" ? action.targetUserId : undefined,
  });
}

function draftCardDropHooks(card: SnapshotCard): Pick<
  CardDropHooks,
  "findDropTarget" | "onDropTarget" | "onDragMove" | "onDragEnd"
> {
  let dragZones: DropZone[] = [];
  const zonesNow = () => (dragZones.length ? dragZones : collectDraftDropZones(document));
  return {
    findDropTarget: (ctx) => {
      const zone = dropZoneAtPoint(zonesNow(), ctx.point);
      return zone ? { id: zone.id } : null;
    },
    onDropTarget: ({ target }) => {
      if (actionInFlight) {
        setActionNotice(ACTION_IN_FLIGHT_NOTICE);
        return false;
      }
      const zone = zonesNow().find((item) => item.id === target.id);
      if (!zone) return false;
      void submitDraftCardAction("draft_take", card);
      return true;
    },
    onDragMove: (ctx) => {
      closeDockedBoardInspect();
      clearOpenDeckActions(document.getElementById("decks"));
      dragZones = collectDraftDropZones(document);
      paintDropZones(document, dragZones, dropZoneAtPoint(dragZones, ctx.point)?.id ?? null);
    },
    onDragEnd: () => {
      hideDropLayer(document);
      dragZones = [];
    },
  };
}

async function submitDraftCardAction(
  kind: "draft_take" | "draft_return",
  card: InspectableCard
) {
  const session = activeSession;
  const cardId = typeof card?.id === "string" ? card.id.trim() : "";
  if (!session || !cardId) {
    closeInspectAfterFailedAction();
    setActionNotice("Could not reach the game.");
    flushDeferredSnapshot();
    return;
  }
  if (actionInFlight) {
    setActionNotice(ACTION_IN_FLIGHT_NOTICE);
    return;
  }
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  setInspectActionError(null);
  const baseSnapshot = lastAuthoritativeSnapshot;
  const optimistic =
    baseSnapshot && baseSnapshot.payload.channelId === channelId
      ? kind === "draft_take"
        ? applyOptimisticDraftTake(baseSnapshot.payload, cardId)
        : applyOptimisticDraftReturn(baseSnapshot.payload, cardId)
      : null;
  if (optimistic) {
    cardPositions.delete(cardId);
    closeCardInspect();
    applySnapshot(baseSnapshot!.config, optimistic as GameSnapshot, { optimistic: true });
  }
  const rollbackWithError = (message: string) => {
    closeInspectAfterFailedAction();
    if (!stillThisGame()) return;
    if (optimistic && baseSnapshot) {
      applySnapshot(baseSnapshot.config, baseSnapshot.payload, { force: true });
    }
    setDeckActionsLocked(false);
    setActionNotice(message);
    flushDeferredSnapshot();
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          visualDraftCardActionBody({
            action: kind,
            cardId,
            channelId,
            guildId,
            requestId: actionRequestId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    const result = await readVisualActionResponse(response);
    if (result.kind !== "snapshot") {
      rollbackWithError(
        visualActionErrorMessage(
          result.payload.error,
          typeof result.payload.message === "string" ? result.payload.message : null
        )
      );
      return;
    }
    if (!stillThisGame()) return;
    closeCardInspect();
    applySnapshot(session.config, result.payload as GameSnapshot);
    setActionNotice(
      result.payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    rollbackWithError(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

async function submitDraftPass(direction: DraftDirection) {
  const session = activeSession;
  if (!session) {
    setActionNotice("Could not reach the game.");
    return;
  }
  if (actionInFlight) {
    setActionNotice(ACTION_IN_FLIGHT_NOTICE);
    return;
  }
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          visualDraftPassBody({
            direction,
            channelId,
            guildId,
            requestId: actionRequestId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    const result = await readVisualActionResponse(response);
    if (result.kind !== "snapshot") {
      if (stillThisGame()) {
        setActionNotice(
          visualActionErrorMessage(
            result.payload.error,
            typeof result.payload.message === "string" ? result.payload.message : null
          )
        );
      }
      return;
    }
    if (!stillThisGame()) return;
    applySnapshot(session.config, result.payload as GameSnapshot);
    setActionNotice(
      result.payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    if (stillThisGame()) {
      setActionNotice(visualActionErrorMessage("action_failed"));
    }
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

function closeDraftPassConfirmDialog(dialog: HTMLDialogElement | null) {
  if (!dialog) return;
  if (typeof dialog.close === "function") {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

function openDraftPassConfirmDialog(direction: DraftDirection) {
  const dialog = document.getElementById(
    "draft-pass-confirm-dialog"
  ) as HTMLDialogElement | null;
  const title = document.getElementById("draft-pass-confirm-title");
  const msg = document.getElementById("draft-pass-confirm-message");
  const submit = document.getElementById("draft-pass-confirm-submit");
  if (!dialog || !msg) {
    void submitDraftPass(direction);
    return;
  }
  pendingDraftPassDirection = direction;
  const copy = draftPassConfirmCopy(
    direction,
    lastDraftSnapshot,
    lastSeatedPlayers
  );
  if (title) title.textContent = copy.title;
  msg.textContent = copy.message;
  if (submit) submit.textContent = copy.confirmLabel;
  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute("open", "");
  }
}

function bindDraftPassControls() {
  if (draftPassControlsBound) return;
  draftPassControlsBound = true;
  const onPassClick = (event: Event) => {
    event.preventDefault();
    if (actionInFlight) return;
    const btn = event.currentTarget as HTMLElement | null;
    const dir = btn?.dataset?.draftPass;
    if (dir !== "asc" && dir !== "desc") return;
    openDraftPassConfirmDialog(dir);
  };
  document.getElementById("draft-pass-cw")?.addEventListener("click", onPassClick);
  document.getElementById("draft-pass-ccw")?.addEventListener("click", onPassClick);

  const confirmDialog = document.getElementById(
    "draft-pass-confirm-dialog"
  ) as HTMLDialogElement | null;
  const confirmForm = document.getElementById("draft-pass-confirm-form");
  const confirmCancel = document.getElementById("draft-pass-confirm-cancel");
  confirmCancel?.addEventListener("click", () => {
    pendingDraftPassDirection = null;
    closeDraftPassConfirmDialog(confirmDialog);
  });
  confirmDialog?.addEventListener("cancel", () => {
    pendingDraftPassDirection = null;
  });
  confirmDialog?.addEventListener("close", () => {
    pendingDraftPassDirection = null;
    flushDeferredSnapshot();
  });
  confirmForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (actionInFlight) return;
    const dir = pendingDraftPassDirection;
    pendingDraftPassDirection = null;
    closeDraftPassConfirmDialog(confirmDialog);
    if (dir) void submitDraftPass(dir);
  });
}

function renderDraftZone(
  config: EmbeddedConfig,
  draft: SnapshotDraft | undefined,
  otherPlayers: OtherPlayer[] | undefined
) {
  bindDraftPassControls();
  lastDraftSnapshot = draft ?? null;
  const zone = document.getElementById("draft-zone");
  if (!zone) return;
  if (!draft?.active) {
    zone.hidden = true;
    const cardsRoot = document.getElementById("draft-cards");
    cardsRoot?.replaceChildren();
    return;
  }
  zone.hidden = false;
  const pill = document.getElementById("draft-status-pill");
  const seated = asRecordList<OtherPlayer>(otherPlayers);
  const viewer = seated.find((p) => p.isYou);
  const viewerId = viewer?.userId ? String(viewer.userId) : "";
  const draftPlayers = asRecordList<SnapshotDraftPlayer>(draft.players);
  const viewerDraft = viewerId
    ? draftPlayers.find((p) => String(p.userId || "") === viewerId)
    : undefined;
  const nameById = new Map<string, string>();
  for (const p of seated) {
    if (p.userId) nameById.set(String(p.userId), p.name || String(p.userId));
  }
  if (pill) {
    if (draft.readyToPass) {
      pill.textContent = "All picked — ready to pass";
      pill.className = "draft-status-pill is-ready";
      pill.hidden = false;
    } else if (viewerDraft?.status === "picked") {
      const waitingNames = draftPlayers
        .filter((p) => p.status !== "picked" && String(p.userId || "") !== viewerId)
        .map((p) => nameById.get(String(p.userId || "")) || String(p.userId || ""));
      pill.textContent =
        waitingNames.length > 0
          ? `Waiting on ${waitingNames.join(", ")}`
          : "Picked — waiting on others";
      pill.className = "draft-status-pill is-waiting";
      pill.hidden = false;
    } else {
      pill.textContent = "";
      pill.hidden = true;
    }
  }
  const cwBtn = document.getElementById("draft-pass-cw") as HTMLButtonElement | null;
  const ccwBtn = document.getElementById("draft-pass-ccw") as HTMLButtonElement | null;
  const ready = Boolean(draft.readyToPass);
  if (cwBtn) {
    cwBtn.disabled = actionInFlight;
    cwBtn.classList.toggle("is-ready", ready);
    cwBtn.classList.toggle("is-last-dir", draft.lastDirection === "asc");
  }
  if (ccwBtn) {
    ccwBtn.disabled = actionInFlight;
    ccwBtn.classList.toggle("is-ready", ready);
    ccwBtn.classList.toggle("is-last-dir", draft.lastDirection === "desc");
  }
  renderCards(config, "draft-cards", draft.cards, cardPositions, true, undefined, {
    draftActions: true,
    draftActive: true,
  });
}

function handCardDropHooks(card: SnapshotCard): Pick<
  CardDropHooks,
  "findDropTarget" | "onDropTarget" | "onDragMove" | "onDragEnd"
> {
  let dragZones: DropZone[] = [];
  const zonesNow = () => (dragZones.length ? dragZones : collectDropZones(document));
  return {
    findDropTarget: (ctx) => {
      const zone = dropZoneAtPoint(zonesNow(), ctx.point);
      return zone ? { id: zone.id } : null;
    },
    onDropTarget: ({ target }) => {
      if (actionInFlight) {
        setActionNotice(ACTION_IN_FLIGHT_NOTICE);
        return false;
      }
      const zone = zonesNow().find((item) => item.id === target.id);
      if (!zone) return false;
      void submitDroppedHandAction(zone, card);
      return true;
    },
    onDragMove: (ctx) => {
      closeDockedBoardInspect();
      clearOpenDeckActions(document.getElementById("decks"));
      dragZones = collectDropZones(document);
      paintDropZones(document, dragZones, dropZoneAtPoint(dragZones, ctx.point)?.id ?? null);
    },
    onDragEnd: () => {
      hideDropLayer(document);
      dragZones = [];
    },
  };
}

async function submitHandCardAction(
  kind: HandActionKind,
  card: InspectableCard,
  extras?: { destination?: "gameboard" | "playarea"; targetUserId?: string }
) {
  await postHandCardAction(kind, card, {
    getSession: () => activeSession,
    isActionInFlight: () => actionInFlight,
    selectedChannelId: liveSelectedChannelId,
    setDeckActionsLocked,
    setInspectActionError,
    setActionNotice,
    closeInspectAfterFailedAction,
    closeCardInspect,
    flushDeferredSnapshot,
    scheduleDeferredSnapshotFlush: (done) => {
      window.setTimeout(() => {
        flushDeferredSnapshot();
        done?.();
      }, SNAP_BACK_DURATION_MS + 60);
    },
    applySnapshot: (config, payload) =>
      applySnapshot(config as EmbeddedConfig, payload as GameSnapshot),
    applyOptimistic: (actionKind, actionCard, actionExtras) => {
      const base = lastAuthoritativeSnapshot;
      const cardId = typeof actionCard?.id === "string" ? actionCard.id.trim() : "";
      if (!base || !cardId) return false;
      const optimistic = applyOptimisticHandAction(base.payload, {
        action: actionKind,
        cardId,
        destination: actionExtras.destination,
        targetUserId: actionExtras.targetUserId,
      });
      if (!optimistic) return false;
      cardPositions.delete(cardId);
      closeCardInspect();
      applySnapshot(base.config, optimistic as GameSnapshot, { optimistic: true });
      return true;
    },
    rollbackOptimistic: () => {
      const base = lastAuthoritativeSnapshot;
      if (!base) return;
      applySnapshot(base.config, base.payload, { force: true });
    },
    readFixture,
    requestId: () => {
      actionRequestId = newActionRequestId();
      return actionRequestId;
    },
    onSettled: () => {
      actionRequestId = null;
    },
  }, extras);
}

function bindActionDialog() {
  if (actionDialogBound) return;
  const els = actionDialogElements();
  if (!els.form || !els.dialog) return;
  actionDialogBound = true;
  els.cancel?.addEventListener("click", () => {
    closeActionDialog();
  });
  els.dialog.addEventListener("close", () => {
    setActionDialogError(null);
    const { confirm } = actionDialogElements();
    if (confirm && !actionInFlight) confirm.disabled = false;
    flushDeferredSnapshot();
  });
  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (actionInFlight) return;
    const kind = String(els.dialog?.dataset.action || "") as DeckActionKind;
    const deckName = String(els.dialog?.dataset.deckName || "").trim();
    const count = parseActionCount(els.input?.value);
    if ((kind !== "deal" && kind !== "draw" && kind !== "draft_deal") || !deckName) {
      setActionDialogError("Could not run that action.");
      return;
    }
    if (count == null) {
      setActionDialogError(ACTION_ERROR_MESSAGES.invalid_count);
      return;
    }
    void submitDeckAction(kind, deckName, count);
  });
}

function ensureDeckReviewBound() {
  if (deckReviewDialog) return;
  deckReviewDialog = bindDeckReviewDialog(document, {
    fetchDeckReview: async (deckName: string): Promise<DeckReviewFetchResult> => {
      const session = activeSession;
      if (!session) {
        return { ok: false, message: "Could not reach the game." };
      }
      const channelId = liveSelectedChannelId(session.config.channelId);
      const guildId = session.guildId || session.config.guildId;
      const response = await fetch(
        deckReviewRequestUrl(session.config.apiHost, window.location.protocol, {
          deck: deckName,
          channelId,
          guildId,
          fixture: session.config.mock ? readFixture() : undefined,
        }),
        {
          headers: { Authorization: `Bearer ${session.accessToken}` },
        }
      );
      let raw: Record<string, unknown> = {};
      try {
        raw = (await response.json()) as Record<string, unknown>;
      } catch {
        raw = {};
      }
      if (!response.ok) {
        return {
          ok: false,
          error: typeof raw.error === "string" ? raw.error : undefined,
          message: typeof raw.message === "string" ? raw.message : undefined,
        };
      }
      const parsed = parseDeckReviewPayload(raw);
      if (!parsed) {
        return { ok: false, error: "invalid_payload" };
      }
      return { ok: true, payload: parsed };
    },
    resolveImageSrc: (imageUrl: unknown) => {
      const session = activeSession;
      if (!session) return null;
      return mappedImageSrc(session.config, imageUrl);
    },
    onInspectCard: (card, imageSrc, tile, sequence) => {
      openCardInspect(card, imageSrc, tile, sequence, {
        handActions: false,
        draftActions: false,
        dockAboveHand: false,
      });
    },
    onClose: () => {
      flushDeferredSnapshot();
    },
  });
}

function onDeckActionButtonClick(event: Event) {
  event.preventDefault();
  const target = event.currentTarget as HTMLElement | null;
  const review = isDeckReviewAction(target?.dataset);
  if (review) {
    target?.blur?.();
    clearOpenDeckActions(document.getElementById("decks"));
    ensureDeckReviewBound();
    deckReviewDialog?.open(review.deckName);
    return;
  }
  if (actionInFlight) return;
  const parsed = deckActionFromDataset(target?.dataset);
  target?.blur?.();
  clearOpenDeckActions(document.getElementById("decks"));
  if (!parsed) return;
  openActionDialog(parsed.action, parsed.deckName);
}

function trickDialogElements() {
  return {
    dialog: document.getElementById("trick-dialog") as HTMLDialogElement | null,
    cardsList: document.getElementById("trick-dialog-cards"),
    select: document.getElementById("trick-winner-select") as HTMLSelectElement | null,
    confirm: document.getElementById("trick-confirm") as HTMLButtonElement | null,
    cancel: document.getElementById("trick-cancel") as HTMLButtonElement | null,
    error: document.getElementById("trick-dialog-error"),
    form: document.getElementById("trick-form") as HTMLFormElement | null,
  };
}

function setTrickDialogError(message: string | null) {
  const { error } = trickDialogElements();
  if (!error) return;
  const text = typeof message === "string" ? message.trim() : "";
  error.textContent = text;
  error.hidden = !text;
}

function closeTrickDialog() {
  const { dialog, confirm } = trickDialogElements();
  if (confirm && !actionInFlight) confirm.disabled = false;
  setTrickDialogError(null);
  dialog?.close?.();
}

function openTrickDialog() {
  if (actionInFlight) return;
  const els = trickDialogElements();
  if (!els.dialog || !els.select || !els.cardsList) return;
  els.cardsList.replaceChildren();
  const preview = lastTricksSnapshot?.boardPreview || [];
  if (preview.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "No cards to collect.";
    els.cardsList.append(empty);
  } else {
    for (const item of preview) {
      const li = document.createElement("li");
      const who = item.playedByName || "unknown";
      const cardName = item.cardName || "Card";
      li.textContent = `${who}: ${cardName}`;
      els.cardsList.append(li);
    }
  }
  els.select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Pick winner…";
  els.select.append(placeholder);
  for (const player of tablePlayersInSeatOrder(lastSeatedPlayers)) {
    const uid = typeof player.userId === "string" ? player.userId.trim() : "";
    if (!uid) continue;
    const opt = document.createElement("option");
    opt.value = uid;
    opt.textContent =
      typeof player.name === "string" && player.name.trim()
        ? player.name.trim()
        : uid;
    els.select.append(opt);
  }
  els.select.value = "";
  setTrickDialogError(null);
  if (els.confirm) els.confirm.disabled = actionInFlight;
  if (typeof els.dialog.showModal === "function") {
    if (!els.dialog.open) els.dialog.showModal();
  } else {
    els.dialog.setAttribute("open", "");
  }
  els.select.focus();
}

async function submitTrickAction(
  body: Record<string, string>,
  { reopenDialogOnError = false } = {}
) {
  const session = activeSession;
  if (!session) {
    if (reopenDialogOnError) setTrickDialogError("Could not reach the game.");
    else setActionNotice("Could not reach the game.");
    return;
  }
  if (actionInFlight) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  actionRequestId = newActionRequestId();
  setDeckActionsLocked(true);
  if (reopenDialogOnError) {
    setTrickDialogError(null);
    closeTrickDialog();
  }
  const stillThisGame = () =>
    shouldApplySnapshot({
      isCurrent: true,
      selectedChannelId: liveSelectedChannelId(session.config.channelId),
      requestedChannelId: channelId,
    });
  const handleError = (message: string) => {
    if (!stillThisGame()) return;
    setDeckActionsLocked(false);
    if (reopenDialogOnError) {
      openTrickDialog();
      setTrickDialogError(message);
    } else {
      setActionNotice(message);
    }
  };
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...body, requestId: actionRequestId }),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      handleError(visualActionErrorMessage(payload.error, payload.message));
      return;
    }
    if (!stillThisGame()) return;
    applySnapshot(session.config, payload);
    setActionNotice(
      payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    handleError(visualActionErrorMessage("action_failed"));
  } finally {
    actionRequestId = null;
    setDeckActionsLocked(false);
  }
}

function bindTrickDialog() {
  if (trickDialogBound) return;
  const els = trickDialogElements();
  const collectBtn = document.getElementById("collect-trick-btn");
  const undoBtn = document.getElementById("undo-trick-btn");
  if (!els.form || !els.dialog) return;
  trickDialogBound = true;

  collectBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    openTrickDialog();
  });

  undoBtn?.addEventListener("click", (event) => {
    event.preventDefault();
    const session = activeSession;
    if (!session || actionInFlight) return;
    const channelId = liveSelectedChannelId(session.config.channelId);
    const guildId = session.guildId || session.config.guildId;
    void submitTrickAction(
      visualUndoTrickBody({
        channelId,
        guildId,
        fixture: session.config.mock ? readFixture() : undefined,
      })
    );
  });

  els.cancel?.addEventListener("click", () => {
    closeTrickDialog();
  });

  els.dialog.addEventListener("close", () => {
    setTrickDialogError(null);
    const { confirm } = trickDialogElements();
    if (confirm && !actionInFlight) confirm.disabled = false;
    flushDeferredSnapshot();
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (actionInFlight || !activeSession) return;
    const winnerUserId = String(els.select?.value || "").trim();
    if (!winnerUserId) {
      setTrickDialogError(ACTION_ERROR_MESSAGES.missing_winner);
      return;
    }
    const channelId = liveSelectedChannelId(activeSession.config.channelId);
    const guildId = activeSession.guildId || activeSession.config.guildId;
    void submitTrickAction(
      visualCollectTrickBody({
        winnerUserId,
        source: lastTricksSnapshot?.source,
        channelId,
        guildId,
        fixture: activeSession.config.mock ? readFixture() : undefined,
      }),
      { reopenDialogOnError: true }
    );
  });
}

function renderTrickControls(tricks: SnapshotTricks | undefined) {
  lastTricksSnapshot = tricks ?? null;
  const collectBtn = document.getElementById("collect-trick-btn") as HTMLButtonElement | null;
  const undoBtn = document.getElementById("undo-trick-btn") as HTMLButtonElement | null;
  if (collectBtn) {
    collectBtn.hidden = !tricks?.canCollect;
    collectBtn.disabled = actionInFlight || !tricks?.canCollect;
  }
  if (undoBtn) {
    undoBtn.hidden = !tricks?.canUndo;
    undoBtn.disabled = actionInFlight || !tricks?.canUndo;
    if (tricks?.lastCollectSummary) {
      undoBtn.title = `Undo: ${tricks.lastCollectSummary}`;
    } else {
      undoBtn.title = "Undo last collected trick";
    }
  }
}

function selectGameFromLobby(channelId: string) {
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (!select || select.disabled || actionInFlight) return;
  const match = [...select.options].some((option) => option.value === channelId);
  if (!match) return;
  select.value = channelId;
  select.dispatchEvent(new Event("change"));
}

function bindGameSelect(
  config: EmbeddedConfig,
  accessToken: string,
  guildId: string
) {
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (!select) return;
  select.onchange = () => {
    const selected = select.selectedOptions[0];
    const channelId = selected && selected.value ? selected.value : "";
    showSelectedChannel(channelId ? selected.textContent : null);
    if (!channelId) {
      setGameSwitcherOpen(true);
      cancelSnapshotLoad();
      setTableVisible(false);
      setSnapshotStatus(null);
      if (lastLoadedGames.length > 0) {
        renderLobby(document, "games", lastLoadedGames, {
          disabled: actionInFlight,
          onSelectGame: selectGameFromLobby,
        });
      }
      return;
    }
    setGameSwitcherOpen(false);
    // Picker option value is the game document key (thread id for thread games).
    // discordSdk.channelId is the Activity launch channel and is not this key.
    renderLobby(document, "hidden");
    setTableVisible(false);
    setSnapshotStatus(SNAPSHOT_LOADING_MESSAGE);
    void loadSnapshot(config, accessToken, { channelId, guildId });
  };
}

function renderGameOptions(games: PickerGame[]) {
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (!select) return;
  select.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = GAMES_SELECT_PLACEHOLDER;
  select.append(placeholder);
  for (const game of games) {
    const channelId = typeof game.channelId === "string" ? game.channelId.trim() : "";
    const channelName =
      typeof game.channelName === "string" && game.channelName.trim()
        ? game.channelName.trim()
        : channelId;
    if (!channelId) continue;
    const option = document.createElement("option");
    option.value = channelId;
    option.textContent = channelName;
    select.append(option);
  }
  select.value = "";
}

function showGamesEmpty() {
  lastLoadedGames = [];
  const empty = document.getElementById("games-empty");
  if (empty) empty.textContent = GAMES_EMPTY_MESSAGE;
  setGamesStatus(null);
  setHidden("game-select-label", true);
  setHidden("game-select", true);
  setHidden("games-empty", false);
  showSelectedChannel(null);
  cancelSnapshotLoad();
  setTableVisible(false);
  setSnapshotStatus(null);
  renderLobby(document, "empty");
}

function showGamesList(
  games: PickerGame[],
  config: EmbeddedConfig,
  accessToken: string,
  guildId: string
) {
  lastLoadedGames = games;
  setGamesStatus(null);
  setHidden("games-empty", true);
  setHidden("game-select-label", false);
  setHidden("game-select", false);
  renderGameOptions(games);
  bindGameSelect(config, accessToken, guildId);
  showSelectedChannel(null);
  renderLobby(document, "games", games, {
    disabled: actionInFlight,
    onSelectGame: selectGameFromLobby,
  });
  const autoId = autoSelectGameId(window.location.search, config.mock);
  const select = document.getElementById("game-select") as HTMLSelectElement | null;
  if (!autoId || !select) return;
  const match = [...select.options].some((option) => option.value === autoId);
  if (!match) return;
  select.value = autoId;
  select.dispatchEvent(new Event("change"));
}

async function loadGames(
  config: EmbeddedConfig,
  accessToken: string,
  guildId: string
) {
  lastLoadedGames = [];
  renderLobby(document, "hidden");
  setPickerVisible(true);
  setHidden("game-select-label", true);
  setHidden("game-select", true);
  setHidden("games-empty", true);
  showSelectedChannel(null);
  setGamesStatus(GAMES_LOADING_MESSAGE);

  if (!guildId && !config.mock) {
    setGamesStatus(GAMES_ERROR_MESSAGE);
    expandSidebarIfCollapsed();
    return;
  }

  try {
    const response = await fetch(
      gamesRequestUrl(config.apiHost, window.location.protocol, {
        fixture: config.mock ? readFixture() : undefined,
        guildId,
      }),
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    let payload: { games?: PickerGame[]; error?: string } = {};
    try {
      payload = (await response.json()) as {
        games?: PickerGame[];
        error?: string;
      };
    } catch {
      payload = {};
    }

    if (!response.ok || !Array.isArray(payload.games)) {
      setGamesStatus(GAMES_ERROR_MESSAGE);
      expandSidebarIfCollapsed();
      return;
    }

    if (payload.games.length === 0) {
      showGamesEmpty();
      return;
    }
    showGamesList(payload.games, config, accessToken, guildId);
  } catch {
    setGamesStatus(GAMES_ERROR_MESSAGE);
    expandSidebarIfCollapsed();
  }
}

function cardImageSrc(config: EmbeddedConfig, imageUrl: unknown): string | null {
  const src = resolveCardImageUrl(
    config.apiHost,
    window.location.protocol,
    imageUrl,
    config.mock
  );
  if (!src || !activeUrlMappings.length) return src;
  return attemptRemap({
    url: new URL(src, window.location.href),
    mappings: activeUrlMappings,
  }).toString();
}

function mappedImageSrc(config: EmbeddedConfig, imageUrl: unknown): string | null {
  const src = cardImageSrc(config, imageUrl);
  return src;
}

function renderCardFace(config: EmbeddedConfig, card: SnapshotCard): HTMLElement {
  const face = document.createElement("div");
  const nameValue = card.name;
  const name =
    typeof nameValue === "string" && nameValue.trim() ? nameValue.trim() : "Card";
  const imageSrc = mappedImageSrc(config, card.imageUrl);
  const glyph = suitGlyph(card.suit);
  const value =
    typeof card.value === "string" && card.value.trim() ? card.value.trim() : "";
  if (imageSrc) {
    face.className = "card-face has-art";
    const img = document.createElement("img");
    img.src = imageSrc;
    img.alt = name;
    img.draggable = false;
    face.append(img);
    const label = document.createElement("span");
    label.className = "card-name card-caption";
    label.textContent = name;
    face.append(label);
    return face;
  }
  if (glyph || value) {
    face.className = `card-face standard-card ${suitColorClass(glyph)}`.trim();
    const buildCorner = (extraClass: string) => {
      const corner = document.createElement("span");
      corner.className = `card-corner ${extraClass}`.trim();
      if (value) {
        const rank = document.createElement("span");
        rank.className = "card-index";
        rank.textContent = value;
        corner.append(rank);
      }
      if (glyph) {
        const cornerPip = document.createElement("span");
        cornerPip.className = "card-corner-pip";
        cornerPip.textContent = glyph;
        corner.append(cornerPip);
      }
      return corner;
    };
    const topCorner = buildCorner("card-corner-top");
    const pip = document.createElement("span");
    pip.className = "card-pip";
    pip.textContent = glyph || "◆";
    const bottomCorner = buildCorner("card-corner-bottom");
    bottomCorner.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "card-name";
    label.textContent = name;
    face.append(topCorner, pip, label, bottomCorner);
    return face;
  }
  face.className = "card-face named-card";
  const label = document.createElement("span");
  label.className = "card-name card-name-full";
  label.textContent = name;
  face.append(label);
  return face;
}

function renderCards(
  config: EmbeddedConfig,
  containerId: string,
  cards: SnapshotCard[] | undefined,
  positions: Map<string, CardOffset>,
  enableInspectNav = false,
  enteringKeys?: Set<string>,
  options?: { draftActions?: boolean; draftActive?: boolean }
) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.replaceChildren();
  const sequence: InspectSequenceItem[] = [];
  const list = asCardList(cards) as SnapshotCard[];
  const keys = enteringKeys?.size ? assignCardKeys(list) : [];
  for (let i = 0; i < list.length; i += 1) {
    const card = list[i];
    const tile = document.createElement("article");
    if (card.pending) {
      tile.className = "card-tile card-pending";
      const face = document.createElement("div");
      face.className = "card-face deck-face card-pending-face";
      const label = document.createElement("span");
      label.className = "card-name pile-label";
      label.textContent = card.name || "Drawing…";
      face.append(label);
      tile.append(face);
      container.append(tile);
      continue;
    }
    const isEntering = Boolean(keys[i] && enteringKeys?.has(keys[i]));
    tile.className = isEntering ? `card-tile ${CARD_ENTERING_CLASS}` : "card-tile";
    const idValue = card.id;
    const cardId =
      typeof idValue === "string" && idValue.trim() ? idValue.trim() : "";
    if (cardId) tile.dataset.cardId = cardId;
    const nameValue = card.name;
    const name =
      typeof nameValue === "string" && nameValue.trim() ? nameValue.trim() : "Card";
    tile.title = name;
    const imageSrc = mappedImageSrc(config, card.imageUrl);
    const face = renderCardFace(config, card);
    if (isEntering) {
      face.addEventListener(
        "animationend",
        (event) => {
          if (event.animationName === "card-enter") {
            tile.classList.remove(CARD_ENTERING_CLASS);
          }
        },
        { once: true }
      );
    }
    tile.append(face);
    enableHoverZoomClamp(tile);
    const handActions = containerId === "hand-cards";
    const draftActions = Boolean(options?.draftActions) || containerId === "draft-cards";
    const draftActive = Boolean(options?.draftActive);
    const dockAboveHand =
      containerId === "board-cards" || containerId === "board-photos";
    if (enableInspectNav) {
      sequence.push({
        card,
        imageSrc,
        tile,
        handActions,
        draftActions,
        draftActive,
        dockAboveHand,
      });
    }
    if (cardId) {
      const openInspect = () =>
        openCardInspect(card, imageSrc, tile, enableInspectNav ? sequence : undefined, {
          handActions,
          draftActions,
          draftActive,
          dockAboveHand,
        });
      const hooks: CardDropHooks = {
        onInspect: openInspect,
      };
      if (handActions) {
        tile.setAttribute("tabindex", "0");
        Object.assign(hooks, handCardDropHooks(card));
        tile.addEventListener("keydown", (event) => {
          if (
            event.repeat ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openInspect();
          }
        });
      } else if (draftActions) {
        tile.setAttribute("tabindex", "0");
        Object.assign(hooks, draftCardDropHooks(card));
        tile.addEventListener("keydown", (event) => {
          if (
            event.repeat ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openInspect();
          }
        });
      } else if (containerId === "board-photos") {
        tile.setAttribute("tabindex", "0");
        tile.addEventListener("keydown", (event) => {
          if (
            event.repeat ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          ) {
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openInspect();
          }
        });
      }
      enableCardDrag(tile, cardId, positions, hooks);
    }
    container.append(tile);
  }
  if (containerId === "hand-cards") {
    applyHandFanLayout(container);
  }
}

function renderBoardPhotos(
  config: EmbeddedConfig,
  hostBoardImages: SnapshotCard[] | undefined,
  gameBoard: SnapshotCard[] | undefined,
  positions: Map<string, CardOffset>
) {
  const display = boardZoneDisplayState(gameBoard, hostBoardImages);
  const photosSection = document.getElementById("board-photos-section");
  const photosHeader = document.getElementById("board-photos-header");
  const boardCardsEl = document.getElementById("board-cards");
  if (photosSection) {
    photosSection.hidden = !display.showPhotosSection;
    photosSection.classList.toggle("is-compact", display.compactPhotos);
  }
  if (photosHeader) {
    photosHeader.hidden = !display.compactPhotos;
  }
  if (boardCardsEl) {
    boardCardsEl.hidden = !display.showBoardCards;
  }
  renderCards(
    config,
    "board-photos",
    display.showPhotosSection ? hostBoardImages : [],
    positions,
    true
  );
}

function appendPlayerChip(
  config: EmbeddedConfig,
  parent: HTMLElement,
  player: OtherPlayer,
  showTricks = false,
  draftByUserId?: Map<string, SnapshotDraftPlayer>
) {
  const isActiveTurn = Boolean(player.isActiveTurn);
  const chip = document.createElement("article");
  chip.className = `player-chip${player.isYou ? " is-you" : ""}${
    isActiveTurn ? " is-active-turn" : ""
  }`;
  const userId =
    typeof player.userId === "string" && player.userId.trim()
      ? player.userId.trim()
      : "";
  if (userId) chip.dataset.userId = userId;
  const name =
    typeof player.name === "string" && player.name.trim()
      ? player.name.trim()
      : "Player";
  if (isActiveTurn) {
    const badge = document.createElement("span");
    badge.className = "player-turn-badge";
    badge.textContent = "▶ Turn";
    chip.append(badge);
  }
  const avatarSrc = mappedImageSrc(config, player.avatarUrl);
  if (avatarSrc) {
    const img = document.createElement("img");
    img.className = "player-avatar";
    img.src = avatarSrc;
    img.alt = name;
    chip.append(img);
  } else {
    const initials = document.createElement("div");
    initials.className = "player-initials";
    initials.textContent = initialsFromName(name);
    chip.append(initials);
  }
  const nameEl = document.createElement("div");
  nameEl.className = "player-name";
  nameEl.textContent = name;
  const countEl = document.createElement("div");
  countEl.className = "player-count";
  countEl.textContent = handCountLabel(player.handCount);
  chip.append(nameEl, countEl);
  const draftEntry = userId ? draftByUserId?.get(userId) : undefined;
  if (draftEntry) {
    const picked = draftEntry.status === "picked";
    const draftBadge = document.createElement("span");
    draftBadge.className = `player-draft-badge ${picked ? "is-picked" : "is-waiting"}`;
    draftBadge.textContent = draftBadgeText(draftEntry);
    draftBadge.title = picked
      ? `Picked · ${draftEntry.draftCount ?? 0} left in draft pack`
      : `Waiting · ${draftEntry.draftCount ?? 0} left in draft pack`;
    chip.append(draftBadge);
  }
  if (showTricks || Number(player.tricksWon) > 0) {
    const tricksEl = document.createElement("div");
    tricksEl.className = "player-tricks";
    tricksEl.textContent = tricksCountLabel(player.tricksWon);
    chip.append(tricksEl);
  }
  parent.append(chip);
}

function renderOtherPlayers(
  config: EmbeddedConfig,
  players: OtherPlayer[] | undefined,
  teams?: StatusTeam[],
  showTricks = false,
  draft?: SnapshotDraft
) {
  const row = document.getElementById("other-players");
  const list = document.getElementById("other-players-list");
  if (!row || !list) return;
  list.replaceChildren();
  const seated = tablePlayersInSeatOrder(players);
  lastSeatedPlayers = seated;
  if (!seated.length) {
    list.classList.remove("has-teams");
    row.hidden = true;
    return;
  }
  let draftByUserId: Map<string, SnapshotDraftPlayer> | undefined;
  if (draft?.active && Array.isArray(draft.players)) {
    draftByUserId = new Map();
    for (const entry of draft.players) {
      const uid = String(entry?.userId || "").trim();
      if (uid) draftByUserId.set(uid, entry);
    }
  }
  const groups = groupPlayersByTeam(seated, teams);
  if (!groups) {
    list.classList.remove("has-teams");
    for (const player of seated) {
      appendPlayerChip(config, list, player, showTricks, draftByUserId);
    }
  } else {
    list.classList.add("has-teams");
    for (const group of groups) {
      const block = document.createElement("section");
      block.className = `player-team-group${group.unassigned ? " is-unassigned" : ""}`;
      if (group.color) {
        block.style.borderColor = group.color;
      }
      const label = document.createElement("h3");
      label.className = "player-team-label";
      label.textContent = group.label;
      const members = document.createElement("div");
      members.className = "player-team-members";
      for (const player of group.players) {
        appendPlayerChip(config, members, player, showTricks, draftByUserId);
      }
      block.append(label, members);
      list.append(block);
    }
  }
  row.hidden = false;
}

function deckDisplayName(deck: SnapshotDeck): string {
  return typeof deck.name === "string" && deck.name.trim() ? deck.name.trim() : "Deck";
}

function renderDeckActions(deck: SnapshotDeck): HTMLDivElement {
  const actions = document.createElement("div");
  actions.className = "deck-actions";
  const deckName = deckDisplayName(deck);
  for (const action of deckActionsFor(deck)) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "deck-action";
    button.dataset.deckAction = action.id;
    button.dataset.deckName = deckName;
    button.textContent = action.label;
    button.disabled = action.id !== "review" && actionInFlight;
    button.addEventListener("click", onDeckActionButtonClick);
    actions.append(button);
  }
  return actions;
}

function renderPileTile(
  config: EmbeddedConfig,
  deck: SnapshotDeck,
  kind: "draw" | "discard"
): HTMLElement {
  const discard = kind === "discard";
  const tile = document.createElement("article");
  tile.className = discard ? "deck-tile discard-tile" : "deck-tile";
  const deckName = deckDisplayName(deck);
  tile.title = discard ? `${deckName} discard` : deckName;
  tile.dataset.deckName = deckName;
  const empty = discard ? isPileEmpty(deck.discard) : isPileEmpty(deck.remaining);
  const face = document.createElement("div");
  face.className = `${
    discard ? "card-face deck-face discard-face" : "card-face deck-face"
  }${empty ? " pile-empty" : " pile-stacked"}`;
  if (!empty) {
    applyPileBackImage(face, mappedImageSrc(config, deck.backImageUrl));
  }
  if (discard) {
    const overlay = document.createElement("div");
    overlay.className = "discard-overlay";
    const deckLabel = document.createElement("span");
    deckLabel.className = "discard-deck-name pile-label";
    deckLabel.textContent = deckName;
    const title = document.createElement("span");
    title.className = "discard-title pile-label";
    title.textContent = "Discard";
    const count = document.createElement("span");
    count.className = "discard-count pile-label";
    count.textContent = handCountLabel(deck.discard);
    overlay.append(deckLabel, title, count);
    face.append(overlay);
    tile.append(face);
  } else {
    const name = document.createElement("span");
    name.className = "deck-name pile-label";
    name.textContent = deckName;
    const count = document.createElement("span");
    count.className = "deck-count pile-label";
    count.textContent = deckCountLabel(deck.remaining, deck.total);
    face.append(name, count);
    tile.append(face, renderDeckActions(deck));
    tile.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(".deck-action")) return;
      toggleDeckActionsTile(document.getElementById("decks"), tile);
    });
  }
  return tile;
}

function renderDeckTile(config: EmbeddedConfig, deck: SnapshotDeck): HTMLElement {
  return renderPileTile(config, deck, "draw");
}

function renderDiscardTile(config: EmbeddedConfig, deck: SnapshotDeck): HTMLElement {
  return renderPileTile(config, deck, "discard");
}

function syncDeckNav(total: number) {
  const show = deckNavNeeded(total);
  for (const id of ["deck-nav-prev", "deck-nav-next"]) {
    const button = document.getElementById(id) as HTMLButtonElement | null;
    if (!button) continue;
    button.hidden = !show;
    button.disabled = actionInFlight || !show;
  }
}

function onDeckNavClick(event: Event) {
  event.preventDefault();
  if (actionInFlight || !lastDeckRender) return;
  const target = event.currentTarget as HTMLElement | null;
  const direction = deckNavDirectionFromDataset(target?.dataset?.deckNav);
  target?.blur?.();
  if (!direction) return;
  deckWindowStartIndex = rotateDeckWindow(
    deckWindowStartIndex,
    lastDeckRender.decks.length,
    direction
  );
  renderDecks(lastDeckRender.config, lastDeckRender.decks);
}

function bindDeckNav() {
  if (deckNavBound) return;
  deckNavBound = true;
  document.getElementById("deck-nav-prev")?.addEventListener("click", onDeckNavClick);
  document.getElementById("deck-nav-next")?.addEventListener("click", onDeckNavClick);
}

function bindDeckActionDismiss() {
  if (deckActionDismissBound) return;
  deckActionDismissBound = true;
  document.addEventListener("pointerdown", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.(".deck-tile:not(.discard-tile)")) return;
    clearOpenDeckActions(document.getElementById("decks"));
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    clearOpenDeckActions(document.getElementById("decks"));
  });
}

function renderDecks(config: EmbeddedConfig, decks: SnapshotDeck[] | undefined) {
  bindDeckNav();
  bindDeckActionDismiss();
  const list = asRecordList<SnapshotDeck>(decks);
  lastDeckRender = { config, decks: list };
  deckWindowStartIndex = deckWindowStart(deckWindowStartIndex, list.length);
  const shown = visibleDecks(list, deckWindowStartIndex);
  const deckBox = document.getElementById("decks");
  const discardBox = document.getElementById("discards");
  if (deckBox) {
    deckBox.replaceChildren();
    for (const deck of shown) deckBox.append(renderDeckTile(config, deck));
  }
  if (discardBox) {
    discardBox.replaceChildren();
    for (const deck of shown) discardBox.append(renderDiscardTile(config, deck));
  }
  syncDeckNav(list.length);
}

function appendStatusLines(parent: HTMLElement, lines: string[]) {
  for (const line of lines) {
    if (!line) continue;
    const p = document.createElement("p");
    p.className = "status-line";
    p.textContent = line;
    parent.append(p);
  }
}

function triggerNextTurn() {
  const session = activeSession;
  if (!session || actionInFlight || isEditingSidebarBlock()) return;
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  void submitTurnAction(
    visualNextTurnBody({
      channelId,
      guildId,
      fixture: session.config.mock ? readFixture() : undefined,
    })
  );
}

function renderGameStatus(
  status: GameStatus | undefined,
  fallbackName: string,
  highlightKeys: Set<string> = new Set(),
  showTricks = false,
  draft?: SnapshotDraft
) {
  const root = document.getElementById("game-status");
  if (!root) return;
  root.replaceChildren();
  const data: GameStatus = status && typeof status === "object" ? status : {};
  if (!data.gameName && fallbackName) data.gameName = fallbackName;
  if (data.reverseOrder) {
    const flag = document.createElement("p");
    flag.className = "status-flag";
    flag.textContent = "Turn order reversed";
    root.append(flag);
  }

  const players = asRecordList<StatusPlayer>(data.players);
  playerScoreBlock = null;
  if (players.length) {
    const block = renderPlayerScoreBlock(players, {
      onSave: submitScoreEdits,
      onSaveOrder: submitOrderEdits,
      onSetTurn: (targetUserId) => {
        const session = activeSession;
        if (!session) return;
        const channelId = liveSelectedChannelId(session.config.channelId);
        const guildId = session.guildId || session.config.guildId;
        void submitTurnAction(
          visualSetTurnBody({
            targetUserId,
            channelId,
            guildId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        );
      },
      onNextTurn: triggerNextTurn,
      onEditingChange: (editing) => {
        sidebarController?.setNextTurnDisabled(actionInFlight || editing);
      },
      showTricks,
      draftActive: Boolean(draft?.active),
      draftPlayers: draft?.players,
    });
    playerScoreBlock = block;
    if (actionInFlight) block.setSaving(true);
    root.append(block);
  }
  sidebarController?.setNextTurnDisabled(actionInFlight);

  const tokens = asRecordList<StatusToken>(data.tokens);
  if (tokens.length) {
    const block = document.createElement("section");
    block.className = "status-block";
    const heading = document.createElement("h3");
    heading.textContent = "Token supply";
    block.append(heading);
    appendStatusLines(
      block,
      tokens.map((token) => {
        const cap = token.cap == null ? "N/A" : String(token.cap);
        const available = token.available == null ? "∞" : token.available;
        return `${token.name}: Circulation ${token.circulation} · Cap ${cap} · Available ${available}`;
      })
    );
    root.append(block);
  }

  const piles = asRecordList<StatusPile>(data.globalPiles);
  if (piles.length) {
    const block = document.createElement("section");
    block.className = "status-block";
    const heading = document.createElement("h3");
    heading.textContent = "Card piles";
    block.append(heading);
    appendStatusLines(
      block,
      piles.map((pile) => {
        const secret = pile.isSecret ? "🔒 " : "";
        const top = pile.topCardName ? ` · Top: ${pile.topCardName}` : "";
        return `${secret}${pile.name}: ${pile.count ?? 0} cards${top}`;
      })
    );
    root.append(block);
  }

  const history = asRecordList<StatusHistory>(data.history);
  if (history.length) {
    const block = document.createElement("details");
    block.className = "status-block sidebar-disclosure status-history-disclosure";
    block.dataset.section = "recent-activity";
    block.open = recentActivityOpen;
    block.addEventListener("toggle", () => {
      recentActivityOpen = block.open;
    });
    const summary = document.createElement("summary");
    summary.className = "sidebar-disclosure-summary";
    const title = document.createElement("span");
    title.textContent = "Recent Activity";
    const count = document.createElement("span");
    count.className = "sidebar-disclosure-count";
    count.textContent = String(history.length);
    summary.append(title, count);
    block.append(summary);
    const list = document.createElement("ul");
    list.className = "status-history";
    for (const entry of history) {
      const item = document.createElement("li");
      const key = historyEntryKey(entry);
      if (key) item.dataset.historyKey = key;
      if (key && highlightKeys.has(key)) {
        item.className = HISTORY_CHANGED_CLASS;
      }
      item.textContent = entry.summary || "";
      list.append(item);
    }
    block.append(list);
    root.append(block);
  }
  root.hidden = false;
}

function scheduleHistoryFlashClear(root: HTMLElement | null) {
  if (historyFlashTimer != null) clearTimeout(historyFlashTimer);
  historyFlashTimer = window.setTimeout(() => {
    historyFlashTimer = null;
    clearHistoryFlash(root);
  }, HISTORY_FLASH_MS);
}

function scheduleCardEntranceClear(root: HTMLElement | null) {
  if (cardEnterTimer != null) clearTimeout(cardEnterTimer);
  cardEnterTimer = window.setTimeout(() => {
    cardEnterTimer = null;
    clearCardEntrance(root);
  }, CARD_ENTER_MS);
}

function snapshotErrorMessage(error: string | undefined, status: number): string {
  if (error === "no_game" || status === 404) {
    return "No game for that channel.";
  }
  if (error === "not_a_player" || status === 403) {
    return "You're not a player in this game.";
  }
  return "Could not load the game snapshot.";
}

async function loadSnapshot(
  config: EmbeddedConfig,
  accessToken: string,
  ids: { channelId: string; guildId: string },
  options: { silent?: boolean } = {}
): Promise<SnapshotRefreshResult> {
  const silent = Boolean(options.silent);
  const outcome = await snapshotLoader.load(
    ids.channelId,
    async (signal) => {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
      };
      if (silent && appliedVersion) {
        headers["If-None-Match"] = etagFromVersion(appliedVersion);
      }
      const response = await fetch(
        snapshotRequestUrl(config.apiHost, window.location.protocol, {
          fixture: config.mock ? readFixture() : undefined,
          channelId: ids.channelId,
          guildId: ids.guildId,
        }),
        {
          headers,
          signal,
        }
      );
      if (response.status === 304) {
        return {
          ok: true,
          status: 304,
          payload: { channelId: ids.channelId },
        };
      }
      let payload: GameSnapshot = {};
      try {
        payload = (await response.json()) as GameSnapshot;
      } catch {
        payload = {};
      }
      return { ok: response.ok, status: response.status, payload };
    },
    () => liveSelectedChannelId(ids.channelId)
  );

  // Aborted or superseded requests must not render and must not show errors.
  if (
    outcome.status === "aborted" ||
    outcome.status === "stale" ||
    outcome.status === "cleared"
  ) {
    return { kind: "failed" };
  }

  if (outcome.status === "failed") {
    if (!silent) {
      setTableVisible(false);
      setSnapshotStatus(snapshotErrorMessage(undefined, 0));
      expandSidebarIfCollapsed();
    }
    return { kind: "failed" };
  }

  if (outcome.result.status === 304) {
    return { kind: "unchanged" };
  }

  const payload = outcome.result.payload as GameSnapshot;
  if (liveSelectedChannelId(ids.channelId) !== ids.channelId) {
    return { kind: "failed" };
  }
  if (
    typeof payload.channelId === "string" &&
    payload.channelId.trim() &&
    payload.channelId !== ids.channelId
  ) {
    return { kind: "failed" };
  }

  if (outcome.status === "error") {
    const gone =
      outcome.result.status === 404 || outcome.result.status === 403;
    if (!silent || gone) {
      setTableVisible(false);
      setSnapshotStatus(snapshotErrorMessage(payload.error, outcome.result.status));
      expandSidebarIfCollapsed();
      stopSnapshotPolling();
    }
    return { kind: "failed" };
  }

  return applySnapshot(config, payload)
    ? { kind: "painted" }
    : { kind: "deferred" };
}

function applySnapshot(
  config: EmbeddedConfig,
  payload: GameSnapshot,
  options: { optimistic?: boolean; force?: boolean } = {}
): boolean {
  const optimistic = Boolean(options.optimistic);
  const force = Boolean(options.force);
  const incomingChannelId =
    typeof payload.channelId === "string" ? payload.channelId.trim() : "";
  if (incomingChannelId && incomingChannelId !== appliedChannelId) {
    clearScoreEditLock(document);
    deckReviewDialog?.close();
  }
  if (!optimistic && !force && isSnapshotPollBlocked(document)) {
    pendingSnapshot = { config, payload };
    return false;
  }
  pendingSnapshot = null;
  setTableStale(false);
  setSnapshotStatus(null);
  closeCardInspect();
  if (payload.channelPosted !== false) setActionNotice(null);
  const channelId = incomingChannelId;
  const sameChannel = Boolean(channelId && channelId === appliedChannelId);
  const history = asRecordList<StatusHistory>(payload.status?.history);
  const nextKeys = history.map((entry) => historyEntryKey(entry)).filter(Boolean);
  const highlightKeys =
    !optimistic && sameChannel
      ? newHistoryKeys(appliedHistoryKeys, history)
      : new Set<string>();
  const animateCardEntrance = preferencesController
    ? preferencesController.shouldAnimateCardEntrance()
    : true;
  const enteringCards =
    !optimistic && sameChannel && animateCardEntrance
      ? newZoneCardKeys(appliedCardKeys, payload, optimisticCardKeys)
      : {
          board: new Set<string>(),
          playArea: new Set<string>(),
          hand: new Set<string>(),
        };
  if (optimistic) {
    optimisticCardKeys = captureZoneCardKeys(payload);
  } else {
    if (channelId !== appliedChannelId) {
      cardPositions = new Map();
      deckWindowStartIndex = 0;
      lastCustomDiceSignature = "";
      selectedDicePoolId = null;
      clearDicePoolRollAnimation();
      clearRecentDiceRolls();
      diceRollSeq += 1;
      pendingDiceResult = null;
      setDiceResult(null);
      setDiceError(null);
      diceScene?.clear();
    }
    appliedChannelId = channelId;
    appliedHistoryKeys = nextKeys;
    appliedCardKeys = captureZoneCardKeys(payload);
    optimisticCardKeys = null;
    if (typeof payload.version === "string" && payload.version.trim()) {
      appliedVersion = payload.version.trim();
    }
    lastAuthoritativeSnapshot = { config, payload };
  }
  const sidePanel = document.getElementById("side-panel");
  const statusRoot = document.getElementById("game-status");
  const historyList = statusRoot?.querySelector(".status-history");
  const sideScroll = captureScrollTop(sidePanel);
  const statusScroll = captureScrollTop(statusRoot);
  const historyScroll = captureScrollTop(historyList);
  const showTricks = Boolean(payload.tricks?.active);
  const draftActive = Boolean(payload.draft?.active);
  renderGameChannelLink(payload.guildId || config.guildId, payload.channelId);
  renderGameStatus(
    payload.status,
    payload.gameName || "",
    highlightKeys,
    showTricks,
    payload.draft
  );
  sidebarController?.updateRailState({
    players: asRecordList<StatusPlayer>(payload.status?.players),
    otherPlayers: payload.otherPlayers,
    resolveAvatarSrc: (url) => mappedImageSrc(config, url),
  });
  renderOtherPlayers(
    config,
    payload.otherPlayers,
    payload.status?.teams,
    showTricks,
    payload.draft
  );
  renderTrickControls(payload.tricks);
  renderCustomDiceDropdown(payload.customDice);
  renderDicePoolTray(asRecordList<SnapshotDicePool>(payload.dicePools));
  renderReferenceSheets(
    config,
    asRecordList<SnapshotReferenceSheet>(payload.referenceSheets)
  );
  renderDecks(config, payload.decks);
  renderBoardPhotos(
    config,
    payload.hostBoardImages,
    payload.gameBoard,
    cardPositions
  );
  renderCards(
    config,
    "board-cards",
    payload.gameBoard,
    cardPositions,
    false,
    enteringCards.board
  );
  renderCards(
    config,
    "play-area-cards",
    payload.playArea,
    cardPositions,
    true,
    enteringCards.playArea
  );
  renderDraftZone(config, payload.draft, payload.otherPlayers);
  renderCards(
    config,
    "hand-cards",
    payload.hand,
    cardPositions,
    true,
    enteringCards.hand,
    { draftActive }
  );
  restoreScrollTop(document.getElementById("side-panel"), sideScroll);
  restoreScrollTop(document.getElementById("game-status"), statusScroll);
  restoreScrollTop(
    document.getElementById("game-status")?.querySelector(".status-history"),
    historyScroll
  );
  if (!optimistic) {
    scheduleHistoryFlashClear(document.getElementById("game-status"));
    if (
      enteringCards.board.size ||
      enteringCards.playArea.size ||
      enteringCards.hand.size
    ) {
      scheduleCardEntranceClear(document.getElementById("table"));
    } else if (cardEnterTimer != null) {
      clearTimeout(cardEnterTimer);
      cardEnterTimer = null;
    }
  }
  setTableVisible(true);
  applyHandFanLayout(document.getElementById("hand-cards"));
  if (!optimistic) {
    startSnapshotPolling(appliedVersion);
  }
  return true;
}

let lastCustomDiceSignature = "";
let lastReferenceSheetsSignature = "";

function renderReferenceSheets(
  config: EmbeddedConfig,
  rawSheets: SnapshotReferenceSheet[] | undefined
) {
  const listEl = document.getElementById("reference-list");
  const emptyEl = document.getElementById("reference-empty");
  const sheets = Array.isArray(rawSheets) ? rawSheets : [];

  const normalized: Array<{ id: string; title: string; imageSrc: string }> = [];
  for (let i = 0; i < sheets.length; i += 1) {
    const sheet = sheets[i];
    const title = typeof sheet?.title === "string" ? sheet.title.trim() : "";
    const rawImg =
      typeof sheet?.imageUrl === "string" && sheet.imageUrl.trim()
        ? sheet.imageUrl.trim()
        : "";
    if (!title || !rawImg) continue;
    const imageSrc = cardImageSrc(config, rawImg);
    if (!imageSrc) continue;
    const id =
      typeof sheet?.id === "string" && sheet.id.trim()
        ? sheet.id.trim()
        : `sheet-${i}`;
    normalized.push({ id, title, imageSrc });
  }

  utilityDrawer?.setReferenceCount(normalized.length);

  if (!listEl) return;

  const signature = JSON.stringify(
    normalized.map((sheet) => [sheet.id, sheet.title, sheet.imageSrc])
  );
  if (signature === lastReferenceSheetsSignature) {
    if (emptyEl) emptyEl.hidden = normalized.length > 0;
    return;
  }
  lastReferenceSheetsSignature = signature;

  listEl.replaceChildren();

  if (normalized.length === 0) {
    if (emptyEl) emptyEl.hidden = false;
    return;
  }

  if (emptyEl) emptyEl.hidden = true;

  const sequence: InspectSequenceItem[] = [];
  const fragment = document.createDocumentFragment();

  for (const sheet of normalized) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "reference-item";
    button.dataset.refSheetId = sheet.id;
    button.setAttribute("aria-label", `Expand reference sheet: ${sheet.title}`);

    const thumbWrap = document.createElement("span");
    thumbWrap.className = "reference-thumb-wrap";

    const img = document.createElement("img");
    img.className = "reference-thumb";
    img.src = sheet.imageSrc;
    img.alt = sheet.title;
    img.loading = "lazy";
    img.decoding = "async";
    img.draggable = false;

    const titleEl = document.createElement("span");
    titleEl.className = "reference-title";
    titleEl.textContent = sheet.title;

    thumbWrap.appendChild(img);
    button.append(thumbWrap, titleEl);

    const card: InspectableCard = {
      id: `${REFERENCE_SHEET_ID_PREFIX}${sheet.id}`,
      name: sheet.title,
    };
    const item: InspectSequenceItem = {
      card,
      imageSrc: sheet.imageSrc,
      tile: button,
    };
    sequence.push(item);

    button.addEventListener("click", () => {
      openCardInspect(item.card, item.imageSrc, item.tile, sequence);
    });

    fragment.appendChild(button);
  }

  listEl.appendChild(fragment);
}

function clearDicePoolRollAnimation() {
  if (rollingDicePoolTimer != null) {
    clearTimeout(rollingDicePoolTimer);
    rollingDicePoolTimer = null;
  }
  rollingDicePoolId = null;
  rollingDicePoolDieIds = null;
}

function renderDicePoolTray(pools: SnapshotDicePool[]) {
  lastDicePools = Array.isArray(pools) ? pools : [];
  utilityDrawer?.setDicePoolBadge(lastDicePools.length > 0);
  const root = document.getElementById("dice-pool-tray");
  selectedDicePoolId = renderDicePoolTrayElement(root, lastDicePools, {
    selectedPoolId: selectedDicePoolId,
    busy: actionInFlight,
    rollingPoolId: rollingDicePoolId,
    rollingDieIds: rollingDicePoolDieIds,
    callbacks: {
      onSelectPool: (poolId) => {
        selectedDicePoolId = poolId;
        renderDicePoolTray(lastDicePools);
      },
      onRoll: (poolId) => {
        const session = activeSession;
        if (!session || actionInFlight) return;
        const channelId = liveSelectedChannelId(session.config.channelId);
        const guildId = session.guildId || session.config.guildId;
        void submitDicePoolAction(
          visualDicePoolRollBody({
            poolId,
            channelId,
            guildId,
            fixture: session.config.mock ? readFixture() : undefined,
          }),
          { animatePoolId: poolId }
        );
      },
      onMove: (poolId, dieId) => {
        const session = activeSession;
        if (!session || actionInFlight) return;
        const channelId = liveSelectedChannelId(session.config.channelId);
        const guildId = session.guildId || session.config.guildId;
        void submitDicePoolAction(
          visualDicePoolMoveBody({
            poolId,
            dieId,
            channelId,
            guildId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        );
      },
      onReset: (poolId) => {
        const session = activeSession;
        if (!session || actionInFlight) return;
        const channelId = liveSelectedChannelId(session.config.channelId);
        const guildId = session.guildId || session.config.guildId;
        void submitDicePoolAction(
          visualDicePoolResetBody({
            poolId,
            channelId,
            guildId,
            fixture: session.config.mock ? readFixture() : undefined,
          })
        );
      },
    },
  });
}

async function submitDicePoolAction(
  body: Record<string, string>,
  options: { animatePoolId?: string } = {}
) {
  const session = activeSession;
  if (!session) return;
  if (actionInFlight) {
    setActionNotice(ACTION_IN_FLIGHT_NOTICE);
    return;
  }
  const channelId = body.channelId || "";
  const requestId = newActionRequestId();
  setDeckActionsLocked(true);
  const stillThisGame = () =>
    activeSession === session &&
    liveSelectedChannelId(session.config.channelId) === channelId;
  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...body, requestId }),
      }
    );
    let payload: GameSnapshot & {
      message?: string;
      error?: string;
      channelPosted?: boolean;
      rolledDice?: Array<{ id?: string; label?: string; value?: string | number | null }>;
    } = {};
    try {
      payload = (await response.json()) as GameSnapshot & {
        message?: string;
        error?: string;
        channelPosted?: boolean;
        rolledDice?: Array<{ id?: string; label?: string; value?: string | number | null }>;
      };
    } catch {
      payload = {};
    }
    if (!response.ok) {
      if (stillThisGame()) {
        setActionNotice(visualActionErrorMessage(payload.error, payload.message));
      }
      return;
    }
    if (!stillThisGame()) return;
    if (options.animatePoolId && Array.isArray(payload.rolledDice) && payload.rolledDice.length > 0) {
      clearDicePoolRollAnimation();
      rollingDicePoolId = options.animatePoolId;
      rollingDicePoolDieIds = new Set(
        payload.rolledDice
          .map((d) => (typeof d?.id === "string" ? d.id : ""))
          .filter(Boolean)
      );
      rollingDicePoolTimer = window.setTimeout(() => {
        clearDicePoolRollAnimation();
        renderDicePoolTray(lastDicePools);
      }, 550);
      const poolMatch = asRecordList<SnapshotDicePool>(payload.dicePools).find(
        (pool) => pool.id === options.animatePoolId
      );
      const poolLabel = poolMatch?.name?.trim() || "Dice Pool";
      const rolledValues = payload.rolledDice
        .map((die) => {
          if (die?.value != null && String(die.value).trim()) {
            return String(die.value).trim();
          }
          const matched = poolMatch?.dice?.find((d) => d.id === die?.id);
          return matched?.value != null && String(matched.value).trim()
            ? String(matched.value).trim()
            : "";
        })
        .filter(Boolean);
      if (rolledValues.length > 0) {
        recordRecentDiceRoll(`${poolLabel}: ${rolledValues.join(", ")}`);
      }
    }
    applySnapshot(session.config, payload);
    setActionNotice(
      payload.channelPosted === false ? CHANNEL_POST_FAILED_NOTICE : null
    );
  } catch {
    if (stillThisGame()) {
      setActionNotice(visualActionErrorMessage("action_failed"));
    }
  } finally {
    setDeckActionsLocked(false);
  }
}

function renderCustomDiceDropdown(rawCustomDice: unknown) {
  const form = document.getElementById("dice-custom-die-form");
  const select = document.getElementById(
    "dice-custom-select"
  ) as HTMLSelectElement | null;
  if (!form || !select) return;
  lastCustomDiceSignature = syncCustomDiceSelect(
    form,
    select,
    rawCustomDice,
    lastCustomDiceSignature,
    () => document.createElement("option")
  );
}

function setDiceButtonsDisabled(disabled: boolean) {
  const controls = document.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
    "#dice-buttons .die-btn, #dice-expression-submit, #dice-custom-submit, #dice-custom-select"
  );
  for (const control of controls) {
    control.disabled = disabled;
  }
}

function setDiceError(
  text: string | null,
  invalidControl?: HTMLElement | null
) {
  const el = document.getElementById("dice-error");
  const value = typeof text === "string" ? text.trim() : "";
  if (el) {
    el.textContent = value;
    el.hidden = !value;
  }
  const controls = document.querySelectorAll<HTMLElement>(
    "#dice-expression-input, #dice-multiplier-input, #dice-custom-select"
  );
  for (const control of controls) {
    if (value && control === invalidControl) {
      control.setAttribute("aria-invalid", "true");
    } else {
      control.removeAttribute("aria-invalid");
    }
  }
  if (value) {
    diceRollSeq += 1;
    setDiceResult(null);
  }
}

function renderRecentDiceRolls() {
  const section = document.getElementById("dice-recent-rolls");
  const list = document.getElementById("dice-recent-list");
  if (!section || !list) return;
  list.replaceChildren();
  if (recentDiceRolls.length === 0) {
    section.hidden = true;
    return;
  }
  for (const entry of recentDiceRolls) {
    const li = document.createElement("li");
    li.className = "dice-recent-item";
    li.textContent = entry;
    list.append(li);
  }
  section.hidden = false;
}

function recordRecentDiceRoll(summary: string) {
  const clean = summary.trim();
  if (!clean) return;
  recentDiceRolls = [clean, ...recentDiceRolls].slice(0, MAX_RECENT_DICE_ROLLS);
  renderRecentDiceRolls();
}

function clearRecentDiceRolls() {
  recentDiceRolls = [];
  renderRecentDiceRolls();
}

function applyDiceBarPinned(pinned: boolean) {
  const toolbar = document.getElementById("dice-toolbar");
  const tableTopRow = document.querySelector(".table-top-row");
  const drawerSlot = document.getElementById("utility-dice-slot");
  const pinnedNote = document.getElementById("dice-pinned-note");

  if (toolbar) {
    if (pinned && tableTopRow) {
      tableTopRow.append(toolbar);
    } else if (!pinned && drawerSlot) {
      drawerSlot.append(toolbar);
    }
  }
  if (pinnedNote) {
    pinnedNote.hidden = !pinned;
  }
}

function resolveFeedbackChannelLabel(): string {
  const selectedEl = document.getElementById("selected-channel");
  const selectedText = selectedEl?.textContent?.trim() || "";
  if (selectedText) return selectedText;
  const select = document.getElementById(
    "game-select"
  ) as HTMLSelectElement | null;
  const optionText = select?.selectedOptions?.[0]?.textContent?.trim() || "";
  if (select?.value && optionText) return optionText;
  const snapshotName = lastAuthoritativeSnapshot?.payload?.gameName?.trim() || "";
  if (snapshotName) return snapshotName;
  return "";
}

function updateFeedbackContext() {
  if (!feedbackDrawer) return;
  const channelId =
    appliedChannelId ||
    (activeSession ? liveSelectedChannelId(activeSession.config.channelId) : "");
  feedbackDrawer.setContext({
    channelLabel: resolveFeedbackChannelLabel(),
    channelId,
    viewportWidth: typeof window !== "undefined" ? window.innerWidth : null,
    viewportHeight: typeof window !== "undefined" ? window.innerHeight : null,
    snapshotVersion: appliedVersion || null,
  });
}

function setDiceResult(text: string | null) {
  const el = document.getElementById("dice-result");
  if (!el) return;
  if (diceResultTimer != null) {
    window.clearTimeout(diceResultTimer);
    diceResultTimer = null;
  }
  const value = typeof text === "string" ? text.trim() : "";
  if (!value) {
    el.textContent = "";
    el.hidden = true;
    return;
  }
  setDiceError(null);
  el.textContent = value;
  el.hidden = false;
  diceResultTimer = window.setTimeout(() => {
    diceResultTimer = null;
    el.hidden = true;
    el.textContent = "";
  }, 6000);
}

let diceScenePromise: Promise<DiceSceneController | null> | null = null;

async function ensureDiceScene(): Promise<DiceSceneController | null> {
  if (diceScene) return diceScene;
  const stage = document.getElementById("dice-stage");
  if (!stage) return null;
  if (!diceScenePromise) {
    diceScenePromise = import("./diceScene")
      .then(({ DiceSceneController: Controller }) => {
        const controller = new Controller(stage);
        diceScene = controller;
        window.addEventListener("resize", () => {
          diceScene?.resize();
        });
        return controller;
      })
      .catch(() => {
        diceScenePromise = null;
        return null;
      });
  }
  return diceScenePromise;
}

async function submitDiceRoll(
  request:
    | { sides: StandardDieSides }
    | { expression: string }
    | { customDie: string },
  source: DiceRollSource
) {
  if (diceRollInFlight || !activeSession) return;
  const session = activeSession;
  const channelId = liveSelectedChannelId(session.config.channelId);
  const guildId = session.guildId || session.config.guildId;
  if (!channelId || !guildId) {
    setDiceError(ACTION_ERROR_MESSAGES.missing_channel);
    return;
  }

  setDiceError(null);
  diceRollInFlight = true;
  setDiceButtonsDisabled(true);
  const rollToken = ++diceRollSeq;
  pendingDiceResult = null;

  try {
    const response = await fetch(
      actionRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify(
          visualRollActionBody({
            ...request,
            channelId,
            guildId,
            requestId: newActionRequestId(),
            fixture: session.config.mock ? readFixture() : undefined,
          })
        ),
      }
    );
    const parsed = await readVisualRollResponse(response);
    if (rollToken !== diceRollSeq) return;
    if (parsed.kind === "http_error") {
      const invalidId = invalidDiceControlForError(source, parsed.payload.error);
      setDiceError(
        visualActionErrorMessage(
          parsed.payload.error,
          typeof parsed.payload.message === "string" ? parsed.payload.message : null
        ),
        invalidId ? document.getElementById(invalidId) : null
      );
      return;
    }
    if (parsed.kind === "invalid_body") {
      setDiceError(ACTION_ERROR_MESSAGES.action_failed);
      return;
    }

    setActionNotice(parsed.channelPosted ? null : CHANNEL_POST_FAILED_NOTICE);
    const { roll } = parsed;
    const summary = formatVisualRollSummary(roll);
    recordRecentDiceRoll(summary);
    const diceRequests = visualRollDiceRequests(roll);
    const use3dDice = () =>
      preferencesController ? preferencesController.get().dice3d : true;
    if (use3dDice() && diceRequests.length > 0) {
      const scene = await ensureDiceScene();
      if (rollToken !== diceRollSeq) return;
      if (scene && use3dDice()) {
        pendingDiceResult = { token: rollToken, summary };
        scene.rollMany(diceRequests, {
          onLanded: () => {
            if (pendingDiceResult?.token === rollToken) {
              pendingDiceResult = null;
            }
            if (rollToken === diceRollSeq) {
              setDiceResult(summary);
            }
          },
        });
        return;
      }
      diceScene?.clear();
    } else {
      diceScene?.clear();
    }
    setDiceResult(summary);
  } catch {
    if (rollToken === diceRollSeq) {
      setDiceError(ACTION_ERROR_MESSAGES.action_failed);
    }
  } finally {
    diceRollInFlight = false;
    setDiceButtonsDisabled(false);
  }
}

function bindDiceToolbar() {
  if (diceToolbarBound) return;
  const root = document.getElementById("dice-buttons");
  if (!root) return;
  diceToolbarBound = true;

  const multiplierInput = document.getElementById(
    "dice-multiplier-input"
  ) as HTMLInputElement | null;
  multiplierInput?.addEventListener("input", () => {
    setDiceError(null);
    const sanitized = sanitizeDiceMultiplierInput(multiplierInput.value);
    if (multiplierInput.value !== sanitized) {
      multiplierInput.value = sanitized;
    }
  });
  multiplierInput?.addEventListener("blur", () => {
    const parsed = parseDiceMultiplier(multiplierInput.value);
    multiplierInput.value = String(parsed ?? DEFAULT_DICE_MULTIPLIER);
  });

  root.addEventListener("click", (event) => {
    if (diceRollInFlight) return;
    const target = event.target as HTMLElement | null;
    const btn = target?.closest<HTMLButtonElement>("button.die-btn");
    if (!btn) return;
    const sides = dieSidesFromDataset(btn.dataset.dieSides);
    if (sides == null) return;
    let multiplier = DEFAULT_DICE_MULTIPLIER;
    if (multiplierInput) {
      const raw = multiplierInput.value.trim();
      if (!raw) {
        multiplierInput.value = String(DEFAULT_DICE_MULTIPLIER);
      } else {
        const parsed = parseDiceMultiplier(raw);
        if (parsed == null) {
          setDiceError(ACTION_ERROR_MESSAGES.invalid_dice_multiplier, multiplierInput);
          multiplierInput.focus();
          return;
        }
        multiplier = parsed;
        multiplierInput.value = String(parsed);
      }
    }
    void submitDiceRoll(dieButtonRollRequest(sides, multiplier), "die_button");
  });

  const form = document.getElementById("dice-custom-form");
  const input = document.getElementById(
    "dice-expression-input"
  ) as HTMLInputElement | null;
  input?.addEventListener("input", () => {
    setDiceError(null);
  });
  form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (diceRollInFlight) return;
    const expression = input?.value.trim() ?? "";
    if (!expression) {
      setDiceError(ACTION_ERROR_MESSAGES.invalid_roll_expression, input);
      input?.focus();
      return;
    }
    void submitDiceRoll({ expression }, "expression");
  });

  const customDieForm = document.getElementById("dice-custom-die-form");
  const customDieSelect = document.getElementById(
    "dice-custom-select"
  ) as HTMLSelectElement | null;
  customDieSelect?.addEventListener("change", () => {
    setDiceError(null);
  });
  customDieForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (diceRollInFlight) return;
    const customDie = customDieSelect?.value.trim() ?? "";
    if (!customDie) {
      setDiceError(ACTION_ERROR_MESSAGES.invalid_custom_die, customDieSelect);
      customDieSelect?.focus();
      return;
    }
    void submitDiceRoll({ customDie }, "custom_die");
  });
}

async function submitVisualSuggestion(text: string): Promise<FeedbackSubmitResult> {
  const session = activeSession;
  if (!session) {
    return { ok: false, message: feedbackErrorMessage("unauthorized") };
  }
  try {
    updateFeedbackContext();
    const guildId = session.guildId || session.config.guildId || undefined;
    const suggestionWithContext = appendFeedbackContext(
      text,
      feedbackDrawer?.getContextText() ?? ""
    );
    const response = await fetch(
      suggestionsRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          suggestion: suggestionWithContext,
          ...(guildId ? { guildId } : {}),
        }),
      }
    );
    let payload: { ok?: boolean; error?: string; message?: string } = {};
    try {
      payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
    } catch {
      payload = {};
    }
    if (!response.ok || payload.ok !== true) {
      return {
        ok: false,
        message: feedbackErrorMessage(payload.error, payload.message),
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: feedbackErrorMessage("suggestion_failed") };
  }
}

async function submitVisualChatMessage(
  text: string
): Promise<ChatSubmitResult> {
  const session = activeSession;
  if (!session) {
    return { ok: false, message: chatErrorMessage("unauthorized") };
  }
  const channelId = liveSelectedChannelId(session.config.channelId);
  if (!channelId) {
    return { ok: false, message: chatErrorMessage("missing_channel") };
  }
  const guildId = session.guildId || session.config.guildId;
  try {
    const response = await fetch(
      chatRequestUrl(session.config.apiHost, window.location.protocol),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: text,
          channelId,
          ...(guildId ? { guildId } : {}),
          ...(session.config.mock ? { fixture: readFixture() } : {}),
        }),
      }
    );
    let payload: { ok?: boolean; error?: string; message?: string } = {};
    try {
      payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
    } catch {
      payload = {};
    }
    if (!response.ok || payload.ok !== true) {
      return {
        ok: false,
        message: chatErrorMessage(payload.error, payload.message),
      };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: chatErrorMessage("chat_send_failed") };
  }
}

function ensureSidebarAndUtilityBound() {
  if (!sidebarController) {
    sidebarController = bindSidebar(document, {
      onNextTurn: triggerNextTurn,
      onOpenSwitcher: () => {
        setGameSwitcherOpen(true);
        const select = document.getElementById(
          "game-select"
        ) as HTMLSelectElement | null;
        if (select && !select.hidden && !select.disabled) {
          select.focus();
        }
      },
      onCollapsedChange: (collapsed) => {
        if (collapsed) {
          playerScoreBlock?.cancelEditing();
          flushDeferredSnapshot();
        }
        applyHandFanLayout(document.getElementById("hand-cards"));
      },
    });
    const app = document.getElementById("app");
    app?.addEventListener("transitionend", (event) => {
      if (
        event.target === app &&
        event.propertyName === "grid-template-columns"
      ) {
        applyHandFanLayout(document.getElementById("hand-cards"));
      }
    });
  }
  if (!feedbackDrawer) {
    feedbackDrawer = bindFeedbackDrawer(document, submitVisualSuggestion);
  }
  if (!chatDrawer) {
    chatDrawer = bindChatDrawer(document, submitVisualChatMessage);
  }
  if (!utilityDrawer) {
    utilityDrawer = bindUtilityDrawer(document, {
      onTabActivated: (tab) => {
        if (tab === "chat") {
          chatDrawer?.focusInput();
        } else if (tab === "bug") {
          updateFeedbackContext();
          feedbackDrawer?.focusInput();
        }
      },
    });
  }
  if (!preferencesController) {
    preferencesController = bindPreferences(document, {
      onChange: (prefs, prev) => {
        if (!prev || prefs.pinDiceBar !== prev.pinDiceBar) {
          applyDiceBarPinned(prefs.pinDiceBar);
        }
        if (prev && prefs.cardSize !== prev.cardSize) {
          applyHandFanLayout(document.getElementById("hand-cards"));
        }
        if (!prefs.dice3d) {
          const pending = pendingDiceResult;
          pendingDiceResult = null;
          diceScene?.clear();
          if (pending && pending.token === diceRollSeq) {
            setDiceResult(pending.summary);
          }
        }
        if (!prefs.cardAnimations) {
          if (cardEnterTimer != null) {
            clearTimeout(cardEnterTimer);
            cardEnterTimer = null;
          }
          clearCardEntrance(document.getElementById("table"));
        }
      },
    });
  }
  if (!feedbackContextResizeBound && typeof window !== "undefined") {
    feedbackContextResizeBound = true;
    window.addEventListener("resize", () => {
      updateFeedbackContext();
      applyHandFanLayout(document.getElementById("hand-cards"));
    });
  }
}

function createSdk(config: EmbeddedConfig) {
  if (config.mock) {
    return new MockDiscordSDK(config.clientId, {
      channelId: config.channelId,
      guildId: config.guildId,
    });
  }
  return new DiscordSDK(config.clientId);
}

async function bootstrap() {
  const config = readConfig();
  if (!config.clientId) {
    setGreeting("Missing Discord client id.");
    return;
  }

  // 1. Construct the SDK before any authorize/token work.
  const discordSdk = createSdk(config);

  // 2. Wait for READY from the Discord client (or the mock shim).
  await Promise.race([
    discordSdk.ready(),
    new Promise<never>((_, reject) => {
      window.setTimeout(
        () => reject(new Error("discord_sdk_ready_timeout")),
        10_000
      );
    }),
  ]);

  // 3. Authorize with identify only.
  const { code } = await discordSdk.commands.authorize({
    client_id: config.clientId,
    response_type: "code",
    state: "",
    prompt: "none",
    scope: ["identify"],
  });

  // 4. POST /api/token through patchUrlMappings (not a raw cross-origin fetch).
  if (!config.mock) {
    const mappings = urlMappingsForApiHost(config.apiHost);
    if (mappings.length) {
      patchUrlMappings(mappings);
      activeUrlMappings = mappings;
    }
  }
  const response = await fetch(
    tokenRequestUrl(config.apiHost, window.location.protocol),
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code,
        channel_id: discordSdk.channelId || undefined,
      }),
    }
  );
  if (!response.ok) {
    setGreeting("Could not sign in to Discord.");
    return;
  }

  const payload = (await response.json()) as {
    access_token?: string;
    display_name?: string | null;
    origin_channel_name?: string | null;
  };
  const accessToken = payload.access_token;
  if (!accessToken) {
    setGreeting("Could not sign in to Discord.");
    return;
  }

  // 5. Authenticate, then resolve the display name (SDK user, then server @me).
  const auth = await discordSdk.commands.authenticate({
    access_token: accessToken,
  });

  const displayName = firstNonEmptyName(
    auth?.user?.global_name,
    auth?.user?.username,
    payload.display_name
  );
  if (!displayName) {
    setGreeting("Could not read your Discord name.");
    return;
  }
  setGreeting(null);
  setOrigin(originLine(payload.origin_channel_name));
  ensureSidebarAndUtilityBound();
  setConnected(true);
  bindActionDialog();
  ensureDeckReviewBound();
  bindTrickDialog();
  bindDraftPassControls();
  bindDeckNav();
  bindDiceToolbar();
  enableCardInspectDialog();
  setInspectCardActionHandler((action: InspectCardActionKind, card) => {
    if (action === "draft_take" || action === "draft_return") {
      void submitDraftCardAction(action, card);
      return;
    }
    void submitHandCardAction(action, card);
  });

  // discordSdk.guildId is the SDK field (query param guild_id). The game
  // channel/thread id comes from the picker, not discordSdk.channelId.
  const guildId = String(discordSdk.guildId || config.guildId || "").trim();
  activeSession = { config, accessToken, guildId, discordSdk };
  const fixture = readFixture();
  if (config.mock && isSnapshotFixture(fixture) && !isPickerFixture(fixture)) {
    await loadSnapshot(config, accessToken, {
      channelId: config.channelId,
      guildId: guildId || config.guildId,
    });
    return;
  }
  await loadGames(config, accessToken, guildId);
}

bootstrap().catch((error) => {
  const config = readConfig();
  setConnected(false);
  if (config.mock) {
    setGreeting("Could not start mock visual mode.");
    return;
  }
  const insideDiscord =
    typeof window !== "undefined" &&
    /\.discordsays\.com$/i.test(window.location.hostname);
  if (insideDiscord || error?.message === "discord_sdk_ready_timeout") {
    setGreeting("Could not sign in to Discord.");
    return;
  }
  setGreeting(OUTSIDE_DISCORD_FALLBACK);
});
