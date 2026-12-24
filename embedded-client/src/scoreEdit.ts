import type { StatusPlayer } from "./tableLayout";
import {
  statusPlayerScoreLabel,
  statusPlayerSeatName,
  tricksCountLabel,
} from "./tableLayout";

export const EDIT_SCORES_LABEL = "Edit Scores";
export const SAVE_SCORES_LABEL = "Save";
export const NEXT_TURN_LABEL = "Next turn";
export const SET_TURN_LABEL = "Set turn";
export const CLEAR_TURN_LABEL = "Clear";
export const SCORE_EDITING_CLASS = "status-scores-editing";
export const SCORE_EDIT_BUTTON_CLASS = "status-edit-scores";
export const SCORE_INPUT_CLASS = "status-player-score-input";
export const SCORE_ERROR_CLASS = "status-scores-error";
export const TURN_NEXT_BUTTON_CLASS = "status-turn-next";
export const TURN_ROW_BUTTON_CLASS = "status-turn-btn";
export const TURN_BADGE_CLASS = "status-turn-badge";
// Discord Short text-input maximum used by `/players scoreall`.
export const SCORE_MAX_LENGTH = 4000;

export type ScoreMap = Record<string, string>;

export type PlayerScoreBlock = HTMLElement & {
  setSaving: (saving: boolean) => void;
  setError: (message: string | null) => void;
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
    onSetTurn?: (targetUserId: string | null) => void | Promise<void>;
    onNextTurn?: () => void | Promise<void>;
    showTricks?: boolean;
  }
): PlayerScoreBlock {
  const block = document.createElement("section");
  block.className = "status-block";
  const header = document.createElement("div");
  header.className = "status-block-header";
  const heading = document.createElement("h3");
  heading.textContent = "Players";
  const actionsRow = document.createElement("div");
  actionsRow.className = "status-players-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = SCORE_EDIT_BUTTON_CLASS;
  edit.textContent = EDIT_SCORES_LABEL;
  actionsRow.append(edit);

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
  const turnButtons: HTMLButtonElement[] = [];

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
    block.append(row);
  }

  const syncTurnButtonsDisabled = (saving: boolean) => {
    const disabled = saving || block.classList.contains(SCORE_EDITING_CLASS);
    if (nextTurnBtn) nextTurnBtn.disabled = disabled;
    for (const btn of turnButtons) btn.disabled = disabled;
  };

  const enterEdit = () => {
    block.classList.add(SCORE_EDITING_CLASS);
    edit.textContent = SAVE_SCORES_LABEL;
    syncTurnButtonsDisabled(false);
    fillScoreInputs(block, players);
    setScoreError(block, null);
    const first = block.querySelector<HTMLInputElement>(`.${SCORE_INPUT_CLASS}`);
    first?.focus();
    first?.select();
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

  block.addEventListener("keydown", (event) => {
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
      edit.disabled = saving;
      syncTurnButtonsDisabled(saving);
    },
    setError(message: string | null) {
      setScoreError(block, message);
    },
  });

  return block as PlayerScoreBlock;
}
