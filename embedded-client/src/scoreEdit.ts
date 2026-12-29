import type { SnapshotDraftPlayer, StatusPlayer } from "./tableLayout";
import {
  draftBadgeText,
  statusPlayerScoreLabel,
  statusPlayerSeatName,
  tricksCountLabel,
} from "./tableLayout";

export const EDIT_SCORES_LABEL = "Edit Scores";
export const SAVE_SCORES_LABEL = "Save";
export const EDIT_ORDER_LABEL = "Edit Order";
export const SAVE_ORDER_LABEL = "Save";
export const CANCEL_ORDER_LABEL = "Cancel";
export const NEXT_TURN_LABEL = "Next turn";
export const SET_TURN_LABEL = "Set turn";
export const CLEAR_TURN_LABEL = "Clear";
export const SCORE_EDITING_CLASS = "status-scores-editing";
export const SCORE_EDIT_BUTTON_CLASS = "status-edit-scores";
export const SCORE_INPUT_CLASS = "status-player-score-input";
export const SCORE_ERROR_CLASS = "status-scores-error";
export const ORDER_EDITING_CLASS = "status-order-editing";
export const ORDER_EDIT_BUTTON_CLASS = "status-edit-order";
export const ORDER_CANCEL_BUTTON_CLASS = "status-cancel-order";
export const ORDER_MOVE_UP_CLASS = "status-order-up";
export const ORDER_MOVE_DOWN_CLASS = "status-order-down";
export const TURN_NEXT_BUTTON_CLASS = "status-turn-next";
export const TURN_ROW_BUTTON_CLASS = "status-turn-btn";
export const TURN_BADGE_CLASS = "status-turn-badge";
// Discord Short text-input maximum used by `/players scoreall`.
export const SCORE_MAX_LENGTH = 4000;

export type ScoreMap = Record<string, string>;

export type PlayerScoreBlock = HTMLElement & {
  setSaving: (saving: boolean) => void;
  setError: (message: string | null) => void;
  cancelEditing: () => void;
};

export function visualScoreBody(opts: {
  scores: ScoreMap;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    action: "scores",
    scores: opts.scores,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function collectScoreInputs(
  root: ParentNode | null | undefined
): ScoreMap {
  const scores: ScoreMap = {};
  if (!root?.querySelectorAll) return scores;
  for (const input of root.querySelectorAll<HTMLInputElement>(
    `input.${SCORE_INPUT_CLASS}`
  )) {
    const userId = String(input.dataset.userId || "").trim();
    if (!userId) continue;
    scores[userId] = input.value;
  }
  return scores;
}

export function collectPlayerOrder(
  root: ParentNode | null | undefined
): string[] {
  const ids: string[] = [];
  if (!root?.querySelectorAll) return ids;
  for (const row of root.querySelectorAll<HTMLElement>(".status-player")) {
    const userId = String(row.dataset.userId || "").trim();
    if (userId) ids.push(userId);
  }
  return ids;
}

export function baselineScores(players: StatusPlayer[] | null | undefined): ScoreMap {
  const scores: ScoreMap = {};
  for (const player of players || []) {
    const userId = String(player?.userId || "").trim();
    if (!userId) continue;
    scores[userId] = scoreInputValue(player);
  }
  return scores;
}

export function changedScores(
  current: ScoreMap | null | undefined,
  baseline: ScoreMap | null | undefined
): ScoreMap {
  const next: ScoreMap = {};
  const loaded = baseline && typeof baseline === "object" ? baseline : {};
  for (const [userId, value] of Object.entries(current || {})) {
    const id = String(userId || "").trim();
    if (!id) continue;
    if (String(value) === String(loaded[id] ?? "")) continue;
    next[id] = String(value);
  }
  return next;
}

export function clearScoreEditLock(doc: Document | null | undefined): void {
  doc
    ?.querySelector?.(`.${SCORE_EDITING_CLASS}`)
    ?.classList.remove(SCORE_EDITING_CLASS);
}

export function clearOrderEditLock(doc: Document | null | undefined): void {
  doc
    ?.querySelector?.(`.${ORDER_EDITING_CLASS}`)
    ?.classList.remove(ORDER_EDITING_CLASS);
}

function scoreInputValue(player: StatusPlayer): string {
  if (player?.score == null) return "";
  return String(player.score);
}

function setScoreError(block: HTMLElement, message: string | null): void {
  let error = block.querySelector<HTMLParagraphElement>(`.${SCORE_ERROR_CLASS}`);
  if (!message) {
    error?.remove();
    return;
  }
  if (!error) {
    error = document.createElement("p");
    error.className = SCORE_ERROR_CLASS;
    block.append(error);
  }
  error.textContent = message;
}

function playerRow(block: HTMLElement, userId: string): HTMLElement | null {
  for (const row of block.querySelectorAll<HTMLElement>(".status-player")) {
    if (row.dataset.userId === userId) return row;
  }
  return null;
}

function fillScoreInputs(block: HTMLElement, players: StatusPlayer[]): void {
  for (const player of players) {
    const userId = String(player.userId || "").trim();
    if (!userId) continue;
    const row = playerRow(block, userId);
    const scoreSlot = row?.querySelector(".status-player-score");
    if (!row || !scoreSlot) continue;
    const input = document.createElement("input");
    input.type = "text";
    input.className = SCORE_INPUT_CLASS;
    input.dataset.userId = userId;
    input.value = scoreInputValue(player);
    input.maxLength = SCORE_MAX_LENGTH;
    input.setAttribute("aria-label", `${statusPlayerSeatName(player)} score`);
    input.autocomplete = "off";
    scoreSlot.replaceChildren(input);
  }
}

export function renderPlayerScoreBlock(
  players: StatusPlayer[],
  options: {
    onSave: (scores: ScoreMap) => void | Promise<void>;
    onSaveOrder?: (orderedUserIds: string[]) => void | Promise<void>;
    onSetTurn?: (targetUserId: string | null) => void | Promise<void>;
    onNextTurn?: () => void | Promise<void>;
    onEditingChange?: (editing: boolean) => void;
    showTricks?: boolean;
    draftActive?: boolean;
    draftPlayers?: SnapshotDraftPlayer[];
  }
): PlayerScoreBlock {
  const block = document.createElement("section");
  block.className = "status-block";
  const header = document.createElement("div");
  header.className = "status-block-header";
  const heading = document.createElement("h3");
  heading.textContent = "Turn & Scores";
  const actionsRow = document.createElement("div");
  actionsRow.className = "status-players-actions";

  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = SCORE_EDIT_BUTTON_CLASS;
  edit.textContent = EDIT_SCORES_LABEL;
  actionsRow.append(edit);

  let orderEditBtn: HTMLButtonElement | null = null;
  let orderCancelBtn: HTMLButtonElement | null = null;
  if (typeof options.onSaveOrder === "function" && players.length > 1) {
    orderEditBtn = document.createElement("button");
    orderEditBtn.type = "button";
    orderEditBtn.className = ORDER_EDIT_BUTTON_CLASS;
    orderEditBtn.textContent = EDIT_ORDER_LABEL;
    actionsRow.append(orderEditBtn);

    orderCancelBtn = document.createElement("button");
    orderCancelBtn.type = "button";
    orderCancelBtn.className = ORDER_CANCEL_BUTTON_CLASS;
    orderCancelBtn.textContent = CANCEL_ORDER_LABEL;
    orderCancelBtn.hidden = true;
    actionsRow.append(orderCancelBtn);
  }

  let nextTurnBtn: HTMLButtonElement | null = null;
  if (typeof options.onNextTurn === "function") {
    nextTurnBtn = document.createElement("button");
    nextTurnBtn.type = "button";
    nextTurnBtn.className = TURN_NEXT_BUTTON_CLASS;
    nextTurnBtn.textContent = NEXT_TURN_LABEL;
    nextTurnBtn.addEventListener("click", () => {
      if (nextTurnBtn?.disabled) return;
      void options.onNextTurn?.();
    });
    actionsRow.append(nextTurnBtn);
  }
  header.append(heading, actionsRow);
  block.append(header);

  const showTricks =
    Boolean(options.showTricks) ||
    players.some((p) => Number(p?.tricksWon) > 0);
  const draftActive = Boolean(options.draftActive);
  const draftByUserId = new Map<string, SnapshotDraftPlayer>();
  if (draftActive && Array.isArray(options.draftPlayers)) {
    for (const entry of options.draftPlayers) {
      const uid = String(entry?.userId || "").trim();
      if (uid) draftByUserId.set(uid, entry);
    }
  }
  const rowsContainer = document.createElement("div");
  rowsContainer.className = "status-players-list";
  block.append(rowsContainer);

  let turnButtons: HTMLButtonElement[] = [];
  let orderMoveButtons: HTMLButtonElement[] = [];
  let draftOrder: StatusPlayer[] = [...players];
  let draggedUserId: string | null = null;
  let isSaving = false;

  const syncButtonsDisabled = () => {
    const editingScores = block.classList.contains(SCORE_EDITING_CLASS);
    const editingOrder = block.classList.contains(ORDER_EDITING_CLASS);
    edit.disabled = isSaving || editingOrder;
    if (orderEditBtn) orderEditBtn.disabled = isSaving || editingScores;
    if (orderCancelBtn) orderCancelBtn.disabled = isSaving;
    if (nextTurnBtn) nextTurnBtn.disabled = isSaving || editingScores || editingOrder;
    for (const btn of turnButtons) {
      btn.disabled = isSaving || editingScores || editingOrder;
    }
    for (const btn of orderMoveButtons) {
      const boundaryDisabled = btn.dataset.boundaryDisabled === "true";
      btn.disabled = isSaving || boundaryDisabled;
    }
  };

  const renderNormalRows = () => {
    turnButtons = [];
    orderMoveButtons = [];
    const rows: HTMLElement[] = [];

    for (const player of players) {
      const isActive = Boolean(player.isActiveTurn);
      const row = document.createElement("div");
      row.className = `status-player${player.isYou ? " is-you" : ""}${
        isActive ? " is-active-turn" : ""
      }`;
      const userId = String(player.userId || "").trim();
      if (userId) row.dataset.userId = userId;
      if (player.color) {
        row.style.borderLeft = `4px solid ${player.color}`;
        row.style.paddingLeft = "0.45rem";
      }
      const nameWrap = document.createElement("div");
      nameWrap.className = "status-player-name-wrap";
      const name = document.createElement("div");
      name.className = "status-player-name";
      name.textContent = statusPlayerSeatName(player);
      nameWrap.append(name);
      if (isActive) {
        const badge = document.createElement("span");
        badge.className = TURN_BADGE_CLASS;
        badge.textContent = "▶ Turn";
        nameWrap.append(badge);
      }
      if (draftActive && userId) {
        const draftEntry = draftByUserId.get(userId);
        if (draftEntry) {
          const picked = draftEntry.status === "picked";
          const draftBadge = document.createElement("span");
          draftBadge.className = `status-draft-badge ${picked ? "is-picked" : "is-waiting"}`;
          draftBadge.textContent = draftBadgeText(draftEntry);
          draftBadge.title = picked
            ? `Picked · ${draftEntry.draftCount ?? 0} left in draft pack`
            : `Waiting · ${draftEntry.draftCount ?? 0} left in draft pack`;
          nameWrap.append(draftBadge);
        }
      }

      const controls = document.createElement("div");
      controls.className = "status-player-controls";
      const score = document.createElement("p");
      score.className = "status-player-score";
      score.textContent = statusPlayerScoreLabel(player);
      controls.append(score);
      if (showTricks) {
        const tricks = document.createElement("p");
        tricks.className = "status-player-tricks";
        tricks.textContent = tricksCountLabel(player.tricksWon);
        controls.append(tricks);
      }
      if (typeof options.onSetTurn === "function" && userId) {
        const turnBtn = document.createElement("button");
        turnBtn.type = "button";
        turnBtn.className = TURN_ROW_BUTTON_CLASS;
        turnBtn.dataset.userId = userId;
        turnBtn.dataset.turnAction = isActive ? "clear" : "set";
        turnBtn.textContent = isActive ? CLEAR_TURN_LABEL : SET_TURN_LABEL;
        turnBtn.addEventListener("click", () => {
          if (turnBtn.disabled) return;
          void options.onSetTurn?.(isActive ? null : userId);
        });
        turnButtons.push(turnBtn);
        controls.append(turnBtn);
      }
      row.append(nameWrap, controls);
      rows.push(row);
    }

    rowsContainer.replaceChildren(...rows);
  };

  const moveDraftPlayer = (
    fromIndex: number,
    toIndex: number,
    focusDirection?: "up" | "down"
  ) => {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= draftOrder.length ||
      toIndex >= draftOrder.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = draftOrder.splice(fromIndex, 1);
    draftOrder.splice(toIndex, 0, moved);
    renderOrderRows();
    syncButtonsDisabled();
    if (focusDirection) {
      const movedId = String(moved?.userId || "").trim();
      const preferredClass =
        focusDirection === "up" ? ORDER_MOVE_UP_CLASS : ORDER_MOVE_DOWN_CLASS;
      const fallbackClass =
        focusDirection === "up" ? ORDER_MOVE_DOWN_CLASS : ORDER_MOVE_UP_CLASS;
      const preferred = orderMoveButtons.find(
        (btn) =>
          btn.dataset.userId === movedId &&
          btn.classList.contains(preferredClass) &&
          !btn.disabled
      );
      const fallback = orderMoveButtons.find(
        (btn) =>
          btn.dataset.userId === movedId &&
          btn.classList.contains(fallbackClass) &&
          !btn.disabled
      );
      (preferred || fallback)?.focus?.();
    }
  };

  const orderRowDisplayName = (player: StatusPlayer): string => {
    const raw = typeof player?.name === "string" ? player.name.trim() : "";
    if (raw) return raw;
    const uid = String(player?.userId || "").trim();
    return uid ? `Player ${uid}` : statusPlayerSeatName(player);
  };

  const renderOrderRows = () => {
    turnButtons = [];
    orderMoveButtons = [];
    const rows: HTMLElement[] = [];

    draftOrder.forEach((player, index) => {
      const isActive = Boolean(player.isActiveTurn);
      const userId = String(player.userId || "").trim();
      const displayName = orderRowDisplayName(player);
      const row = document.createElement("div");
      row.className = `status-player status-player-reorderable${
        player.isYou ? " is-you" : ""
      }${isActive ? " is-active-turn" : ""}`;
      if (userId) row.dataset.userId = userId;
      row.draggable = true;
      if (player.color) {
        row.style.borderLeft = `4px solid ${player.color}`;
        row.style.paddingLeft = "0.45rem";
      }

      row.addEventListener("dragstart", (event) => {
        if (isSaving) {
          event.preventDefault();
          return;
        }
        draggedUserId = userId;
        row.classList.add("is-dragging-order");
        const dt = (event as DragEvent).dataTransfer;
        if (dt) {
          dt.effectAllowed = "move";
          dt.setData("text/plain", userId);
        }
      });
      row.addEventListener("dragover", (event) => {
        if (isSaving || !draggedUserId || draggedUserId === userId) return;
        event.preventDefault();
        row.classList.add("is-drag-over-order");
      });
      row.addEventListener("dragleave", (event) => {
        const related = (event as DragEvent).relatedTarget;
        if (
          related &&
          typeof Node !== "undefined" &&
          related instanceof Node &&
          typeof row.contains === "function" &&
          row.contains(related)
        ) {
          return;
        }
        row.classList.remove("is-drag-over-order");
      });
      row.addEventListener("drop", (event) => {
        event.preventDefault();
        row.classList.remove("is-drag-over-order");
        if (isSaving) return;
        const sourceId =
          draggedUserId ||
          (event as DragEvent).dataTransfer?.getData("text/plain") ||
          "";
        if (!sourceId || sourceId === userId) return;
        const fromIndex = draftOrder.findIndex(
          (p) => String(p.userId || "").trim() === sourceId
        );
        const toIndex = draftOrder.findIndex(
          (p) => String(p.userId || "").trim() === userId
        );
        draggedUserId = null;
        moveDraftPlayer(fromIndex, toIndex);
      });
      row.addEventListener("dragend", () => {
        draggedUserId = null;
        row.classList.remove("is-dragging-order");
        row.classList.remove("is-drag-over-order");
      });

      const nameWrap = document.createElement("div");
      nameWrap.className = "status-player-name-wrap";
      const pos = document.createElement("span");
      pos.className = "status-order-pos";
      pos.textContent = `${index + 1}.`;
      const name = document.createElement("div");
      name.className = "status-player-name";
      name.textContent = displayName;
      nameWrap.append(pos, name);
      if (isActive) {
        const badge = document.createElement("span");
        badge.className = TURN_BADGE_CLASS;
        badge.textContent = "▶ Turn";
        nameWrap.append(badge);
      }
      if (draftActive && userId) {
        const draftEntry = draftByUserId.get(userId);
        if (draftEntry) {
          const picked = draftEntry.status === "picked";
          const draftBadge = document.createElement("span");
          draftBadge.className = `status-draft-badge ${picked ? "is-picked" : "is-waiting"}`;
          draftBadge.textContent = draftBadgeText(draftEntry);
          draftBadge.title = picked
            ? `Picked · ${draftEntry.draftCount ?? 0} left in draft pack`
            : `Waiting · ${draftEntry.draftCount ?? 0} left in draft pack`;
          nameWrap.append(draftBadge);
        }
      }

      const controls = document.createElement("div");
      controls.className = "status-order-controls";

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = ORDER_MOVE_UP_CLASS;
      upBtn.dataset.userId = userId;
      upBtn.textContent = "↑";
      upBtn.setAttribute("aria-label", `Move ${displayName} up`);
      const upDisabled = index === 0;
      upBtn.dataset.boundaryDisabled = upDisabled ? "true" : "false";
      upBtn.disabled = isSaving || upDisabled;
      upBtn.addEventListener("click", () => {
        if (upBtn.disabled) return;
        moveDraftPlayer(index, index - 1, "up");
      });
      orderMoveButtons.push(upBtn);

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = ORDER_MOVE_DOWN_CLASS;
      downBtn.dataset.userId = userId;
      downBtn.textContent = "↓";
      downBtn.setAttribute("aria-label", `Move ${displayName} down`);
      const downDisabled = index === draftOrder.length - 1;
      downBtn.dataset.boundaryDisabled = downDisabled ? "true" : "false";
      downBtn.disabled = isSaving || downDisabled;
      downBtn.addEventListener("click", () => {
        if (downBtn.disabled) return;
        moveDraftPlayer(index, index + 1, "down");
      });
      orderMoveButtons.push(downBtn);

      controls.append(upBtn, downBtn);
      row.append(nameWrap, controls);
      rows.push(row);
    });

    rowsContainer.replaceChildren(...rows);
  };

  renderNormalRows();

  const enterEdit = () => {
    block.classList.add(SCORE_EDITING_CLASS);
    edit.textContent = SAVE_SCORES_LABEL;
    syncButtonsDisabled();
    options.onEditingChange?.(true);
    fillScoreInputs(block, players);
    setScoreError(block, null);
    const first = block.querySelector<HTMLInputElement>(`.${SCORE_INPUT_CLASS}`);
    first?.focus();
    first?.select();
  };

  const exitScoreEdit = () => {
    if (!block.classList.contains(SCORE_EDITING_CLASS)) return;
    block.classList.remove(SCORE_EDITING_CLASS);
    edit.textContent = EDIT_SCORES_LABEL;
    setScoreError(block, null);
    renderNormalRows();
    syncButtonsDisabled();
    options.onEditingChange?.(false);
  };

  let docEscapeListener: ((event: KeyboardEvent) => void) | null = null;

  const detachDocEscapeListener = () => {
    if (!docEscapeListener) return;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("keydown", docEscapeListener);
    }
    docEscapeListener = null;
  };

  const attachDocEscapeListener = () => {
    detachDocEscapeListener();
    if (typeof document === "undefined" || typeof document.addEventListener !== "function") {
      return;
    }
    docEscapeListener = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (
        block.isConnected === false ||
        !block.classList.contains(ORDER_EDITING_CLASS)
      ) {
        detachDocEscapeListener();
        return;
      }
      if (document.querySelector?.("dialog[open]")) return;
      event.preventDefault();
      if (!isSaving) exitOrderEdit();
    };
    document.addEventListener("keydown", docEscapeListener);
  };

  const enterOrderEdit = () => {
    if (!orderEditBtn || !orderCancelBtn) return;
    block.classList.add(ORDER_EDITING_CLASS);
    draftOrder = [...players];
    orderEditBtn.textContent = SAVE_ORDER_LABEL;
    orderCancelBtn.hidden = false;
    setScoreError(block, null);
    renderOrderRows();
    syncButtonsDisabled();
    options.onEditingChange?.(true);
    attachDocEscapeListener();
  };

  const exitOrderEdit = () => {
    detachDocEscapeListener();
    if (!orderEditBtn || !orderCancelBtn) return;
    block.classList.remove(ORDER_EDITING_CLASS);
    draftOrder = [...players];
    orderEditBtn.textContent = EDIT_ORDER_LABEL;
    orderCancelBtn.hidden = true;
    setScoreError(block, null);
    renderNormalRows();
    syncButtonsDisabled();
    options.onEditingChange?.(false);
  };

  edit.addEventListener("click", () => {
    if (edit.disabled) return;
    if (!block.classList.contains(SCORE_EDITING_CLASS)) {
      enterEdit();
      return;
    }
    void options.onSave(
      changedScores(collectScoreInputs(block), baselineScores(players))
    );
  });

  if (orderEditBtn && orderCancelBtn) {
    orderEditBtn.addEventListener("click", () => {
      if (orderEditBtn?.disabled) return;
      if (!block.classList.contains(ORDER_EDITING_CLASS)) {
        enterOrderEdit();
        return;
      }
      const orderedIds = draftOrder
        .map((p) => String(p.userId || "").trim())
        .filter(Boolean);
      const originalIds = players
        .map((p) => String(p.userId || "").trim())
        .filter(Boolean);
      const unchanged =
        orderedIds.length === originalIds.length &&
        orderedIds.every((id, i) => id === originalIds[i]);
      if (unchanged) {
        exitOrderEdit();
        return;
      }
      void options.onSaveOrder?.(orderedIds);
    });

    orderCancelBtn.addEventListener("click", () => {
      if (orderCancelBtn?.disabled) return;
      exitOrderEdit();
    });
  }

  block.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && block.classList.contains(ORDER_EDITING_CLASS)) {
      event.preventDefault();
      if (!isSaving) exitOrderEdit();
      return;
    }
    if (event.key !== "Enter") return;
    if (!block.classList.contains(SCORE_EDITING_CLASS)) return;
    if (!(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (edit.disabled) return;
    void options.onSave(
      changedScores(collectScoreInputs(block), baselineScores(players))
    );
  });

  block.addEventListener("submit", (event) => {
    event.preventDefault();
  });

  Object.assign(block, {
    setSaving(saving: boolean) {
      isSaving = saving;
      syncButtonsDisabled();
    },
    setError(message: string | null) {
      setScoreError(block, message);
    },
    cancelEditing() {
      if (isSaving) return;
      if (block.classList.contains(SCORE_EDITING_CLASS)) {
        exitScoreEdit();
      }
      if (block.classList.contains(ORDER_EDITING_CLASS)) {
        exitOrderEdit();
      }
    },
  });

  return block as PlayerScoreBlock;
}
