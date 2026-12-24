import type { SnapshotDicePool, SnapshotDicePoolDie } from "./tableLayout";

export type DicePoolZone = "active" | "kept" | "platter";

export type DicePoolTrayCallbacks = {
  onRoll: (poolId: string) => void;
  onMove: (poolId: string, dieId: string) => void;
  onReset: (poolId: string) => void;
  onSelectPool: (poolId: string) => void;
};

type DicePoolIconKind = "die" | "lock" | "platter" | "reset";

const SVG_NS = "http://www.w3.org/2000/svg";

const ZONE_META: Record<DicePoolZone, { label: string; icon: DicePoolIconKind }> = {
  active: { label: "Active", icon: "die" },
  kept: { label: "Kept", icon: "lock" },
  platter: { label: "Platter", icon: "platter" },
};

function createStrokeIcon(kind: DicePoolIconKind): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", "dice-pool-icon");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const add = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    svg.append(el);
  };

  if (kind === "die") {
    add("rect", { x: "4", y: "4", width: "16", height: "16", rx: "3" });
    add("circle", { cx: "9", cy: "9", r: "1.2", fill: "currentColor", stroke: "none" });
    add("circle", { cx: "12", cy: "12", r: "1.2", fill: "currentColor", stroke: "none" });
    add("circle", { cx: "15", cy: "15", r: "1.2", fill: "currentColor", stroke: "none" });
  } else if (kind === "lock") {
    add("rect", { x: "5", y: "11", width: "14", height: "9", rx: "2" });
    add("path", { d: "M8 11V7a4 4 0 0 1 8 0v4" });
  } else if (kind === "platter") {
    add("path", { d: "M3 16h18" });
    add("path", { d: "M5 16a7 7 0 0 1 14 0" });
    add("path", { d: "M12 6v3" });
    add("path", { d: "M2 19h20" });
  } else {
    add("path", { d: "M4 12a8 8 0 0 1 13.66-5.66L20 8.5" });
    add("path", { d: "M20 4v4.5h-4.5" });
    add("path", { d: "M20 12a8 8 0 0 1-13.66 5.66L4 15.5" });
    add("path", { d: "M4 20v-4.5h4.5" });
  }
  return svg;
}

const VALID_COLOR_CLASSES = new Set([
  "white",
  "yellow",
  "blue",
  "green",
  "orange",
  "purple",
  "red",
  "black",
  "brown",
  "pink",
  "teal",
  "gold",
  "gray",
]);

export function resolveSelectedPool(
  pools: SnapshotDicePool[],
  selectedPoolId: string | null
): SnapshotDicePool | null {
  if (!Array.isArray(pools) || pools.length === 0) return null;
  if (selectedPoolId) {
    const match = pools.find((p) => p.id === selectedPoolId);
    if (match) return match;
  }
  return pools[0] ?? null;
}

export function visibleZonesForPool(pool: SnapshotDicePool): DicePoolZone[] {
  const configured = Array.isArray(pool.zones) ? pool.zones : ["active", "kept"];
  const dice = Array.isArray(pool.dice) ? pool.dice : [];
  const zones: DicePoolZone[] = ["active"];
  if (configured.includes("kept") || dice.some((d) => d.zone === "kept")) {
    zones.push("kept");
  }
  if (configured.includes("platter") || dice.some((d) => d.zone === "platter")) {
    zones.push("platter");
  }
  return zones;
}

export function dieColorClass(color: string | null | undefined): string {
  const key = String(color || "").trim().toLowerCase();
  if (VALID_COLOR_CLASSES.has(key)) return `dice-pool-color-${key}`;
  return "dice-pool-color-default";
}

function buildDieButton(
  pool: SnapshotDicePool,
  die: SnapshotDicePoolDie,
  {
    busy,
    rolling,
    onMove,
  }: { busy: boolean; rolling: boolean; onMove: (poolId: string, dieId: string) => void }
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `dice-pool-die ${dieColorClass(die.color)}${
    die.kind === "custom" ? " dice-pool-die-custom" : ""
  }${rolling ? " dice-pool-die-rolling" : ""}`;
  btn.dataset.poolId = pool.id;
  btn.dataset.dieId = die.id;
  btn.dataset.dieZone = die.zone;
  if (die.color) btn.dataset.dieColor = die.color;
  btn.disabled = busy;

  const displayName = die.label || `#${die.id}`;
  const valueText = die.value == null || die.value === "" ? "—" : String(die.value);
  const kindDesc =
    die.kind === "custom" && die.customDieName
      ? die.customDieName
      : `d${die.sides || 6}`;
  const zoneHint = visibleZonesForPool(pool).join(" → ");
  btn.title = `${displayName} (${kindDesc}) — click to move (${zoneHint})`;
  btn.setAttribute(
    "aria-label",
    `${displayName}: ${valueText}, in ${die.zone}. Click to move.`
  );

  const face = document.createElement("span");
  face.className = "dice-pool-die-face";
  face.textContent = valueText;

  const caption = document.createElement("span");
  caption.className = "dice-pool-die-label";
  caption.textContent = displayName;

  btn.append(face, caption);

  btn.addEventListener("click", (event) => {
    event.preventDefault();
    onMove(pool.id, die.id);
  });

  return btn;
}

export function renderDicePoolTrayElement(
  root: HTMLElement | null,
  pools: SnapshotDicePool[],
  options: {
    selectedPoolId: string | null;
    busy: boolean;
    rollingPoolId?: string | null;
    rollingDieIds?: Set<string> | null;
    callbacks: DicePoolTrayCallbacks;
  }
): string | null {
  if (!root) return null;
  const list = Array.isArray(pools) ? pools : [];
  if (list.length === 0) {
    root.hidden = true;
    root.replaceChildren();
    return null;
  }

  const activePool = resolveSelectedPool(list, options.selectedPoolId);
  if (!activePool) {
    root.hidden = true;
    root.replaceChildren();
    return null;
  }

  const header = document.createElement("div");
  header.className = "dice-pool-header";

  const titleGroup = document.createElement("div");
  titleGroup.className = "dice-pool-title-group";

  const heading = document.createElement("h2");
  heading.textContent = "Dice Tray";

  const poolBadge = document.createElement("span");
  poolBadge.className = "dice-pool-meta";
  const rollLabel =
    activePool.rollCount > 0 ? `Roll #${activePool.rollCount}` : "Ready";
  poolBadge.textContent = `${activePool.name} · ${rollLabel}`;

  titleGroup.append(heading, poolBadge);

  const actions = document.createElement("div");
  actions.className = "dice-pool-actions";

  const dice = Array.isArray(activePool.dice) ? activePool.dice : [];
  const activeCount = dice.filter((d) => d.zone === "active").length;

  const rollBtn = document.createElement("button");
  rollBtn.type = "button";
  rollBtn.className = "dice-pool-action-btn dice-pool-roll-btn";
  rollBtn.dataset.dicepoolAction = "roll";
  rollBtn.append(
    createStrokeIcon("die"),
    document.createTextNode(
      activePool.rollCount > 0 ? "Reroll Active" : "Roll Active"
    )
  );
  rollBtn.disabled = options.busy || activeCount === 0;
  rollBtn.addEventListener("click", (event) => {
    event.preventDefault();
    options.callbacks.onRoll(activePool.id);
  });

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "dice-pool-action-btn dice-pool-reset-btn";
  resetBtn.dataset.dicepoolAction = "reset";
  resetBtn.append(
    createStrokeIcon("reset"),
    document.createTextNode("Reset Turn")
  );
  resetBtn.disabled = options.busy;
  resetBtn.addEventListener("click", (event) => {
    event.preventDefault();
    options.callbacks.onReset(activePool.id);
  });

  actions.append(rollBtn, resetBtn);
  header.append(titleGroup, actions);

  const fragment = document.createDocumentFragment();
  fragment.append(header);

  if (list.length > 1) {
    const tabs = document.createElement("div");
    tabs.className = "dice-pool-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Dice pools");
    for (const pool of list) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.role = "tab";
      const isSelected = pool.id === activePool.id;
      tab.className = `dice-pool-tab${isSelected ? " is-selected" : ""}`;
      tab.setAttribute("aria-selected", isSelected ? "true" : "false");
      tab.textContent = pool.name;
      tab.addEventListener("click", (event) => {
        event.preventDefault();
        options.callbacks.onSelectPool(pool.id);
      });
      tabs.append(tab);
    }
    fragment.append(tabs);
  }

  const zonesRow = document.createElement("div");
  zonesRow.className = "dice-pool-zones";
  const zones = visibleZonesForPool(activePool);
  const rollingIds =
    options.rollingPoolId === activePool.id ? options.rollingDieIds : null;

  for (const zone of zones) {
    const zoneBox = document.createElement("div");
    zoneBox.className = `dice-pool-zone dice-pool-zone-${zone}`;
    zoneBox.dataset.dicepoolZone = zone;

    const zoneDice = dice.filter((d) => d.zone === zone);
    const meta = ZONE_META[zone];

    const zoneHeading = document.createElement("h3");
    zoneHeading.className = "dice-pool-zone-title";
    zoneHeading.append(
      createStrokeIcon(meta.icon),
      document.createTextNode(`${meta.label} (${zoneDice.length})`)
    );

    const diceList = document.createElement("div");
    diceList.className = "dice-pool-dice-list";
    if (zoneDice.length === 0) {
      const empty = document.createElement("span");
      empty.className = "dice-pool-empty";
      empty.textContent = "Empty";
      diceList.append(empty);
    } else {
      for (const die of zoneDice) {
        const isRolling = Boolean(
          zone === "active" && rollingIds && rollingIds.has(die.id)
        );
        diceList.append(
          buildDieButton(activePool, die, {
            busy: options.busy,
            rolling: isRolling,
            onMove: options.callbacks.onMove,
          })
        );
      }
    }

    zoneBox.append(zoneHeading, diceList);
    zonesRow.append(zoneBox);
  }

  fragment.append(zonesRow);
  root.replaceChildren(fragment);
  root.hidden = false;
  return activePool.id;
}
