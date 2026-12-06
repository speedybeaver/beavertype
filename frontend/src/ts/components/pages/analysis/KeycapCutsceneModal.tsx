import {
  SPACE_TOKEN,
  type CutsceneClip,
  type CutsceneKeyEvent,
  type FingerClique,
} from "@monkeytype/analysis";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  JSXElement,
  onCleanup,
  Show,
} from "solid-js";

import { cn } from "../../../utils/cn";
import { Button } from "../../common/Button";
import { Fa } from "../../common/Fa";
import { AnsiKeyboardSvg, type ActiveKeyState } from "./AnsiKeyboardSvg";

const DEFAULT_HOLD_MS = 65;
const TAIL_PAD_MS = 220;
const MIN_DURATION_MS = 180;
const HOP_FLIGHT_THRESHOLD_MS = 25;

type PlaybackSpeed = 0.3 | 1;
type FlightKind = "overlap" | "hop" | "neutral" | "unknown";

type TransitionStripItem = {
  index: number;
  fromKey: string;
  toKey: string;
  flightMs: number | null;
  kind: FlightKind;
  isError: boolean;
  startMs: number;
  endMs: number;
  barWidthPct: number;
};

function formatDisplayKey(key: string): string {
  if (key === " " || key === SPACE_TOKEN) return "␣";
  if (key === "Backspace") return "⌫";
  if (key === "\n" || key === "Enter") return "↵";
  return key;
}

function classifyFlight(flightMs: number | null): FlightKind {
  if (flightMs === null) return "unknown";
  if (flightMs < 0) return "overlap";
  if (flightMs > HOP_FLIGHT_THRESHOLD_MS) return "hop";
  return "neutral";
}

function formatSignedMs(ms: number): string {
  const rounded = Math.round(ms);
  return rounded < 0 ? `${rounded}ms` : `+${rounded}ms`;
}

function computeClipDurationMs(events: readonly CutsceneKeyEvent[]): number {
  let maxEnd = 0;
  for (const ev of events) {
    const end = ev.tRelMs + (ev.dMs ?? DEFAULT_HOLD_MS);
    if (end > maxEnd) maxEnd = end;
  }
  return Math.max(MIN_DURATION_MS, Math.ceil(maxEnd + TAIL_PAD_MS));
}

function computeKeyStatesAtTime(
  events: readonly CutsceneKeyEvent[],
  timeMs: number,
): {
  activeKeys: Map<string, ActiveKeyState>;
  visitedKeys: Map<string, ActiveKeyState>;
} {
  const activeKeys = new Map<string, ActiveKeyState>();
  const visitedKeys = new Map<string, ActiveKeyState>();

  for (const ev of events) {
    const start = ev.tRelMs;
    const end = start + (ev.dMs ?? DEFAULT_HOLD_MS);
    if (timeMs >= start && timeMs <= end) {
      const prev = activeKeys.get(ev.code);
      activeKeys.set(ev.code, {
        isError: (prev?.isError ?? false) || ev.isError,
      });
    } else if (timeMs > end) {
      const prev = visitedKeys.get(ev.code);
      visitedKeys.set(ev.code, {
        isError: (prev?.isError ?? false) || ev.isError,
      });
    }
  }

  return { activeKeys, visitedKeys };
}

function buildTimingStrip(
  events: readonly CutsceneKeyEvent[],
): TransitionStripItem[] {
  const items: TransitionStripItem[] = [];
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1];
    const curr = events[i];
    if (prev === undefined || curr === undefined) continue;
    const flightMs = curr.flightFromPrevMs;
    const kind = classifyFlight(flightMs);
    const absFlight = flightMs !== null ? Math.abs(flightMs) : 0;
    const barWidthPct = Math.min(100, Math.max(12, Math.round(absFlight)));
    items.push({
      index: i,
      fromKey: formatDisplayKey(prev.key),
      toKey: formatDisplayKey(curr.key),
      flightMs,
      kind,
      isError: curr.isError || prev.isError,
      startMs: prev.tRelMs,
      endMs: curr.tRelMs + (curr.dMs ?? DEFAULT_HOLD_MS),
      barWidthPct,
    });
  }
  return items;
}

type TimingStripProps = {
  events: readonly CutsceneKeyEvent[];
  playheadMs: number;
  onSeek: (tMs: number) => void;
};

function OverlapHopTimingStrip(props: TimingStripProps): JSXElement {
  const items = createMemo(() => buildTimingStrip(props.events));

  return (
    <div
      data-ui-element="cutsceneTimingStrip"
      class="flex flex-col gap-1.5 rounded bg-sub-alt/70 p-2.5"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 text-[0.7rem] text-sub">
        <span>Overlap vs. Hop Timing Strip</span>
        <div class="flex items-center gap-3">
          <span class="inline-flex items-center gap-1 text-main">
            <span class="inline-block h-2 w-2 rounded-full bg-main"></span>
            Rollover (&lt;0ms)
          </span>
          <span class="inline-flex items-center gap-1 text-error">
            <span class="inline-block h-2 w-2 rounded-full bg-error"></span>
            Hop dead-air (&gt;{HOP_FLIGHT_THRESHOLD_MS}ms)
          </span>
        </div>
      </div>

      <Show
        when={items().length > 0}
        fallback={
          <div class="text-xs text-sub">
            Single keystroke clip — no transition gap to measure.
          </div>
        }
      >
        <div class="flex flex-wrap gap-1.5">
          <For each={items()}>
            {(item) => {
              const isActive = (): boolean =>
                props.playheadMs >= item.startMs &&
                props.playheadMs <= item.endMs;

              return (
                <button
                  type="button"
                  data-flight-kind={item.kind}
                  class={cn(
                    "flex cursor-pointer flex-col gap-1 rounded border px-2 py-1 text-left font-mono text-[0.7rem] transition-all",
                    item.kind === "overlap" &&
                      "border-main/40 bg-main/15 text-main",
                    item.kind === "hop" &&
                      "border-error/45 bg-error/15 text-error",
                    item.kind === "neutral" && "border-sub/30 bg-bg text-text",
                    item.kind === "unknown" && "border-sub/20 bg-bg text-sub",
                    isActive() && "ring-1 ring-text",
                  )}
                  onClick={() => props.onSeek(item.startMs)}
                >
                  <div class="flex items-center gap-1.5">
                    <span class="font-semibold text-text">
                      {item.fromKey}&rarr;{item.toKey}
                    </span>
                    <span>
                      {item.flightMs !== null
                        ? formatSignedMs(item.flightMs)
                        : "no hold"}
                    </span>
                    <Show when={item.kind === "overlap"}>
                      <span class="text-[0.62rem] uppercase">rollover</span>
                    </Show>
                    <Show when={item.kind === "hop"}>
                      <span class="text-[0.62rem] uppercase">hop</span>
                    </Show>
                    <Show when={item.isError}>
                      <span class="rounded bg-error px-1 text-[0.6rem] text-bg">
                        err
                      </span>
                    </Show>
                  </div>
                  <div class="h-1 w-full overflow-hidden rounded bg-bg/70">
                    <div
                      class={cn(
                        "h-full rounded",
                        item.kind === "overlap" && "bg-main",
                        item.kind === "hop" && "bg-error",
                        item.kind === "neutral" && "bg-sub",
                        item.kind === "unknown" && "bg-sub/40",
                      )}
                      style={{ width: `${item.barWidthPct}%` }}
                    ></div>
                  </div>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

type ClipPaneProps = {
  title: string;
  word: string;
  events: readonly CutsceneKeyEvent[];
  playheadMs: number;
  keyLabels: Readonly<Record<string, string>>;
  keyToClique: Readonly<Record<string, string>>;
  cliques?: readonly FingerClique[];
  onSeek: (tMs: number) => void;
};

function CutsceneClipPane(props: ClipPaneProps): JSXElement {
  const keyStates = createMemo(() =>
    computeKeyStatesAtTime(props.events, props.playheadMs),
  );

  return (
    <div class="flex flex-col gap-2 rounded bg-bg p-3">
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="font-medium text-text">{props.title}</span>
        <span class="rounded bg-sub-alt px-2 py-0.5 font-mono text-main">
          {props.word}
        </span>
      </div>

      <AnsiKeyboardSvg
        keyLabels={props.keyLabels}
        keyToClique={props.keyToClique}
        cliques={props.cliques}
        activeKeys={keyStates().activeKeys}
        visitedKeys={keyStates().visitedKeys}
        ariaLabel={`${props.title} keyboard replay for ${props.word}`}
      />

      <OverlapHopTimingStrip
        events={props.events}
        playheadMs={props.playheadMs}
        onSeek={props.onSeek}
      />
    </div>
  );
}

export type KeycapCutsceneModalProps = {
  clip: CutsceneClip | null;
  keyLabels: Readonly<Record<string, string>>;
  keyToClique?: Readonly<Record<string, string>>;
  cliques?: readonly FingerClique[];
  onClose: () => void;
};

/**
 * Passive Stage 1 0.3x slow-motion top-down SVG keyboard replay modal.
 * Never auto-plays on test end; instant Esc or Tab dismiss.
 */
export function KeycapCutsceneModal(
  props: KeycapCutsceneModalProps,
): JSXElement {
  const [playing, setPlaying] = createSignal<boolean>(true);
  const [speed, setSpeed] = createSignal<PlaybackSpeed>(0.3);
  const [loop, setLoop] = createSignal<boolean>(true);
  const [comparing, setComparing] = createSignal<boolean>(false);
  const [playheadMs, setPlayheadMs] = createSignal<number>(0);

  // Reset playback state whenever a new clip opens.
  createEffect(() => {
    const clip = props.clip;
    if (clip === null) return;
    setPlayheadMs(0);
    setPlaying(true);
    setSpeed(0.3);
    setLoop(true);
    setComparing(false);
  });

  const mergedKeyToClique = createMemo<Record<string, string>>(() => {
    const out: Record<string, string> = { ...props.keyToClique };
    const clip = props.clip;
    if (clip === null) return out;
    for (const ev of clip.events) {
      if (ev.cliqueId !== null && out[ev.code] === undefined) {
        out[ev.code] = ev.cliqueId;
      }
    }
    if (clip.bestComparison !== null) {
      for (const ev of clip.bestComparison.events) {
        if (ev.cliqueId !== null && out[ev.code] === undefined) {
          out[ev.code] = ev.cliqueId;
        }
      }
    }
    return out;
  });

  const totalDurationMs = createMemo<number>(() => {
    const clip = props.clip;
    if (clip === null) return MIN_DURATION_MS;
    const primaryDur = computeClipDurationMs(clip.events);
    if (comparing() && clip.bestComparison !== null) {
      return Math.max(
        primaryDur,
        computeClipDurationMs(clip.bestComparison.events),
      );
    }
    return primaryDur;
  });

  // Drive playback smoothly with requestAnimationFrame while open & playing.
  createEffect(() => {
    if (props.clip === null || !playing()) return;
    if (typeof window === "undefined") return;

    let rafId = 0;
    let lastTs: number | null = null;

    const tick = (now: number): void => {
      if (lastTs !== null) {
        const dt = Math.min(100, Math.max(0, now - lastTs));
        const dur = totalDurationMs();
        const next = playheadMs() + dt * speed();
        if (next >= dur) {
          if (loop()) {
            setPlayheadMs(next % dur);
          } else {
            setPlayheadMs(dur);
            setPlaying(false);
            return;
          }
        } else {
          setPlayheadMs(next);
        }
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    onCleanup(() => {
      window.cancelAnimationFrame(rafId);
    });
  });

  // Instant Esc or Tab dismiss in capture phase so Tab never leaks to test restart.
  createEffect(() => {
    if (props.clip === null) return;
    if (typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        props.onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown, true);
    });
  });

  const handleTogglePlay = (): void => {
    if (!playing() && playheadMs() >= totalDurationMs()) {
      setPlayheadMs(0);
    }
    setPlaying((prev) => !prev);
  };

  const handleSeek = (tMs: number): void => {
    setPlayheadMs(Math.max(0, Math.min(totalDurationMs(), tMs)));
  };

  return (
    <Show when={props.clip}>
      {(clip) => (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Keycap replay for ${clip().feature}`}
          data-ui-element="keycapCutsceneModal"
          class="fixed inset-0 z-1000 flex items-center justify-center bg-bg/80 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              props.onClose();
            }
          }}
        >
          <div class="flex max-h-[92vh] w-full max-w-4xl flex-col gap-3 overflow-y-auto rounded-double bg-sub-alt p-4 text-text shadow-xl ring-2 ring-sub/30 sm:p-5">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="flex flex-col gap-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-main">
                    <Fa icon="fa-film" fixedWidth />
                  </span>
                  <h2 class="text-base font-semibold text-text">
                    Keycap Cutscene
                  </h2>
                  <span class="rounded bg-bg px-2 py-0.5 font-mono text-xs font-semibold text-main">
                    {clip().feature}
                  </span>
                  <span class="font-mono text-xs text-sub">
                    in &ldquo;{clip().word}&rdquo;
                  </span>
                </div>
                <span class="text-xs text-sub">
                  Real keystrokes from your local log · Press{" "}
                  <kbd class="rounded bg-bg px-1 py-0.5 font-mono text-[0.65rem] text-text">
                    Esc
                  </kbd>{" "}
                  or{" "}
                  <kbd class="rounded bg-bg px-1 py-0.5 font-mono text-[0.65rem] text-text">
                    Tab
                  </kbd>{" "}
                  to dismiss instantly
                </span>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <Show when={clip().bestComparison !== null}>
                  <Button
                    variant="button"
                    active={comparing()}
                    class="px-2.5 py-1 text-xs"
                    fa={{ icon: "fa-columns", fixedWidth: true }}
                    text="Compare with your best"
                    onClick={() => {
                      setComparing((prev) => !prev);
                      setPlayheadMs(0);
                    }}
                  />
                </Show>

                <button
                  type="button"
                  aria-label="Close cutscene"
                  class="cursor-pointer rounded bg-bg p-1.5 text-sub transition-colors hover:text-text"
                  onClick={() => props.onClose()}
                >
                  <Fa icon="fa-times" fixedWidth />
                </button>
              </div>
            </div>

            <div
              class={cn(
                "grid gap-3",
                comparing() && clip().bestComparison !== null
                  ? "grid-cols-1 lg:grid-cols-2"
                  : "grid-cols-1",
              )}
            >
              <CutsceneClipPane
                title="This rep"
                word={clip().word}
                events={clip().events}
                playheadMs={playheadMs()}
                keyLabels={props.keyLabels}
                keyToClique={mergedKeyToClique()}
                cliques={props.cliques}
                onSeek={handleSeek}
              />

              <Show
                when={
                  comparing() && clip().bestComparison !== null
                    ? clip().bestComparison
                    : null
                }
              >
                {(best) => (
                  <CutsceneClipPane
                    title={best().label}
                    word={best().word}
                    events={best().events}
                    playheadMs={playheadMs()}
                    keyLabels={props.keyLabels}
                    keyToClique={mergedKeyToClique()}
                    cliques={props.cliques}
                    onSeek={handleSeek}
                  />
                )}
              </Show>
            </div>

            <div class="flex flex-wrap items-center gap-3 rounded bg-bg px-3 py-2.5 text-xs">
              <Button
                variant="button"
                class="px-2.5 py-1 text-xs"
                fa={{
                  icon: playing() ? "fa-pause" : "fa-play",
                  fixedWidth: true,
                }}
                text={playing() ? "Pause" : "Play"}
                onClick={handleTogglePlay}
              />

              <div
                class="flex items-center gap-1 rounded bg-sub-alt p-0.5"
                role="group"
                aria-label="Playback speed"
              >
                <For each={[0.3, 1] as const}>
                  {(spd) => (
                    <button
                      type="button"
                      class={cn(
                        "cursor-pointer rounded px-2 py-0.5 font-mono text-xs transition-colors",
                        speed() === spd
                          ? "bg-main text-bg"
                          : "text-sub hover:text-text",
                      )}
                      aria-pressed={speed() === spd}
                      onClick={() => setSpeed(spd)}
                    >
                      {spd}x
                    </button>
                  )}
                </For>
              </div>

              <Button
                variant="button"
                active={loop()}
                class="px-2.5 py-1 text-xs"
                fa={{ icon: "fa-redo", fixedWidth: true }}
                text={loop() ? "Loop: ON" : "Loop: OFF"}
                onClick={() => setLoop((prev) => !prev)}
              />

              <div class="flex min-w-40 flex-1 items-center gap-2">
                <input
                  type="range"
                  aria-label="Cutscene timeline"
                  min={0}
                  max={totalDurationMs()}
                  step={1}
                  value={Math.round(playheadMs())}
                  class="flex-1 cursor-pointer accent-main"
                  onInput={(e) => {
                    const val = Number(e.currentTarget.value);
                    if (Number.isFinite(val)) {
                      handleSeek(val);
                    }
                  }}
                />
                <span class="font-mono whitespace-nowrap text-sub">
                  {Math.round(playheadMs())} / {totalDurationMs()} ms
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
