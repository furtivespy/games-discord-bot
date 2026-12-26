export type LobbyGame = {
  channelId?: string;
  channelName?: string;
  playerCount?: number;
  gameName?: string;
};

export type NormalizedLobbyGame = {
  channelId: string;
  channelName: string;
  playerCount: number | null;
  gameName: string | null;
};

export type LobbyMode = "hidden" | "games" | "empty";

export type RenderLobbyOptions = {
  disabled?: boolean;
  onSelectGame?: (channelId: string) => void;
};

export function normalizeLobbyGames(
  games: readonly LobbyGame[] | null | undefined
): NormalizedLobbyGame[] {
  if (!Array.isArray(games)) return [];
  const normalized: NormalizedLobbyGame[] = [];
  const seen = new Set<string>();
  for (const game of games) {
    const channelId =
      typeof game?.channelId === "string" ? game.channelId.trim() : "";
    if (!channelId || seen.has(channelId)) continue;
    seen.add(channelId);
    const channelName =
      typeof game?.channelName === "string" && game.channelName.trim()
        ? game.channelName.trim()
        : channelId;
    const rawCount = game?.playerCount;
    const playerCount =
      typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0
        ? Math.floor(rawCount)
        : null;
    const rawGameName =
      typeof game?.gameName === "string" ? game.gameName.trim() : "";
    const gameName =
      rawGameName && rawGameName !== channelName ? rawGameName : null;
    normalized.push({ channelId, channelName, playerCount, gameName });
  }
  return normalized;
}

export function lobbyGamesSubtitle(count: number): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  if (safe === 1) return "1 active table ready — pick a seat to jump in.";
  return `${safe} active tables ready — pick a seat to jump in.`;
}

export function formatLobbyPlayerCount(count: number | null): string | null {
  if (count == null || !Number.isFinite(count) || count < 0) return null;
  const whole = Math.floor(count);
  return whole === 1 ? "1 player" : `${whole} players`;
}

function createEnterArrowSvg(doc: Document): SVGSVGElement {
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "lobby-table-enter-icon");
  const path = doc.createElementNS(svgNs, "path");
  path.setAttribute("d", "M7.5 4.5L13 10l-5.5 5.5");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

export function setLobbyCardsDisabled(doc: Document, disabled: boolean): void {
  doc
    .querySelectorAll<HTMLButtonElement>("button.lobby-table-card")
    .forEach((button) => {
      button.disabled = disabled;
    });
}

export function renderLobby(
  doc: Document,
  mode: LobbyMode,
  games: readonly LobbyGame[] = [],
  options: RenderLobbyOptions = {}
): void {
  const lobby = doc.getElementById("lobby");
  const gamesSection = doc.getElementById("lobby-games");
  const emptySection = doc.getElementById("lobby-empty");
  const subtitle = doc.getElementById("lobby-games-subtitle");
  const list = doc.getElementById("lobby-games-list");
  if (!lobby) return;

  if (mode === "hidden") {
    lobby.hidden = true;
    if (gamesSection) gamesSection.hidden = true;
    if (emptySection) emptySection.hidden = true;
    return;
  }

  const normalized = mode === "games" ? normalizeLobbyGames(games) : [];
  const effectiveMode: "games" | "empty" =
    mode === "games" && normalized.length > 0 ? "games" : "empty";

  lobby.hidden = false;
  if (gamesSection) gamesSection.hidden = effectiveMode !== "games";
  if (emptySection) emptySection.hidden = effectiveMode !== "empty";

  if (effectiveMode !== "games") {
    list?.replaceChildren();
    return;
  }

  if (subtitle) {
    subtitle.textContent = lobbyGamesSubtitle(normalized.length);
  }
  if (!list) return;

  list.classList.toggle("is-single", normalized.length === 1);
  list.replaceChildren();

  for (const game of normalized) {
    const item = doc.createElement("li");
    item.className = "lobby-game-item";

    const button = doc.createElement("button");
    button.type = "button";
    button.className = "lobby-table-card";
    button.dataset.channelId = game.channelId;
    button.disabled = Boolean(options.disabled);

    const head = doc.createElement("div");
    head.className = "lobby-table-card-head";

    const hash = doc.createElement("span");
    hash.className = "lobby-table-hash";
    hash.setAttribute("aria-hidden", "true");
    hash.textContent = "#";

    const name = doc.createElement("span");
    name.className = "lobby-table-name";
    name.textContent = game.channelName;

    head.append(hash, name);

    const footer = doc.createElement("div");
    footer.className = "lobby-table-card-footer";

    const meta = doc.createElement("div");
    meta.className = "lobby-table-meta";

    if (game.gameName) {
      const gamePill = doc.createElement("span");
      gamePill.className = "lobby-table-meta-pill";
      gamePill.textContent = game.gameName;
      meta.append(gamePill);
    }

    const playersLabel = formatLobbyPlayerCount(game.playerCount);
    if (playersLabel) {
      const playersPill = doc.createElement("span");
      playersPill.className = "lobby-table-meta-pill";
      playersPill.textContent = playersLabel;
      meta.append(playersPill);
    }

    const enter = doc.createElement("span");
    enter.className = "lobby-table-enter";
    enter.textContent = "Open table";
    enter.append(createEnterArrowSvg(doc));

    footer.append(meta, enter);
    button.append(head, footer);

    button.addEventListener("click", () => {
      if (button.disabled) return;
      options.onSelectGame?.(game.channelId);
    });

    item.append(button);
    list.append(item);
  }
}
