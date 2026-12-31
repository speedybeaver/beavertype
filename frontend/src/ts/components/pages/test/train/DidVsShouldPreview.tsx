import { ANSI_KEY_GEOMETRY, type FingerId } from "@monkeytype/analysis";
import { createMemo, createSignal, For, JSXElement, Show } from "solid-js";

import {
  getDidVsShouldData,
  isPreviewCollapsed,
  setFingerOverride,
  type TimingBar,
} from "../../../../analysis/trainSession";
import { cn } from "../../../../utils/cn";

/** 2.5 px per millisecond for the razor-thin two-lane piano roll. */
const PX_PER_MS = 2.5;
const STRIP_MAX_WIDTH_PX = 420;

const ALL_FINGERS: readonly FingerId[] = [
  "L5",
  "L4",
  "L3",
  "L2",
  "L1",
  "R1",
  "R2",
  "R3",
  "R4",
  "R5",
];

function codeLabel(code: string): string {
  if (code.startsWith("Key")) return code.slice(3).toUpperCase();
  if (code === "Space") return "␣";
  if (code === "Semicolon") return ";";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Slash") return "/";
  return code;
}

function isSoundMuted(): boolean {
  try {
    return window.localStorage.getItem("beavertype:soundMuted") === "true";
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Synthesizes subtle click pairs for DID vs. SHOULD at 0.3x then 1x speed. Zero file fetches. */
export function playDidVsShouldCadence(
  didBars: readonly TimingBar[],
  shouldBars: readonly TimingBar[],
): void {
  if (isSoundMuted() || typeof AudioContext === "undefined") return;
  try {
    const ctx = new AudioContext();
    const clickAt = (
      offsetSec: number,
      freq: number,
      gainVal: number,
    ): void => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime + offsetSec;
      osc.type = "triangle";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(gainVal, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.04);
    };

    const schedulePass = (
      bars: readonly TimingBar[],
      baseSec: number,
      slowFactor: number,
      freq: number,
    ): number => {
      let maxEnd = baseSec;
      for (const bar of bars) {
        const at = baseSec + (bar.startMs / 1000) * slowFactor;
        clickAt(at, bar.isError ? freq * 0.8 : freq, 0.08);
        if (at > maxEnd) maxEnd = at;
      }
      return maxEnd;
    };

    // 0.3x slow pass (1 / 0.3 ~= 3.33x duration), then 1x full speed pass
    let cursor = 0.04;
    cursor = schedulePass(didBars, cursor, 1 / 0.3, 300) + 0.25;
    cursor = schedulePass(shouldBars, cursor, 1 / 0.3, 520) + 0.32;
    cursor = schedulePass(didBars, cursor, 1, 300) + 0.2;
    cursor = schedulePass(shouldBars, cursor, 1, 520);

    setTimeout(() => void ctx.close(), Math.ceil((cursor + 0.2) * 1000));
  } catch {
    // Audio is optional; never throw into typing loop.
  }
}

function TimingLane(props: {
  label: string;
  bars: readonly TimingBar[];
  tone: "did" | "should";
  maxEndMs: number;
}): JSXElement {
  const totalWidth = () =>
    Math.min(STRIP_MAX_WIDTH_PX, Math.max(120, props.maxEndMs * PX_PER_MS));
  const scale = () => {
    const raw = Math.max(1, props.maxEndMs) * PX_PER_MS;
    return raw > STRIP_MAX_WIDTH_PX
      ? STRIP_MAX_WIDTH_PX / Math.max(1, props.maxEndMs)
      : PX_PER_MS;
  };

  return (
    <div
      class="flex items-center gap-2"
      data-ui-element={
        props.tone === "did" ? "didTimingLane" : "shouldTimingLane"
      }
    >
      <span
        class={cn(
          "w-14 shrink-0 text-[10px] font-semibold tracking-wider uppercase",
          props.tone === "did" ? "text-error" : "text-main",
        )}
      >
        {props.label}
      </span>
      <div
        class="relative h-5 overflow-hidden rounded-sm bg-bg"
        style={{ width: `${totalWidth()}px` }}
      >
        <For each={props.bars}>
          {(bar) => {
            const leftPx = () => Math.max(0, bar.startMs * scale());
            const widthPx = () => Math.max(14, bar.holdMs * scale());
            return (
              <div
                class={cn(
                  "absolute top-0.5 flex h-4 items-center justify-center rounded-[2px] border font-mono text-[9px] leading-none",
                  props.tone === "did"
                    ? "border-error/70 bg-error/30 text-text"
                    : "border-main/80 bg-main/30 text-text",
                )}
                style={{
                  left: `${leftPx()}px`,
                  width: `${widthPx()}px`,
                }}
                title={`${bar.label}: hold ${bar.holdMs}ms${bar.overlapMs > 0 ? `, overlap ${bar.overlapMs}ms` : ""}`}
              >
                {bar.label}
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}

function LocalAnsiCluster(props: {
  clusterCodes: readonly string[];
  activeCodes: readonly string[];
  canShowFingerBadges: boolean;
  fingerFor: (code: string) => FingerId | null;
}): JSXElement {
  const layout = createMemo(() => {
    const items = props.clusterCodes
      .map((code) => ({
        code,
        geo: ANSI_KEY_GEOMETRY[code],
      }))
      .filter(
        (x): x is { code: string; geo: NonNullable<typeof x.geo> } =>
          x.geo !== undefined,
      );

    if (items.length === 0) {
      return { items: [], minX: 0, minY: 0, width: 120, height: 60 };
    }
    const minX = Math.min(...items.map((i) => i.geo.col));
    const minY = Math.min(...items.map((i) => i.geo.row));
    const maxX = Math.max(...items.map((i) => i.geo.col + i.geo.width));
    const maxY = Math.max(...items.map((i) => i.geo.row + 1));
    return {
      items,
      minX,
      minY,
      width: (maxX - minX) * 28 + 12,
      height: (maxY - minY) * 28 + 12,
    };
  });

  return (
    <svg
      viewBox={`0 0 ${layout().width} ${layout().height}`}
      class="h-14 w-auto shrink-0 select-none"
      role="img"
      aria-label="Local keyboard cluster"
      data-ui-element="localAnsiCluster"
    >
      <For each={layout().items}>
        {({ code, geo }) => {
          const isActive = () => props.activeCodes.includes(code);
          const x = () => (geo.col - layout().minX) * 28 + 6;
          const y = () => (geo.row - layout().minY) * 28 + 6;
          const w = () => geo.width * 26;
          const finger = () =>
            props.canShowFingerBadges ? props.fingerFor(code) : null;
          return (
            <g>
              <rect
                x={x()}
                y={y()}
                width={w()}
                height={24}
                rx={4}
                class={cn(
                  "transition-colors",
                  isActive()
                    ? "fill-main/25 stroke-main"
                    : "fill-bg stroke-sub/40",
                )}
                style={{ "stroke-width": isActive() ? "1.5" : "1" }}
              ></rect>
              <text
                x={x() + w() / 2}
                y={y() + (finger() !== null ? 10 : 15)}
                style={{ "text-anchor": "middle" }}
                class={cn(
                  "font-mono text-[9px] font-semibold",
                  isActive() ? "fill-main" : "fill-sub",
                )}
              >
                {codeLabel(code)}
              </text>
              <Show when={finger()}>
                {(f) => (
                  <text
                    x={x() + w() / 2}
                    y={y() + 20}
                    style={{ "text-anchor": "middle" }}
                    class="fill-sub font-mono text-[7px]"
                  >
                    {f()}
                  </text>
                )}
              </Show>
            </g>
          );
        }}
      </For>
    </svg>
  );
}

export type DidVsShouldPreviewProps = {
  /**
   * The 3D hands. Read twice per mount, so pass an element created once, not
   * inline JSX (see TrainPreview).
   */
  handCanvas?: JSXElement;
  /** Force visible in tests or storybook regardless of collapse state. */
  forceVisible?: boolean;
};

/**
 * 0 ms inline DID-vs-SHOULD timing strip + zoomed 4-6 key ANSI cluster.
 * Collapses immediately on the user's very first keystroke so typing is 100% distraction-free.
 */
export function DidVsShouldPreview(props: DidVsShouldPreviewProps): JSXElement {
  const [fixOpen, setFixOpen] = createSignal(false);
  const [selectedFixCode, setSelectedFixCode] = createSignal<string | null>(
    null,
  );

  const data = createMemo(() => getDidVsShouldData());
  const visible = () =>
    (props.forceVisible === true || !isPreviewCollapsed()) && data() !== null;

  const maxEndMs = createMemo(() => {
    const d = data();
    if (d === null) return 150;
    const all = [...d.didBars, ...d.shouldBars];
    return Math.max(120, ...all.map((b) => b.startMs + b.holdMs + 10));
  });

  const activeFixCode = (codes: readonly string[]): string => {
    const sel = selectedFixCode();
    if (sel !== null && codes.includes(sel)) return sel;
    return codes[0] ?? "KeyL";
  };

  return (
    <Show when={visible() && data()}>
      {(d) => (
        <section
          data-ui-element="didVsShouldPreview"
          class={cn(
            "mx-auto mb-3 flex w-full max-w-2xl flex-col gap-2 rounded-lg border border-sub/20 bg-sub-alt px-3 py-2 text-xs text-sub",
            !prefersReducedMotion() && "transition-opacity duration-100",
          )}
          aria-label="Timing comparison preview"
        >
          {/* Stays empty until the lazy 3D hands load, or if they can't */}
          <Show when={props.handCanvas}>
            {/* twice as wide as tall: 50vh keeps the words below in view */}
            <div
              data-ui-element="handCanvasSlot"
              class="mx-auto w-full max-w-[50vh] empty:hidden"
            >
              {props.handCanvas}
            </div>
          </Show>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-2 text-[11px]">
                <span class="font-mono font-semibold text-main">
                  {d().feature}
                </span>
                <span class="text-sub">{d().cleanRateText}</span>
                <Show
                  when={!d().canShowFingerBadges}
                  fallback={
                    <span class="text-[10px] text-sub/80">
                      finger model confident
                    </span>
                  }
                >
                  <span class="text-[10px] text-sub/80">
                    timing &amp; overlap focus
                  </span>
                </Show>
              </div>
              <TimingLane
                label="DID"
                bars={d().didBars}
                tone="did"
                maxEndMs={maxEndMs()}
              />
              <TimingLane
                label="SHOULD"
                bars={d().shouldBars}
                tone="should"
                maxEndMs={maxEndMs()}
              />
            </div>

            <div class="flex items-center gap-3">
              <LocalAnsiCluster
                clusterCodes={d().clusterCodes}
                activeCodes={d().activeCodes}
                canShowFingerBadges={d().canShowFingerBadges}
                fingerFor={(code) => d().fingerModel.keys[code]?.finger ?? null}
              />

              <div class="flex flex-col items-end gap-1">
                <button
                  type="button"
                  data-ui-element="playCadenceButton"
                  class="rounded border border-sub/30 bg-bg px-2 py-0.5 text-[10px] text-sub hover:border-main hover:text-main"
                  onClick={() =>
                    playDidVsShouldCadence(d().didBars, d().shouldBars)
                  }
                >
                  0.3× / 1× clicks
                </button>
                <button
                  type="button"
                  data-ui-element="wrongFingerButton"
                  class="text-[10px] text-sub underline-offset-2 hover:text-main hover:underline"
                  onClick={() => setFixOpen((prev) => !prev)}
                >
                  Wrong finger? Tap to fix
                </button>
              </div>
            </div>
          </div>

          <Show when={fixOpen()}>
            <div
              data-ui-element="fingerOverridePicker"
              class="flex flex-wrap items-center gap-2 border-t border-sub/20 pt-2 text-[10px]"
            >
              <span class="text-sub">Key:</span>
              <For each={d().activeCodes}>
                {(code) => (
                  <button
                    type="button"
                    class={cn(
                      "rounded border px-1.5 py-0.5 font-mono",
                      activeFixCode(d().activeCodes) === code
                        ? "border-main bg-main/15 text-main"
                        : "border-sub/30 bg-bg text-sub",
                    )}
                    onClick={() => setSelectedFixCode(code)}
                  >
                    {codeLabel(code)}
                  </button>
                )}
              </For>
              <span class="ml-1 text-sub">Finger:</span>
              <For each={ALL_FINGERS}>
                {(finger) => (
                  <button
                    type="button"
                    data-finger={finger}
                    class="rounded border border-sub/30 bg-bg px-1.5 py-0.5 font-mono text-sub hover:border-main hover:text-main"
                    onClick={() => {
                      setFingerOverride(activeFixCode(d().activeCodes), finger);
                      setFixOpen(false);
                    }}
                  >
                    {finger}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
