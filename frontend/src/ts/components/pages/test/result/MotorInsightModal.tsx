import {
  ANSI_KEY_GEOMETRY,
  SPACE_TOKEN,
  type CutsceneClip,
  type CutsceneKeyEvent,
  type FingerClique,
  type MotorInsightCandidate,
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

import { dismissInsightFeature } from "../../../../analysis/insight";
import { getConfig } from "../../../../config/store";
import { cn } from "../../../../utils/cn";
import { Fa } from "../../../common/Fa";
import {
  AnsiKeyboardSvg,
  type ActiveKeyState,
  type KeyboardEdgeOverlay,
} from "../../analysis/AnsiKeyboardSvg";

export const DEFAULT_INSIGHT_COUNTDOWN_MS = 3000;
const COUNTDOWN_TICK_MS = 50;
const SHAKE_DURATION_MS = 280;
const CUTSCENE_PLAYBACK_SPEED = 0.3;
const DEFAULT_HOLD_MS = 65;
const TAIL_PAD_MS = 220;
const MIN_DURATION_MS = 180;
const HOP_FLIGHT_THRESHOLD_MS = 25;

const RING_RADIUS = 13;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type FlightKind = "overlap" | "hop" | "neutral" | "unknown";

type TimingStripItem = {
  fromKey: string;
  toKey: string;
  flightMs: number | null;
  kind: FlightKind;
  isError: boolean;
  startMs: number;
  endMs: number;
};

function formatDisplayKey(key: string): string {
  if (key === " " || key === SPACE_TOKEN) return "␣";
  if (key === "Backspace") return "⌫";
  if (key === "\n" || key === "Enter") return "↵";
  return key;
}

function formatFeatureBadge(
  feature: string,
  keyLabels: Readonly<Record<string, string>>,
): string {
  if (feature.includes("->")) {
    const parts = feature.split("->");
    const label = (code: string): string => {
      const raw =
        keyLabels[code] ??
        ANSI_KEY_GEOMETRY[code]?.defaultLabel ??
        code.replace(/^(Key|Digit)/, "");
      if (raw === " " || raw === SPACE_TOKEN || code === "Space") return "␣";
      return raw.toUpperCase();
    };
    return parts.map(label).join("→");
  }
  return Array.from(feature)
    .map((ch) => (ch === SPACE_TOKEN || ch === " " ? "␣" : ch))
    .join("→");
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
): TimingStripItem[] {
  const items: TimingStripItem[] = [];
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1];
    const curr = events[i];
    if (prev === undefined || curr === undefined) continue;
    const flightMs = curr.flightFromPrevMs;
    items.push({
      fromKey: formatDisplayKey(prev.key),
      toKey: formatDisplayKey(curr.key),
      flightMs,
      kind: classifyFlight(flightMs),
      isError: curr.isError || prev.isError,
      startMs: prev.tRelMs,
      endMs: curr.tRelMs + (curr.dMs ?? DEFAULT_HOLD_MS),
    });
  }
  return items;
}

export type MotorInsightModalProps = {
  candidate: MotorInsightCandidate | null;
  clip: CutsceneClip | null;
  keyLabels: Readonly<Record<string, string>>;
  keyToClique?: Readonly<Record<string, string>>;
  cliques?: readonly FingerClique[];
  edges?: readonly KeyboardEdgeOverlay[];
  /** Countdown duration in ms (defaults to 3000ms). */
  countdownMs?: number;
  /** Called when the modal closes (Esc, ×, "Don't show", or after Tab proceed). */
  onClose: () => void;
  /** Called when the user proceeds to the next test after the 3s guard unlocks. */
  onNextTest?: () => void;
  /** Optional callback after dismissing a pattern permanently. */
  onDismissPattern?: (feature: string) => void;
};

/**
 * Center-stage 3.0s Tab-gated Motor Insight Popup.
 *
 * Auto-plays a 0.3x slow-motion Stage 1 keycap cutscene with an overlap vs. hop
 * timing strip, intercepts Tab (and Enter if quickRestart === "enter") in the
 * capture phase for 3.0s with tactile shake feedback, ignores auto-repeat at
 * 0.0s, and provides an immediate "Don't show for this pattern" escape hatch.
 */
export function MotorInsightModal(props: MotorInsightModalProps): JSXElement {
  const totalCountdownMs = (): number =>
    Math.max(0, props.countdownMs ?? DEFAULT_INSIGHT_COUNTDOWN_MS);

  const [remainingMs, setRemainingMs] =
    createSignal<number>(totalCountdownMs());
  const [shaking, setShaking] = createSignal<boolean>(false);
  const [playheadMs, setPlayheadMs] = createSignal<number>(0);

  const isLocked = (): boolean => remainingMs() > 0;

  // Countdown timer: smoothly counts 3000ms -> 0ms whenever a candidate opens.
  createEffect(() => {
    const candidate = props.candidate;
    if (candidate === null) return;
    const total = totalCountdownMs();
    setRemainingMs(total);
    setShaking(false);
    setPlayheadMs(0);

    if (total <= 0 || typeof window === "undefined") {
      setRemainingMs(0);
      return;
    }

    const startedAt = Date.now();
    const intervalId = window.setInterval(() => {
      const next = Math.max(0, total - (Date.now() - startedAt));
      setRemainingMs(next);
      if (next <= 0) {
        window.clearInterval(intervalId);
      }
    }, COUNTDOWN_TICK_MS);

    onCleanup(() => {
      window.clearInterval(intervalId);
    });
  });

  // Tactile shake timeout management.
  let shakeTimerId: number | null = null;
  const triggerShake = (): void => {
    if (typeof window === "undefined") return;
    if (shakeTimerId !== null) {
      window.clearTimeout(shakeTimerId);
    }
    setShaking(true);
    shakeTimerId = window.setTimeout(() => {
      setShaking(false);
      shakeTimerId = null;
    }, SHAKE_DURATION_MS);
  };

  onCleanup(() => {
    if (shakeTimerId !== null && typeof window !== "undefined") {
      window.clearTimeout(shakeTimerId);
      shakeTimerId = null;
    }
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
    return out;
  });

  const clipDurationMs = createMemo<number>(() => {
    const clip = props.clip;
    if (clip === null) return MIN_DURATION_MS;
    return computeClipDurationMs(clip.events);
  });

  const keyStates = createMemo(() => {
    const clip = props.clip;
    if (clip === null) {
      return {
        activeKeys: new Map<string, ActiveKeyState>(),
        visitedKeys: new Map<string, ActiveKeyState>(),
      };
    }
    return computeKeyStatesAtTime(clip.events, playheadMs());
  });

  const timingStrip = createMemo(() =>
    props.clip !== null ? buildTimingStrip(props.clip.events) : [],
  );

  // Auto-playing looping 0.3x slow-motion playback while modal is open.
  createEffect(() => {
    if (props.candidate === null || props.clip === null) return;
    if (typeof window === "undefined") return;

    let rafId = 0;
    let lastTs: number | null = null;

    const tick = (now: number): void => {
      if (lastTs !== null) {
        const dt = Math.min(100, Math.max(0, now - lastTs));
        const dur = clipDurationMs();
        const next = playheadMs() + dt * CUTSCENE_PLAYBACK_SPEED;
        setPlayheadMs(next >= dur ? next % dur : next);
      }
      lastTs = now;
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    onCleanup(() => {
      window.cancelAnimationFrame(rafId);
    });
  });

  const handleProceedNextTest = (): void => {
    if (isLocked()) {
      triggerShake();
      return;
    }
    props.onClose();
    props.onNextTest?.();
  };

  const handleCloseAfterGuard = (): void => {
    if (isLocked()) {
      triggerShake();
      return;
    }
    props.onClose();
  };

  const handleDismissPattern = (feature: string): void => {
    dismissInsightFeature(feature);
    props.onDismissPattern?.(feature);
    props.onClose();
  };

  // Capture-phase 3.0s Tab / quick-restart gate so ZERO restart events leak.
  createEffect(() => {
    if (props.candidate === null) return;
    if (typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const isTab = e.key === "Tab";
      const isQuickEnter =
        e.key === "Enter" && getConfig.quickRestart === "enter";
      const isEscape = e.key === "Escape";

      if (!isTab && !isQuickEnter && !isEscape) return;

      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      if (isLocked()) {
        if (!e.repeat) {
          triggerShake();
        }
        return;
      }

      // Never auto-skip at 0.0s if the user held Tab/Enter through the countdown.
      if (e.repeat) {
        return;
      }

      if (isEscape) {
        props.onClose();
        return;
      }

      handleProceedNextTest();
    };

    window.addEventListener("keydown", handleKeyDown, { capture: true });
    onCleanup(() => {
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    });
  });

  const ringDashOffset = (): number => {
    const total = totalCountdownMs();
    if (total <= 0) return 0;
    const fraction = Math.max(0, Math.min(1, remainingMs() / total));
    return RING_CIRCUMFERENCE * (1 - fraction);
  };

  const countdownSecondsLabel = (): string => (remainingMs() / 1000).toFixed(1);

  return (
    <Show when={props.candidate}>
      {(candidate) => (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Motor insight: ${candidate().headline}`}
          data-ui-element="motorInsightModal"
          class="fixed inset-0 z-1000 flex items-center justify-center bg-bg/85 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !isLocked()) {
              props.onClose();
            }
          }}
        >
          <div class="flex max-h-[92vh] w-full max-w-3xl flex-col gap-3.5 overflow-y-auto rounded-double bg-sub-alt p-5 text-text shadow-xl ring-2 ring-main/30">
            {/* Header & crisp 1-line diagnosis */}
            <div class="flex items-start justify-between gap-3">
              <div class="flex flex-col gap-1">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                  <span class="inline-flex items-center gap-1.5 rounded bg-main/15 px-2 py-0.5 font-medium text-main">
                    <Fa
                      icon={
                        candidate().kind === "directional_collision"
                          ? "fa-keyboard"
                          : "fa-lightbulb"
                      }
                      fixedWidth
                    />
                    <span>
                      {candidate().kind === "directional_collision"
                        ? "Finger collision"
                        : "Session repeat slip"}
                    </span>
                  </span>
                  <span class="rounded bg-bg px-2 py-0.5 font-mono text-xs font-semibold text-text">
                    {formatFeatureBadge(candidate().feature, props.keyLabels)}
                  </span>
                  <Show when={props.clip !== null}>
                    <span class="rounded bg-bg px-2 py-0.5 font-mono text-[0.7rem] text-sub">
                      0.3x slow-mo
                    </span>
                  </Show>
                </div>

                <h2
                  data-ui-element="motorInsightHeadline"
                  class="text-lg font-semibold text-text"
                >
                  {candidate().headline}
                </h2>
                <p
                  data-ui-element="motorInsightDetail"
                  class="text-xs text-sub"
                >
                  {candidate().detail}
                </p>
              </div>

              <button
                type="button"
                aria-label="Close motor insight"
                disabled={isLocked()}
                class={cn(
                  "rounded bg-bg p-1.5 transition-colors",
                  isLocked()
                    ? "cursor-not-allowed text-sub/40"
                    : "cursor-pointer text-sub hover:text-text",
                )}
                onClick={handleCloseAfterGuard}
              >
                <Fa icon="fa-times" fixedWidth />
              </button>
            </div>

            {/* Auto-playing 0.3x Stage 1 Keycap Cutscene */}
            <div class="flex flex-col gap-2 rounded bg-bg p-3">
              <Show when={props.clip}>
                {(clip) => (
                  <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span class="text-sub">Observed keystrokes (looping)</span>
                    <span class="rounded bg-sub-alt px-2 py-0.5 font-mono text-main">
                      {clip().word}
                    </span>
                  </div>
                )}
              </Show>

              <AnsiKeyboardSvg
                keyLabels={props.keyLabels}
                keyToClique={mergedKeyToClique()}
                cliques={props.cliques}
                activeKeys={keyStates().activeKeys}
                visitedKeys={keyStates().visitedKeys}
                edges={props.edges}
                ariaLabel={`0.3x keycap replay for ${candidate().feature}`}
              />

              <Show when={timingStrip().length > 0}>
                <div
                  data-ui-element="insightTimingStrip"
                  class="flex flex-wrap items-center gap-1.5 rounded bg-sub-alt/70 p-2"
                >
                  <For each={timingStrip()}>
                    {(item) => {
                      const isActive = (): boolean =>
                        playheadMs() >= item.startMs &&
                        playheadMs() <= item.endMs;
                      return (
                        <span
                          data-flight-kind={item.kind}
                          class={cn(
                            "inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[0.7rem] transition-all",
                            item.kind === "overlap" &&
                              "border-main/40 bg-main/15 text-main",
                            item.kind === "hop" &&
                              "border-error/45 bg-error/15 text-error",
                            item.kind === "neutral" &&
                              "border-sub/30 bg-bg text-text",
                            item.kind === "unknown" &&
                              "border-sub/20 bg-bg text-sub",
                            isActive() && "ring-1 ring-text",
                          )}
                        >
                          <span class="font-semibold text-text">
                            {item.fromKey}&rarr;{item.toKey}
                          </span>
                          <span>
                            {item.flightMs !== null
                              ? formatSignedMs(item.flightMs)
                              : "no hold"}
                          </span>
                          <Show when={item.isError}>
                            <span class="rounded bg-error px-1 text-[0.6rem] text-bg">
                              err
                            </span>
                          </Show>
                        </span>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </div>

            {/* Footer: escape hatch + circular SVG countdown ring around [Tab] Next test */}
            <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                data-ui-element="dismissInsightPatternButton"
                class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-sub underline decoration-sub/40 underline-offset-2 transition-colors hover:text-text"
                onClick={() => handleDismissPattern(candidate().feature)}
              >
                <Fa icon="fa-eye-slash" fixedWidth />
                <span>Don&apos;t show for this pattern</span>
              </button>

              <div
                data-ui-element="insightCountdownRing"
                data-shaking={shaking() ? "true" : "false"}
                data-unlocked={isLocked() ? "false" : "true"}
                class={cn(
                  "inline-flex items-center gap-2.5 rounded-full p-1 transition-all",
                  shaking() && "animate-shake ring-2 ring-main/60",
                )}
              >
                <div class="relative inline-flex h-9 w-9 shrink-0 items-center justify-center">
                  <svg
                    viewBox="0 0 36 36"
                    class="h-9 w-9 -rotate-90"
                    aria-hidden="true"
                  >
                    <circle
                      cx="18"
                      cy="18"
                      r={RING_RADIUS}
                      fill="none"
                      stroke="var(--sub-color)"
                      style={{ "stroke-width": "3", "stroke-opacity": "0.28" }}
                    ></circle>
                    <circle
                      cx="18"
                      cy="18"
                      r={RING_RADIUS}
                      fill="none"
                      stroke="var(--main-color)"
                      class="transition-[stroke-dashoffset] duration-75 ease-linear"
                      style={{
                        "stroke-width": "3",
                        "stroke-linecap": "round",
                        "stroke-dasharray": `${RING_CIRCUMFERENCE}`,
                        "stroke-dashoffset": `${isLocked() ? ringDashOffset() : 0}`,
                      }}
                    ></circle>
                  </svg>
                  <span
                    data-ui-element="insightCountdownSeconds"
                    class={cn(
                      "absolute font-mono text-[0.65rem] font-semibold",
                      isLocked() ? "text-sub" : "text-main",
                    )}
                  >
                    <Show
                      when={isLocked()}
                      fallback={<Fa icon="fa-check" fixedWidth />}
                    >
                      {countdownSecondsLabel()}
                    </Show>
                  </span>
                </div>

                <button
                  type="button"
                  data-ui-element="insightNextTestButton"
                  disabled={isLocked()}
                  aria-disabled={isLocked()}
                  class={cn(
                    "inline-flex items-center gap-2 rounded border px-3.5 py-1.5 text-xs transition-all",
                    isLocked()
                      ? "cursor-not-allowed border-sub/30 bg-bg text-sub"
                      : "cursor-pointer border-main bg-main font-semibold text-bg shadow-sm hover:opacity-90",
                  )}
                  onClick={handleProceedNextTest}
                >
                  <kbd
                    class={cn(
                      "rounded px-1.5 py-0.5 font-mono text-[0.7rem]",
                      isLocked() ? "bg-sub-alt text-sub" : "bg-bg/20 text-bg",
                    )}
                  >
                    Tab
                  </kbd>
                  <span>Next test</span>
                  <Show when={!isLocked()}>
                    <Fa icon="fa-chevron-right" fixedWidth />
                  </Show>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}
