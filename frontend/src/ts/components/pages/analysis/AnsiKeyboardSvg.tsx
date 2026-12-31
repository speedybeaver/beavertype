import {
  ANSI_KEY_GEOMETRY,
  SPACE_TOKEN,
  type FingerClique,
  type KeyGeometry,
} from "@monkeytype/analysis";
import { createMemo, createUniqueId, For, JSXElement, Show } from "solid-js";

import { cn } from "../../../utils/cn";

const KEY_UNIT = 44;
const KEY_GAP = 4;
const BOARD_PAD = 8;
const KEY_RADIUS = 5;
const BOARD_WIDTH = 15 * KEY_UNIT + BOARD_PAD * 2;
const BOARD_HEIGHT = 5 * KEY_UNIT + BOARD_PAD * 2;

const ANSI_ENTRIES: readonly (readonly [string, KeyGeometry])[] =
  Object.entries(ANSI_KEY_GEOMETRY);

type CliqueVisualStyle = {
  fill: string;
  stroke: string;
};

const CLIQUE_PALETTE: readonly CliqueVisualStyle[] = [
  {
    fill: "color-mix(in srgb, var(--main-color) 24%, var(--bg-color))",
    stroke: "var(--main-color)",
  },
  {
    fill: "color-mix(in srgb, var(--caret-color) 24%, var(--bg-color))",
    stroke: "var(--caret-color)",
  },
  {
    fill: "color-mix(in srgb, var(--text-color) 18%, var(--bg-color))",
    stroke: "var(--text-color)",
  },
  {
    fill: "color-mix(in srgb, var(--main-color) 14%, var(--sub-alt-color))",
    stroke: "color-mix(in srgb, var(--main-color) 65%, var(--text-color))",
  },
  {
    fill: "color-mix(in srgb, var(--error-color) 16%, var(--bg-color))",
    stroke: "color-mix(in srgb, var(--error-color) 65%, var(--sub-color))",
  },
  {
    fill: "color-mix(in srgb, var(--sub-color) 28%, var(--bg-color))",
    stroke: "var(--sub-color)",
  },
];

export type KeyboardEdgeOverlay = {
  fromCode: string;
  toCode: string;
  label?: string;
};

export type ActiveKeyState = {
  isError: boolean;
};

export type AnsiKeyboardSvgProps = {
  keyLabels: Readonly<Record<string, string>>;
  keyToClique?: Readonly<Record<string, string>>;
  cliques?: readonly FingerClique[];
  activeKeys?: ReadonlyMap<string, ActiveKeyState>;
  visitedKeys?: ReadonlyMap<string, ActiveKeyState>;
  edges?: readonly KeyboardEdgeOverlay[];
  /** Corner text per key code; replaces the clique number. */
  badges?: Readonly<Record<string, string>>;
  selectedKey?: string | null;
  /** Makes the keys focusable buttons. */
  onSelectKey?: (code: string) => void;
  /** Null once the pointer leaves the key. */
  onHoverKey?: (code: string | null) => void;
  ariaLabel?: string;
  class?: string;
};

type KeyRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
};

function keyRect(geo: KeyGeometry): KeyRect {
  const x = BOARD_PAD + geo.col * KEY_UNIT;
  const y = BOARD_PAD + (geo.row - 1) * KEY_UNIT;
  const w = geo.width * KEY_UNIT - KEY_GAP;
  const h = KEY_UNIT - KEY_GAP;
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
}

export function formatKeycapLabel(
  code: string,
  keyLabels: Readonly<Record<string, string>>,
): string {
  const raw = keyLabels[code] ?? ANSI_KEY_GEOMETRY[code]?.defaultLabel ?? code;
  if (raw === " " || raw === SPACE_TOKEN) return "␣";
  return raw.length === 1 ? raw.toUpperCase() : raw;
}

export function featureFromCodes(
  fromCode: string,
  toCode: string,
  keyLabels: Readonly<Record<string, string>>,
): string {
  const toFeatureChar = (code: string): string => {
    const raw = keyLabels[code] ?? ANSI_KEY_GEOMETRY[code]?.defaultLabel ?? "";
    if (raw === " " || raw === SPACE_TOKEN || code === "Space") {
      return SPACE_TOKEN;
    }
    return raw.toLowerCase();
  };
  return `${toFeatureChar(fromCode)}${toFeatureChar(toCode)}`;
}

function buildCliqueIndexMap(
  cliques?: readonly FingerClique[],
  keyToClique?: Readonly<Record<string, string>>,
): Map<string, number> {
  const map = new Map<string, number>();
  if (cliques !== undefined) {
    cliques.forEach((clique, idx) => {
      map.set(clique.id, idx);
    });
  }
  if (keyToClique !== undefined) {
    for (const cliqueId of Object.values(keyToClique)) {
      if (!map.has(cliqueId)) {
        map.set(cliqueId, map.size);
      }
    }
  }
  return map;
}

function getCliqueStyle(cliqueIndex: number): CliqueVisualStyle {
  const style = CLIQUE_PALETTE[cliqueIndex % CLIQUE_PALETTE.length];
  return (
    style ?? {
      fill: "var(--sub-alt-color)",
      stroke: "var(--sub-color)",
    }
  );
}

function edgePathGeometry(
  fromCode: string,
  toCode: string,
): { d: string; labelX: number; labelY: number } | null {
  const geoFrom = ANSI_KEY_GEOMETRY[fromCode];
  const geoTo = ANSI_KEY_GEOMETRY[toCode];
  if (geoFrom === undefined || geoTo === undefined) return null;
  const a = keyRect(geoFrom);
  const b = keyRect(geoTo);
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return null;

  const ux = dx / dist;
  const uy = dy / dist;
  const trimStart = Math.min(12, dist * 0.25);
  const trimEnd = Math.min(14, dist * 0.3);
  const x1 = a.cx + ux * trimStart;
  const y1 = a.cy + uy * trimStart;
  const x2 = b.cx - ux * trimEnd;
  const y2 = b.cy - uy * trimEnd;

  const bend = Math.min(14, dist * 0.22);
  const mx = (x1 + x2) / 2 - uy * bend;
  const my = (y1 + y2) / 2 + ux * bend;

  return {
    d: `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    labelX: mx,
    labelY: my,
  };
}

/**
 * Top-down ANSI SVG keyboard driven strictly by ANSI_KEY_GEOMETRY + observed
 * key labels and empirical finger cliques.
 */
export function AnsiKeyboardSvg(props: AnsiKeyboardSvgProps): JSXElement {
  const markerId = `collision-arrow-${createUniqueId()}`;

  const cliqueIndexMap = createMemo(() =>
    buildCliqueIndexMap(props.cliques, props.keyToClique),
  );

  return (
    <svg
      viewBox={`0 0 ${BOARD_WIDTH} ${BOARD_HEIGHT}`}
      role={props.onSelectKey === undefined ? "img" : "group"}
      aria-label={props.ariaLabel ?? "ANSI keyboard map"}
      class={cn("h-auto w-full select-none", props.class)}
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="5.5"
          markerHeight="5.5"
          orient="auto-start-reverse"
        >
          <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--error-color)"></path>
        </marker>
      </defs>

      <rect
        x={0}
        y={0}
        width={BOARD_WIDTH}
        height={BOARD_HEIGHT}
        rx={8}
        fill="var(--bg-color)"
      ></rect>

      <For each={ANSI_ENTRIES}>
        {([code, geo]) => {
          const rect = keyRect(geo);
          const label = (): string => formatKeycapLabel(code, props.keyLabels);
          const cliqueId = (): string | undefined => props.keyToClique?.[code];
          const cliqueIdx = (): number | undefined => {
            const id = cliqueId();
            return id !== undefined ? cliqueIndexMap().get(id) : undefined;
          };
          const cliqueDisplayNum = (): number | null => {
            const idx = cliqueIdx();
            return idx !== undefined ? idx + 1 : null;
          };
          const active = (): ActiveKeyState | undefined =>
            props.activeKeys?.get(code);
          const visited = (): ActiveKeyState | undefined =>
            props.visitedKeys?.get(code);

          const fill = (): string => {
            const act = active();
            if (act !== undefined) {
              return act.isError ? "var(--error-color)" : "var(--main-color)";
            }
            const idx = cliqueIdx();
            if (idx !== undefined) {
              return getCliqueStyle(idx).fill;
            }
            return "var(--sub-alt-color)";
          };

          const isSelected = (): boolean => props.selectedKey === code;
          const corner = (): string | undefined =>
            props.badges === undefined
              ? cliqueDisplayNum()?.toString()
              : props.badges[code];
          const select = (): void => props.onSelectKey?.(code);

          const stroke = (): string => {
            if (isSelected()) return "var(--text-color)";
            const act = active();
            if (act !== undefined) {
              return act.isError ? "var(--error-color)" : "var(--main-color)";
            }
            const vis = visited();
            if (vis !== undefined) {
              return vis.isError ? "var(--error-color)" : "var(--main-color)";
            }
            const idx = cliqueIdx();
            if (idx !== undefined) {
              return getCliqueStyle(idx).stroke;
            }
            return "color-mix(in srgb, var(--sub-color) 30%, transparent)";
          };

          const strokeWidth = (): string => {
            if (isSelected()) return "2.4";
            if (active() !== undefined) return "2.2";
            if (visited() !== undefined) return "1.8";
            if (cliqueIdx() !== undefined) return "1.4";
            return "1";
          };

          const textFill = (): string => {
            if (active() !== undefined) return "var(--bg-color)";
            if (cliqueIdx() !== undefined) return "var(--text-color)";
            return "var(--sub-color)";
          };

          return (
            <g
              data-key-code={code}
              data-clique-id={cliqueId() ?? ""}
              data-key-active={active() !== undefined ? "true" : "false"}
              data-key-error={active()?.isError === true ? "true" : "false"}
              role={props.onSelectKey === undefined ? undefined : "button"}
              tabIndex={props.onSelectKey === undefined ? undefined : 0}
              aria-pressed={
                props.onSelectKey === undefined ? undefined : isSelected()
              }
              aria-label={
                props.onSelectKey === undefined
                  ? undefined
                  : [label(), corner()].filter(Boolean).join(", ")
              }
              class={cn({
                "cursor-pointer outline-none hover:opacity-80 focus-visible:opacity-70":
                  props.onSelectKey !== undefined,
              })}
              onClick={select}
              onKeyDown={(e) => {
                if (props.onSelectKey === undefined) return;
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                select();
              }}
              onMouseEnter={() => props.onHoverKey?.(code)}
              onMouseLeave={() => props.onHoverKey?.(null)}
              onFocus={() => props.onHoverKey?.(code)}
              onBlur={() => props.onHoverKey?.(null)}
            >
              <Show when={active() !== undefined}>
                <rect
                  x={rect.x - 2}
                  y={rect.y - 2}
                  width={rect.w + 4}
                  height={rect.h + 4}
                  rx={KEY_RADIUS + 2}
                  fill="none"
                  stroke={
                    active()?.isError === true
                      ? "var(--error-color)"
                      : "var(--main-color)"
                  }
                  style={{ "stroke-opacity": "0.45", "stroke-width": "2" }}
                ></rect>
              </Show>
              <rect
                x={rect.x}
                y={rect.y}
                width={rect.w}
                height={rect.h}
                rx={KEY_RADIUS}
                fill={fill()}
                stroke={stroke()}
                style={{ "stroke-width": strokeWidth() }}
              ></rect>
              <text
                x={rect.cx}
                y={rect.cy + 4}
                fill={textFill()}
                style={{
                  "text-anchor": "middle",
                  "font-size": label().length > 1 ? "10px" : "12px",
                  "font-weight": active() !== undefined ? "700" : "500",
                  "font-family": "monospace",
                }}
              >
                {label()}
              </text>
              <Show when={corner()}>
                {(text) => (
                  <text
                    x={rect.x + rect.w - 4}
                    y={rect.y + 10}
                    fill={
                      active() !== undefined
                        ? "var(--bg-color)"
                        : "var(--sub-color)"
                    }
                    style={{
                      "text-anchor": "end",
                      "font-size": "8px",
                      "font-family": "monospace",
                    }}
                  >
                    {text()}
                  </text>
                )}
              </Show>
            </g>
          );
        }}
      </For>

      <Show when={(props.edges?.length ?? 0) > 0}>
        <g data-ui-element="collisionEdges">
          <For each={props.edges ?? []}>
            {(edge) => {
              const geom = edgePathGeometry(edge.fromCode, edge.toCode);
              return (
                <Show when={geom}>
                  {(g) => (
                    <g data-collision-edge={`${edge.fromCode}->${edge.toCode}`}>
                      <path
                        d={g().d}
                        fill="none"
                        stroke="var(--error-color)"
                        style={{
                          "stroke-width": "2.2",
                          "stroke-linecap": "round",
                          "stroke-opacity": "0.9",
                          "marker-end": `url(#${markerId})`,
                        }}
                      ></path>
                    </g>
                  )}
                </Show>
              );
            }}
          </For>
        </g>
      </Show>
    </svg>
  );
}
