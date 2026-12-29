import shared from "../../modules/visualActionShared.json";

export const ACTION_COUNT_MIN = shared.ACTION_COUNT_MIN;
export const ACTION_COUNT_MAX = shared.ACTION_COUNT_MAX;
export const DEFAULT_ACTION_COUNT = shared.DEFAULT_ACTION_COUNT;
export const GAME_CHANNEL_LINK_LABEL = "Open Discord channel";
export const CHANNEL_POST_FAILED_NOTICE =
  "The table updated, but Discord didn't get the channel message.";
export const ACTION_IN_FLIGHT_NOTICE = "Wait for that action to finish.";

export type DeckActionKind = "deal" | "draw" | "draft_deal";
export type DraftDirection = "asc" | "desc";
export type InspectHandActionKind = "play" | "discard" | "show";
export type InspectCardActionKind = InspectHandActionKind | "draft_take" | "draft_return";
export type HandActionKind = InspectHandActionKind | "pass" | "return";
export type PlayDestination = "gameboard" | "playarea";

// Tooltips copy the slash command descriptions, not the destination option.
// Inspect PLAY/DISCARD use that command's default destination (no picker).
// Drag-to-play can send an explicit play destination or pass/return.
export const HAND_CARD_ACTIONS: ReadonlyArray<{
  id: InspectHandActionKind;
  label: string;
  tooltip: string;
}> = [
  {
    id: "play",
    label: "PLAY",
    tooltip: "Play a card from your hand.",
  },
  {
    id: "discard",
    label: "DISCARD",
    tooltip: "discard a card (not shown to everyone)",
  },
  {
    id: "show",
    label: "SHOW",
    tooltip: "Show a card from your hand to other players. The card stays in your hand.",
  },
];

export const DRAFT_CARD_ACTIONS: ReadonlyArray<{
  id: "draft_take" | "draft_return";
  label: string;
  tooltip: string;
}> = [
  {
    id: "draft_take",
    label: "DRAFT",
    tooltip: "Draft this card into your hand.",
  },
  {
    id: "draft_return",
    label: "RETURN TO DRAFT",
    tooltip: "Return this card from your hand to your draft pack.",
  },
];

export const ACTION_ERROR_MESSAGES: Record<string, string> =
  shared.ACTION_ERROR_MESSAGES;

export function gameChannelUrl(
  guildId: unknown,
  channelId: unknown
): string | null {
  const guild = String(guildId || "").trim();
  const channel = String(channelId || "").trim();
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(guild)) return null;
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(channel)) return null;
  return `https://discord.com/channels/${guild}/${channel}`;
}

export function shouldUseOpenExternalLink(
  isMock: boolean,
  openExternalLink: unknown
): boolean {
  return !isMock && typeof openExternalLink === "function";
}

export type OpenExternalLink = (args: { url: string }) => Promise<unknown>;

export async function tryOpenExternalLink(
  href: string,
  openExternal: OpenExternalLink
): Promise<"opened" | "cancelled" | "failed"> {
  try {
    const result = await openExternal({ url: href });
    if (
      result &&
      typeof result === "object" &&
      Object.prototype.hasOwnProperty.call(result, "opened") &&
      (result as { opened?: unknown }).opened === false
    ) {
      return "cancelled";
    }
    return "opened";
  } catch {
    return "failed";
  }
}

export function parseActionCount(value: unknown): number | null {
  const raw =
    typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(raw)) return null;
  if (raw < ACTION_COUNT_MIN || raw > ACTION_COUNT_MAX) return null;
  return raw;
}

export function newActionRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function visualActionErrorMessage(
  error: unknown,
  fallback?: string | null
): string {
  const text = typeof fallback === "string" ? fallback.trim() : "";
  if (text) return text;
  const key = String(error || "").trim();
  if (key && ACTION_ERROR_MESSAGES[key]) return ACTION_ERROR_MESSAGES[key];
  return ACTION_ERROR_MESSAGES.action_failed;
}

export function actionDialogCopy(kind: DeckActionKind): {
  title: string;
  label: string;
  confirm: string;
} {
  if (kind === "deal") {
    return {
      title: "Deal cards",
      label: "Cards to deal each player",
      confirm: "Deal",
    };
  }
  if (kind === "draft_deal") {
    return {
      title: "Deal draft packs",
      label: "Cards to deal each player",
      confirm: "Deal Draft",
    };
  }
  return {
    title: "Draw cards",
    label: "Cards to draw",
    confirm: "Draw",
  };
}

export function deckActionFromDataset(
  dataset: { deckAction?: string; deckName?: string } | null | undefined
): { action: DeckActionKind; deckName: string } | null {
  const action = String(dataset?.deckAction || "").trim();
  const deckName = String(dataset?.deckName || "").trim();
  if ((action !== "deal" && action !== "draw" && action !== "draft_deal") || !deckName) {
    return null;
  }
  return { action, deckName };
}

export function visualActionBody(opts: {
  action: DeckActionKind;
  deck: string;
  count: number;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string | number> {
  const body: Record<string, string | number> = {
    action: opts.action,
    deck: opts.deck,
    count: opts.count,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function handCardActionFromDataset(
  value: string | null | undefined
): InspectCardActionKind | null {
  return value === "play" ||
    value === "discard" ||
    value === "show" ||
    value === "draft_take" ||
    value === "draft_return"
    ? value
    : null;
}

export function visualDraftCardActionBody(opts: {
  action: "draft_take" | "draft_return";
  cardId: string;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: opts.action,
    cardId: opts.cardId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualDraftPassBody(opts: {
  direction: DraftDirection;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "draft_pass",
    direction: opts.direction,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualHandActionBody(opts: {
  action: HandActionKind;
  cardId: string;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
  destination?: PlayDestination | null;
  targetUserId?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: opts.action,
    cardId: opts.cardId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  if (opts.action === "play" && (opts.destination === "gameboard" || opts.destination === "playarea")) {
    body.destination = opts.destination;
  }
  if (opts.action === "pass") {
    const targetUserId = String(opts.targetUserId || "").trim();
    if (targetUserId) body.targetUserId = targetUserId;
  }
  return body;
}

export function visualCollectTrickBody(opts: {
  winnerUserId: string;
  source?: "board" | "playareas";
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "collect_trick",
    winnerUserId: opts.winnerUserId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  if (opts.source === "board" || opts.source === "playareas") {
    body.source = opts.source;
  }
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualUndoTrickBody(opts: {
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "undo_trick",
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualDicePoolRollBody(opts: {
  poolId: string;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "dicepool_roll",
    poolId: opts.poolId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualDicePoolMoveBody(opts: {
  poolId: string;
  dieId: string;
  zone?: "active" | "kept" | "platter";
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "dicepool_move",
    poolId: opts.poolId,
    dieId: opts.dieId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  if (opts.zone) body.zone = opts.zone;
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualDicePoolResetBody(opts: {
  poolId: string;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "dicepool_reset",
    poolId: opts.poolId,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualSetTurnBody(opts: {
  targetUserId: string | null;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string | null> {
  const target =
    opts.targetUserId == null || String(opts.targetUserId).trim() === ""
      ? null
      : String(opts.targetUserId).trim();
  const body: Record<string, string | null> = {
    action: "set_turn",
    targetUserId: target,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualNextTurnBody(opts: {
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string> {
  const body: Record<string, string> = {
    action: "next_turn",
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function visualSetOrderBody(opts: {
  orderedUserIds: string[];
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    action: "set_order",
    orderedUserIds: opts.orderedUserIds,
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

/**
 * HTTP 200 with `{}` or a non-object body is not a table snapshot. Applying it
 * would wipe the hand/board via `asCardList(undefined) === []`.
 */
export function isVisualActionSnapshot(
  payload: unknown
): payload is Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  const obj = payload as Record<string, unknown>;
  if (typeof obj.version === "string" && obj.version.trim()) return true;
  if (typeof obj.channelId === "string" && obj.channelId.trim()) return true;
  if (Array.isArray(obj.hand)) return true;
  if (Array.isArray(obj.playArea)) return true;
  if (Array.isArray(obj.gameBoard)) return true;
  if (Array.isArray(obj.decks)) return true;
  if (obj.status && typeof obj.status === "object" && !Array.isArray(obj.status)) {
    return true;
  }
  return false;
}

export type VisualActionResponseResult =
  | { kind: "http_error"; payload: Record<string, unknown> }
  | { kind: "invalid_body"; payload: Record<string, unknown> }
  | { kind: "snapshot"; payload: Record<string, unknown> };

function asPayloadObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export type StandardDieSides = 4 | 6 | 8 | 10 | 12 | 20;
export const STANDARD_DIE_SIDES: readonly StandardDieSides[] =
  shared.STANDARD_DIE_SIDES as StandardDieSides[];

export const DICE_MULTIPLIER_MIN = 1;
export const DICE_MULTIPLIER_MAX = 20;
export const DEFAULT_DICE_MULTIPLIER = 1;

export function parseDiceMultiplier(value: unknown): number | null {
  let num: number;
  if (typeof value === "number") {
    num = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    num = Number.parseInt(trimmed, 10);
  } else {
    return null;
  }
  if (
    !Number.isInteger(num) ||
    num < DICE_MULTIPLIER_MIN ||
    num > DICE_MULTIPLIER_MAX
  ) {
    return null;
  }
  return num;
}

export function sanitizeDiceMultiplierInput(raw: string): string {
  const digits = String(raw ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  const trimmed = digits.replace(/^0+/, "");
  if (!trimmed) return "";
  if (trimmed.length > 2) return String(DICE_MULTIPLIER_MAX);
  const num = Number.parseInt(trimmed, 10);
  if (num > DICE_MULTIPLIER_MAX) return String(DICE_MULTIPLIER_MAX);
  return String(num);
}

export function dieButtonRollRequest(
  sides: StandardDieSides,
  multiplier: number
): { sides: StandardDieSides } | { expression: string } {
  const safeMultiplier = parseDiceMultiplier(multiplier) ?? DEFAULT_DICE_MULTIPLIER;
  if (safeMultiplier <= 1) return { sides };
  return { expression: `${safeMultiplier}d${sides}` };
}

export type DiceRollSource = "die_button" | "expression" | "custom_die";
export type DiceControlId =
  | "dice-multiplier-input"
  | "dice-expression-input"
  | "dice-custom-select";

export function invalidDiceControlForError(
  source: DiceRollSource,
  errorCode: unknown
): DiceControlId | null {
  const code = String(errorCode || "").trim();
  if (source === "expression" && code === "invalid_roll_expression") {
    return "dice-expression-input";
  }
  if (source === "custom_die" && code === "invalid_custom_die") {
    return "dice-custom-select";
  }
  if (source === "die_button" && code === "invalid_dice_multiplier") {
    return "dice-multiplier-input";
  }
  return null;
}

export type VisualRollDie = {
  sides: StandardDieSides;
  landedFaceIndex: number;
  faces?: string[];
};

export type VisualRollPayload = {
  rollType?: "standard" | "custom";
  customDieName?: string;
  source?: string;
  sides?: StandardDieSides | null;
  expression: string;
  result: number | string;
  rolled: Array<number | string>;
  results?: string[];
  total?: number | null;
  dieSides?: string[];
  faces?: string[];
  landedFaceIndex?: number;
  dice?: VisualRollDie[];
  rollerName?: string;
};

export type VisualDieAnimationRequest = {
  sides: StandardDieSides;
  faces: string[];
  targetFaceIndex: number;
};

function defaultDieFaces(sides: StandardDieSides): string[] {
  return Array.from({ length: sides }, (_, i) => String(i + 1));
}

export function visualRollDiceRequests(
  roll: VisualRollPayload
): VisualDieAnimationRequest[] {
  if (Array.isArray(roll.dice) && roll.dice.length > 0) {
    return roll.dice.map((die) => ({
      sides: die.sides,
      faces:
        Array.isArray(die.faces) && die.faces.length === die.sides
          ? die.faces
          : defaultDieFaces(die.sides),
      targetFaceIndex: die.landedFaceIndex,
    }));
  }
  if (
    roll.sides != null &&
    Array.isArray(roll.faces) &&
    typeof roll.landedFaceIndex === "number"
  ) {
    return [
      {
        sides: roll.sides,
        faces: roll.faces,
        targetFaceIndex: roll.landedFaceIndex,
      },
    ];
  }
  return [];
}

export function dieSidesFromDataset(
  value: string | null | undefined
): StandardDieSides | null {
  const num = Number(String(value ?? "").trim());
  if (!Number.isInteger(num)) return null;
  return (STANDARD_DIE_SIDES as readonly number[]).includes(num)
    ? (num as StandardDieSides)
    : null;
}

export function visualRollActionBody(opts: {
  sides?: StandardDieSides;
  expression?: string;
  customDie?: string;
  channelId: string;
  guildId: string;
  requestId?: string | null;
  fixture?: string | null;
}): Record<string, string | number> {
  const body: Record<string, string | number> = {
    action: "roll",
    channelId: opts.channelId,
    guildId: opts.guildId,
  };
  const customDie =
    typeof opts.customDie === "string" ? opts.customDie.trim() : "";
  const expression =
    typeof opts.expression === "string" ? opts.expression.trim() : "";
  if (customDie) {
    body.customDie = customDie;
  } else if (expression) {
    body.expression = expression;
  } else if (opts.sides != null) {
    body.sides = opts.sides;
  }
  const requestId = String(opts.requestId || "").trim();
  if (requestId) body.requestId = requestId;
  const fixture = String(opts.fixture || "").trim();
  if (fixture) body.fixture = fixture;
  return body;
}

export function formatVisualRollSummary(roll: VisualRollPayload): string {
  const rolled = Array.isArray(roll.rolled) ? roll.rolled : [];
  if (roll.rollType === "custom") {
    const label = (roll.customDieName || roll.expression).trim();
    const values =
      Array.isArray(roll.results) && roll.results.length > 0
        ? roll.results.map((v) => String(v))
        : rolled.map((v) => String(v));
    if (values.length <= 1) {
      return `${label} → ${values[0] ?? String(roll.result)}`;
    }
    const shown = values.slice(0, 8).join(", ");
    const suffix = values.length > 8 ? ", …" : "";
    if (typeof roll.total === "number" && Number.isFinite(roll.total)) {
      return `${label} → ${roll.total} (${shown}${suffix})`;
    }
    return `${label} → ${shown}${suffix}`;
  }
  if (
    roll.sides != null &&
    rolled.length === 1 &&
    roll.result === rolled[0]
  ) {
    return `d${roll.sides} → ${roll.result}`;
  }
  const expr = roll.expression.trim();
  if (rolled.length === 0 || (rolled.length === 1 && roll.result === rolled[0])) {
    return `${expr} → ${roll.result}`;
  }
  const shown = rolled.slice(0, 8).join(", ");
  const suffix = rolled.length > 8 ? ", …" : "";
  return `${expr} → ${roll.result} (${shown}${suffix})`;
}

export type VisualRollResponseResult =
  | { kind: "http_error"; payload: Record<string, unknown> }
  | { kind: "invalid_body"; payload: Record<string, unknown> }
  | { kind: "roll"; roll: VisualRollPayload; channelPosted: boolean };

function isVisualRollPayload(value: unknown): value is VisualRollPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (typeof obj.expression !== "string" || !obj.expression.trim()) return false;
  const isCustom = obj.rollType === "custom";
  if (isCustom) {
    if (typeof obj.customDieName !== "string" || !obj.customDieName.trim()) {
      return false;
    }
    const validResult =
      (typeof obj.result === "string" && obj.result.length > 0) ||
      (typeof obj.result === "number" && Number.isFinite(obj.result));
    if (!validResult) return false;
    if (
      !Array.isArray(obj.rolled) ||
      obj.rolled.length === 0 ||
      !obj.rolled.every(
        (v) =>
          (typeof v === "string" && v.length > 0) ||
          (typeof v === "number" && Number.isFinite(v))
      )
    ) {
      return false;
    }
  } else {
    if (typeof obj.result !== "number" || !Number.isFinite(obj.result)) return false;
    if (
      !Array.isArray(obj.rolled) ||
      obj.rolled.length === 0 ||
      !obj.rolled.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      return false;
    }
  }
  if (obj.sides != null) {
    if (dieSidesFromDataset(String(obj.sides)) == null) return false;
    if (!Array.isArray(obj.faces) || obj.faces.length !== obj.sides) return false;
    if (
      typeof obj.landedFaceIndex !== "number" ||
      !Number.isInteger(obj.landedFaceIndex) ||
      obj.landedFaceIndex < 0 ||
      obj.landedFaceIndex >= obj.faces.length
    ) {
      return false;
    }
  }
  if (obj.dice !== undefined) {
    if (!Array.isArray(obj.dice)) return false;
    for (const item of obj.dice) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const die = item as Record<string, unknown>;
      const validSides =
        typeof die.sides === "number" ? dieSidesFromDataset(String(die.sides)) : null;
      if (validSides == null) return false;
      if (
        typeof die.landedFaceIndex !== "number" ||
        !Number.isInteger(die.landedFaceIndex) ||
        die.landedFaceIndex < 0 ||
        die.landedFaceIndex >= validSides
      ) {
        return false;
      }
      if (
        die.faces !== undefined &&
        (!Array.isArray(die.faces) ||
          die.faces.length !== validSides ||
          !die.faces.every((label) => typeof label === "string"))
      ) {
        return false;
      }
    }
  }
  return true;
}

export async function readVisualRollResponse(response: {
  ok: boolean;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}): Promise<VisualRollResponseResult> {
  let parsed: unknown = null;
  try {
    if (typeof response.text === "function") {
      const raw = await response.text();
      const trimmed = String(raw ?? "").trim();
      if (trimmed) parsed = JSON.parse(trimmed);
    } else if (typeof response.json === "function") {
      parsed = await response.json();
    }
  } catch {
    parsed = null;
  }
  const payload = asPayloadObject(parsed);
  if (!response.ok) return { kind: "http_error", payload };
  if (!isVisualRollPayload(payload.roll)) return { kind: "invalid_body", payload };
  return {
    kind: "roll",
    roll: payload.roll,
    channelPosted: payload.channelPosted !== false,
  };
}

export async function readVisualActionResponse(response: {
  ok: boolean;
  text?: () => Promise<string>;
  json?: () => Promise<unknown>;
}): Promise<VisualActionResponseResult> {
  let parsed: unknown = null;
  try {
    if (typeof response.text === "function") {
      const raw = await response.text();
      const trimmed = String(raw ?? "").trim();
      if (trimmed) parsed = JSON.parse(trimmed);
    } else if (typeof response.json === "function") {
      parsed = await response.json();
    }
  } catch {
    parsed = null;
  }
  const payload = asPayloadObject(parsed);
  if (!response.ok) return { kind: "http_error", payload };
  if (!isVisualActionSnapshot(parsed)) return { kind: "invalid_body", payload };
  return { kind: "snapshot", payload };
}
