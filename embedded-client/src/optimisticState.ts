import type { HandActionKind, PlayDestination } from "./visualActions";
import type {
  GameStatus,
  OtherPlayer,
  SnapshotDeck,
  SnapshotDraft,
  SnapshotDraftPlayer,
  StatusPlayer,
} from "./tableLayout";

export const OPTIMISTIC_DRAW_ID_PREFIX = "__optimistic-draw-";
const MAX_OPTIMISTIC_DRAW_PLACEHOLDERS = 10;

export type OptimisticCard = {
  id?: string;
  name?: string;
  description?: string;
  imageUrl?: string;
  suit?: string;
  value?: string;
  pending?: boolean;
};

export type OptimisticSnapshot = {
  gameName?: string;
  channelId?: string;
  guildId?: string;
  hand?: OptimisticCard[];
  playArea?: OptimisticCard[];
  gameBoard?: OptimisticCard[];
  otherPlayers?: OtherPlayer[];
  decks?: SnapshotDeck[];
  draft?: SnapshotDraft;
  status?: GameStatus;
  [key: string]: unknown;
};

export type OptimisticHandActionInput = {
  action: HandActionKind;
  cardId: string;
  destination?: PlayDestination;
  targetUserId?: string;
};

export type OptimisticDeckActionInput = {
  action: "draw" | "deal";
  deckName: string;
  count: number;
};

function adjustNumericCount(
  value: number | string | undefined,
  delta: number
): number | string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  return Math.max(0, value + delta);
}

function isHostImageCard(card: OptimisticCard | null | undefined): boolean {
  return typeof card?.id === "string" && card.id.startsWith("host-image:");
}

function updatePlayersHandCounts(
  players: OtherPlayer[] | undefined,
  adjustments: { selfDelta: number; targetUserId?: string; targetDelta?: number }
): OtherPlayer[] | undefined {
  if (!Array.isArray(players)) return players;
  return players.map((player) => {
    if (!player || typeof player !== "object") return player;
    let delta = 0;
    if (player.isYou) delta += adjustments.selfDelta;
    if (
      adjustments.targetUserId &&
      adjustments.targetDelta &&
      String(player.userId || "") === adjustments.targetUserId
    ) {
      delta += adjustments.targetDelta;
    }
    if (!delta) return player;
    return {
      ...player,
      handCount: adjustNumericCount(player.handCount, delta),
    };
  });
}

function updateStatusPlayers(
  status: GameStatus | undefined,
  adjustments: {
    selfHandDelta: number;
    selfPlayAreaDelta?: number;
    targetUserId?: string;
    targetHandDelta?: number;
  }
): GameStatus | undefined {
  if (!status || typeof status !== "object" || !Array.isArray(status.players)) {
    return status;
  }
  const players: StatusPlayer[] = status.players.map((player) => {
    if (!player || typeof player !== "object") return player;
    let handDelta = 0;
    let playAreaDelta = 0;
    if (player.isYou) {
      handDelta += adjustments.selfHandDelta;
      playAreaDelta += adjustments.selfPlayAreaDelta || 0;
    }
    if (
      adjustments.targetUserId &&
      adjustments.targetHandDelta &&
      String(player.userId || "") === adjustments.targetUserId
    ) {
      handDelta += adjustments.targetHandDelta;
    }
    if (!handDelta && !playAreaDelta) return player;
    return {
      ...player,
      handCount: adjustNumericCount(player.handCount, handDelta),
      playAreaCount:
        typeof player.playAreaCount === "number" && Number.isFinite(player.playAreaCount)
          ? Math.max(0, player.playAreaCount + playAreaDelta)
          : player.playAreaCount,
    };
  });
  return { ...status, players };
}

/**
 * Pure optimistic projection for hand card actions (`play`, `discard`, `pass`,
 * `return`). Returns `null` when no visual state change can be projected (for
 * example `show`, which keeps the card in hand, or an unknown `cardId`).
 * Does not mutate `base`, so rolling back is a direct re-apply of `base`.
 */
export function applyOptimisticHandAction(
  base: OptimisticSnapshot | null | undefined,
  input: OptimisticHandActionInput
): OptimisticSnapshot | null {
  if (!base || typeof base !== "object") return null;
  if (input.action === "show") return null;
  const cardId = String(input.cardId || "").trim();
  if (!cardId || !Array.isArray(base.hand)) return null;

  const index = base.hand.findIndex(
    (card) => typeof card?.id === "string" && card.id.trim() === cardId
  );
  if (index === -1) return null;

  const movedCard = base.hand[index];
  const nextHand = [...base.hand.slice(0, index), ...base.hand.slice(index + 1)];
  let nextBoard = base.gameBoard;
  let nextPlayArea = base.playArea;
  let selfPlayAreaDelta = 0;

  if (input.action === "play" && input.destination === "gameboard") {
    const existing = Array.isArray(base.gameBoard)
      ? base.gameBoard.filter((card) => !isHostImageCard(card))
      : [];
    nextBoard = [...existing, movedCard];
  } else if (input.action === "play" && input.destination === "playarea") {
    const existing = Array.isArray(base.playArea) ? base.playArea : [];
    nextPlayArea = [...existing, movedCard];
    selfPlayAreaDelta = 1;
  }

  const targetUserId =
    input.action === "pass" && input.targetUserId
      ? String(input.targetUserId).trim()
      : undefined;
  const targetDelta = targetUserId ? 1 : 0;

  return {
    ...base,
    hand: nextHand,
    gameBoard: nextBoard,
    playArea: nextPlayArea,
    otherPlayers: updatePlayersHandCounts(base.otherPlayers, {
      selfDelta: -1,
      targetUserId,
      targetDelta,
    }),
    status: updateStatusPlayers(base.status, {
      selfHandDelta: -1,
      selfPlayAreaDelta,
      targetUserId,
      targetHandDelta: targetDelta,
    }),
  };
}

/**
 * Pure optimistic projection for deck actions (`draw`, `deal`). Decrements the
 * deck's remaining count (when numeric) and appends placeholder card tile(s) to
 * the player's hand so the interaction responds immediately while the server
 * selects the actual drawn cards.
 */
export function applyOptimisticDeckAction(
  base: OptimisticSnapshot | null | undefined,
  input: OptimisticDeckActionInput
): OptimisticSnapshot | null {
  if (!base || typeof base !== "object") return null;
  const count = Number(input.count);
  if (!Number.isInteger(count) || count <= 0) return null;

  const deckName = String(input.deckName || "").trim().toLowerCase();
  const players = Array.isArray(base.otherPlayers) ? base.otherPlayers : [];
  const seated = players.some((player) => player?.isYou);
  const deckDrawTotal =
    input.action === "deal" ? count * Math.max(1, players.length) : count;

  const nextDecks = Array.isArray(base.decks)
    ? base.decks.map((deck) => {
        const name = String(deck?.name || "").trim().toLowerCase();
        if (!name || name !== deckName) return deck;
        return {
          ...deck,
          remaining: adjustNumericCount(deck.remaining, -deckDrawTotal),
        };
      })
    : base.decks;

  const shouldAddToHand = input.action === "draw" || seated;
  const placeholderCount = shouldAddToHand
    ? Math.min(count, MAX_OPTIMISTIC_DRAW_PLACEHOLDERS)
    : 0;
  const placeholders: OptimisticCard[] = Array.from(
    { length: placeholderCount },
    (_, i) => ({
      id: `${OPTIMISTIC_DRAW_ID_PREFIX}${i}`,
      name: "Drawing…",
      pending: true,
    })
  );

  const existingHand = Array.isArray(base.hand) ? base.hand : [];
  const nextHand = placeholderCount > 0 ? [...existingHand, ...placeholders] : base.hand;

  const nextOtherPlayers = Array.isArray(base.otherPlayers)
    ? base.otherPlayers.map((player) => {
        if (!player || typeof player !== "object") return player;
        if (input.action === "deal") {
          return {
            ...player,
            handCount: adjustNumericCount(player.handCount, count),
          };
        }
        if (player.isYou) {
          return {
            ...player,
            handCount: adjustNumericCount(player.handCount, count),
          };
        }
        return player;
      })
    : base.otherPlayers;

  const nextStatus =
    base.status && typeof base.status === "object" && Array.isArray(base.status.players)
      ? {
          ...base.status,
          players: base.status.players.map((player) => {
            if (!player || typeof player !== "object") return player;
            if (input.action === "deal" || player.isYou) {
              return {
                ...player,
                handCount: adjustNumericCount(player.handCount, count),
              };
            }
            return player;
          }),
        }
      : base.status;

  return {
    ...base,
    decks: nextDecks,
    hand: nextHand,
    otherPlayers: nextOtherPlayers,
    status: nextStatus,
  };
}

function viewerUserIdFromSnapshot(base: OptimisticSnapshot): string {
  const fromOther = Array.isArray(base.otherPlayers)
    ? base.otherPlayers.find((p) => p?.isYou)?.userId
    : undefined;
  if (typeof fromOther === "string" && fromOther.trim()) return fromOther.trim();
  const fromStatus = Array.isArray(base.status?.players)
    ? base.status.players.find((p) => p?.isYou)?.userId
    : undefined;
  return typeof fromStatus === "string" ? fromStatus.trim() : "";
}

function updateDraftPlayersForViewer(
  players: SnapshotDraftPlayer[] | undefined,
  viewerId: string,
  delta: number,
  nextStatus: "picked" | "waiting"
): SnapshotDraftPlayer[] {
  if (!Array.isArray(players)) return [];
  return players.map((player) => {
    if (!player || typeof player !== "object") return player;
    if (String(player.userId || "").trim() !== viewerId) return { ...player };
    const prevCount = Number.isFinite(Number(player.draftCount))
      ? Math.max(0, Math.trunc(Number(player.draftCount)))
      : 0;
    return {
      ...player,
      draftCount: Math.max(0, prevCount + delta),
      status: nextStatus,
    };
  });
}

/**
 * Pure optimistic projection for `draft_take`: moves `cardId` from
 * `draft.cards` to `hand`, updates hand/draft counts and viewer ready badge.
 */
export function applyOptimisticDraftTake(
  base: OptimisticSnapshot | null | undefined,
  cardId: string
): OptimisticSnapshot | null {
  if (!base || typeof base !== "object") return null;
  const id = String(cardId || "").trim();
  const draftCards = Array.isArray(base.draft?.cards) ? base.draft.cards : null;
  if (!id || !draftCards) return null;

  const index = draftCards.findIndex(
    (card) => typeof card?.id === "string" && card.id.trim() === id
  );
  if (index === -1) return null;

  const movedCard = draftCards[index];
  const nextDraftCards = [
    ...draftCards.slice(0, index),
    ...draftCards.slice(index + 1),
  ];
  const existingHand = Array.isArray(base.hand) ? base.hand : [];
  const nextHand = [...existingHand, movedCard];

  const viewerId = viewerUserIdFromSnapshot(base);
  const nextDraftPlayers = updateDraftPlayersForViewer(
    base.draft?.players,
    viewerId,
    -1,
    "picked"
  );
  const counts = nextDraftPlayers.map((p) => Number(p.draftCount) || 0);
  const active =
    counts.length > 0 ? counts.some((c) => c > 0) : nextDraftCards.length > 0;
  const readyToPass =
    active &&
    counts.length > 0 &&
    counts[0] > 0 &&
    counts.every((c) => c === counts[0]);

  return {
    ...base,
    hand: nextHand,
    draft: {
      ...base.draft,
      active,
      cards: nextDraftCards,
      readyToPass,
      players: nextDraftPlayers,
    },
    otherPlayers: updatePlayersHandCounts(base.otherPlayers, { selfDelta: 1 }),
    status: updateStatusPlayers(base.status, { selfHandDelta: 1 }),
  };
}

/**
 * Pure optimistic projection for `draft_return`: moves `cardId` from `hand`
 * back to `draft.cards`, updates hand/draft counts.
 */
export function applyOptimisticDraftReturn(
  base: OptimisticSnapshot | null | undefined,
  cardId: string
): OptimisticSnapshot | null {
  if (!base || typeof base !== "object") return null;
  const id = String(cardId || "").trim();
  if (!id || !Array.isArray(base.hand)) return null;

  const index = base.hand.findIndex(
    (card) => typeof card?.id === "string" && card.id.trim() === id
  );
  if (index === -1) return null;

  const movedCard = base.hand[index];
  const nextHand = [...base.hand.slice(0, index), ...base.hand.slice(index + 1)];
  const existingDraftCards = Array.isArray(base.draft?.cards) ? base.draft.cards : [];
  const nextDraftCards = [...existingDraftCards, movedCard];

  const viewerId = viewerUserIdFromSnapshot(base);
  const nextDraftPlayers = updateDraftPlayersForViewer(
    base.draft?.players,
    viewerId,
    1,
    "waiting"
  );
  const counts = nextDraftPlayers.map((p) => Number(p.draftCount) || 0);
  const allEqual = counts.length > 0 && counts.every((c) => c === counts[0]);
  const readyToPass = Boolean(base.draft?.readyToPass) && allEqual;

  return {
    ...base,
    hand: nextHand,
    draft: {
      ...base.draft,
      active: true,
      cards: nextDraftCards,
      readyToPass,
      players: nextDraftPlayers,
    },
    otherPlayers: updatePlayersHandCounts(base.otherPlayers, { selfDelta: -1 }),
    status: updateStatusPlayers(base.status, { selfHandDelta: -1 }),
  };
}
